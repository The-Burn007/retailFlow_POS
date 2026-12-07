import crypto from 'crypto';
import type { ApiRepositories } from '../../src/server/routes/api.ts';
import { DomainConflictError } from '../../src/db/inventory-repositories.ts';
import { calculateCartTotals, calculatePaymentSettlement } from '../../src/shared/money.ts';
import {
  buildReportsOverview,
  computeCashVarianceCents,
  computeExpectedClosingCashCents,
} from '../../src/shared/reporting.ts';
import {
  buildSpanishTaxReport,
  calculateProportionalRefundLineCents,
  calculateRefundTaxFromSaleSnapshot,
  calculateSaleTax,
  calculateSupplierPurchaseLine,
  extractSaleTaxSnapshot,
  resolveProductTaxClassification,
  TaxCalculationError,
  validateOfflineSaleTaxSnapshot,
} from '../../src/shared/tax-engine.ts';
import {
  INITIAL_SPANISH_CATEGORIES,
  type CategoryTaxSummaryRecord,
  type FullInvoiceRecord,
  type InvoiceLineSnapshot,
  type ProductTaxOverrideRecord,
  type SaleTaxSnapshot,
  type ShopTaxConfiguration,
  type SupplierPurchaseRecord,
  type SupplierVatDeductibilityStatus,
  type TaxConfigurationHistoryRecord,
  type TaxRateBucketBreakdown,
  type VeriFactuReadinessMetadata,
} from '../../src/shared/tax-types.ts';
import type {
  ActivityLogRecord,
  CashShiftMovementRecord,
  CashShiftRecord,
  CategoryRecord,
  CsvImportResult,
  DashboardSummary,
  PaymentAttemptStatus,
  PaymentMethod,
  ProductRecord,
  ProductVariationRecord,
  RefundRecord,
  ReportGranularity,
  SaleItemRecord,
  SalePaymentRecord,
  SaleRecord,
  SaleStatus,
  SessionInfo,
  ShopProfile,
  StaffMember,
  StockCountRecord,
  StockMovementRecord,
  StockValuationSummary,
  SupplierRecord,
  SuspendedSaleItemSnapshot,
  SuspendedSaleRecord,
  SyncOperationAck,
  TerminalRecord,
  TerminalStatus,
} from '../../src/shared/types.ts';

interface StoredStaff extends StaffMember {
  passwordHash: string | null;
}

interface StoredSession {
  id: number;
  staffUserId: number;
  terminalId: number | null;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

interface StoredResetToken {
  id: number;
  staffUserId: number;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `cat-${Date.now()}`;
}

export function createInMemoryRepos(): {
  repos: ApiRepositories;
  logs: ActivityLogRecord[];
} {
  const nowIso = () => new Date().toISOString();
  let nextStaffId = 1;
  let nextSessionId = 1;
  let nextResetId = 1;
  let nextTerminalId = 2;
  let nextCategoryId = 1;
  let nextSupplierId = 1;
  let nextProductId = 1;
  let nextVariationId = 1;
  let nextMovementId = 1;
  let nextCountId = 1;
  let nextCountItemId = 1;
  let nextLogId = 1;
  let nextSaleId = 1;
  let nextSaleItemId = 1;
  let nextSalePaymentId = 1;
  let nextSuspendedId = 1;

  const salesList: SaleRecord[] = [];
  const suspendedList: SuspendedSaleRecord[] = [];
  const syncOpsLedger = new Map<string, SyncOperationAck>();
  let nextSyncAckSeq = 1;
  const saleLocks = new Map<number, Promise<void>>();

  async function withSaleLock<T>(saleId: number, fn: () => Promise<T>): Promise<T> {
    const prev = saleLocks.get(saleId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    saleLocks.set(saleId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async function withProductLocks<T>(productIds: number[], fn: () => Promise<T>): Promise<T> {
    const sorted = Array.from(new Set(productIds)).sort((a, b) => a - b);
    const acquireNext = async (idx: number): Promise<T> => {
      if (idx >= sorted.length) return fn();
      return withProductLock(sorted[idx], () => acquireNext(idx + 1));
    };
    return acquireNext(0);
  }

  function deriveSalePaymentMethod(payments: SalePaymentRecord[]): PaymentMethod {
    const approved = payments.filter((p) => p.status === 'approved');
    const hasCash = approved.some((p) => p.method === 'cash');
    const hasCard = approved.some((p) => p.method === 'card');
    if (hasCash && hasCard) return 'split';
    if (hasCard) return 'external_card_terminal';
    if (hasCash) return 'cash';
    return payments.some((p) => p.method === 'card') ? 'external_card_terminal' : 'cash';
  }

  function deriveDraftStatus(totalCents: number, payments: SalePaymentRecord[]): SaleStatus {
    const settlement = calculatePaymentSettlement(totalCents, payments);
    if (settlement.hasUncertainPayment) return 'payment_uncertain';
    if (settlement.hasPendingPayment) return 'pending_payment';
    if (
      settlement.approvedTotalCents === 0 &&
      payments.length > 0 &&
      payments.every((p) => p.status === 'declined' || p.status === 'cancelled')
    ) {
      return 'failed';
    }
    return 'open';
  }

  function cloneSale(sale: SaleRecord): SaleRecord {
    const settlement = calculatePaymentSettlement(sale.totalCents, sale.payments);
    return {
      ...sale,
      remainingDueCents: settlement.remainingDueCents,
      items: sale.items.map((i) => ({ ...i })),
      payments: sale.payments.map((p) => ({ ...p })),
    };
  }

  let shop: ShopProfile = {
    id: 1,
    name: 'RetailFlow Shop',
    addressLine: 'Calle Mayor 12',
    city: 'Madrid',
    postalCode: '28013',
    countryCode: 'ES',
    currencyCode: 'EUR',
    defaultLocale: 'es',
    receiptFooter: '',
    fiscalConfigReserved: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  const staffRows: StoredStaff[] = [];
  const sessions: StoredSession[] = [];
  const resetTokens: StoredResetToken[] = [];
  const terminalsList: TerminalRecord[] = [
    {
      id: 1,
      shopId: 1,
      code: 'TERM-01',
      name: 'Checkout 01',
      status: 'active',
      barcodeInputMode: 'keyboard_wedge',
      receiptPrinterProfile: 'escpos_80mm_unconfigured',
      cardTerminalMode: 'external_bank_terminal',
      deviceRegistration: {
        assignedPrinterAdapterId: null,
        assignedPrinterName: null,
        printerManufacturer: null,
        printerModel: null,
        scannerManufacturer: null,
        scannerModel: null,
        cashDrawerAdapterId: null,
        cashDrawerEnabled: false,
        cardAdapterId: 'external_bank_terminal',
        cardTerminalManufacturer: null,
        cardTerminalModel: null,
      },
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ];
  const categoriesList: CategoryRecord[] = [];
  const suppliersList: SupplierRecord[] = [];
  const productsList: ProductRecord[] = [];
  const movementsList: StockMovementRecord[] = [];
  const stockCountsList: StockCountRecord[] = [];
  const logs: ActivityLogRecord[] = [];
  const refundsList: RefundRecord[] = [];
  const refundIdempotencyIndex = new Map<string, RefundRecord>();
  const cashShiftsList: CashShiftRecord[] = [];
  const terminalShiftLocks = new Map<number, Promise<void>>();
  const cashShiftLocks = new Map<number, Promise<void>>();
  let nextRefundId = 1;
  let nextRefundItemId = 1;
  let nextShiftId = 1;
  let nextShiftMovementId = 1;

  // Phase 01 Spanish VAT in-memory stores
  let shopTaxConfig: ShopTaxConfiguration = {
    id: 1,
    shopId: 1,
    territory: 'mainland_spain',
    businessStructure: 'autonomo',
    regime: 'not_confirmed',
    priceInputMode: 'vat_inclusive',
    liveCheckoutTaxEnabled: false,
    invoicingEnabled: false,
    verifactuEnabled: false,
    sellerLegalName: '',
    sellerTaxId: '',
    sellerAddressLine: '',
    sellerCity: '',
    sellerPostalCode: '',
    defaultInvoiceSeries: 'F',
    rectificativeInvoiceSeries: 'R',
    regimeEffectiveDate: null,
    regimeConfirmedAt: null,
    regimeConfirmedByStaffId: null,
    regimeConfirmedByEmail: '',
    configVersion: 1,
    notes: '',
    updatedByStaffId: null,
    updatedByEmail: '',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  const taxHistoryList: TaxConfigurationHistoryRecord[] = [];
  const productOverridesList: ProductTaxOverrideRecord[] = [];
  const supplierPurchasesList: SupplierPurchaseRecord[] = [];
  const invoicesList: FullInvoiceRecord[] = [];
  const invoiceSequenceMap = new Map<string, number>();
  const invoiceSeqLocks = new Map<string, Promise<void>>();
  let nextTaxHistoryId = 1;
  let nextProductOverrideId = 1;
  let nextSupplierPurchaseId = 1;
  let nextSupplierPurchaseItemId = 1;
  let nextInvoiceId = 1;

  const PHASE_01_VERIFACTU_METADATA: VeriFactuReadinessMetadata = {
    status: 'inactive_phase_01',
    aeatSubmissionEnabled: false,
    qrGenerationEnabled: false,
    recordSigningEnabled: false,
    chainHashPlaceholder: null,
    note: 'Phase 01 readiness metadata only. AEAT/VERI*FACTU signing, hash chaining, QR codes, and transmission are intentionally disabled.',
  };

  async function withInvoiceSeriesLock<T>(series: string, fn: () => Promise<T>): Promise<T> {
    const key = series.toUpperCase();
    const prev = invoiceSeqLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    invoiceSeqLocks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function recordTaxHistoryInMemory(params: {
    changeType: TaxConfigurationHistoryRecord['changeType'];
    targetId: string;
    previousState: Record<string, unknown> | null;
    newState: Record<string, unknown>;
    reason?: string;
    effectiveDate?: string | null;
    actor: { staffId: number | null; email: string; role: string };
  }) {
    taxHistoryList.unshift({
      id: nextTaxHistoryId++,
      shopId: shop.id,
      changeType: params.changeType,
      targetId: params.targetId,
      effectiveDate: params.effectiveDate ?? null,
      previousState: params.previousState,
      newState: params.newState,
      reason: (params.reason ?? '').trim(),
      actorStaffId: params.actor.staffId,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      createdAt: nowIso(),
    });
  }

  function isRatedTreatmentInMemory(treatment: string): boolean {
    return (
      treatment === 'standard' ||
      treatment === 'reduced' ||
      treatment === 'super_reduced' ||
      treatment === 'other_rate'
    );
  }

  function validateTaxClassificationInputInMemory(input: {
    taxTreatment: string;
    vatRateBps: number | null;
    recargoRateBps: number | null;
    verificationStatus: string;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  }) {
    if (input.vatRateBps !== null && (input.vatRateBps < 0 || input.vatRateBps > 10000)) {
      throw new DomainConflictError(
        'VAT rate must be between 0% and 100% (0..10000 bps).',
        'INVALID_TAX_RATE',
        400
      );
    }
    if (
      input.recargoRateBps !== null &&
      (input.recargoRateBps < 0 || input.recargoRateBps > 10000)
    ) {
      throw new DomainConflictError(
        'Recargo rate must be between 0% and 100% (0..10000 bps).',
        'INVALID_TAX_RATE',
        400
      );
    }
    if (isRatedTreatmentInMemory(input.taxTreatment) && input.vatRateBps === null) {
      throw new DomainConflictError(
        `A VAT rate (in basis points) is required when tax treatment is "${input.taxTreatment}".`,
        'MISSING_VAT_RATE',
        400
      );
    }
    if (input.taxTreatment === 'unclassified' && input.verificationStatus === 'verified') {
      throw new DomainConflictError(
        'An unclassified item cannot be marked as verified.',
        'INVALID_VERIFICATION_STATUS',
        400
      );
    }
    if (
      input.effectiveFrom &&
      input.effectiveTo &&
      Date.parse(input.effectiveTo) < Date.parse(input.effectiveFrom)
    ) {
      throw new DomainConflictError(
        'Effective end date cannot be earlier than effective start date.',
        'INVALID_EFFECTIVE_WINDOW',
        400
      );
    }
  }

  async function withTerminalShiftLock<T>(terminalId: number, fn: () => Promise<T>): Promise<T> {
    const prev = terminalShiftLocks.get(terminalId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    terminalShiftLocks.set(terminalId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async function withCashShiftLock<T>(shiftId: number, fn: () => Promise<T>): Promise<T> {
    const prev = cashShiftLocks.get(shiftId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    cashShiftLocks.set(shiftId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // Async per-product mutex mirroring PostgreSQL SELECT ... FOR UPDATE row locking
  const productLocks = new Map<number, Promise<void>>();
  async function withProductLock<T>(productId: number, fn: () => Promise<T>): Promise<T> {
    const previous = productLocks.get(productId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    productLocks.set(productId, previous.then(() => current));
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  const toPublicStaff = (row: StoredStaff): StaffMember => {
    const { passwordHash: _ignored, ...rest } = row;
    return { ...rest };
  };

  const assertUniqueSkuAndBarcode = (
    sku: string,
    barcode: string | null,
    excludeProductId?: number
  ) => {
    const normSku = sku.trim().toUpperCase();
    const normBarcode = barcode ? barcode.trim().toUpperCase() : null;
    if (
      productsList.some(
        (p) => p.id !== excludeProductId && p.sku.toUpperCase() === normSku
      )
    ) {
      throw new DomainConflictError(
        `SKU "${normSku}" is already assigned to another product.`,
        'SKU_CONFLICT',
        409
      );
    }
    if (
      normBarcode &&
      productsList.some(
        (p) =>
          p.id !== excludeProductId &&
          p.barcode !== null &&
          p.barcode.toUpperCase() === normBarcode
      )
    ) {
      throw new DomainConflictError(
        `Barcode "${normBarcode}" is already assigned to another product.`,
        'BARCODE_CONFLICT',
        409
      );
    }
  };

  const repos: ApiRepositories = {
    DomainConflictError,

    ensureShopBootstrap: async () => shop,

    hasActiveOwner: async () =>
      staffRows.some((s) => s.role === 'owner' && s.isActive),

    countActiveOwners: async () =>
      staffRows.filter((s) => s.role === 'owner' && s.isActive).length,

    createFirstOwner: async (params) => {
      if (staffRows.some((s) => s.role === 'owner' && s.isActive)) {
        return null;
      }
      if (params.shopName && params.shopName.trim()) {
        shop = { ...shop, name: params.shopName.trim(), updatedAt: nowIso() };
      }
      const created: StoredStaff = {
        id: nextStaffId++,
        uid: params.uid,
        shopId: shop.id,
        email: params.email.trim().toLowerCase(),
        displayName: params.displayName.trim(),
        role: 'owner',
        preferredLocale: params.preferredLocale,
        isActive: true,
        mustChangePassword: false,
        hasPassword: true,
        passwordHash: params.passwordHash,
        lastLoginAt: nowIso(),
        deactivatedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      staffRows.push(created);
      return toPublicStaff(created);
    },

    findStaffAuthByEmail: async (email) => {
      const normalized = email.trim().toLowerCase();
      const found = staffRows.find((s) => s.email === normalized);
      if (!found) return null;
      return { staff: toPublicStaff(found), passwordHash: found.passwordHash };
    },

    findStaffById: async (id) => {
      const found = staffRows.find((s) => s.id === id);
      return found ? toPublicStaff(found) : null;
    },

    findStaffAuthById: async (id) => {
      const found = staffRows.find((s) => s.id === id);
      if (!found) return null;
      return { staff: toPublicStaff(found), passwordHash: found.passwordHash };
    },

    syncAuthenticatedStaff: async (params) => {
      const normalizedEmail = params.email.trim().toLowerCase();
      const existingByUid = staffRows.find((s) => s.uid === params.uid);
      if (existingByUid) return toPublicStaff(existingByUid);
      const existingByEmail = staffRows.find((s) => s.email === normalizedEmail);
      if (existingByEmail) {
        existingByEmail.uid = params.uid;
        return toPublicStaff(existingByEmail);
      }
      if (staffRows.some((s) => s.role === 'owner' && s.isActive)) {
        return null;
      }
      const created: StoredStaff = {
        id: nextStaffId++,
        uid: params.uid,
        shopId: shop.id,
        email: normalizedEmail,
        displayName: params.displayName,
        role: 'owner',
        preferredLocale: 'es',
        isActive: true,
        mustChangePassword: false,
        hasPassword: false,
        passwordHash: null,
        lastLoginAt: nowIso(),
        deactivatedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      staffRows.push(created);
      return toPublicStaff(created);
    },

    createStaffAccount: async (params) => {
      const email = params.email.trim().toLowerCase();
      if (staffRows.some((s) => s.email === email)) {
        throw new Error('Staff email already exists.');
      }
      const created: StoredStaff = {
        id: nextStaffId++,
        uid: params.uid,
        shopId: shop.id,
        email,
        displayName: params.displayName.trim(),
        role: params.role,
        preferredLocale: params.preferredLocale,
        isActive: true,
        mustChangePassword: params.mustChangePassword,
        hasPassword: true,
        passwordHash: params.passwordHash,
        lastLoginAt: null,
        deactivatedAt: null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      staffRows.push(created);
      return toPublicStaff(created);
    },

    createStaffSession: async (params): Promise<SessionInfo> => {
      const session: StoredSession = {
        id: nextSessionId++,
        staffUserId: params.staffUserId,
        terminalId: params.terminalId,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
        revokedAt: null,
      };
      sessions.push(session);
      return {
        id: session.id,
        expiresAt: session.expiresAt.toISOString(),
        terminalId: session.terminalId,
      };
    },

    findSessionByTokenHash: async (tokenHash) => {
      const session = sessions.find((s) => s.tokenHash === tokenHash);
      if (!session) return null;
      const staff = staffRows.find((u) => u.id === session.staffUserId);
      if (!staff) return null;
      return {
        session: {
          id: session.id,
          expiresAt: session.expiresAt.toISOString(),
          terminalId: session.terminalId,
        },
        staff: toPublicStaff(staff),
        expired: session.expiresAt.getTime() <= Date.now(),
        revoked: session.revokedAt !== null,
      };
    },

    revokeSessionByTokenHash: async (tokenHash) => {
      const session = sessions.find((s) => s.tokenHash === tokenHash && !s.revokedAt);
      if (!session) return false;
      session.revokedAt = new Date();
      return true;
    },

    revokeAllStaffSessions: async (staffUserId) => {
      for (const s of sessions) {
        if (s.staffUserId === staffUserId && !s.revokedAt) {
          s.revokedAt = new Date();
        }
      }
    },

    revokeOtherStaffSessions: async (staffUserId, keepTokenHash) => {
      for (const s of sessions) {
        if (
          s.staffUserId === staffUserId &&
          !s.revokedAt &&
          (!keepTokenHash || s.tokenHash !== keepTokenHash)
        ) {
          s.revokedAt = new Date();
        }
      }
    },

    setStaffActiveState: async (staffId, isActive) => {
      const found = staffRows.find((s) => s.id === staffId);
      if (!found) return null;
      found.isActive = isActive;
      found.deactivatedAt = isActive ? null : nowIso();
      found.updatedAt = nowIso();
      if (!isActive) {
        await repos.revokeAllStaffSessions(staffId);
      }
      return toPublicStaff(found);
    },

    updateStaffPassword: async (staffId, passwordHash, mustChangePassword = false) => {
      const found = staffRows.find((s) => s.id === staffId);
      if (found) {
        found.passwordHash = passwordHash;
        found.hasPassword = true;
        found.mustChangePassword = mustChangePassword;
        found.updatedAt = nowIso();
      }
    },

    storePasswordResetToken: async (params) => {
      for (const t of resetTokens) {
        if (t.staffUserId === params.staffUserId && !t.usedAt) {
          t.usedAt = new Date();
        }
      }
      const token: StoredResetToken = {
        id: nextResetId++,
        staffUserId: params.staffUserId,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
        usedAt: null,
      };
      resetTokens.push(token);
      return { expiresAt: token.expiresAt.toISOString() };
    },

    consumePasswordResetToken: async (tokenHash, newPasswordHash) => {
      const now = Date.now();
      const token = resetTokens.find(
        (t) => t.tokenHash === tokenHash && !t.usedAt && t.expiresAt.getTime() > now
      );
      if (!token) return null;
      const staff = staffRows.find((s) => s.id === token.staffUserId && s.isActive);
      if (!staff) return null;
      token.usedAt = new Date();
      staff.passwordHash = newPasswordHash;
      staff.hasPassword = true;
      staff.mustChangePassword = false;
      await repos.revokeAllStaffSessions(staff.id);
      return toPublicStaff(staff);
    },

    recordActivityLog: async (params) => {
      logs.unshift({
        id: nextLogId++,
        shopId: params.shopId ?? null,
        actorStaffId: params.actorStaffId ?? null,
        actorEmail: params.actorEmail ?? '',
        actorRole: params.actorRole ?? '',
        action: params.action,
        targetType: params.targetType ?? '',
        targetId: params.targetId ?? '',
        metadata: params.metadata ?? null,
        ipAddress: params.ipAddress ?? '',
        createdAt: nowIso(),
      });
    },

    listActivityLogs: async (options) => {
      const filtered = options.actorStaffId
        ? logs.filter((l) => l.actorStaffId === options.actorStaffId)
        : logs;
      return filtered.slice(0, options.limit ?? 50);
    },

    updateShopProfile: async (input) => {
      shop = { ...shop, ...input, updatedAt: nowIso() };
      return shop;
    },

    listTerminals: async () => terminalsList,

    findTerminalByCode: async (code) =>
      terminalsList.find((t) => t.code === code.toUpperCase()) ?? null,

    createTerminal: async (input) => {
      if (terminalsList.some((t) => t.code === input.code)) {
        throw new Error('Terminal code already exists.');
      }
      const created: TerminalRecord = {
        id: nextTerminalId++,
        shopId: shop.id,
        code: input.code,
        name: input.name,
        status: 'active',
        barcodeInputMode: input.barcodeInputMode,
        receiptPrinterProfile: input.receiptPrinterProfile,
        cardTerminalMode: 'external_bank_terminal',
        deviceRegistration: {
          assignedPrinterAdapterId: null,
          assignedPrinterName: null,
          printerManufacturer: null,
          printerModel: null,
          scannerManufacturer: null,
          scannerModel: null,
          cashDrawerAdapterId: null,
          cashDrawerEnabled: false,
          cardAdapterId: 'external_bank_terminal',
          cardTerminalManufacturer: null,
          cardTerminalModel: null,
        },
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      terminalsList.push(created);
      return created;
    },

    updateTerminalStatus: async (terminalId, status: TerminalStatus) => {
      const found = terminalsList.find((t) => t.id === terminalId);
      if (!found) return null;
      found.status = status;
      found.updatedAt = nowIso();
      return found;
    },

    updateTerminalDevices: async (terminalId, input) => {
      const found = terminalsList.find((t) => t.id === terminalId);
      if (!found) return null;
      if (input.barcodeInputMode !== undefined) found.barcodeInputMode = input.barcodeInputMode;
      if (input.receiptPrinterProfile !== undefined) {
        found.receiptPrinterProfile = input.receiptPrinterProfile;
      }
      const prev = found.deviceRegistration ?? {
        assignedPrinterAdapterId: null,
        assignedPrinterName: null,
        printerManufacturer: null,
        printerModel: null,
        scannerManufacturer: null,
        scannerModel: null,
        cashDrawerAdapterId: null,
        cashDrawerEnabled: false,
        cardAdapterId: 'external_bank_terminal' as const,
        cardTerminalManufacturer: null,
        cardTerminalModel: null,
      };
      found.deviceRegistration = {
        assignedPrinterAdapterId:
          input.assignedPrinterAdapterId !== undefined
            ? input.assignedPrinterAdapterId
            : prev.assignedPrinterAdapterId,
        assignedPrinterName:
          input.assignedPrinterName !== undefined
            ? input.assignedPrinterName
            : prev.assignedPrinterName,
        printerManufacturer:
          input.printerManufacturer !== undefined
            ? input.printerManufacturer
            : prev.printerManufacturer,
        printerModel:
          input.printerModel !== undefined ? input.printerModel : prev.printerModel,
        scannerManufacturer:
          input.scannerManufacturer !== undefined
            ? input.scannerManufacturer
            : prev.scannerManufacturer,
        scannerModel:
          input.scannerModel !== undefined ? input.scannerModel : prev.scannerModel,
        cashDrawerAdapterId:
          input.cashDrawerAdapterId !== undefined
            ? input.cashDrawerAdapterId
            : prev.cashDrawerAdapterId,
        cashDrawerEnabled:
          input.cashDrawerEnabled !== undefined
            ? input.cashDrawerEnabled
            : prev.cashDrawerEnabled,
        cardAdapterId:
          input.cardAdapterId !== undefined ? input.cardAdapterId : prev.cardAdapterId,
        cardTerminalManufacturer:
          input.cardTerminalManufacturer !== undefined
            ? input.cardTerminalManufacturer
            : prev.cardTerminalManufacturer,
        cardTerminalModel:
          input.cardTerminalModel !== undefined
            ? input.cardTerminalModel
            : prev.cardTerminalModel,
      };
      found.updatedAt = nowIso();
      return found;
    },

    listStaff: async () => staffRows.map(toPublicStaff),

    updateStaffRole: async (staffId, role) => {
      const found = staffRows.find((s) => s.id === staffId);
      if (!found) return null;
      found.role = role;
      found.updatedAt = nowIso();
      return toPublicStaff(found);
    },

    // Categories
    listCategories: async () => [...categoriesList],

    createCategory: async (input) => {
      const slug = slugify(input.name);
      if (categoriesList.some((c) => c.slug === slug)) {
        throw new DomainConflictError(
          'A category with this name already exists.',
          'CATEGORY_CONFLICT',
          409
        );
      }
      const created: CategoryRecord = {
        id: nextCategoryId++,
        shopId: shop.id,
        parentId: input.parentId ?? null,
        name: input.name.trim(),
        slug,
        description: input.description?.trim() ?? '',
        isActive: input.isActive ?? true,
        taxTreatment: 'unclassified',
        vatRateBps: null,
        recargoRateBps: null,
        taxEffectiveFrom: null,
        taxEffectiveTo: null,
        taxVerificationStatus: 'unverified',
        taxUpdatedAt: null,
        taxUpdatedByStaffId: null,
        taxUpdatedByEmail: '',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      categoriesList.push(created);
      return created;
    },

    updateCategory: async (categoryId, input) => {
      const found = categoriesList.find((c) => c.id === categoryId);
      if (!found) return null;
      const slug = slugify(input.name);
      if (categoriesList.some((c) => c.id !== categoryId && c.slug === slug)) {
        throw new DomainConflictError(
          'A category with this name already exists.',
          'CATEGORY_CONFLICT',
          409
        );
      }
      found.name = input.name.trim();
      found.slug = slug;
      found.parentId = input.parentId ?? null;
      found.description = input.description?.trim() ?? '';
      found.isActive = input.isActive ?? true;
      found.updatedAt = nowIso();
      return { ...found };
    },

    deleteCategory: async (categoryId) => {
      const idx = categoriesList.findIndex((c) => c.id === categoryId);
      if (idx === -1) return false;
      categoriesList.splice(idx, 1);
      return true;
    },

    // Suppliers
    listSuppliers: async () => [...suppliersList],

    createSupplier: async (input) => {
      const code = input.code.trim().toUpperCase();
      if (suppliersList.some((s) => s.code === code)) {
        throw new DomainConflictError(
          'A supplier with this code already exists.',
          'SUPPLIER_CODE_CONFLICT',
          409
        );
      }
      const created: SupplierRecord = {
        id: nextSupplierId++,
        shopId: shop.id,
        code,
        name: input.name.trim(),
        contactName: input.contactName?.trim() ?? '',
        email: input.email?.trim() ?? '',
        phone: input.phone?.trim() ?? '',
        city: input.city?.trim() ?? '',
        notes: input.notes?.trim() ?? '',
        leadTimeDays: input.leadTimeDays ?? 3,
        isActive: input.isActive ?? true,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      suppliersList.push(created);
      return created;
    },

    updateSupplier: async (supplierId, input) => {
      const found = suppliersList.find((s) => s.id === supplierId);
      if (!found) return null;
      const code = input.code.trim().toUpperCase();
      if (suppliersList.some((s) => s.id !== supplierId && s.code === code)) {
        throw new DomainConflictError(
          'A supplier with this code already exists.',
          'SUPPLIER_CODE_CONFLICT',
          409
        );
      }
      found.code = code;
      found.name = input.name.trim();
      found.contactName = input.contactName?.trim() ?? '';
      found.email = input.email?.trim() ?? '';
      found.phone = input.phone?.trim() ?? '';
      found.city = input.city?.trim() ?? '';
      found.notes = input.notes?.trim() ?? '';
      found.leadTimeDays = input.leadTimeDays ?? 3;
      found.isActive = input.isActive ?? true;
      found.updatedAt = nowIso();
      return { ...found };
    },

    deleteSupplier: async (supplierId) => {
      const idx = suppliersList.findIndex((s) => s.id === supplierId);
      if (idx === -1) return false;
      suppliersList.splice(idx, 1);
      return true;
    },

    // Products
    listProducts: async () => [...productsList],

    listProductsPaginated: async (options = {}) => {
      const page = Math.max(1, options.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
      const q = (options.search ?? '').trim().toLowerCase();
      const filtered = productsList.filter((p) => {
        if (options.status === 'active' && !p.isActive) return false;
        if (options.status === 'inactive' && p.isActive) return false;
        if (options.category && p.category.toLowerCase() !== options.category.toLowerCase()) {
          return false;
        }
        if (
          options.subcategory &&
          (p.subcategory ?? '').toLowerCase() !== options.subcategory.toLowerCase()
        ) {
          return false;
        }
        if (options.supplierId && p.supplierId !== options.supplierId) return false;
        if (options.stockFilter === 'out' && p.stockQuantity !== 0) return false;
        if (
          options.stockFilter === 'low' &&
          !(p.stockQuantity > 0 && p.stockQuantity <= p.lowStockThreshold)
        ) {
          return false;
        }
        if (options.stockFilter === 'damaged' && (p.damagedQuantity ?? 0) <= 0) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode ?? '').toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          (p.subcategory ?? '').toLowerCase().includes(q)
        );
      });
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return { items, total, page, pageSize, totalPages };
    },

    createProduct: async (input) => repos.createProductWithDetails(input),

    createProductWithDetails: async (input, actor) => {
      const normSku = input.sku.trim().toUpperCase();
      const normBarcode = input.barcode ? input.barcode.trim().toUpperCase() : null;
      assertUniqueSkuAndBarcode(normSku, normBarcode);

      const seenVarSkus = new Set<string>([normSku]);
      const seenVarBarcodes = new Set<string>(normBarcode ? [normBarcode] : []);
      const variations: ProductVariationRecord[] = [];

      const id = nextProductId++;
      for (const v of input.variations ?? []) {
        const vSku = v.sku.trim().toUpperCase();
        const vBarcode = v.barcode ? v.barcode.trim().toUpperCase() : null;
        if (
          seenVarSkus.has(vSku) ||
          productsList.some((p) => (p.variations ?? []).some((ev) => ev.sku === vSku))
        ) {
          throw new DomainConflictError(
            `Variation SKU "${vSku}" is already in use.`,
            'SKU_CONFLICT',
            409
          );
        }
        seenVarSkus.add(vSku);
        if (vBarcode) {
          if (
            seenVarBarcodes.has(vBarcode) ||
            productsList.some(
              (p) =>
                p.barcode === vBarcode ||
                (p.variations ?? []).some((ev) => ev.barcode === vBarcode)
            )
          ) {
            throw new DomainConflictError(
              `Variation barcode "${vBarcode}" is already in use.`,
              'BARCODE_CONFLICT',
              409
            );
          }
          seenVarBarcodes.add(vBarcode);
        }
        variations.push({
          id: nextVariationId++,
          shopId: shop.id,
          productId: id,
          name: v.name.trim(),
          sku: vSku,
          barcode: vBarcode,
          attributes: v.attributes ?? {},
          purchasePriceCents: v.purchasePriceCents,
          sellingPriceCents: v.sellingPriceCents,
          stockQuantity: v.stockQuantity,
          lowStockThreshold: v.lowStockThreshold,
          isActive: v.isActive,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        });
      }

      const supplierMatch = input.supplierId
        ? suppliersList.find((s) => s.id === input.supplierId)
        : null;

      const created: ProductRecord = {
        id,
        stableUid: crypto.randomUUID(),
        shopId: shop.id,
        sku: normSku,
        barcode: normBarcode,
        name: input.name.trim(),
        description: input.description?.trim() ?? '',
        category: input.category.trim(),
        categoryId: input.categoryId ?? null,
        subcategory: input.subcategory?.trim() ?? '',
        subcategoryId: input.subcategoryId ?? null,
        supplierId: input.supplierId ?? null,
        supplierName: supplierMatch?.name ?? input.supplierName?.trim() ?? '',
        purchasePriceCents: input.purchasePriceCents ?? 0,
        unitPriceCents: input.unitPriceCents,
        unitOfMeasure: input.unitOfMeasure ?? 'unit',
        imageUrl: input.imageUrl ?? null,
        stockQuantity: input.stockQuantity,
        damagedQuantity: 0,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        version: 1,
        taxProfileRef: null,
        lastCountedAt: null,
        variations,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      productsList.unshift(created);

      if (created.stockQuantity > 0) {
        movementsList.unshift({
          id: nextMovementId++,
          shopId: shop.id,
          productId: created.id,
          productSku: created.sku,
          productName: created.name,
          variationId: null,
          movementType: 'initial',
          quantityDelta: created.stockQuantity,
          quantityBefore: 0,
          quantityAfter: created.stockQuantity,
          unitCostCentsSnapshot: created.purchasePriceCents ?? 0,
          reason: 'Initial catalog stock',
          reference: '',
          actorStaffId: actor?.staffId ?? null,
          actorEmail: actor?.email ?? '',
          createdAt: nowIso(),
        });
      }

      return { ...created };
    },

    updateProduct: async (id, input) => repos.updateProductWithDetails(id, input),

    updateProductWithDetails: async (id, input, actor) => {
      return withProductLock(id, async () => {
        const found = productsList.find((p) => p.id === id);
        if (!found) return null;
        const normSku = input.sku.trim().toUpperCase();
        const normBarcode = input.barcode ? input.barcode.trim().toUpperCase() : null;
        assertUniqueSkuAndBarcode(normSku, normBarcode, id);

        const prevQty = found.stockQuantity;
        found.sku = normSku;
        found.barcode = normBarcode;
        found.name = input.name.trim();
        found.description = input.description?.trim() ?? found.description;
        found.category = input.category.trim();
        found.categoryId = input.categoryId ?? null;
        found.subcategory = input.subcategory?.trim() ?? '';
        found.subcategoryId = input.subcategoryId ?? null;
        found.supplierId = input.supplierId ?? null;
        found.supplierName = input.supplierName?.trim() ?? found.supplierName;
        found.purchasePriceCents = input.purchasePriceCents ?? found.purchasePriceCents;
        found.unitPriceCents = input.unitPriceCents;
        found.unitOfMeasure = input.unitOfMeasure ?? found.unitOfMeasure;
        found.imageUrl = input.imageUrl ?? null;
        found.stockQuantity = input.stockQuantity;
        found.lowStockThreshold = input.lowStockThreshold;
        found.isActive = input.isActive;
        found.updatedAt = nowIso();

        if (input.variations !== undefined) {
          found.variations = input.variations.map((v) => ({
            id: v.id ?? nextVariationId++,
            shopId: shop.id,
            productId: id,
            name: v.name.trim(),
            sku: v.sku.trim().toUpperCase(),
            barcode: v.barcode ? v.barcode.trim().toUpperCase() : null,
            attributes: v.attributes ?? {},
            purchasePriceCents: v.purchasePriceCents,
            sellingPriceCents: v.sellingPriceCents,
            stockQuantity: v.stockQuantity,
            lowStockThreshold: v.lowStockThreshold,
            isActive: v.isActive,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          }));
        }

        if (prevQty !== found.stockQuantity) {
          movementsList.unshift({
            id: nextMovementId++,
            shopId: shop.id,
            productId: found.id,
            productSku: found.sku,
            productName: found.name,
            variationId: null,
            movementType: 'adjustment',
            quantityDelta: found.stockQuantity - prevQty,
            quantityBefore: prevQty,
            quantityAfter: found.stockQuantity,
            unitCostCentsSnapshot: found.purchasePriceCents ?? 0,
            reason: 'Direct product catalog update',
            reference: '',
            actorStaffId: actor?.staffId ?? null,
            actorEmail: actor?.email ?? '',
            createdAt: nowIso(),
          });
        }

        found.version = (found.version ?? 1) + 1;
        return { ...found };
      });
    },

    deleteProduct: async (id) => {
      const idx = productsList.findIndex((p) => p.id === id);
      if (idx === -1) return false;
      productsList.splice(idx, 1);
      return true;
    },

    importProductsBatch: async (rows, updateExistingBySku, actor): Promise<CsvImportResult> => {
      let importedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const errors: CsvImportResult['errors'] = [];

      for (const row of rows) {
        const existing = productsList.find((p) => p.sku === row.sku);
        try {
          if (existing) {
            if (!updateExistingBySku) {
              skippedCount += 1;
              errors.push({
                rowNumber: row.rowNumber,
                sku: row.sku,
                message: `SKU "${row.sku}" already exists in catalog.`,
              });
              continue;
            }
            await repos.updateProductWithDetails(
              existing.id,
              {
                sku: row.sku,
                barcode: row.barcode,
                name: row.name,
                description: row.description,
                category: row.category,
                subcategory: row.subcategory,
                supplierName: row.supplierName,
                unitOfMeasure: row.unitOfMeasure,
                purchasePriceCents: row.purchasePriceCents,
                unitPriceCents: row.unitPriceCents,
                stockQuantity: row.stockQuantity,
                lowStockThreshold: row.lowStockThreshold,
                isActive: row.isActive,
              },
              actor
            );
            updatedCount += 1;
          } else {
            await repos.createProductWithDetails(
              {
                sku: row.sku,
                barcode: row.barcode,
                name: row.name,
                description: row.description,
                category: row.category,
                subcategory: row.subcategory,
                supplierName: row.supplierName,
                unitOfMeasure: row.unitOfMeasure,
                purchasePriceCents: row.purchasePriceCents,
                unitPriceCents: row.unitPriceCents,
                stockQuantity: row.stockQuantity,
                lowStockThreshold: row.lowStockThreshold,
                isActive: row.isActive,
              },
              actor
            );
            importedCount += 1;
          }
        } catch (err) {
          skippedCount += 1;
          errors.push({
            rowNumber: row.rowNumber,
            sku: row.sku,
            message: err instanceof Error ? err.message : 'Unable to import row.',
          });
        }
      }

      return { importedCount, updatedCount, skippedCount, errors };
    },

    // Atomic Stock Movements
    recordStockMovement: async (input, actor) => {
      return withProductLock(input.productId, async () => {
        // Simulate async DB I/O inside the lock so concurrent Promise.all tests verify locking
        await new Promise((resolve) => setTimeout(resolve, 2));

        const found = productsList.find((p) => p.id === input.productId);
        if (!found) {
          throw new DomainConflictError('Product not found.', 'PRODUCT_NOT_FOUND', 404);
        }

        const before = found.stockQuantity;
        let after = before;
        let delta = 0;

        if (input.movementType === 'addition') {
          const qty = input.quantity ?? 0;
          if (qty <= 0) {
            throw new DomainConflictError('Addition quantity must be positive.', 'INVALID_QUANTITY', 400);
          }
          delta = qty;
          after = before + qty;
        } else if (input.movementType === 'reduction') {
          const qty = input.quantity ?? 0;
          if (qty <= 0) {
            throw new DomainConflictError('Reduction quantity must be positive.', 'INVALID_QUANTITY', 400);
          }
          if (before - qty < 0) {
            throw new DomainConflictError(
              `Insufficient stock (${before} available, requested reduction ${qty}).`,
              'INSUFFICIENT_STOCK',
              409
            );
          }
          delta = -qty;
          after = before - qty;
        } else if (input.movementType === 'damage') {
          const qty = input.quantity ?? 0;
          if (qty <= 0) {
            throw new DomainConflictError('Damaged quantity must be positive.', 'INVALID_QUANTITY', 400);
          }
          if (before - qty < 0) {
            throw new DomainConflictError(
              `Cannot mark ${qty} units damaged when only ${before} are in stock.`,
              'INSUFFICIENT_STOCK',
              409
            );
          }
          delta = -qty;
          after = before - qty;
          found.damagedQuantity = (found.damagedQuantity ?? 0) + qty;
        } else if (input.movementType === 'adjustment') {
          if (input.targetQuantity === undefined || input.targetQuantity < 0) {
            throw new DomainConflictError(
              'Target quantity must be zero or positive.',
              'INVALID_QUANTITY',
              400
            );
          }
          after = input.targetQuantity;
          delta = after - before;
        }

        found.stockQuantity = after;
        found.updatedAt = nowIso();

        const movement: StockMovementRecord = {
          id: nextMovementId++,
          shopId: shop.id,
          productId: found.id,
          productSku: found.sku,
          productName: found.name,
          variationId: input.variationId ?? null,
          movementType: input.movementType,
          quantityDelta: delta,
          quantityBefore: before,
          quantityAfter: after,
          unitCostCentsSnapshot: found.purchasePriceCents ?? 0,
          reason: input.reason.trim(),
          reference: input.reference?.trim() ?? '',
          actorStaffId: actor.staffId,
          actorEmail: actor.email,
          createdAt: nowIso(),
        };
        movementsList.unshift(movement);

        return { product: { ...found }, movement };
      });
    },

    listStockMovements: async (options = {}) => {
      const page = Math.max(1, options.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
      const filtered = movementsList.filter((m) => {
        if (options.productId && m.productId !== options.productId) return false;
        if (options.movementType && m.movementType !== options.movementType) return false;
        return true;
      });
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const items = filtered.slice((page - 1) * pageSize, page * pageSize);
      return { items, total, page, pageSize, totalPages };
    },

    submitStockCount: async (input, actor) => {
      const referenceCode = `CNT-${Date.now()}`;
      const countItems: StockCountRecord['items'] = [];
      let totalVariance = 0;

      for (const item of input.items) {
        await withProductLock(item.productId, async () => {
          const found = productsList.find((p) => p.id === item.productId);
          if (!found) {
            throw new DomainConflictError(
              `Product #${item.productId} not found.`,
              'PRODUCT_NOT_FOUND',
              404
            );
          }
          const expected = found.stockQuantity;
          const variance = item.countedQuantity - expected;
          totalVariance += variance;

          found.stockQuantity = item.countedQuantity;
          found.lastCountedAt = nowIso();
          found.updatedAt = nowIso();

          countItems.push({
            id: nextCountItemId++,
            productId: found.id,
            productSku: found.sku,
            productName: found.name,
            expectedQuantity: expected,
            countedQuantity: item.countedQuantity,
            varianceQuantity: variance,
            notes: item.notes?.trim() ?? '',
          });

          if (variance !== 0) {
            movementsList.unshift({
              id: nextMovementId++,
              shopId: shop.id,
              productId: found.id,
              productSku: found.sku,
              productName: found.name,
              variationId: null,
              movementType: 'stock_count',
              quantityDelta: variance,
              quantityBefore: expected,
              quantityAfter: item.countedQuantity,
              unitCostCentsSnapshot: found.purchasePriceCents ?? 0,
              reason: item.notes?.trim() || input.notes?.trim() || 'Physical stock count reconciliation',
              reference: referenceCode,
              actorStaffId: actor.staffId,
              actorEmail: actor.email,
              createdAt: nowIso(),
            });
          }
        });
      }

      const record: StockCountRecord = {
        id: nextCountId++,
        shopId: shop.id,
        referenceCode,
        status: 'completed',
        notes: input.notes?.trim() ?? '',
        actorStaffId: actor.staffId,
        actorEmail: actor.email,
        totalItemsCounted: countItems.length,
        totalVarianceUnits: totalVariance,
        countedAt: nowIso(),
        items: countItems,
      };
      stockCountsList.unshift(record);
      return record;
    },

    listStockCounts: async (limit = 20) => stockCountsList.slice(0, limit),

    getStockValuation: async (): Promise<StockValuationSummary> => {
      let totalUnitsOnHand = 0;
      let totalDamagedUnits = 0;
      let lowStockCount = 0;
      let outOfStockCount = 0;
      let costValuationCents = 0;
      let retailValuationCents = 0;

      for (const p of productsList) {
        totalUnitsOnHand += p.stockQuantity;
        totalDamagedUnits += p.damagedQuantity ?? 0;
        if (p.stockQuantity === 0) outOfStockCount += 1;
        else if (p.stockQuantity <= p.lowStockThreshold) lowStockCount += 1;
        costValuationCents += p.stockQuantity * (p.purchasePriceCents ?? 0);
        retailValuationCents += p.stockQuantity * p.unitPriceCents;
      }

      return {
        totalSkus: productsList.length,
        activeSkus: productsList.filter((p) => p.isActive).length,
        totalUnitsOnHand,
        totalDamagedUnits,
        lowStockCount,
        outOfStockCount,
        totalCostValuationCents: costValuationCents,
        totalRetailValuationCents: retailValuationCents,
        potentialGrossMarginCents: retailValuationCents - costValuationCents,
      };
    },

    getDashboardSummary: async (): Promise<DashboardSummary> => {
      return repos.getEnrichedDashboardSummary();
    },

    // Checkout & Sales Engine
    createOrGetSaleDraft: async (input, actor) => {
      const existing = salesList.find((s) => s.clientSaleUuid === input.clientSaleUuid);
      if (existing) {
        return { sale: cloneSale(existing), idempotentReplay: true };
      }

      const terminal = input.terminalId
        ? terminalsList.find((t) => t.id === input.terminalId && t.status === 'active')
        : actor.terminalId
          ? terminalsList.find((t) => t.id === actor.terminalId && t.status === 'active')
          : terminalsList.find((t) => t.status === 'active');

      if (!terminal) {
        throw new DomainConflictError(
          'Selected checkout terminal is unavailable or inactive.',
          'INVALID_TERMINAL',
          400
        );
      }

      const resolvedLines = input.items.map((line) => {
        const product = productsList.find((p) => p.id === line.productId);
        if (!product) {
          throw new DomainConflictError(
            `Product #${line.productId} does not exist.`,
            'PRODUCT_NOT_FOUND',
            404
          );
        }
        if (!product.isActive) {
          throw new DomainConflictError(
            `Product "${product.name}" is inactive and cannot be sold.`,
            'PRODUCT_INACTIVE',
            400
          );
        }
        const variation = line.variationId
          ? (product.variations ?? []).find((v) => v.id === line.variationId && v.isActive) ?? null
          : null;
        if (line.variationId && !variation) {
          throw new DomainConflictError(
            `Variation #${line.variationId} is invalid or inactive.`,
            'INVALID_VARIATION',
            400
          );
        }
        const unitPriceCents =
          variation && variation.sellingPriceCents > 0
            ? variation.sellingPriceCents
            : product.unitPriceCents;
        return { product, variation, quantity: line.quantity, unitPriceCents };
      });

      const totals = calculateCartTotals(
        resolvedLines.map((l) => ({ unitPriceCents: l.unitPriceCents, quantity: l.quantity }))
      );

      // Compute Spanish VAT snapshot ONLY when OWNER has explicitly confirmed regime and enabled live checkout tax
      const occurredAtDate = new Date();
      const liveTaxSnapshot = await repos.computeLiveSaleTaxIfActive({
        shopId: shop.id,
        items: resolvedLines.map((line) => ({
          productId: line.product.id,
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
        })),
        asOfIso: occurredAtDate.toISOString(),
      });

      const finalTotalCents = liveTaxSnapshot
        ? liveTaxSnapshot.totalPayableCents
        : totals.totalCents;

      const id = nextSaleId++;
      const now = occurredAtDate.toISOString();
      const year = occurredAtDate.getUTCFullYear();
      const saleNumber = `RF-${year}-${String(id).padStart(6, '0')}`;

      const items: SaleItemRecord[] = resolvedLines.map((line, idx) => ({
        id: nextSaleItemId++,
        saleId: id,
        productId: line.product.id,
        productStableUidSnapshot: line.product.stableUid ?? null,
        productNameSnapshot: line.product.name,
        skuSnapshot: line.variation ? line.variation.sku : line.product.sku,
        barcodeSnapshot: line.variation
          ? line.variation.barcode ?? line.product.barcode
          : line.product.barcode,
        unitOfMeasureSnapshot: line.product.unitOfMeasure ?? 'unit',
        variationId: line.variation?.id ?? null,
        variationNameSnapshot: line.variation?.name ?? '',
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        lineTotalCents: liveTaxSnapshot
          ? liveTaxSnapshot.lines[idx].totalLineCents
          : totals.lines[idx].lineTotalCents,
        taxAllocationSnapshot: liveTaxSnapshot
          ? (liveTaxSnapshot.lines[idx] as unknown as Record<string, unknown>)
          : null,
      }));

      const sale: SaleRecord = {
        id,
        shopId: shop.id,
        saleNumber,
        clientSaleUuid: input.clientSaleUuid,
        terminalId: terminal.id,
        terminalCodeSnapshot: terminal.code,
        staffUserId: actor.staffId,
        cashierNameSnapshot: actor.displayName,
        status: 'open',
        currencyCode: 'EUR',
        subtotalCents: totals.subtotalCents,
        totalCents: finalTotalCents,
        paidCents: 0,
        remainingDueCents: finalTotalCents,
        paymentMethod: 'cash',
        cashTenderedCents: null,
        changeDueCents: null,
        externalCardReference: null,
        cancellationReason: '',
        financialBreakdownSnapshot: liveTaxSnapshot
          ? (liveTaxSnapshot as unknown as Record<string, unknown>)
          : null,
        fiscalMetadata: null,
        occurredAt: now,
        completedAt: null,
        cancelledAt: null,
        syncedAt: now,
        items,
        payments: [],
      };
      salesList.unshift(sale);
      return { sale: cloneSale(sale), idempotentReplay: false };
    },

    recordSalePayment: async (saleId, input, _actor, adapterRegistry) => {
      return withSaleLock(saleId, async () => {
        const sale = salesList.find((s) => s.id === saleId);
        if (!sale) {
          throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
        }

        const duplicate = sale.payments.find((p) => p.idempotencyKey === input.idempotencyKey);
        if (duplicate) {
          return { sale: cloneSale(sale), payment: { ...duplicate }, idempotentReplay: true };
        }

        if (sale.status === 'completed') {
          throw new DomainConflictError(
            'Cannot add payments to a completed sale.',
            'SALE_ALREADY_COMPLETED',
            409
          );
        }
        if (sale.status === 'cancelled') {
          throw new DomainConflictError(
            'Cannot add payments to a cancelled sale.',
            'SALE_CANCELLED',
            409
          );
        }

        const currentSettlement = calculatePaymentSettlement(sale.totalCents, sale.payments);
        if (currentSettlement.hasUncertainPayment) {
          throw new DomainConflictError(
            'An uncertain card payment exists on this sale. Check terminal status or reconcile it before initiating another payment.',
            'PAYMENT_STATUS_UNCERTAIN',
            409
          );
        }
        if (input.method === 'card' && currentSettlement.hasPendingPayment) {
          throw new DomainConflictError(
            'A card payment is already pending on this sale.',
            'PAYMENT_PENDING',
            409
          );
        }
        if (currentSettlement.remainingDueCents <= 0) {
          throw new DomainConflictError(
            'Sale total is already covered by approved payments.',
            'SALE_ALREADY_PAID',
            409
          );
        }
        if (input.amountCents > currentSettlement.remainingDueCents) {
          throw new DomainConflictError(
            'Payment amount exceeds the remaining balance due.',
            input.method === 'card' ? 'CARD_EXCEEDS_DUE' : 'PAYMENT_EXCEEDS_DUE',
            400
          );
        }

        const now = nowIso();
        let payment: SalePaymentRecord;

        if (input.method === 'cash') {
          const tendered = input.tenderedCents ?? input.amountCents;
          if (tendered < input.amountCents) {
            throw new DomainConflictError(
              'Cash tendered must be at least the cash amount being paid.',
              'INSUFFICIENT_CASH_TENDERED',
              400
            );
          }
          payment = {
            id: nextSalePaymentId++,
            shopId: shop.id,
            saleId: sale.id,
            idempotencyKey: input.idempotencyKey,
            method: 'cash',
            adapterId: 'cash_drawer',
            status: 'approved',
            amountCents: input.amountCents,
            tenderedCents: tendered,
            changeDueCents: tendered - input.amountCents,
            providerReference: input.providerReference?.trim() || 'CASH',
            failureReason: '',
            isSimulated: false,
            createdAt: now,
            updatedAt: now,
          };
        } else {
          const adapter = adapterRegistry.getCardAdapter(
            input.adapterId ?? 'external_bank_terminal'
          );

          // Persist durable pending intent BEFORE contacting external card provider
          payment = {
            id: nextSalePaymentId++,
            shopId: shop.id,
            saleId: sale.id,
            idempotencyKey: input.idempotencyKey,
            method: 'card',
            adapterId: adapter.adapterId,
            status: 'pending',
            amountCents: input.amountCents,
            tenderedCents: null,
            changeDueCents: null,
            providerReference: input.providerReference?.trim() || '',
            failureReason: '',
            isSimulated: adapter.isSimulated,
            createdAt: now,
            updatedAt: now,
          };
          sale.payments.push(payment);
          sale.status = 'pending_payment';

          try {
            const result = await adapter.initiatePayment({
              idempotencyKey: input.idempotencyKey,
              saleNumber: sale.saleNumber,
              amountCents: input.amountCents,
              currencyCode: 'EUR',
              terminalCode: sale.terminalCodeSnapshot,
              providerReference: input.providerReference,
              simulatedOutcome: input.simulatedOutcome,
            });
            payment.adapterId = result.adapterId;
            payment.status = result.status;
            payment.providerReference = result.providerReference;
            payment.failureReason = result.failureReason;
            payment.isSimulated = result.isSimulated;
            payment.updatedAt = nowIso();
          } catch (error) {
            // Preserve intent as uncertain 'unknown' on unexpected transport failure (never delete)
            payment.status = 'unknown';
            payment.failureReason =
              error instanceof Error
                ? `Payment terminal communication interrupted: ${error.message}. Verify terminal status before retrying.`
                : 'Payment terminal communication interrupted. Verify terminal status before retrying.';
            payment.updatedAt = nowIso();
          }
        }

        if (input.method === 'cash') {
          sale.payments.push(payment);
        }
        const nextSettlement = calculatePaymentSettlement(sale.totalCents, sale.payments);
        sale.paidCents = nextSettlement.approvedTotalCents;
        sale.remainingDueCents = nextSettlement.remainingDueCents;
        sale.paymentMethod = deriveSalePaymentMethod(sale.payments);
        sale.cashTenderedCents =
          nextSettlement.cashTenderedTotalCents > 0 ? nextSettlement.cashTenderedTotalCents : null;
        sale.changeDueCents =
          nextSettlement.cashTenderedTotalCents > 0 ? nextSettlement.cashChangeDueCents : null;
        const cardRefs = sale.payments.filter(
          (p) => p.method === 'card' && p.providerReference.trim().length > 0
        );
        sale.externalCardReference = cardRefs.length > 0 ? cardRefs[cardRefs.length - 1].providerReference : '';
        sale.status = deriveDraftStatus(sale.totalCents, sale.payments);

        return { sale: cloneSale(sale), payment: { ...payment }, idempotentReplay: false };
      });
    },

    reconcileSalePayment: async (saleId, paymentId, input, _actor, adapterRegistry) => {
      return withSaleLock(saleId, async () => {
        const sale = salesList.find((s) => s.id === saleId);
        if (!sale) {
          throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
        }
        if (sale.status === 'completed' || sale.status === 'cancelled') {
          throw new DomainConflictError(
            'Cannot reconcile payments on a finalized sale.',
            'SALE_FINALIZED',
            409
          );
        }
        const payment = sale.payments.find((p) => p.id === paymentId);
        if (!payment) {
          throw new DomainConflictError('Payment attempt not found.', 'PAYMENT_NOT_FOUND', 404);
        }
        if (payment.status !== 'pending' && payment.status !== 'unknown') {
          return { sale: cloneSale(sale), payment: { ...payment }, unchanged: true };
        }

        let nextStatus: PaymentAttemptStatus = payment.status;
        if (input.action === 'query_status') {
          if (payment.adapterId !== 'cash_drawer') {
            const adapter = adapterRegistry.getCardAdapter(payment.adapterId);
            const res = await adapter.queryPaymentStatus({
              idempotencyKey: payment.idempotencyKey,
              providerReference: payment.providerReference,
              simulatedResolvedStatus: input.simulatedResolvedStatus,
            });
            nextStatus = res.status;
            payment.providerReference = res.providerReference || payment.providerReference;
            payment.failureReason = res.failureReason;
          }
        } else if (input.action === 'confirm_approved') {
          nextStatus = 'approved';
          payment.failureReason = '';
          if (input.providerReference) payment.providerReference = input.providerReference;
        } else if (input.action === 'confirm_declined') {
          nextStatus = 'declined';
          payment.failureReason = input.failureReason || 'Declined at card terminal.';
        } else if (input.action === 'confirm_cancelled') {
          if (payment.adapterId !== 'cash_drawer') {
            const adapter = adapterRegistry.getCardAdapter(payment.adapterId);
            await adapter.cancelPendingPayment({
              idempotencyKey: payment.idempotencyKey,
              providerReference: payment.providerReference,
            });
          }
          nextStatus = 'cancelled';
          payment.failureReason = input.failureReason || 'Cancelled before confirmation.';
        }

        payment.status = nextStatus;
        payment.updatedAt = nowIso();

        const nextSettlement = calculatePaymentSettlement(sale.totalCents, sale.payments);
        sale.paidCents = nextSettlement.approvedTotalCents;
        sale.remainingDueCents = nextSettlement.remainingDueCents;
        sale.paymentMethod = deriveSalePaymentMethod(sale.payments);
        sale.status = deriveDraftStatus(sale.totalCents, sale.payments);
        const cardRefs = sale.payments.filter(
          (p) => p.method === 'card' && p.providerReference.trim().length > 0
        );
        sale.externalCardReference =
          cardRefs.length > 0 ? cardRefs[cardRefs.length - 1].providerReference : '';

        return { sale: cloneSale(sale), payment: { ...payment }, unchanged: false };
      });
    },

    confirmSale: async (saleId, actor) => {
      return withSaleLock(saleId, async () => {
        const sale = salesList.find((s) => s.id === saleId);
        if (!sale) {
          throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
        }
        if (sale.status === 'completed') {
          return { sale: cloneSale(sale), idempotentReplay: true };
        }
        if (sale.status === 'cancelled') {
          throw new DomainConflictError('Cannot confirm a cancelled sale.', 'SALE_CANCELLED', 409);
        }

        const settlement = calculatePaymentSettlement(sale.totalCents, sale.payments);
        if (settlement.hasUncertainPayment) {
          throw new DomainConflictError(
            'Cannot complete sale while a card payment status is uncertain.',
            'PAYMENT_STATUS_UNCERTAIN',
            409
          );
        }
        if (settlement.hasPendingPayment) {
          throw new DomainConflictError(
            'Cannot complete sale while a card payment is pending.',
            'PAYMENT_PENDING',
            409
          );
        }
        if (!settlement.isFullySettled) {
          throw new DomainConflictError(
            'Approved payments do not cover the total sale amount.',
            'INSUFFICIENT_APPROVED_PAYMENT',
            409
          );
        }

        const qtyByProduct = new Map<number, number>();
        for (const item of sale.items) {
          if (item.productId) {
            qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.quantity);
          }
        }

        const productIds = Array.from(qtyByProduct.keys());
        await withProductLocks(productIds, async () => {
          // Simulate async DB I/O inside lock to verify concurrent checkout serialization
          await new Promise((resolve) => setTimeout(resolve, 4));

          for (const productId of productIds) {
            const product = productsList.find((p) => p.id === productId);
            const required = qtyByProduct.get(productId) ?? 0;
            if (!product || !product.isActive) {
              throw new DomainConflictError(
                `Product #${productId} is unavailable.`,
                'PRODUCT_INACTIVE',
                409
              );
            }
            if (product.stockQuantity < required) {
              throw new DomainConflictError(
                `Insufficient stock for "${product.name}" (${product.stockQuantity} available, ${required} requested).`,
                'INSUFFICIENT_STOCK',
                409
              );
            }
          }

          const now = nowIso();
          for (const productId of productIds) {
            const product = productsList.find((p) => p.id === productId)!;
            const required = qtyByProduct.get(productId)!;
            const before = product.stockQuantity;
            product.stockQuantity = before - required;
            product.updatedAt = now;

            movementsList.unshift({
              id: nextMovementId++,
              shopId: shop.id,
              productId: product.id,
              productSku: product.sku,
              productName: product.name,
              variationId: null,
              movementType: 'sale',
              quantityDelta: -required,
              quantityBefore: before,
              quantityAfter: product.stockQuantity,
              unitCostCentsSnapshot: product.purchasePriceCents ?? 0,
              reason: `POS sale ${sale.saleNumber}`,
              reference: sale.saleNumber,
              actorStaffId: actor.staffId,
              actorEmail: actor.email,
              createdAt: now,
            });
          }

          sale.status = 'completed';
          sale.completedAt = now;
          sale.paidCents = settlement.approvedTotalCents;
          sale.remainingDueCents = 0;
          sale.paymentMethod = deriveSalePaymentMethod(sale.payments);
        });

        return { sale: cloneSale(sale), idempotentReplay: false };
      });
    },

    cancelSale: async (saleId, reason, _actor, adapterRegistry) => {
      return withSaleLock(saleId, async () => {
        const sale = salesList.find((s) => s.id === saleId);
        if (!sale) {
          throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
        }
        if (sale.status === 'completed') {
          throw new DomainConflictError(
            'Completed sales cannot be cancelled before completion.',
            'SALE_ALREADY_COMPLETED',
            409
          );
        }
        if (sale.status === 'cancelled') {
          return { sale: cloneSale(sale), idempotentReplay: true };
        }

        const now = nowIso();
        for (const p of sale.payments) {
          if (p.status === 'pending') {
            if (p.adapterId !== 'cash_drawer') {
              try {
                await adapterRegistry.getCardAdapter(p.adapterId).cancelPendingPayment({
                  idempotencyKey: p.idempotencyKey,
                  providerReference: p.providerReference,
                });
              } catch {
                // ignore adapter cancel errors
              }
            }
            p.status = 'cancelled';
            p.failureReason = 'Sale cancelled before completion.';
            p.updatedAt = now;
          }
        }

        sale.status = 'cancelled';
        sale.cancellationReason = reason.trim() || 'Cancelled before completion';
        sale.cancelledAt = now;
        return { sale: cloneSale(sale), idempotentReplay: false };
      });
    },

    getSaleById: async (saleId) => {
      const found = salesList.find((s) => s.id === saleId);
      return found ? cloneSale(found) : null;
    },

    getSaleByNumber: async (saleNumber) => {
      const cleaned = saleNumber.trim();
      if (!cleaned) return null;
      const found = salesList.find((s) => s.saleNumber === cleaned);
      return found ? cloneSale(found) : null;
    },

    listSalesPaginated: async (options = {}) => {
      const page = Math.max(1, options.page ?? 1);
      const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
      const q = (options.search ?? '').trim().toLowerCase();

      const filtered = salesList.filter((s) => {
        if (options.status && options.status !== 'all' && s.status !== options.status) return false;
        if (
          options.paymentMethod &&
          options.paymentMethod !== 'all' &&
          s.paymentMethod !== options.paymentMethod
        ) {
          return false;
        }
        if (options.terminalId && s.terminalId !== options.terminalId) return false;
        if (options.staffUserId && s.staffUserId !== options.staffUserId) return false;
        if (q) {
          const hit =
            s.saleNumber.toLowerCase().includes(q) ||
            s.cashierNameSnapshot.toLowerCase().includes(q) ||
            s.terminalCodeSnapshot.toLowerCase().includes(q) ||
            (s.externalCardReference ?? '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      });

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const items = filtered
        .slice((page - 1) * pageSize, page * pageSize)
        .map(cloneSale);
      return { items, total, page, pageSize, totalPages };
    },

    listSuspendedSales: async () =>
      suspendedList.filter((s) => s.status === 'suspended').map((s) => ({ ...s })),

    createSuspendedSale: async (input, actor) => {
      const terminal = input.terminalId
        ? terminalsList.find((t) => t.id === input.terminalId && t.status === 'active')
        : terminalsList.find((t) => t.status === 'active');
      if (!terminal) {
        throw new DomainConflictError('Invalid terminal.', 'INVALID_TERMINAL', 400);
      }
      const snapshots: SuspendedSaleItemSnapshot[] = input.items.map((line) => {
        const product = productsList.find((p) => p.id === line.productId);
        if (!product) {
          throw new DomainConflictError('Product not found.', 'PRODUCT_NOT_FOUND', 404);
        }
        return {
          productId: product.id,
          variationId: null,
          sku: product.sku,
          barcode: product.barcode,
          name: product.name,
          quantity: line.quantity,
          unitPriceCents: product.unitPriceCents,
        };
      });
      const totals = calculateCartTotals(
        snapshots.map((s) => ({ unitPriceCents: s.unitPriceCents, quantity: s.quantity }))
      );
      const refCode = `HOLD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const now = nowIso();
      const record: SuspendedSaleRecord = {
        id: nextSuspendedId++,
        shopId: shop.id,
        terminalId: terminal.id,
        terminalCodeSnapshot: terminal.code,
        staffUserId: actor.staffId,
        cashierNameSnapshot: actor.displayName,
        referenceCode: refCode,
        label: input.label.trim() || refCode,
        items: snapshots,
        subtotalCents: totals.subtotalCents,
        status: 'suspended',
        createdAt: now,
        updatedAt: now,
      };
      suspendedList.unshift(record);
      return { ...record };
    },

    resumeSuspendedSale: async (id) => {
      const found = suspendedList.find((s) => s.id === id && s.status === 'suspended');
      if (!found) return null;
      found.status = 'resumed';
      found.updatedAt = nowIso();
      return { ...found };
    },

    discardSuspendedSale: async (id) => {
      const found = suspendedList.find((s) => s.id === id && s.status === 'suspended');
      if (!found) return false;
      found.status = 'discarded';
      found.updatedAt = nowIso();
      return true;
    },

    getSyncOperationAck: async (operationId) => {
      const existing = syncOpsLedger.get(operationId.trim());
      return existing ? structuredClone(existing) : null;
    },

    syncOfflineCashSale: async (input, actor) => {
      if (input.paymentMethod !== 'cash') {
        throw new DomainConflictError(
          'Offline card or split-card payments are not supported. Only offline cash transactions can be synchronized.',
          'OFFLINE_CARD_PAYMENT_FORBIDDEN',
          400
        );
      }

      const existingOp = syncOpsLedger.get(input.operationId);
      if (existingOp) {
        return {
          ...structuredClone(existingOp),
          status:
            existingOp.status === 'conflict' || existingOp.status === 'rejected'
              ? existingOp.status
              : 'duplicate',
        };
      }

      const existingSale = salesList.find((s) => s.clientSaleUuid === input.clientSaleUuid);
      if (existingSale) {
        const incomingTotals = calculateCartTotals(
          input.items.map((l) => ({ unitPriceCents: l.unitPriceCents, quantity: l.quantity }))
        );
        const mismatch = existingSale.totalCents !== incomingTotals.totalCents;
        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'cash_sale',
          operation: 'create',
          status: mismatch ? 'conflict' : 'duplicate',
          serverTime: nowIso(),
          resourceId: String(existingSale.id),
          serverReference: existingSale.saleNumber,
          conflictCode: mismatch ? 'COMPLETED_SALE_IMMUTABLE' : null,
          conflictReason: mismatch
            ? `Sale ${existingSale.saleNumber} (${input.clientSaleUuid}) already exists as a completed record with total ${existingSale.totalCents} cents; incoming payload (${incomingTotals.totalCents} cents) was rejected.`
            : null,
          serverSnapshot: {
            saleId: existingSale.id,
            saleNumber: existingSale.saleNumber,
            totalCents: existingSale.totalCents,
            status: existingSale.status,
          },
          sale: { ...cloneSale(existingSale), idempotentReplay: true },
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      }

      const productIds = input.items.map((i) => i.productId);
      return withProductLocks(productIds, async () => {
        const terminal =
          (input.terminalId ? terminalsList.find((t) => t.id === input.terminalId) : undefined) ??
          (input.terminalCode
            ? terminalsList.find((t) => t.code === input.terminalCode)
            : undefined) ??
          terminalsList.find((t) => t.status === 'active');

        if (!terminal) {
          throw new DomainConflictError('No active terminal found.', 'NO_ACTIVE_TERMINAL', 400);
        }

        const qtyByProduct = new Map<number, number>();
        for (const line of input.items) {
          const prod = productsList.find((p) => p.id === line.productId);
          if (!prod) {
            throw new DomainConflictError(
              `Product #${line.productId} no longer exists.`,
              'PRODUCT_NOT_FOUND',
              404
            );
          }
          qtyByProduct.set(line.productId, (qtyByProduct.get(line.productId) ?? 0) + line.quantity);
        }

        const totals = calculateCartTotals(
          input.items.map((l) => ({ unitPriceCents: l.unitPriceCents, quantity: l.quantity }))
        );
        if (input.cashTenderedCents < totals.totalCents) {
          throw new DomainConflictError(
            'Offline cash tendered is less than total sale amount.',
            'INSUFFICIENT_CASH_TENDERED',
            400
          );
        }
        const changeDueCents = input.cashTenderedCents - totals.totalCents;
        const warnings: string[] = [];

        for (const line of input.items) {
          const prod = productsList.find((p) => p.id === line.productId)!;
          if (prod.unitPriceCents !== line.unitPriceCents) {
            warnings.push(
              `PRICE_DRIFT: "${prod.name}" sold offline at ${line.unitPriceCents}c vs current catalog price ${prod.unitPriceCents}c.`
            );
          }
        }

        const saleId = nextSaleId++;
        const occurredAt = Number.isNaN(Date.parse(input.occurredAt))
          ? nowIso()
          : new Date(input.occurredAt).toISOString();
        const year = new Date(occurredAt).getUTCFullYear();
        const saleNumber = `RF-${year}-${String(saleId).padStart(6, '0')}`;
        const now = nowIso();

        let validatedOfflineTaxSnapshot: SaleTaxSnapshot | null = null;
        const hasTaxSnapshot = input.taxSnapshot !== undefined && input.taxSnapshot !== null;
        const hasTaxVersion =
          input.taxConfigVersion !== undefined && input.taxConfigVersion !== null;
        if (hasTaxVersion && !hasTaxSnapshot) {
          throw new DomainConflictError(
            'Offline cash sale submitted a taxConfigVersion without a matching taxSnapshot.',
            'OFFLINE_TAX_SNAPSHOT_REQUIRED',
            400
          );
        }
        if (hasTaxSnapshot) {
          if (
            !hasTaxVersion ||
            !Number.isSafeInteger(input.taxConfigVersion) ||
            (input.taxConfigVersion ?? 0) < 1
          ) {
            throw new DomainConflictError(
              'Offline cash sale with taxSnapshot must also submit a matching positive taxConfigVersion.',
              'OFFLINE_TAX_VERSION_REQUIRED',
              400
            );
          }
          try {
            validatedOfflineTaxSnapshot = validateOfflineSaleTaxSnapshot({
              snapshot: input.taxSnapshot,
              expectedTotalCents: totals.totalCents,
              expectedLineCount: input.items.length,
              expectedTaxConfigVersion: input.taxConfigVersion,
              expectedItems: input.items.map((line) => ({
                productId: line.productId,
                quantity: line.quantity,
                unitPriceCents: line.unitPriceCents,
              })),
            });
          } catch (err) {
            if (err instanceof TaxCalculationError) {
              throw new DomainConflictError(err.message, err.code, 400);
            }
            throw err;
          }
        }
        const preservedOfflineTaxSnapshot = validatedOfflineTaxSnapshot
          ? structuredClone(validatedOfflineTaxSnapshot)
          : null;
        const offlineTaxLines = preservedOfflineTaxSnapshot?.lines ?? null;

        const items: SaleItemRecord[] = input.items.map((line, idx) => {
          const prod = productsList.find((p) => p.id === line.productId)!;
          return {
            id: nextSaleItemId++,
            saleId,
            productId: prod.id,
            productStableUidSnapshot: prod.stableUid ?? null,
            productNameSnapshot: line.name || prod.name,
            skuSnapshot: line.sku || prod.sku,
            barcodeSnapshot: line.barcode ?? prod.barcode,
            unitOfMeasureSnapshot: prod.unitOfMeasure ?? 'unit',
            variationId: line.variationId ?? null,
            variationNameSnapshot: '',
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: totals.lines[idx].lineTotalCents,
            taxAllocationSnapshot: offlineTaxLines?.[idx]
              ? (structuredClone(offlineTaxLines[idx]) as unknown as Record<string, unknown>)
              : null,
          };
        });

        const payment: SalePaymentRecord = {
          id: nextSalePaymentId++,
          shopId: shop.id,
          saleId,
          idempotencyKey: `offline_cash_${input.clientSaleUuid}`,
          method: 'cash',
          adapterId: 'cash_drawer',
          status: 'approved',
          amountCents: totals.totalCents,
          tenderedCents: input.cashTenderedCents,
          changeDueCents,
          providerReference: input.localReceiptRef || 'OFFLINE-CASH',
          failureReason: '',
          isSimulated: false,
          createdAt: now,
          updatedAt: now,
        };

        const saleRecord: SaleRecord = {
          id: saleId,
          shopId: shop.id,
          saleNumber,
          clientSaleUuid: input.clientSaleUuid,
          terminalId: terminal.id,
          terminalCodeSnapshot: input.terminalCode || terminal.code,
          staffUserId: actor.staffId,
          cashierNameSnapshot: actor.displayName,
          status: 'completed',
          currencyCode: 'EUR',
          subtotalCents: preservedOfflineTaxSnapshot?.taxableBaseCents ?? totals.subtotalCents,
          totalCents: totals.totalCents,
          paidCents: totals.totalCents,
          remainingDueCents: 0,
          paymentMethod: 'cash',
          cashTenderedCents: input.cashTenderedCents,
          changeDueCents,
          externalCardReference: null,
          cancellationReason: '',
          financialBreakdownSnapshot: preservedOfflineTaxSnapshot,
          fiscalMetadata: null,
          occurredAt,
          completedAt: occurredAt,
          cancelledAt: null,
          syncedAt: now,
          originDeviceId: input.deviceId || actor.deviceId,
          localReceiptRef: input.localReceiptRef,
          createdOffline: true,
          syncOperationId: input.operationId,
          items,
          payments: [payment],
        };

        salesList.unshift(saleRecord);

        for (const [productId, requiredQty] of qtyByProduct.entries()) {
          const prod = productsList.find((p) => p.id === productId)!;
          const prevQty = prod.stockQuantity;
          const nextQty = Math.max(0, prevQty - requiredQty);
          if (prevQty < requiredQty) {
            warnings.push(
              `STOCK_SHORTAGE: "${prod.name}" had ${prevQty} in stock when offline sale of ${requiredQty} synced (clamped to 0; manual inventory count recommended).`
            );
          }
          prod.stockQuantity = nextQty;
          prod.version = (prod.version ?? 1) + 1;
          prod.updatedAt = now;
          movementsList.unshift({
            id: nextMovementId++,
            shopId: shop.id,
            productId,
            productName: prod.name,
            productSku: prod.sku,
            variationId: null,
            movementType: 'sale',
            quantityBefore: prevQty,
            quantityDelta: nextQty - prevQty,
            quantityAfter: nextQty,
            unitCostCentsSnapshot: prod.purchasePriceCents ?? 0,
            reason: `Offline cash sale ${saleNumber} (${input.localReceiptRef})`,
            reference: saleNumber,
            actorStaffId: actor.staffId,
            actorEmail: actor.email,
            createdAt: now,
          });
        }

        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'cash_sale',
          operation: 'create',
          status: 'applied',
          serverTime: now,
          resourceId: String(saleId),
          serverReference: saleNumber,
          conflictReason: warnings.length > 0 ? warnings.join(' ') : null,
          warnings,
          sale: cloneSale(saleRecord),
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      });
    },

    syncProductCreate: async (input, actor) => {
      const existingOp = syncOpsLedger.get(input.operationId);
      if (existingOp) {
        return {
          ...structuredClone(existingOp),
          status:
            existingOp.status === 'conflict' || existingOp.status === 'rejected'
              ? existingOp.status
              : 'duplicate',
        };
      }

      const skuClash = productsList.find((p) => p.sku === input.sku.trim().toUpperCase());
      if (skuClash) {
        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'product',
          operation: 'create',
          status: 'conflict',
          serverTime: nowIso(),
          resourceId: String(skuClash.id),
          serverReference: skuClash.sku,
          conflictCode: 'SKU_CONFLICT',
          conflictReason: `SKU "${input.sku}" already exists on the server ("${skuClash.name}").`,
          serverSnapshot: { ...skuClash } as unknown as Record<string, unknown>,
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      }

      const created = await repos.createProductWithDetails(
        {
          sku: input.sku,
          barcode: input.barcode,
          name: input.name,
          description: input.description,
          category: input.category,
          purchasePriceCents: input.purchasePriceCents,
          unitPriceCents: input.unitPriceCents,
          unitOfMeasure: input.unitOfMeasure,
          stockQuantity: input.stockQuantity,
          lowStockThreshold: input.lowStockThreshold,
          isActive: input.isActive,
        },
        { staffId: actor.staffId, email: actor.email }
      );
      const ack: SyncOperationAck = {
        ackId: `ack_${nextSyncAckSeq++}`,
        operationId: input.operationId,
        entity: 'product',
        operation: 'create',
        status: 'applied',
        serverTime: nowIso(),
        resourceId: String(created.id),
        serverReference: created.sku,
        product: created,
      };
      syncOpsLedger.set(input.operationId, structuredClone(ack));
      return ack;
    },

    syncProductUpdate: async (input, actor) => {
      const existingOp = syncOpsLedger.get(input.operationId);
      if (existingOp) {
        return {
          ...structuredClone(existingOp),
          status:
            existingOp.status === 'conflict' || existingOp.status === 'rejected'
              ? existingOp.status
              : 'duplicate',
        };
      }

      const current = productsList.find((p) => p.id === input.productId);
      if (!current) {
        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'product',
          operation: 'update',
          status: 'conflict',
          serverTime: nowIso(),
          resourceId: String(input.productId),
          serverReference: input.sku,
          conflictCode: 'RESOURCE_DELETED',
          conflictReason: `Product #${input.productId} was deleted on the server.`,
          serverSnapshot: null,
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      }

      const currentVersion = current.version ?? 1;
      const versionMismatch =
        typeof input.expectedVersion === 'number' && currentVersion !== input.expectedVersion;
      const timestampMismatch =
        !versionMismatch &&
        typeof input.expectedUpdatedAt === 'string' &&
        input.expectedUpdatedAt.length > 0 &&
        Date.parse(current.updatedAt) > Date.parse(input.expectedUpdatedAt);

      if (versionMismatch || timestampMismatch) {
        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'product',
          operation: 'update',
          status: 'conflict',
          serverTime: nowIso(),
          resourceId: String(current.id),
          serverReference: current.sku,
          conflictCode: 'VERSION_CONFLICT',
          conflictReason: `Simultaneous update conflict on "${current.name}" (${current.sku}): server is at version ${currentVersion} (expected ${input.expectedVersion ?? 'older snapshot'}). Local changes were not overwritten.`,
          serverSnapshot: { ...current } as unknown as Record<string, unknown>,
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      }

      const updated = await repos.updateProductWithDetails(
        input.productId,
        {
          sku: input.sku,
          barcode: input.barcode,
          name: input.name,
          description: input.description,
          category: input.category,
          purchasePriceCents: input.purchasePriceCents,
          unitPriceCents: input.unitPriceCents,
          unitOfMeasure: input.unitOfMeasure,
          stockQuantity: input.stockQuantity,
          lowStockThreshold: input.lowStockThreshold,
          isActive: input.isActive,
        },
        { staffId: actor.staffId, email: actor.email }
      );
      const ack: SyncOperationAck = {
        ackId: `ack_${nextSyncAckSeq++}`,
        operationId: input.operationId,
        entity: 'product',
        operation: 'update',
        status: 'applied',
        serverTime: nowIso(),
        resourceId: String(updated!.id),
        serverReference: updated!.sku,
        product: updated!,
      };
      syncOpsLedger.set(input.operationId, structuredClone(ack));
      return ack;
    },

    syncShopUpdate: async (input) => {
      const existingOp = syncOpsLedger.get(input.operationId);
      if (existingOp) {
        return {
          ...structuredClone(existingOp),
          status:
            existingOp.status === 'conflict' || existingOp.status === 'rejected'
              ? existingOp.status
              : 'duplicate',
        };
      }

      if (
        input.expectedUpdatedAt &&
        Date.parse(shop.updatedAt) > Date.parse(input.expectedUpdatedAt)
      ) {
        const ack: SyncOperationAck = {
          ackId: `ack_${nextSyncAckSeq++}`,
          operationId: input.operationId,
          entity: 'shop',
          operation: 'update',
          status: 'conflict',
          serverTime: nowIso(),
          resourceId: String(shop.id),
          serverReference: shop.name,
          conflictCode: 'VERSION_CONFLICT',
          conflictReason: `Shop profile was modified more recently on the server (${shop.updatedAt}).`,
          serverSnapshot: { ...shop } as unknown as Record<string, unknown>,
        };
        syncOpsLedger.set(input.operationId, structuredClone(ack));
        return ack;
      }

      const updated = await repos.updateShopProfile({
        name: input.name,
        addressLine: input.addressLine,
        city: input.city,
        postalCode: input.postalCode,
        defaultLocale: input.defaultLocale,
        receiptFooter: input.receiptFooter,
      });
      const ack: SyncOperationAck = {
        ackId: `ack_${nextSyncAckSeq++}`,
        operationId: input.operationId,
        entity: 'shop',
        operation: 'update',
        status: 'applied',
        serverTime: nowIso(),
        resourceId: String(updated.id),
        serverReference: updated.name,
        serverSnapshot: { ...updated } as unknown as Record<string, unknown>,
      };
      syncOpsLedger.set(input.operationId, structuredClone(ack));
      return ack;
    },

    attachRefundSummariesToSales: async (saleList) => {
      return saleList.map((sale) => {
        const saleRefunds = refundsList
          .filter((r) => r.saleId === sale.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((r) => structuredClone(r));
        const refundedCents = saleRefunds.reduce((sum, r) => sum + r.amountCents, 0);
        const netTotalCents = Math.max(0, sale.totalCents - refundedCents);
        const refundStatus =
          refundedCents <= 0
            ? 'none'
            : refundedCents >= sale.totalCents
              ? 'refunded'
              : 'partially_refunded';
        return {
          ...sale,
          refundedCents,
          netTotalCents,
          refundStatus,
          refunds: saleRefunds,
        };
      });
    },

    createSaleRefund: async (saleId, input, actor, authorizer) => {
      return withSaleLock(saleId, async () => {
        const sale = salesList.find((s) => s.id === saleId);
        if (!sale) {
          throw new DomainConflictError('Sale transaction not found.', 'SALE_NOT_FOUND', 404);
        }
        if (sale.status !== 'completed') {
          throw new DomainConflictError(
            'Only completed sales can be refunded.',
            'SALE_NOT_REFUNDABLE',
            409
          );
        }

        const cleanKey = input.idempotencyKey?.trim() || null;
        if (cleanKey) {
          const existingByKey = refundIdempotencyIndex.get(cleanKey);
          if (existingByKey) {
            if (existingByKey.saleId !== sale.id) {
              throw new DomainConflictError(
                'Idempotency key was already used for a different sale.',
                'REFUND_IDEMPOTENCY_CONFLICT',
                409
              );
            }
            const [enrichedSale] = await repos.attachRefundSummariesToSales([cloneSale(sale)]);
            return {
              refund: structuredClone(existingByKey),
              sale: enrichedSale,
              idempotentReplay: true,
            };
          }
        }

        const existingRefunds = refundsList.filter((r) => r.saleId === sale.id);
        const alreadyRefundedCents = existingRefunds.reduce((sum, r) => sum + r.amountCents, 0);
        if (alreadyRefundedCents >= sale.totalCents) {
          throw new DomainConflictError(
            'This sale has already been fully refunded.',
            'SALE_ALREADY_FULLY_REFUNDED',
            409
          );
        }

        const sortedExistingRefunds = [...existingRefunds].sort((a, b) => a.id - b.id);
        const refundedQtyBySaleItem = new Map<number, number>();
        const refundedCentsBySaleItem = new Map<number, number>();
        const priorRefundQtysBySaleItem = new Map<number, number[]>();
        for (const ref of sortedExistingRefunds) {
          const sortedRefItems = [...ref.items].sort((a, b) => a.id - b.id);
          for (const ri of sortedRefItems) {
            refundedQtyBySaleItem.set(
              ri.saleItemId,
              (refundedQtyBySaleItem.get(ri.saleItemId) ?? 0) + ri.quantity
            );
            refundedCentsBySaleItem.set(
              ri.saleItemId,
              (refundedCentsBySaleItem.get(ri.saleItemId) ?? 0) + ri.lineRefundCents
            );
            const list = priorRefundQtysBySaleItem.get(ri.saleItemId) ?? [];
            list.push(ri.quantity);
            priorRefundQtysBySaleItem.set(ri.saleItemId, list);
          }
        }

        const requestedMap = new Map<number, number>();
        for (const item of input.items) {
          requestedMap.set(
            item.saleItemId,
            (requestedMap.get(item.saleItemId) ?? 0) + item.quantity
          );
        }

        const saleItemsById = new Map(sale.items.map((i) => [i.id, i]));
        let totalRefundCents = 0;
        const refundItemsOut: RefundRecord['items'] = [];

        for (const [saleItemId, qty] of requestedMap.entries()) {
          const saleItem = saleItemsById.get(saleItemId);
          if (!saleItem) {
            throw new DomainConflictError(
              `Sale line item #${saleItemId} does not belong to this transaction.`,
              'INVALID_SALE_ITEM',
              400
            );
          }
          const remaining = saleItem.quantity - (refundedQtyBySaleItem.get(saleItemId) ?? 0);
          if (qty <= 0 || qty > remaining) {
            throw new DomainConflictError(
              `Cannot refund ${qty} units of "${saleItem.productNameSnapshot}"; only ${remaining} refundable unit(s) remain.`,
              'REFUND_QUANTITY_EXCEEDED',
              409
            );
          }
          const lineRefundCents = calculateProportionalRefundLineCents({
            originalLineTotalCents: saleItem.lineTotalCents,
            originalQuantity: saleItem.quantity,
            alreadyRefundedLineCents: refundedCentsBySaleItem.get(saleItemId) ?? 0,
            remainingQuantity: remaining,
            refundQuantity: qty,
          });
          totalRefundCents += lineRefundCents;
          refundItemsOut.push({
            id: nextRefundItemId++,
            refundId: nextRefundId,
            saleItemId,
            productId: saleItem.productId,
            productNameSnapshot: saleItem.productNameSnapshot,
            skuSnapshot: saleItem.skuSnapshot,
            quantity: qty,
            unitPriceCents: saleItem.unitPriceCents,
            lineRefundCents,
            restocked: input.restockItems,
          });
        }

        if (totalRefundCents <= 0 || alreadyRefundedCents + totalRefundCents > sale.totalCents) {
          throw new DomainConflictError(
            'Refund amount exceeds the remaining refundable total on this transaction.',
            'REFUND_AMOUNT_EXCEEDED',
            409
          );
        }

        const now = nowIso();
        const refundId = nextRefundId++;
        const year = new Date().getUTCFullYear();
        const refundNumber = `RF-REF-${year}-${String(refundId).padStart(6, '0')}`;
        const refundType =
          alreadyRefundedCents + totalRefundCents === sale.totalCents ? 'full' : 'partial';

        const candidateTerminals = Array.from(
          new Set(
            [actor.terminalId, sale.terminalId].filter(
              (tid): tid is number => typeof tid === 'number' && tid > 0
            )
          )
        );
        const openShift =
          input.refundMethod === 'cash'
            ? candidateTerminals
                .map((tid) => cashShiftsList.find((s) => s.terminalId === tid && s.status === 'open'))
                .find((s): s is CashShiftRecord => Boolean(s))
            : undefined;

        const originalSaleTaxSnapshot = extractSaleTaxSnapshot(sale);
        const saleItemIndexById = new Map(sale.items.map((item, idx) => [item.id, idx]));
        const refundFiscalMetadata = originalSaleTaxSnapshot
          ? (calculateRefundTaxFromSaleSnapshot({
              originalSaleId: sale.id,
              originalSnapshot: originalSaleTaxSnapshot,
              refundLines: refundItemsOut.map((ri) => ({
                productId: ri.productId,
                quantity: ri.quantity,
                saleItemIndex: saleItemIndexById.get(ri.saleItemId),
                priorRefundQuantities: priorRefundQtysBySaleItem.get(ri.saleItemId) ?? [],
              })),
            }) as unknown as Record<string, unknown>)
          : null;

        const record: RefundRecord = {
          id: refundId,
          shopId: shop.id,
          refundNumber,
          saleId: sale.id,
          saleNumberSnapshot: sale.saleNumber,
          terminalId: actor.terminalId ?? sale.terminalId,
          terminalCodeSnapshot: sale.terminalCodeSnapshot,
          cashShiftId: openShift ? openShift.id : null,
          processedByStaffId: actor.staffId,
          processedByName: actor.displayName,
          authorizedByStaffId: authorizer.staffId,
          authorizedByName: authorizer.displayName,
          authorizedByRole: authorizer.role,
          refundType,
          refundMethod: input.refundMethod,
          amountCents: totalRefundCents,
          reason: input.reason.trim(),
          restockItems: input.restockItems,
          providerReference: (input.providerReference ?? '').trim(),
          fiscalMetadata: refundFiscalMetadata,
          items: refundItemsOut.map((ri) => ({ ...ri, refundId })),
          createdAt: now,
        };
        refundsList.unshift(record);
        if (cleanKey) {
          refundIdempotencyIndex.set(cleanKey, record);
        }

        if (input.restockItems) {
          for (const ri of record.items) {
            const prod = productsList.find((p) => p.id === ri.productId);
            if (prod) {
              const before = prod.stockQuantity;
              prod.stockQuantity = before + ri.quantity;
              prod.version = (prod.version ?? 1) + 1;
              prod.updatedAt = now;
              movementsList.unshift({
                id: nextMovementId++,
                shopId: shop.id,
                productId: prod.id,
                productSku: prod.sku,
                productName: prod.name,
                variationId: null,
                movementType: 'return_restock',
                quantityDelta: ri.quantity,
                quantityBefore: before,
                quantityAfter: prod.stockQuantity,
                unitCostCentsSnapshot: prod.purchasePriceCents ?? 0,
                reason: `Refund ${refundNumber}: ${record.reason}`,
                reference: refundNumber,
                actorStaffId: actor.staffId,
                actorEmail: actor.email,
                createdAt: now,
              });
            }
          }
        }

        if (openShift) {
          const mv: CashShiftMovementRecord = {
            id: nextShiftMovementId++,
            shopId: shop.id,
            shiftId: openShift.id,
            movementType: 'cash_refund',
            amountCents: totalRefundCents,
            reason: `Cash refund ${refundNumber} (${sale.saleNumber}): ${record.reason}`,
            referenceCode: refundNumber,
            relatedRefundId: record.id,
            actorStaffId: actor.staffId,
            actorName: actor.displayName,
            createdAt: now,
          };
          openShift.movements.unshift(mv);
          openShift.cashRefundsCents += totalRefundCents;
        }

        const [enrichedSale] = await repos.attachRefundSummariesToSales([cloneSale(sale)]);
        return { refund: structuredClone(record), sale: enrichedSale, idempotentReplay: false };
      });
    },

    listRefunds: async (options = {}) => {
      let filtered = [...refundsList];
      if (options.dateFrom) {
        const fromTs = Date.parse(
          options.dateFrom.length === 10 ? `${options.dateFrom}T00:00:00.000Z` : options.dateFrom
        );
        if (!Number.isNaN(fromTs)) {
          filtered = filtered.filter((r) => Date.parse(r.createdAt) >= fromTs);
        }
      }
      if (options.dateTo) {
        const toTs = Date.parse(
          options.dateTo.length === 10 ? `${options.dateTo}T23:59:59.999Z` : options.dateTo
        );
        if (!Number.isNaN(toTs)) {
          filtered = filtered.filter((r) => Date.parse(r.createdAt) <= toTs);
        }
      }
      if (options.staffUserId) {
        filtered = filtered.filter((r) => r.processedByStaffId === options.staffUserId);
      }
      if (options.refundMethod && options.refundMethod !== 'all') {
        filtered = filtered.filter((r) => r.refundMethod === options.refundMethod);
      }
      return filtered.slice(0, options.limit ?? 200).map((r) => structuredClone(r));
    },

    openCashShift: async (input, actor) => {
      const terminal =
        (input.terminalId ? terminalsList.find((t) => t.id === input.terminalId) : undefined) ??
        (actor.terminalId ? terminalsList.find((t) => t.id === actor.terminalId) : undefined) ??
        terminalsList.find((t) => t.status === 'active');
      if (!terminal) {
        throw new DomainConflictError('No active terminal found.', 'NO_ACTIVE_TERMINAL', 400);
      }
      return withTerminalShiftLock(terminal.id, async () => {
        const existing = cashShiftsList.find(
          (s) => s.terminalId === terminal.id && s.status === 'open'
        );
        if (existing) {
          throw new DomainConflictError(
            `Terminal ${terminal.code} already has an open cash shift (${existing.shiftCode}).`,
            'SHIFT_ALREADY_OPEN',
            409
          );
        }
        const id = nextShiftId++;
        const now = nowIso();
        const shift: CashShiftRecord = {
          id,
          shopId: shop.id,
          shiftCode: `SHIFT-${now.slice(0, 10).replace(/-/g, '')}-${String(id).padStart(4, '0')}`,
          terminalId: terminal.id,
          terminalCodeSnapshot: terminal.code,
          openedByStaffId: actor.staffId,
          openedByName: actor.displayName,
          closedByStaffId: null,
          closedByName: '',
          status: 'open',
          openingBalanceCents: input.openingBalanceCents,
          cashSalesCents: 0,
          cashDepositsCents: 0,
          cashWithdrawalsCents: 0,
          cashRefundsCents: 0,
          expectedClosingCents: input.openingBalanceCents,
          actualCashCountCents: null,
          varianceCents: null,
          openingNotes: (input.openingNotes ?? '').trim(),
          closingNotes: '',
          openedAt: now,
          closedAt: null,
          movements: [],
        };
        cashShiftsList.unshift(shift);
        return structuredClone(shift);
      });
    },

    getCashShiftById: async (shiftId) => {
      const shift = cashShiftsList.find((s) => s.id === shiftId);
      if (!shift) return null;
      const copy = structuredClone(shift);
      if (copy.status === 'open') {
        const openedTs = Date.parse(copy.openedAt);
        const nowTs = Date.now() + 1000;
        const cashSalesCents = salesList
          .filter(
            (s) =>
              s.status === 'completed' &&
              s.terminalId === copy.terminalId &&
              Date.parse(s.completedAt ?? s.occurredAt) >= openedTs &&
              Date.parse(s.completedAt ?? s.occurredAt) <= nowTs
          )
          .reduce(
            (sum, s) =>
              sum +
              s.payments
                .filter((p) => p.method === 'cash' && p.status === 'approved')
                .reduce((pSum, p) => pSum + p.amountCents, 0),
            0
          );
        copy.cashSalesCents = cashSalesCents;
        copy.cashDepositsCents = copy.movements
          .filter((m) => m.movementType === 'deposit')
          .reduce((sum, m) => sum + m.amountCents, 0);
        copy.cashWithdrawalsCents = copy.movements
          .filter((m) => m.movementType === 'withdrawal')
          .reduce((sum, m) => sum + m.amountCents, 0);
        copy.cashRefundsCents = copy.movements
          .filter((m) => m.movementType === 'cash_refund')
          .reduce((sum, m) => sum + m.amountCents, 0);
        copy.expectedClosingCents = computeExpectedClosingCashCents(copy);
      }
      return copy;
    },

    listCashShifts: async (options = {}) => {
      let filtered = [...cashShiftsList];
      if (options.status && options.status !== 'all') {
        filtered = filtered.filter((s) => s.status === options.status);
      }
      if (options.terminalId) {
        filtered = filtered.filter((s) => s.terminalId === options.terminalId);
      }
      if (options.staffUserId) {
        filtered = filtered.filter((s) => s.openedByStaffId === options.staffUserId);
      }
      const hydrated: CashShiftRecord[] = [];
      for (const s of filtered.slice(0, options.limit ?? 100)) {
        const h = await repos.getCashShiftById(s.id);
        if (h) hydrated.push(h);
      }
      return hydrated;
    },

    recordCashShiftMovement: async (shiftId, input, actor) => {
      return withCashShiftLock(shiftId, async () => {
        const shift = cashShiftsList.find((s) => s.id === shiftId);
        if (!shift) {
          throw new DomainConflictError('Cash shift not found.', 'SHIFT_NOT_FOUND', 404);
        }
        if (shift.status !== 'open') {
          throw new DomainConflictError(
            'Cannot record cash movements on a closed shift.',
            'SHIFT_CLOSED',
            409
          );
        }
        shift.movements.unshift({
          id: nextShiftMovementId++,
          shopId: shop.id,
          shiftId: shift.id,
          movementType: input.movementType,
          amountCents: input.amountCents,
          reason: input.reason.trim(),
          referenceCode: (input.referenceCode ?? '').trim(),
          relatedRefundId: null,
          actorStaffId: actor.staffId,
          actorName: actor.displayName,
          createdAt: nowIso(),
        });
        return (await repos.getCashShiftById(shift.id))!;
      });
    },

    closeCashShift: async (shiftId, input, actor) => {
      return withCashShiftLock(shiftId, async () => {
        const shift = cashShiftsList.find((s) => s.id === shiftId);
        if (!shift) {
          throw new DomainConflictError('Cash shift not found.', 'SHIFT_NOT_FOUND', 404);
        }
        if (shift.status !== 'open') {
          throw new DomainConflictError(
            'Cash shift is already closed.',
            'SHIFT_ALREADY_CLOSED',
            409
          );
        }
        const live = (await repos.getCashShiftById(shift.id))!;
        const closedAt = nowIso();
        shift.status = 'closed';
        shift.closedByStaffId = actor.staffId;
        shift.closedByName = actor.displayName;
        shift.cashSalesCents = live.cashSalesCents;
        shift.cashDepositsCents = live.cashDepositsCents;
        shift.cashWithdrawalsCents = live.cashWithdrawalsCents;
        shift.cashRefundsCents = live.cashRefundsCents;
        shift.expectedClosingCents = live.expectedClosingCents;
        shift.actualCashCountCents = input.actualCashCountCents;
        shift.varianceCents = computeCashVarianceCents(
          input.actualCashCountCents,
          live.expectedClosingCents
        );
        shift.closingNotes = (input.closingNotes ?? '').trim();
        shift.closedAt = closedAt;
        return structuredClone(shift);
      });
    },

    getReportsOverview: async (filters = {}) => {
      const granularity: ReportGranularity =
        filters.granularity === 'weekly' || filters.granularity === 'monthly'
          ? filters.granularity
          : 'daily';
      return buildReportsOverview({
        sales: salesList.map(cloneSale),
        refunds: refundsList.map((r) => structuredClone(r)),
        products: productsList.map((p) => ({ ...p })),
        filters: {
          granularity,
          dateFrom: filters.dateFrom?.trim() || null,
          dateTo: filters.dateTo?.trim() || null,
          staffUserId: filters.staffUserId ?? null,
          paymentMethod: filters.paymentMethod?.trim() || null,
          terminalId: filters.terminalId ?? null,
        },
      });
    },

    getEnrichedDashboardSummary: async (): Promise<DashboardSummary> => {
      const overview = await repos.getReportsOverview({ granularity: 'monthly' });
      const openShifts = await repos.listCashShifts({ status: 'open' });
      const recentSales = await repos.attachRefundSummariesToSales(
        salesList.slice(0, 6).map(cloneSale)
      );
      return {
        totalSalesCents: overview.kpis.grossSalesCents,
        totalRefundsCents: overview.kpis.totalRefundsCents,
        netSalesCents: overview.kpis.netSalesCents,
        salesCount: overview.kpis.salesCount,
        refundsCount: overview.kpis.refundsCount,
        averageTicketCents: overview.kpis.averageTransactionValueCents,
        cashSalesCents: overview.paymentBreakdown.cashCents,
        cardSalesCents: overview.paymentBreakdown.cardCents,
        activeProductsCount: overview.kpis.totalActiveSkus,
        lowStockCount: overview.kpis.lowStockCount,
        outOfStockCount: overview.kpis.outOfStockCount,
        inventoryCostValueCents: overview.kpis.inventoryCostValueCents,
        inventoryRetailValueCents: overview.kpis.inventoryRetailValueCents,
        activeTerminalsCount: terminalsList.filter((t) => t.status === 'active').length,
        activeStaffCount: staffRows.filter((s) => s.isActive).length,
        openShiftsCount: openShifts.length,
        openShiftExpectedCashCents: openShifts.reduce((sum, s) => sum + s.expectedClosingCents, 0),
        monthlySeries: overview.periodSeries.slice(-6).map((b) => ({
          monthKey: b.periodKey,
          totalCents: b.grossSalesCents,
          refundsCents: b.refundsCents,
          netCents: b.netSalesCents,
          salesCount: b.salesCount,
        })),
        topProducts: overview.productPerformance.slice(0, 5).map((p) => ({
          productId: p.productId,
          name: p.name,
          sku: p.sku,
          unitsSold: p.netUnitsSold,
          revenueCents: p.netRevenueCents,
        })),
        categoryBreakdown: overview.categoryPerformance.slice(0, 6).map((c) => ({
          category: c.category,
          unitsSold: c.unitsSold,
          revenueCents: c.netRevenueCents,
          sharePct: c.sharePct,
        })),
        recentSales: recentSales.map((s) => ({
          id: s.id,
          saleNumber: s.saleNumber,
          cashierName: s.cashierNameSnapshot,
          terminalCode: s.terminalCodeSnapshot,
          paymentMethod: s.paymentMethod,
          totalCents: s.totalCents,
          refundedCents: s.refundedCents ?? 0,
          status: s.status,
          occurredAt: s.completedAt ?? s.occurredAt,
        })),
      };
    },

    // =========================================================================
    // Phase 01: Spanish VAT Configuration, Categories, Overrides, Purchases, Invoices & Reports
    // =========================================================================

    getShopTaxConfiguration: async () => structuredClone(shopTaxConfig),

    updateShopTaxConfiguration: async (input, actor) => {
      const previous = structuredClone(shopTaxConfig);
      const nextRegime = input.regime ?? shopTaxConfig.regime;
      const regimeChanging = nextRegime !== shopTaxConfig.regime;

      if (input.liveCheckoutTaxEnabled === true && nextRegime === 'not_confirmed') {
        throw new DomainConflictError(
          'Live checkout VAT calculations cannot be activated while the VAT regime is NOT CONFIRMED.',
          'REGIME_NOT_CONFIRMED',
          409
        );
      }

      if (input.invoicingEnabled === true && nextRegime === 'not_confirmed') {
        throw new DomainConflictError(
          'Full invoice issuance cannot be activated while the VAT regime is NOT CONFIRMED.',
          'REGIME_NOT_CONFIRMED',
          409
        );
      }

      const nextLiveCheckoutTaxEnabled =
        nextRegime === 'not_confirmed'
          ? false
          : (input.liveCheckoutTaxEnabled ?? shopTaxConfig.liveCheckoutTaxEnabled);

      const nextInvoicingEnabled =
        nextRegime === 'not_confirmed'
          ? false
          : (input.invoicingEnabled ?? shopTaxConfig.invoicingEnabled);

      const activatingLiveTax = !shopTaxConfig.liveCheckoutTaxEnabled && nextLiveCheckoutTaxEnabled;
      const activatingInvoicing = !shopTaxConfig.invoicingEnabled && nextInvoicingEnabled;

      if (
        ((regimeChanging && nextRegime !== 'not_confirmed') ||
          activatingLiveTax ||
          activatingInvoicing) &&
        !input.confirmFutureTransactions
      ) {
        throw new DomainConflictError(
          'Explicit owner confirmation (confirmFutureTransactions = true) is required before confirming the Spanish VAT regime or activating live VAT / full invoicing for future transactions.',
          'REGIME_CONFIRMATION_REQUIRED',
          400
        );
      }

      const nextSellerLegalName = (input.sellerLegalName ?? shopTaxConfig.sellerLegalName).trim();
      const nextSellerTaxId = (input.sellerTaxId ?? shopTaxConfig.sellerTaxId).trim().toUpperCase();
      const nextSellerAddressLine = (
        input.sellerAddressLine ?? shopTaxConfig.sellerAddressLine
      ).trim();
      const nextSellerCity = (input.sellerCity ?? shopTaxConfig.sellerCity).trim();
      const nextSellerPostalCode = (
        input.sellerPostalCode ?? shopTaxConfig.sellerPostalCode
      ).trim();

      if (
        nextInvoicingEnabled &&
        (!nextSellerLegalName ||
          !nextSellerTaxId ||
          !nextSellerAddressLine ||
          !nextSellerCity ||
          !nextSellerPostalCode)
      ) {
        throw new DomainConflictError(
          'Full invoicing cannot be enabled until complete seller legal details (legal name, Spanish NIF/CIF, street address, city, and postal code) are configured.',
          'INCOMPLETE_SELLER_FISCAL_PROFILE',
          400
        );
      }

      const now = nowIso();
      const regimeEffectiveDate =
        input.effectiveDate !== undefined
          ? input.effectiveDate
          : regimeChanging && nextRegime !== 'not_confirmed'
            ? now
            : shopTaxConfig.regimeEffectiveDate;

      shopTaxConfig = {
        ...shopTaxConfig,
        regime: nextRegime,
        priceInputMode: input.priceInputMode ?? shopTaxConfig.priceInputMode,
        liveCheckoutTaxEnabled: nextLiveCheckoutTaxEnabled,
        invoicingEnabled: nextInvoicingEnabled,
        verifactuEnabled: false,
        configVersion: shopTaxConfig.configVersion + 1,
        regimeEffectiveDate,
        regimeConfirmedAt:
          nextRegime === 'not_confirmed'
            ? null
            : regimeChanging
              ? now
              : shopTaxConfig.regimeConfirmedAt ?? now,
        regimeConfirmedByStaffId:
          nextRegime === 'not_confirmed'
            ? null
            : regimeChanging
              ? actor.staffId
              : shopTaxConfig.regimeConfirmedByStaffId ?? actor.staffId,
        regimeConfirmedByEmail:
          nextRegime === 'not_confirmed'
            ? ''
            : regimeChanging
              ? actor.email
              : shopTaxConfig.regimeConfirmedByEmail || actor.email,
        sellerLegalName:
          input.sellerLegalName !== undefined
            ? input.sellerLegalName.trim()
            : shopTaxConfig.sellerLegalName,
        sellerTaxId:
          input.sellerTaxId !== undefined
            ? input.sellerTaxId.trim().toUpperCase()
            : shopTaxConfig.sellerTaxId,
        sellerAddressLine:
          input.sellerAddressLine !== undefined
            ? input.sellerAddressLine.trim()
            : shopTaxConfig.sellerAddressLine,
        sellerCity:
          input.sellerCity !== undefined ? input.sellerCity.trim() : shopTaxConfig.sellerCity,
        sellerPostalCode:
          input.sellerPostalCode !== undefined
            ? input.sellerPostalCode.trim()
            : shopTaxConfig.sellerPostalCode,
        defaultInvoiceSeries:
          input.defaultInvoiceSeries !== undefined
            ? input.defaultInvoiceSeries.trim().toUpperCase() || 'F'
            : shopTaxConfig.defaultInvoiceSeries,
        rectificativeInvoiceSeries:
          input.rectificativeInvoiceSeries !== undefined
            ? input.rectificativeInvoiceSeries.trim().toUpperCase() || 'R'
            : shopTaxConfig.rectificativeInvoiceSeries,
        notes: input.notes !== undefined ? input.notes.trim() : shopTaxConfig.notes,
        updatedByStaffId: actor.staffId,
        updatedByEmail: actor.email,
        updatedAt: now,
      };

      recordTaxHistoryInMemory({
        changeType: 'regime_config',
        targetId: String(shopTaxConfig.id),
        previousState: previous as unknown as Record<string, unknown>,
        newState: structuredClone(shopTaxConfig) as unknown as Record<string, unknown>,
        reason: input.reason || 'Shop Spanish VAT configuration updated',
        effectiveDate: shopTaxConfig.regimeEffectiveDate,
        actor,
      });

      return structuredClone(shopTaxConfig);
    },

    seedInitialSpanishCategories: async () => {
      const existingSlugs = new Set(categoriesList.map((c) => c.slug));
      let createdCount = 0;
      for (const seed of INITIAL_SPANISH_CATEGORIES) {
        const seedSlug = slugify(seed.name);
        if (existingSlugs.has(seedSlug)) {
          continue;
        }
        const record: CategoryRecord = {
          id: nextCategoryId++,
          shopId: shop.id,
          parentId: null,
          name: seed.name,
          slug: seedSlug,
          description: seed.description,
          isActive: true,
          taxTreatment: 'unclassified',
          vatRateBps: null,
          recargoRateBps: null,
          taxEffectiveFrom: null,
          taxEffectiveTo: null,
          taxVerificationStatus: 'unverified',
          taxUpdatedAt: null,
          taxUpdatedByStaffId: null,
          taxUpdatedByEmail: '',
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        categoriesList.push(record);
        existingSlugs.add(seedSlug);
        createdCount += 1;
      }
      const categoriesWithStats = await repos.listCategoriesWithTaxStats();
      return { createdCount, categories: categoriesWithStats };
    },

    listCategoriesWithTaxStats: async (): Promise<CategoryTaxSummaryRecord[]> => {
      const asOfIso = nowIso();
      const overrideByProduct = new Map(productOverridesList.map((o) => [o.productId, o]));
      return categoriesList.map((cat) => {
        const matchingProducts = productsList.filter(
          (p) =>
            (p.categoryId !== null && p.categoryId === cat.id) ||
            (p.categoryId === null && p.category.trim().toLowerCase() === cat.name.trim().toLowerCase())
        );
        let unverifiedProductCount = 0;
        let overrideProductCount = 0;
        for (const p of matchingProducts) {
          const ov = overrideByProduct.get(p.id) ?? null;
          if (ov && ov.isActive) overrideProductCount += 1;
          const resolved = resolveProductTaxClassification({
            product: p,
            category: cat,
            productOverride: ov,
            asOfIso,
          });
          if (!resolved.verified) unverifiedProductCount += 1;
        }
        return {
          ...cat,
          taxTreatment: cat.taxTreatment ?? 'unclassified',
          vatRateBps: cat.vatRateBps ?? null,
          recargoRateBps: cat.recargoRateBps ?? null,
          taxEffectiveFrom: cat.taxEffectiveFrom ?? null,
          taxEffectiveTo: cat.taxEffectiveTo ?? null,
          taxVerificationStatus: cat.taxVerificationStatus ?? 'unverified',
          taxUpdatedAt: cat.taxUpdatedAt ?? null,
          taxUpdatedByStaffId: cat.taxUpdatedByStaffId ?? null,
          taxUpdatedByEmail: cat.taxUpdatedByEmail ?? '',
          productCount: matchingProducts.length,
          unverifiedProductCount,
          overrideProductCount,
        };
      });
    },

    updateCategoryTaxConfig: async (categoryId, input, actor) => {
      validateTaxClassificationInputInMemory({
        taxTreatment: input.taxTreatment,
        vatRateBps: input.vatRateBps,
        recargoRateBps: input.recargoRateBps,
        verificationStatus: input.taxVerificationStatus,
        effectiveFrom: input.taxEffectiveFrom,
        effectiveTo: input.taxEffectiveTo,
      });

      const found = categoriesList.find((c) => c.id === categoryId);
      if (!found) return null;

      const previous = { ...found };
      const now = nowIso();
      if (input.name !== undefined) {
        const nextSlug = slugify(input.name);
        if (categoriesList.some((c) => c.id !== categoryId && c.slug === nextSlug)) {
          throw new DomainConflictError(
            'A category with this name already exists.',
            'CATEGORY_CONFLICT',
            409
          );
        }
        found.name = input.name.trim();
        found.slug = nextSlug;
      }
      if (input.description !== undefined) found.description = input.description.trim();
      if (input.isActive !== undefined) found.isActive = input.isActive;
      found.taxTreatment = input.taxTreatment;
      found.vatRateBps = isRatedTreatmentInMemory(input.taxTreatment)
        ? input.vatRateBps
        : input.taxTreatment === 'zero_rated' || input.taxTreatment === 'exempt'
          ? 0
          : null;
      found.recargoRateBps = input.recargoRateBps;
      found.taxEffectiveFrom = input.taxEffectiveFrom ?? null;
      found.taxEffectiveTo = input.taxEffectiveTo ?? null;
      found.taxVerificationStatus = input.taxVerificationStatus;
      found.taxUpdatedAt = now;
      found.taxUpdatedByStaffId = actor.staffId;
      found.taxUpdatedByEmail = actor.email;
      found.updatedAt = now;

      shopTaxConfig.configVersion += 1;
      shopTaxConfig.updatedAt = now;

      recordTaxHistoryInMemory({
        changeType: 'category_tax',
        targetId: String(found.id),
        previousState: previous as unknown as Record<string, unknown>,
        newState: { ...found } as unknown as Record<string, unknown>,
        reason: input.reason || `Category "${found.name}" tax classification updated`,
        effectiveDate: found.taxEffectiveFrom ?? now,
        actor,
      });

      const all = await repos.listCategoriesWithTaxStats();
      return all.find((c) => c.id === found.id) ?? null;
    },

    listProductTaxOverrides: async () => productOverridesList.map((o) => ({ ...o })),

    upsertProductTaxOverride: async (productId, input, actor) => {
      validateTaxClassificationInputInMemory({
        taxTreatment: input.taxTreatment,
        vatRateBps: input.vatRateBps,
        recargoRateBps: input.recargoRateBps,
        verificationStatus: input.verificationStatus,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo,
      });

      const product = productsList.find((p) => p.id === productId);
      if (!product) {
        throw new DomainConflictError(`Product #${productId} not found.`, 'PRODUCT_NOT_FOUND', 404);
      }

      const existing = productOverridesList.find((o) => o.productId === productId);
      const previous = existing ? { ...existing } : null;
      const now = nowIso();

      const nextVatRate = isRatedTreatmentInMemory(input.taxTreatment)
        ? input.vatRateBps
        : input.taxTreatment === 'zero_rated' || input.taxTreatment === 'exempt'
          ? 0
          : null;

      let saved: ProductTaxOverrideRecord;
      if (existing) {
        existing.taxTreatment = input.taxTreatment;
        existing.vatRateBps = nextVatRate;
        existing.recargoRateBps = input.recargoRateBps;
        existing.effectiveFrom = input.effectiveFrom ?? null;
        existing.effectiveTo = input.effectiveTo ?? null;
        existing.isActive = input.isActive ?? true;
        existing.verificationStatus = input.verificationStatus;
        existing.reason = (input.reason ?? '').trim();
        existing.updatedByStaffId = actor.staffId;
        existing.updatedByEmail = actor.email;
        existing.updatedAt = now;
        saved = { ...existing };
      } else {
        saved = {
          id: nextProductOverrideId++,
          shopId: shop.id,
          productId,
          productName: product.name,
          productSku: product.sku,
          taxTreatment: input.taxTreatment,
          vatRateBps: nextVatRate,
          recargoRateBps: input.recargoRateBps,
          effectiveFrom: input.effectiveFrom ?? null,
          effectiveTo: input.effectiveTo ?? null,
          isActive: input.isActive ?? true,
          verificationStatus: input.verificationStatus,
          reason: (input.reason ?? '').trim(),
          updatedByStaffId: actor.staffId,
          updatedByEmail: actor.email,
          createdAt: now,
          updatedAt: now,
        };
        productOverridesList.unshift(saved);
      }

      shopTaxConfig.configVersion += 1;
      shopTaxConfig.updatedAt = now;

      recordTaxHistoryInMemory({
        changeType: 'product_override_upsert',
        targetId: String(productId),
        previousState: previous as unknown as Record<string, unknown> | null,
        newState: { ...saved } as unknown as Record<string, unknown>,
        reason: input.reason || `Product #${productId} (${product.name}) tax override saved`,
        effectiveDate: saved.effectiveFrom ?? now,
        actor,
      });

      return { ...saved };
    },

    deleteProductTaxOverride: async (productId: number, actor) => {
      const idx = productOverridesList.findIndex((o) => o.productId === productId);
      if (idx === -1) return false;
      const [removed] = productOverridesList.splice(idx, 1);
      const now = nowIso();
      shopTaxConfig.configVersion += 1;
      shopTaxConfig.updatedAt = now;
      recordTaxHistoryInMemory({
        changeType: 'product_override_delete',
        targetId: String(productId),
        previousState: removed as unknown as Record<string, unknown>,
        newState: { deleted: true, productId },
        reason: `Product #${productId} tax override removed`,
        effectiveDate: now,
        actor,
      });
      return true;
    },

    listTaxConfigurationHistory: async (limit = 100) =>
      taxHistoryList.slice(0, Math.min(500, Math.max(1, limit))).map((h) => structuredClone(h)),

    computeLiveSaleTaxIfActive: async (params): Promise<SaleTaxSnapshot | null> => {
      if (shopTaxConfig.regime === 'not_confirmed' || !shopTaxConfig.liveCheckoutTaxEnabled) {
        return null;
      }
      const asOfIso = params.asOfIso ?? nowIso();
      const prodById = new Map(productsList.map((p) => [p.id, p]));
      const catById = new Map(categoriesList.map((c) => [c.id, c]));
      const catByName = new Map(categoriesList.map((c) => [c.name.trim().toLowerCase(), c]));
      const overrideByProduct = new Map(productOverridesList.map((o) => [o.productId, o]));

      try {
        return calculateSaleTax({
          regime: shopTaxConfig.regime,
          taxConfigVersion: shopTaxConfig.configVersion,
          priceInputMode: shopTaxConfig.priceInputMode,
          calculatedAt: asOfIso,
          cartDiscountCents: params.cartDiscountCents ?? 0,
          includeRecargoOnSale: Boolean(params.includeRecargoOnSale),
          lines: params.items.map((item) => {
            const prod = prodById.get(item.productId);
            if (!prod) {
              throw new DomainConflictError(
                `Product #${item.productId} not found.`,
                'PRODUCT_NOT_FOUND',
                404
              );
            }
            const cat =
              (prod.categoryId !== null && prod.categoryId !== undefined
                ? catById.get(prod.categoryId)
                : undefined) ??
              catByName.get(prod.category.trim().toLowerCase()) ??
              null;
            const classification = resolveProductTaxClassification({
              product: prod,
              category: cat,
              productOverride: overrideByProduct.get(prod.id) ?? null,
              asOfIso,
            });
            return {
              productId: prod.id,
              quantity: item.quantity,
              unitPriceCents: item.unitPriceCents,
              lineDiscountCents: item.lineDiscountCents ?? 0,
              classification,
            };
          }),
        });
      } catch (err) {
        if (err instanceof TaxCalculationError) {
          throw new DomainConflictError(err.message, err.code, 422);
        }
        throw err;
      }
    },

    listSupplierPurchases: async () =>
      supplierPurchasesList.map((p) => structuredClone(p)),

    createSupplierPurchase: async (input, actor) => {
      const idempotencyKey = input.idempotencyKey?.trim() || null;
      if (idempotencyKey) {
        const existing = supplierPurchasesList.find((p) => p.idempotencyKey === idempotencyKey);
        if (existing) {
          return { purchase: structuredClone(existing), idempotentReplay: true };
        }
      }

      const normTaxId = input.supplierTaxId.trim().toUpperCase();
      const normInvNo = input.supplierInvoiceNumber.trim().toUpperCase();
      if (
        supplierPurchasesList.some(
          (p) =>
            p.supplierTaxId.toUpperCase() === normTaxId &&
            p.supplierInvoiceNumber.toUpperCase() === normInvNo
        )
      ) {
        throw new DomainConflictError(
          `Supplier invoice "${normInvNo}" for NIF/CIF "${normTaxId}" has already been recorded.`,
          'DUPLICATE_SUPPLIER_INVOICE',
          409
        );
      }

      const computedLines = input.lines.map((line) => {
        let calc;
        try {
          calc = calculateSupplierPurchaseLine({
            quantity: line.quantity,
            unitCostCents: line.unitCostCents,
            vatRateBps: line.vatRateBps,
            recargoApplicable: line.recargoApplicable,
            recargoRateBps: line.recargoRateBps,
            printedTaxableBaseCents: line.printedTaxableBaseCents,
            printedVatCents: line.printedVatCents,
            printedRecargoCents: line.printedRecargoCents,
            printedLineTotalCents: line.printedLineTotalCents,
          });
        } catch (err) {
          if (err instanceof TaxCalculationError) {
            throw new DomainConflictError(err.message, err.code, 400);
          }
          throw err;
        }
        return {
          id: nextSupplierPurchaseItemId++,
          purchaseId: nextSupplierPurchaseId,
          productId: line.productId ?? null,
          description: line.description.trim(),
          sku: (line.sku ?? '').trim(),
          quantity: line.quantity,
          unitCostCents: line.unitCostCents,
          taxableBaseCents: calc.taxableBaseCents,
          vatRateBps: line.vatRateBps,
          vatCents: calc.vatCents,
          recargoApplicable: line.recargoApplicable,
          recargoRateBps: line.recargoApplicable ? (line.recargoRateBps ?? 0) : 0,
          recargoCents: calc.recargoCents,
          lineTotalCents: calc.lineTotalCents,
          calculatedVatCents: calc.calculatedVatCents,
          calculatedRecargoCents: calc.calculatedRecargoCents,
          calculatedLineTotalCents: calc.calculatedLineTotalCents,
          reconciliationVarianceCents: calc.reconciliationVarianceCents,
        };
      });

      const taxableBaseCents = computedLines.reduce((s, l) => s + l.taxableBaseCents, 0);
      const totalVatCents = computedLines.reduce((s, l) => s + l.vatCents, 0);
      const totalRecargoCents = computedLines.reduce((s, l) => s + l.recargoCents, 0);
      const totalCostCents = computedLines.reduce((s, l) => s + l.lineTotalCents, 0);

      const defaultDeductibility: SupplierVatDeductibilityStatus =
        shopTaxConfig.regime === 'recargo_de_equivalencia'
          ? 'non_deductible'
          : 'pending_review';

      const id = nextSupplierPurchaseId++;
      const now = nowIso();
      const record: SupplierPurchaseRecord = {
        id,
        shopId: shop.id,
        idempotencyKey,
        supplierId: input.supplierId ?? null,
        supplierName: input.supplierName.trim(),
        supplierTaxId: normTaxId,
        supplierAddress: (input.supplierAddress ?? '').trim(),
        supplierInvoiceNumber: normInvNo,
        invoiceDate: new Date(input.invoiceDate).toISOString(),
        currencyCode: 'EUR',
        taxableBaseCents,
        totalVatCents,
        totalRecargoCents,
        totalCostCents,
        vatDeductibleStatus: input.vatDeductibleStatus ?? defaultDeductibility,
        paymentStatus: input.paymentStatus ?? 'unpaid',
        documentReference: (input.documentReference ?? '').trim(),
        notes: (input.notes ?? '').trim(),
        recordedByStaffId: actor.staffId,
        recordedByEmail: actor.email,
        lines: computedLines.map((l) => ({ ...l, purchaseId: id })),
        createdAt: now,
        updatedAt: now,
      };
      supplierPurchasesList.unshift(record);
      return { purchase: structuredClone(record), idempotentReplay: false };
    },

    updateSupplierPurchaseStatus: async (purchaseId, input) => {
      const found = supplierPurchasesList.find((p) => p.id === purchaseId);
      if (!found) return null;
      if (input.paymentStatus !== undefined) found.paymentStatus = input.paymentStatus;
      if (input.vatDeductibleStatus !== undefined) {
        found.vatDeductibleStatus = input.vatDeductibleStatus;
      }
      found.updatedAt = nowIso();
      return structuredClone(found);
    },

    listInvoices: async () => invoicesList.map((i) => structuredClone(i)),

    getInvoiceById: async (invoiceId) => {
      const found = invoicesList.find((i) => i.id === invoiceId);
      return found ? structuredClone(found) : null;
    },

    issueFullInvoice: async (input, actor) => {
      if (shopTaxConfig.regime === 'not_confirmed' || !shopTaxConfig.invoicingEnabled) {
        throw new DomainConflictError(
          'Full invoice issuance is disabled until the OWNER confirms the Spanish VAT regime, enables invoicing, and completes seller fiscal details.',
          'INVOICING_NOT_ACTIVATED',
          409
        );
      }
      if (
        !shopTaxConfig.sellerLegalName.trim() ||
        !shopTaxConfig.sellerTaxId.trim() ||
        !shopTaxConfig.sellerAddressLine.trim() ||
        !shopTaxConfig.sellerCity.trim() ||
        !shopTaxConfig.sellerPostalCode.trim()
      ) {
        throw new DomainConflictError(
          'Complete seller legal details (legal name, Spanish NIF/CIF, street address, city, and postal code) are required before issuing a full invoice.',
          'INCOMPLETE_SELLER_FISCAL_PROFILE',
          400
        );
      }

      const idempotencyKey = input.idempotencyKey?.trim() || null;
      const series = (
        input.invoiceSeries?.trim() ||
        shopTaxConfig.defaultInvoiceSeries ||
        'F'
      ).toUpperCase();
      const invoiceDate = input.invoiceDate ? new Date(input.invoiceDate) : new Date();
      const invoiceDateIso = invoiceDate.toISOString();

      return withInvoiceSeriesLock(series, async () => {
        if (idempotencyKey) {
          const existing = invoicesList.find((i) => i.idempotencyKey === idempotencyKey);
          if (existing) {
            return { invoice: structuredClone(existing), idempotentReplay: true };
          }
        }

        let saleNumberSnapshot = '';
        let snapshot: SaleTaxSnapshot;
        const lineMeta: Array<{ description: string; sku: string }> = [];
        const catById = new Map(categoriesList.map((c) => [c.id, c]));
        const catByName = new Map(categoriesList.map((c) => [c.name.trim().toLowerCase(), c]));
        const overrideByProduct = new Map(productOverridesList.map((o) => [o.productId, o]));

        if (input.saleId) {
          const sale = salesList.find((s) => s.id === input.saleId);
          if (!sale) {
            throw new DomainConflictError(`Sale #${input.saleId} not found.`, 'SALE_NOT_FOUND', 404);
          }
          if (sale.status !== 'completed') {
            throw new DomainConflictError(
              'Full invoices can only be issued for completed sales.',
              'SALE_NOT_COMPLETED',
              409
            );
          }
          const existingSaleInvoice = invoicesList.find(
            (i) => i.saleId === sale.id && i.invoiceType === 'full'
          );
          if (existingSaleInvoice) {
            throw new DomainConflictError(
              `Sale ${sale.saleNumber} already has full invoice ${existingSaleInvoice.invoiceNumber}. Issue a rectificative invoice to make corrections.`,
              'SALE_ALREADY_INVOICED',
              409
            );
          }
          saleNumberSnapshot = sale.saleNumber;
          for (const item of sale.items) {
            lineMeta.push({ description: item.productNameSnapshot, sku: item.skuSnapshot });
          }
          const existingSnapshot = extractSaleTaxSnapshot(sale);
          if (existingSnapshot) {
            snapshot = existingSnapshot;
          } else {
            try {
              snapshot = calculateSaleTax({
                regime: shopTaxConfig.regime,
                taxConfigVersion: shopTaxConfig.configVersion,
                priceInputMode: shopTaxConfig.priceInputMode,
                calculatedAt: invoiceDateIso,
                cartDiscountCents: 0,
                includeRecargoOnSale: Boolean(input.includeRecargo),
                lines: sale.items.map((item) => {
                  const prod = productsList.find((p) => p.id === item.productId);
                  const cat = prod
                    ? (prod.categoryId ? catById.get(prod.categoryId) : undefined) ??
                      catByName.get(prod.category.trim().toLowerCase()) ??
                      null
                    : null;
                  const classification = prod
                    ? resolveProductTaxClassification({
                        product: prod,
                        category: cat,
                        productOverride: overrideByProduct.get(prod.id) ?? null,
                        asOfIso: invoiceDateIso,
                      })
                    : {
                        productId: item.productId,
                        source: 'unverified' as const,
                        verified: false,
                        taxTreatment: 'unclassified' as const,
                        vatRateBps: null,
                        recargoRateBps: null,
                        effectiveFrom: null,
                        effectiveTo: null,
                        categoryId: null,
                        categoryName: null,
                        overrideId: null,
                        rejectionReason: 'Product record missing for tax classification.',
                      };
                  return {
                    productId: item.productId,
                    quantity: item.quantity,
                    unitPriceCents: item.unitPriceCents,
                    classification,
                  };
                }),
              });
            } catch (err) {
              if (err instanceof TaxCalculationError) {
                throw new DomainConflictError(err.message, err.code, 422);
              }
              throw err;
            }
          }
          if (snapshot.totalPayableCents !== sale.totalCents) {
            throw new DomainConflictError(
              `Invoice total (${snapshot.totalPayableCents}c) does not reconcile with completed sale total (${sale.totalCents}c).`,
              'INVOICE_SALE_TOTAL_MISMATCH',
              409
            );
          }
        } else {
          if (!input.lines || input.lines.length === 0) {
            throw new DomainConflictError(
              'Either saleId or at least one invoice line is required.',
              'INVOICE_LINES_REQUIRED',
              400
            );
          }
          try {
            snapshot = calculateSaleTax({
              regime: shopTaxConfig.regime,
              taxConfigVersion: shopTaxConfig.configVersion,
              priceInputMode: shopTaxConfig.priceInputMode,
              calculatedAt: invoiceDateIso,
              cartDiscountCents: input.cartDiscountCents ?? 0,
              includeRecargoOnSale: Boolean(input.includeRecargo),
              lines: input.lines.map((line) => {
                const prod = productsList.find((p) => p.id === line.productId);
                if (!prod) {
                  throw new DomainConflictError(
                    `Product #${line.productId} not found.`,
                    'PRODUCT_NOT_FOUND',
                    404
                  );
                }
                lineMeta.push({
                  description: line.description?.trim() || prod.name,
                  sku: prod.sku,
                });
                const cat =
                  (prod.categoryId ? catById.get(prod.categoryId) : undefined) ??
                  catByName.get(prod.category.trim().toLowerCase()) ??
                  null;
                const classification = resolveProductTaxClassification({
                  product: prod,
                  category: cat,
                  productOverride: overrideByProduct.get(prod.id) ?? null,
                  asOfIso: invoiceDateIso,
                });
                return {
                  productId: prod.id,
                  quantity: line.quantity,
                  unitPriceCents: line.unitPriceCents ?? prod.unitPriceCents,
                  lineDiscountCents: line.lineDiscountCents ?? 0,
                  classification,
                };
              }),
            });
          } catch (err) {
            if (err instanceof TaxCalculationError) {
              throw new DomainConflictError(err.message, err.code, 422);
            }
            throw err;
          }
        }

        // Simulate slight async wait inside lock to verify concurrent Promise.all numbering tests
        await new Promise((resolve) => setTimeout(resolve, 2));

        const nextSeq = (invoiceSequenceMap.get(series) ?? 0) + 1;
        invoiceSequenceMap.set(series, nextSeq);
        const invoiceNumber = `${series}-${invoiceDate.getUTCFullYear()}-${String(nextSeq).padStart(6, '0')}`;

        const invoiceLines: InvoiceLineSnapshot[] = snapshot.lines.map((l, idx) => ({
          productId: l.productId,
          description: lineMeta[idx]?.description ?? `Product #${l.productId}`,
          sku: lineMeta[idx]?.sku ?? '',
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          discountCents: l.lineDiscountCents + l.allocatedCartDiscountCents,
          taxTreatment: l.taxTreatment,
          vatRateBps: l.vatRateBps,
          recargoRateBps: l.recargoRateBps,
          taxableBaseCents: l.taxableBaseCents,
          vatCents: l.vatCents,
          recargoCents: l.recargoCents,
          lineTotalCents: l.totalLineCents,
        }));

        const sellerAddress = [
          shopTaxConfig.sellerAddressLine || shop.addressLine,
          shopTaxConfig.sellerPostalCode || shop.postalCode,
          shopTaxConfig.sellerCity || shop.city,
        ]
          .filter((p) => p && p.trim().length > 0)
          .join(', ');

        const record: FullInvoiceRecord = {
          id: nextInvoiceId++,
          shopId: shop.id,
          invoiceSeries: series,
          sequenceNumber: nextSeq,
          invoiceNumber,
          invoiceType: 'full',
          status: 'issued',
          idempotencyKey,
          saleId: input.saleId ?? null,
          saleNumberSnapshot,
          originalInvoiceId: null,
          originalInvoiceNumber: null,
          refundId: null,
          correctionReason: '',
          invoiceDate: invoiceDateIso,
          sellerLegalName: shopTaxConfig.sellerLegalName,
          sellerTaxId: shopTaxConfig.sellerTaxId,
          sellerAddress,
          customerLegalName: input.customerLegalName.trim(),
          customerTaxId: (input.customerTaxId ?? '').trim().toUpperCase(),
          customerBillingAddress: (input.customerBillingAddress ?? '').trim(),
          currencyCode: 'EUR',
          taxConfigVersion: snapshot.taxConfigVersion,
          taxRegimeSnapshot: snapshot.regime,
          subtotalCents: snapshot.grossTotalCents,
          discountCents: snapshot.totalDiscountCents,
          taxableBaseCents: snapshot.taxableBaseCents,
          totalVatCents: snapshot.totalVatCents,
          totalRecargoCents: snapshot.totalRecargoCents,
          totalPayableCents: snapshot.totalPayableCents,
          vatBreakdown: snapshot.breakdownByRate,
          lines: invoiceLines,
          verifactuMetadata: PHASE_01_VERIFACTU_METADATA,
          issuedByStaffId: actor.staffId,
          issuedByEmail: actor.email,
          createdAt: nowIso(),
        };

        invoicesList.unshift(record);
        return { invoice: structuredClone(record), idempotentReplay: false };
      });
    },

    issueCorrectionInvoice: async (originalInvoiceId, input, actor) => {
      if (shopTaxConfig.regime === 'not_confirmed' || !shopTaxConfig.invoicingEnabled) {
        throw new DomainConflictError(
          'Rectificative invoice issuance is disabled until the OWNER confirms the Spanish VAT regime and enables invoicing.',
          'INVOICING_NOT_ACTIVATED',
          409
        );
      }
      if (
        !shopTaxConfig.sellerLegalName.trim() ||
        !shopTaxConfig.sellerTaxId.trim() ||
        !shopTaxConfig.sellerAddressLine.trim() ||
        !shopTaxConfig.sellerCity.trim() ||
        !shopTaxConfig.sellerPostalCode.trim()
      ) {
        throw new DomainConflictError(
          'Complete seller legal details (legal name, Spanish NIF/CIF, street address, city, and postal code) are required before issuing a rectificative invoice.',
          'INCOMPLETE_SELLER_FISCAL_PROFILE',
          400
        );
      }

      const idempotencyKey = input.idempotencyKey?.trim() || null;
      const series = (
        input.invoiceSeries?.trim() ||
        shopTaxConfig.rectificativeInvoiceSeries ||
        'R'
      ).toUpperCase();
      const invoiceDate = input.invoiceDate ? new Date(input.invoiceDate) : new Date();

      return withInvoiceSeriesLock(series, async () => {
        if (idempotencyKey) {
          const existing = invoicesList.find((i) => i.idempotencyKey === idempotencyKey);
          if (existing) {
            return { invoice: structuredClone(existing), idempotentReplay: true };
          }
        }

        const orig = invoicesList.find((i) => i.id === originalInvoiceId);
        if (!orig) {
          throw new DomainConflictError('Original invoice not found.', 'INVOICE_NOT_FOUND', 404);
        }
        if (orig.invoiceType === 'rectificative') {
          throw new DomainConflictError(
            'Cannot issue a rectificative invoice against another rectificative invoice. Reference the original full invoice instead.',
            'CANNOT_RECTIFY_RECTIFICATIVE',
            409
          );
        }

        const nextSeq = (invoiceSequenceMap.get(series) ?? 0) + 1;
        invoiceSequenceMap.set(series, nextSeq);
        const invoiceNumber = `${series}-${invoiceDate.getUTCFullYear()}-${String(nextSeq).padStart(6, '0')}`;

        const negatedLines: InvoiceLineSnapshot[] = orig.lines.map((l) => ({
          ...l,
          taxableBaseCents: -Math.abs(l.taxableBaseCents),
          vatCents: -Math.abs(l.vatCents),
          recargoCents: -Math.abs(l.recargoCents),
          lineTotalCents: -Math.abs(l.lineTotalCents),
        }));

        const negatedBreakdown: TaxRateBucketBreakdown[] = orig.vatBreakdown.map((b) => ({
          ...b,
          grossBeforeDiscountCents: -Math.abs(b.grossBeforeDiscountCents),
          taxableBaseCents: -Math.abs(b.taxableBaseCents),
          vatCents: -Math.abs(b.vatCents),
          recargoCents: -Math.abs(b.recargoCents),
          totalCents: -Math.abs(b.totalCents),
        }));

        const record: FullInvoiceRecord = {
          id: nextInvoiceId++,
          shopId: shop.id,
          invoiceSeries: series,
          sequenceNumber: nextSeq,
          invoiceNumber,
          invoiceType: 'rectificative',
          status: 'issued',
          idempotencyKey,
          saleId: orig.saleId,
          saleNumberSnapshot: orig.saleNumberSnapshot,
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          refundId: input.refundId ?? null,
          correctionReason: input.correctionReason.trim(),
          invoiceDate: invoiceDate.toISOString(),
          sellerLegalName: orig.sellerLegalName,
          sellerTaxId: orig.sellerTaxId,
          sellerAddress: orig.sellerAddress,
          customerLegalName: orig.customerLegalName,
          customerTaxId: orig.customerTaxId,
          customerBillingAddress: orig.customerBillingAddress,
          currencyCode: 'EUR',
          taxConfigVersion: orig.taxConfigVersion,
          taxRegimeSnapshot: orig.taxRegimeSnapshot,
          subtotalCents: -Math.abs(orig.subtotalCents),
          discountCents: 0,
          taxableBaseCents: -Math.abs(orig.taxableBaseCents),
          totalVatCents: -Math.abs(orig.totalVatCents),
          totalRecargoCents: -Math.abs(orig.totalRecargoCents),
          totalPayableCents: -Math.abs(orig.totalPayableCents),
          vatBreakdown: negatedBreakdown,
          lines: negatedLines,
          verifactuMetadata: PHASE_01_VERIFACTU_METADATA,
          issuedByStaffId: actor.staffId,
          issuedByEmail: actor.email,
          createdAt: nowIso(),
        };

        invoicesList.unshift(record);
        return { invoice: structuredClone(record), idempotentReplay: false };
      });
    },

    getSpanishTaxReport: async (params = {}) => {
      return buildSpanishTaxReport({
        regime: shopTaxConfig.regime,
        liveCheckoutTaxEnabled: shopTaxConfig.liveCheckoutTaxEnabled,
        sales: salesList.map(cloneSale),
        refunds: refundsList.map((r) => structuredClone(r)),
        supplierPurchases: supplierPurchasesList.map((p) => structuredClone(p)),
        products: productsList.map((p) => ({ ...p })),
        categories: categoriesList.map((c) => ({ ...c })),
        productOverrides: productOverridesList.map((o) => ({ ...o })),
        dateFrom: params.dateFrom ?? null,
        dateTo: params.dateTo ?? null,
      });
    },
  };

  return { repos, logs };
}

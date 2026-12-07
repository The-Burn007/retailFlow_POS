export type SupportedLocale = 'es' | 'en';

export type StaffRole = 'owner' | 'manager' | 'cashier';

export type PaymentMethod = 'cash' | 'external_card_terminal' | 'split';

export type PaymentLegMethod = 'cash' | 'card';

export type CardAdapterId =
  | 'cash_drawer'
  | 'external_bank_terminal'
  | 'dev_simulated_card';

export type PaymentAttemptStatus =
  | 'pending'
  | 'approved'
  | 'declined'
  | 'cancelled'
  | 'unknown';

export type SaleStatus =
  | 'open'
  | 'pending_payment'
  | 'payment_uncertain'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type TerminalStatus = 'active' | 'inactive';

export type UnitOfMeasure = 'unit' | 'kg' | 'g' | 'l' | 'ml' | 'm' | 'pack' | 'box';

export type StockMovementType =
  | 'initial'
  | 'addition'
  | 'reduction'
  | 'adjustment'
  | 'stock_count'
  | 'damage'
  | 'sale'
  | 'return_restock';

/**
 * Reserved structural slot for future Spanish fiscalisation & VAT compliance.
 * Intentionally unimplemented in Phase 1 (always null; no default VAT rates).
 */
export interface FiscalMetadataSlot {
  readonly schemaVersion?: string;
  readonly reservedNote?: string;
}

/**
 * Reserved structural slot on sales for future financial & tax breakdown snapshots.
 * Strictly null in Phase 1; populated only when a future tax module is introduced.
 */
export interface FinancialBreakdownSnapshotSlot {
  readonly schemaVersion?: string;
  readonly reservedNote?: string;
}

export interface ShopProfile {
  id: number;
  name: string;
  addressLine: string;
  city: string;
  postalCode: string;
  countryCode: string;
  currencyCode: 'EUR';
  defaultLocale: SupportedLocale;
  receiptFooter: string;
  fiscalConfigReserved: FiscalMetadataSlot | null;
  createdAt: string;
  updatedAt: string;
}

export interface TerminalDeviceRegistration {
  assignedPrinterAdapterId: string | null;
  assignedPrinterName: string | null;
  printerManufacturer: string | null;
  printerModel: string | null;
  scannerManufacturer: string | null;
  scannerModel: string | null;
  cashDrawerAdapterId: string | null;
  cashDrawerEnabled: boolean;
  cardAdapterId: Exclude<CardAdapterId, 'cash_drawer'>;
  cardTerminalManufacturer: string | null;
  cardTerminalModel: string | null;
}

export interface TerminalRecord {
  id: number;
  shopId: number;
  code: string;
  name: string;
  status: TerminalStatus;
  barcodeInputMode: 'keyboard_wedge' | 'manual';
  receiptPrinterProfile: 'escpos_80mm_unconfigured' | 'browser_print_preview';
  cardTerminalMode: 'external_bank_terminal';
  deviceRegistration?: TerminalDeviceRegistration;
  createdAt: string;
  updatedAt: string;
}

export interface StaffMember {
  id: number;
  uid: string;
  shopId: number | null;
  email: string;
  displayName: string;
  role: StaffRole;
  preferredLocale: SupportedLocale;
  isActive: boolean;
  mustChangePassword: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionInfo {
  id: number;
  expiresAt: string;
  terminalId: number | null;
}

export interface ActivityLogRecord {
  id: number;
  shopId: number | null;
  actorStaffId: number | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown> | null;
  ipAddress: string;
  createdAt: string;
}

export interface CategoryRecord {
  id: number;
  shopId: number;
  parentId: number | null;
  name: string;
  slug: string;
  description: string;
  isActive: boolean;
  /** Phase 01 optional Spanish category-level VAT metadata (defaults to unclassified/unverified). */
  taxTreatment?: import('./tax-types.ts').TaxTreatment;
  vatRateBps?: number | null;
  recargoRateBps?: number | null;
  taxEffectiveFrom?: string | null;
  taxEffectiveTo?: string | null;
  taxVerificationStatus?: import('./tax-types.ts').TaxVerificationStatus;
  taxUpdatedAt?: string | null;
  taxUpdatedByStaffId?: number | null;
  taxUpdatedByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierRecord {
  id: number;
  shopId: number;
  code: string;
  name: string;
  taxId?: string;
  addressLine?: string;
  postalCode?: string;
  contactName: string;
  email: string;
  phone: string;
  city: string;
  notes: string;
  leadTimeDays: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductVariationRecord {
  id: number;
  shopId: number;
  productId: number;
  name: string;
  sku: string;
  barcode: string | null;
  attributes: Record<string, string>;
  purchasePriceCents: number;
  sellingPriceCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductRecord {
  id: number;
  /** Stable immutable identifier preserved across SKU renames for future tax/fiscal joins. */
  stableUid?: string;
  shopId: number;
  sku: string;
  barcode: string | null;
  name: string;
  description?: string;
  category: string;
  categoryId?: number | null;
  subcategory?: string;
  subcategoryId?: number | null;
  supplierId?: number | null;
  supplierName?: string;
  /** Tax-agnostic acquisition cost in integer EUR cents. */
  purchasePriceCents?: number;
  /** Tax-agnostic selling price in integer EUR cents. */
  unitPriceCents: number;
  unitOfMeasure?: UnitOfMeasure;
  imageUrl?: string | null;
  stockQuantity: number;
  damagedQuantity?: number;
  lowStockThreshold: number;
  isActive: boolean;
  /** Optimistic concurrency version incremented on every authoritative update. */
  version?: number;
  lastCountedAt?: string | null;
  variations?: ProductVariationRecord[];
  /** Reserved for future tax profile association; strictly null in Phase 1. */
  taxProfileRef: string | null;
  createdAt: string;
  updatedAt: string;
  /** Client-only marker for offline-queued records not yet confirmed by PostgreSQL. */
  pendingSync?: boolean;
}

export interface StockMovementRecord {
  id: number;
  shopId: number;
  productId: number;
  productName: string;
  productSku: string;
  variationId: number | null;
  movementType: StockMovementType;
  quantityDelta: number;
  quantityBefore: number;
  quantityAfter: number;
  unitCostCentsSnapshot: number;
  reason: string;
  reference: string;
  actorStaffId: number | null;
  actorEmail: string;
  createdAt: string;
}

export interface StockValuationSummary {
  totalSkus: number;
  activeSkus: number;
  totalUnitsOnHand: number;
  totalDamagedUnits: number;
  lowStockCount: number;
  outOfStockCount: number;
  totalCostValuationCents: number;
  totalRetailValuationCents: number;
  potentialGrossMarginCents: number;
}

export interface StockCountItemRecord {
  id: number;
  productId: number;
  productName: string;
  productSku: string;
  expectedQuantity: number;
  countedQuantity: number;
  varianceQuantity: number;
  notes: string;
}

export interface StockCountRecord {
  id: number;
  shopId: number;
  referenceCode: string;
  status: 'completed';
  notes: string;
  totalItemsCounted: number;
  totalVarianceUnits: number;
  actorStaffId: number | null;
  actorEmail: string;
  countedAt: string;
  items?: StockCountItemRecord[];
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CsvImportRowError {
  rowNumber: number;
  sku: string;
  message: string;
}

export interface CsvImportResult {
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errors: CsvImportRowError[];
}

export interface DashboardSummary {
  totalSalesCents: number;
  totalRefundsCents?: number;
  netSalesCents?: number;
  salesCount: number;
  refundsCount?: number;
  averageTicketCents?: number;
  cashSalesCents?: number;
  cardSalesCents?: number;
  activeProductsCount: number;
  lowStockCount: number;
  outOfStockCount?: number;
  inventoryCostValueCents?: number;
  inventoryRetailValueCents?: number;
  activeTerminalsCount: number;
  activeStaffCount: number;
  openShiftsCount?: number;
  openShiftExpectedCashCents?: number;
  monthlySeries: Array<{
    monthKey: string;
    totalCents: number;
    refundsCents?: number;
    netCents?: number;
    salesCount: number;
  }>;
  topProducts: Array<{
    productId: number;
    name: string;
    sku: string;
    unitsSold: number;
    revenueCents: number;
  }>;
  categoryBreakdown?: Array<{
    category: string;
    unitsSold: number;
    revenueCents: number;
    sharePct: number;
  }>;
  recentSales?: Array<{
    id: number;
    saleNumber: string;
    cashierName: string;
    terminalCode: string;
    paymentMethod: PaymentMethod;
    totalCents: number;
    refundedCents: number;
    status: SaleStatus;
    occurredAt: string;
  }>;
}

export interface SaleItemRecord {
  id: number;
  saleId: number;
  productId: number;
  productStableUidSnapshot: string | null;
  productNameSnapshot: string;
  skuSnapshot: string;
  barcodeSnapshot: string | null;
  unitOfMeasureSnapshot: UnitOfMeasure;
  variationId: number | null;
  variationNameSnapshot: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  /** Reserved for future per-line tax breakdown; strictly null in Phase 1. */
  taxAllocationSnapshot: Record<string, unknown> | null;
}

export interface SalePaymentRecord {
  id: number;
  shopId: number;
  saleId: number;
  idempotencyKey: string;
  method: PaymentLegMethod;
  adapterId: CardAdapterId;
  status: PaymentAttemptStatus;
  amountCents: number;
  tenderedCents: number | null;
  changeDueCents: number | null;
  providerReference: string;
  failureReason: string;
  isSimulated: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SaleRecord {
  id: number;
  shopId: number;
  saleNumber: string;
  clientSaleUuid: string;
  terminalId: number;
  terminalCodeSnapshot: string;
  staffUserId: number;
  cashierNameSnapshot: string;
  status: SaleStatus;
  currencyCode: 'EUR';
  subtotalCents: number;
  totalCents: number;
  paidCents: number;
  remainingDueCents: number;
  paymentMethod: PaymentMethod;
  cashTenderedCents: number | null;
  changeDueCents: number | null;
  externalCardReference: string | null;
  cancellationReason: string;
  /** Reserved for future financial & tax breakdown snapshots; strictly null in Phase 1. */
  financialBreakdownSnapshot: FinancialBreakdownSnapshotSlot | null;
  /** Reserved for future Spanish fiscal metadata; strictly null in Phase 1. */
  fiscalMetadata: FiscalMetadataSlot | null;
  items: SaleItemRecord[];
  payments: SalePaymentRecord[];
  occurredAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  syncedAt: string;
  originDeviceId?: string | null;
  localReceiptRef?: string | null;
  createdOffline?: boolean;
  syncOperationId?: string | null;
  idempotentReplay?: boolean;
  refundedCents?: number;
  netTotalCents?: number;
  refundStatus?: 'none' | 'partially_refunded' | 'refunded';
  refunds?: RefundRecord[];
}

export interface SuspendedSaleItemSnapshot {
  productId: number;
  variationId?: number | null;
  sku: string;
  barcode: string | null;
  name: string;
  unitPriceCents: number;
  quantity: number;
}

export interface SuspendedSaleRecord {
  id: number;
  shopId: number;
  terminalId: number;
  terminalCodeSnapshot: string;
  staffUserId: number;
  cashierNameSnapshot: string;
  referenceCode: string;
  label: string;
  items: SuspendedSaleItemSnapshot[];
  subtotalCents: number;
  status: 'suspended' | 'resumed' | 'discarded';
  createdAt: string;
  updatedAt: string;
}

export type OfflineQueueItemStatus =
  | 'pending'
  | 'in_flight'
  | 'failed'
  | 'conflict'
  | 'dead_letter';

export interface OfflineQueueItem {
  /** Unique durable operation identifier (persisted before dispatch for idempotent sync). */
  id: string;
  /** Alias matching id for explicit server acknowledgement lookups. */
  operationId?: string;
  entity:
    | 'product'
    | 'shop'
    | 'terminal'
    | 'print_job'
    | 'hardware_audit'
    | 'cash_sale'
    | 'sale'
    | 'card_payment'
    | 'cash_drawer_pulse'
    | (string & {});
  operation: 'create' | 'update' | 'delete' | (string & {});
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  status?: OfflineQueueItemStatus;
  lastAttemptAt?: string | null;
  /** ISO timestamp before which automatic retry waits (exponential backoff + jitter). */
  nextRetryAt?: string | null;
  /** Lease token written before network dispatch to detect crash-interrupted syncs. */
  leaseId?: string | null;
  /** Originating cryptographic device ID. */
  deviceId?: string | null;
  maxAttempts?: number;
}

export interface OfflinePrintJobRecord {
  id: string;
  saleNumber: string;
  adapterId: string | null;
  receiptPayload: Record<string, unknown>;
  status: 'pending' | 'printed' | 'failed' | 'dead_letter';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineHardwareAuditRecord {
  id: string;
  action: string;
  targetType: 'printer' | 'cash_drawer' | 'barcode_scanner' | 'payment_terminal' | 'terminal';
  targetId: string;
  reason: string;
  saleNumber: string | null;
  actorStaffId: number | null;
  actorEmail: string;
  actorRole: string;
  metadata: Record<string, unknown> | null;
  status: 'pending' | 'synced' | 'failed' | 'dead_letter';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Local workstation mirror of terminal-to-device assignments persisted in IndexedDB.
 * NEVER stores sensitive payment terminal API keys, merchant secrets, or credentials,
 * and NEVER overrides authoritative server RBAC permissions.
 */
export interface LocalDeviceRegistrationRecord {
  terminalCode: string;
  terminalId: number | null;
  selectedPrinterAdapterId: string | null;
  assignedPrinterName: string | null;
  printerManufacturer: string | null;
  printerModel: string | null;
  barcodeInputMode: 'keyboard_wedge' | 'manual';
  scannerManufacturer: string | null;
  scannerModel: string | null;
  cashDrawerAdapterId: string | null;
  cashDrawerEnabled: boolean;
  selectedCardAdapterId: Exclude<CardAdapterId, 'cash_drawer'>;
  cardTerminalManufacturer: string | null;
  cardTerminalModel: string | null;
  updatedAt: string;
}

/**
 * Locally persisted card-payment attempt state created BEFORE network dispatch.
 * Ensures retries reuse the exact same idempotencyKey and prevents accidental duplicate charges.
 * NEVER stores card numbers, PANs, or provider credentials.
 */
export interface PersistedCardPaymentAttempt {
  clientSaleUuid: string;
  saleId: number | null;
  idempotencyKey: string;
  method: 'card';
  adapterId: Exclude<CardAdapterId, 'cash_drawer'>;
  amountCents: number;
  providerReference: string;
  status: 'pending_dispatch' | 'pending' | 'unknown' | 'approved' | 'declined' | 'cancelled';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineCashSaleItemSnapshot {
  productId: number;
  variationId?: number | null;
  sku: string;
  barcode: string | null;
  name: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

/**
 * Durable offline cash transaction persisted locally (IndexedDB on web, SQLite on desktop)
 * before server synchronization. Preserves original local identifiers (`clientSaleUuid`,
 * `localReceiptRef`, `operationId`, `deviceId`) and strictly allows CASH only.
 */
export interface OfflineCashSaleRecord {
  clientSaleUuid: string;
  operationId: string;
  localReceiptRef: string;
  deviceId: string;
  terminalId: number | null;
  terminalCode: string;
  cashierStaffId: number | null;
  cashierName: string;
  currencyCode: 'EUR';
  paymentMethod: 'cash';
  subtotalCents: number;
  totalCents: number;
  cashTenderedCents: number;
  changeDueCents: number;
  items: OfflineCashSaleItemSnapshot[];
  occurredAt: string;
  syncStatus: 'pending_sync' | 'syncing' | 'synced' | 'conflict' | 'failed';
  serverSaleId: number | null;
  serverSaleNumber: string | null;
  serverAckId: string | null;
  conflictWarning: string | null;
  lastError: string | null;
  integritySeal?: string | null;
  /** Original tax config version & snapshot captured offline (never overwritten during sync). */
  taxConfigVersion?: number | null;
  taxSnapshot?: import('./tax-types.ts').SaleTaxSnapshot | null;
  syncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SyncOperationAckStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface SyncOperationAck {
  ackId: string;
  operationId: string;
  entity: string;
  operation: string;
  status: SyncOperationAckStatus;
  serverTime: string;
  resourceId: string | null;
  serverReference: string | null;
  conflictCode?: string | null;
  conflictReason?: string | null;
  warnings?: string[];
  serverSnapshot?: Record<string, unknown> | null;
  sale?: SaleRecord | null;
  product?: ProductRecord | null;
}

export interface OfflineConflictRecord {
  id: string;
  operationId: string;
  entity: string;
  operation: string;
  resourceRef: string;
  conflictCode: string;
  reason: string;
  localPayload: Record<string, unknown>;
  serverSnapshot: Record<string, unknown> | null;
  status: 'open' | 'resolved_keep_server' | 'resolved_acknowledged' | 'resolved_retried';
  resolutionNote: string | null;
  detectedAt: string;
  resolvedAt: string | null;
}

/**
 * Non-secret persistent workstation device identity.
 * Uses cryptographic key fingerprint / device UUID without storing credentials or bank secrets.
 */
export interface DeviceIdentityRecord {
  deviceId: string;
  fingerprint: string;
  platform: 'web' | 'desktop_sqlite';
  label: string;
  createdAt: string;
  lastVerifiedAt: string;
}

/**
 * Crash-recovery checkpoint for an active POS checkout cart.
 * Restored automatically if the browser tab or desktop app terminates unexpectedly.
 */
export interface CheckoutDraftCheckpoint {
  id: 'active_pos_cart';
  clientSaleUuid: string;
  terminalCode: string;
  checkoutMode: 'cash' | 'card' | 'split';
  cashTenderedRaw: string;
  lines: Array<{
    productId: number;
    sku: string;
    name: string;
    unitPriceCents: number;
    quantity: number;
  }>;
  updatedAt: string;
}

export type OfflineSyncEngineStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'degraded'
  | 'conflict';

// -----------------------------------------------------------------------------
// Management & Reporting Modules (Refunds, Cash Shifts, Reports — ZERO VAT/Tax)
// -----------------------------------------------------------------------------

export type RefundType = 'full' | 'partial';
export type RefundMethod = 'cash' | 'card_external';

export interface RefundItemRecord {
  id: number;
  refundId: number;
  saleItemId: number;
  productId: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  quantity: number;
  unitPriceCents: number;
  lineRefundCents: number;
  restocked: boolean;
}

export interface RefundRecord {
  id: number;
  shopId: number;
  refundNumber: string;
  saleId: number;
  saleNumberSnapshot: string;
  terminalId: number;
  terminalCodeSnapshot: string;
  cashShiftId: number | null;
  processedByStaffId: number;
  processedByName: string;
  authorizedByStaffId: number;
  authorizedByName: string;
  authorizedByRole: StaffRole;
  refundType: RefundType;
  refundMethod: RefundMethod;
  amountCents: number;
  reason: string;
  restockItems: boolean;
  providerReference: string;
  /** Reserved for future separate compliance module; strictly null in Phase 1. */
  fiscalMetadata: FiscalMetadataSlot | null;
  items: RefundItemRecord[];
  createdAt: string;
}

export type CashShiftStatus = 'open' | 'closed';
export type CashShiftMovementType = 'deposit' | 'withdrawal' | 'cash_refund';

export interface CashShiftMovementRecord {
  id: number;
  shopId: number;
  shiftId: number;
  movementType: CashShiftMovementType;
  amountCents: number;
  reason: string;
  referenceCode: string;
  relatedRefundId: number | null;
  actorStaffId: number;
  actorName: string;
  createdAt: string;
}

export interface CashShiftRecord {
  id: number;
  shopId: number;
  shiftCode: string;
  terminalId: number;
  terminalCodeSnapshot: string;
  openedByStaffId: number;
  openedByName: string;
  closedByStaffId: number | null;
  closedByName: string;
  status: CashShiftStatus;
  openingBalanceCents: number;
  cashSalesCents: number;
  cashDepositsCents: number;
  cashWithdrawalsCents: number;
  cashRefundsCents: number;
  expectedClosingCents: number;
  actualCashCountCents: number | null;
  varianceCents: number | null;
  openingNotes: string;
  closingNotes: string;
  openedAt: string;
  closedAt: string | null;
  movements: CashShiftMovementRecord[];
}

export type ReportGranularity = 'daily' | 'weekly' | 'monthly';

export type ReportCsvDataset =
  | 'sales_series'
  | 'product_performance'
  | 'category_performance'
  | 'cashier_performance'
  | 'refunds'
  | 'low_stock'
  | 'cash_shifts';

export interface SalesTimeSeriesBucket {
  periodKey: string;
  label: string;
  salesCount: number;
  grossSalesCents: number;
  refundsCount: number;
  refundsCents: number;
  netSalesCents: number;
  averageTicketCents: number;
}

export interface ProductPerformanceRow {
  productId: number;
  sku: string;
  name: string;
  category: string;
  unitsSold: number;
  unitsRefunded: number;
  netUnitsSold: number;
  grossRevenueCents: number;
  refundedCents: number;
  netRevenueCents: number;
  currentStock: number;
  lowStockThreshold: number;
}

export interface CategoryPerformanceRow {
  category: string;
  productCount: number;
  unitsSold: number;
  grossRevenueCents: number;
  refundedCents: number;
  netRevenueCents: number;
  sharePct: number;
}

export interface CashierPerformanceRow {
  staffUserId: number;
  cashierName: string;
  salesCount: number;
  grossSalesCents: number;
  cashSalesCents: number;
  cardSalesCents: number;
  refundsCount: number;
  refundsCents: number;
  netSalesCents: number;
  averageTicketCents: number;
}

export interface PaymentMethodBreakdown {
  cashCents: number;
  cashCount: number;
  cashSharePct: number;
  cardCents: number;
  cardCount: number;
  cardSharePct: number;
  splitSalesCount: number;
  totalCollectedCents: number;
}

export interface RefundReportSummary {
  totalRefundsCount: number;
  fullRefundsCount: number;
  partialRefundsCount: number;
  totalRefundedCents: number;
  cashRefundedCents: number;
  cardRefundedCents: number;
  recentRefunds: RefundRecord[];
}

export interface LowStockReportRow {
  productId: number;
  sku: string;
  name: string;
  category: string;
  supplierName: string;
  stockQuantity: number;
  lowStockThreshold: number;
  purchasePriceCents: number;
  unitPriceCents: number;
  deficitUnits: number;
}

export interface ReportsOverviewResponse {
  filters: {
    granularity: ReportGranularity;
    dateFrom: string | null;
    dateTo: string | null;
    staffUserId: number | null;
    paymentMethod: string | null;
    terminalId: number | null;
  };
  kpis: {
    grossSalesCents: number;
    totalRefundsCents: number;
    netSalesCents: number;
    salesCount: number;
    refundsCount: number;
    averageTransactionValueCents: number;
    inventoryCostValueCents: number;
    inventoryRetailValueCents: number;
    potentialGrossMarginCents: number;
    totalActiveSkus: number;
    totalStockUnits: number;
    lowStockCount: number;
    outOfStockCount: number;
  };
  periodSeries: SalesTimeSeriesBucket[];
  paymentBreakdown: PaymentMethodBreakdown;
  productPerformance: ProductPerformanceRow[];
  categoryPerformance: CategoryPerformanceRow[];
  cashierPerformance: CashierPerformanceRow[];
  refundReport: RefundReportSummary;
  lowStockProducts: LowStockReportRow[];
  generatedAt: string;
}

export * from './tax-types.ts';




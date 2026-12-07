import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  categories,
  invoices,
  invoiceSequences,
  products,
  productTaxOverrides,
  refunds,
  saleItems,
  sales,
  shopTaxConfigurations,
  supplierPurchaseItems,
  supplierPurchases,
  taxConfigurationHistory,
} from './schema.ts';
import { ensureShopBootstrap } from './repositories.ts';
import { DomainConflictError } from './inventory-repositories.ts';
import {
  buildSpanishTaxReport,
  calculateSaleTax,
  calculateSupplierPurchaseLine,
  extractSaleTaxSnapshot,
  resolveEffectiveRateBps,
  resolveProductTaxClassification,
  TaxCalculationError,
} from '../shared/tax-engine.ts';
import {
  INITIAL_SPANISH_CATEGORIES,
  type CategoryTaxSummaryRecord,
  type FullInvoiceRecord,
  type InvoiceLineSnapshot,
  type PriceInputMode,
  type ProductTaxOverrideRecord,
  type SaleTaxSnapshot,
  type ShopTaxConfiguration,
  type SpanishTaxReportResponse,
  type SpanishVatRegime,
  type SupplierPurchasePaymentStatus,
  type SupplierPurchaseRecord,
  type SupplierVatDeductibilityStatus,
  type TaxConfigurationHistoryRecord,
  type TaxRateBucketBreakdown,
  type TaxTreatment,
  type TaxVerificationStatus,
  type VeriFactuReadinessMetadata,
} from '../shared/tax-types.ts';
import type { CategoryRecord, ProductRecord, RefundRecord, SaleRecord } from '../shared/types.ts';

export interface TaxActor {
  staffId: number | null;
  email: string;
  role: string;
}

export interface UpdateShopTaxConfigurationInput {
  regime?: SpanishVatRegime;
  priceInputMode?: PriceInputMode;
  liveCheckoutTaxEnabled?: boolean;
  invoicingEnabled?: boolean;
  sellerLegalName?: string;
  sellerTaxId?: string;
  sellerAddressLine?: string;
  sellerCity?: string;
  sellerPostalCode?: string;
  defaultInvoiceSeries?: string;
  rectificativeInvoiceSeries?: string;
  effectiveDate?: string | null;
  confirmFutureTransactions?: boolean;
  reason?: string;
  notes?: string;
}

export interface UpdateCategoryTaxInput {
  name?: string;
  description?: string;
  isActive?: boolean;
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps: number | null;
  taxEffectiveFrom?: string | null;
  taxEffectiveTo?: string | null;
  taxVerificationStatus: TaxVerificationStatus;
  reason?: string;
}

export interface UpsertProductTaxOverrideInput {
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps: number | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  isActive?: boolean;
  verificationStatus: TaxVerificationStatus;
  reason?: string;
}

export interface CreateSupplierPurchaseInput {
  idempotencyKey?: string | null;
  supplierId?: number | null;
  supplierName: string;
  supplierTaxId: string;
  supplierAddress?: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  vatDeductibleStatus?: SupplierVatDeductibilityStatus;
  paymentStatus?: SupplierPurchasePaymentStatus;
  documentReference?: string;
  notes?: string;
  lines: Array<{
    productId?: number | null;
    description: string;
    sku?: string;
    quantity: number;
    unitCostCents: number;
    vatRateBps: number;
    recargoApplicable: boolean;
    recargoRateBps?: number | null;
    printedTaxableBaseCents?: number | null;
    printedVatCents?: number | null;
    printedRecargoCents?: number | null;
    printedLineTotalCents?: number | null;
  }>;
}

export interface IssueFullInvoiceInput {
  idempotencyKey?: string | null;
  saleId?: number | null;
  invoiceSeries?: string;
  invoiceDate?: string;
  customerLegalName: string;
  customerTaxId?: string;
  customerBillingAddress?: string;
  cartDiscountCents?: number;
  includeRecargo?: boolean;
  lines?: Array<{
    productId: number;
    description?: string;
    quantity: number;
    unitPriceCents?: number;
    lineDiscountCents?: number;
  }>;
}

export interface IssueRectificativeInvoiceInput {
  idempotencyKey?: string | null;
  refundId?: number | null;
  invoiceSeries?: string;
  invoiceDate?: string;
  correctionReason: string;
  /** Optional subset of lines to rectify (defaults to full reversal of original invoice). */
  lines?: Array<{
    productId: number | null;
    description: string;
    quantity: number;
  }>;
}

const PHASE_01_VERIFACTU_METADATA: VeriFactuReadinessMetadata = {
  status: 'inactive_phase_01',
  aeatSubmissionEnabled: false,
  qrGenerationEnabled: false,
  recordSigningEnabled: false,
  chainHashPlaceholder: null,
  note: 'Phase 01 readiness metadata only. AEAT/VERI*FACTU signing, hash chaining, QR codes, and transmission are intentionally disabled.',
};

function toIso(d: Date): string {
  return d.toISOString();
}

function parseOptionalDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new DomainConflictError(`Invalid ISO date value: ${value}`, 'INVALID_DATE', 400);
  }
  return parsed;
}

function slugifyCategory(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `cat-${Date.now()}`;
}

function formatInvoiceNumber(series: string, year: number, seq: number): string {
  const cleanSeries = series.trim().toUpperCase() || 'F';
  return `${cleanSeries}-${year}-${String(seq).padStart(6, '0')}`;
}

function mapShopTaxConfig(row: typeof shopTaxConfigurations.$inferSelect): ShopTaxConfiguration {
  return {
    id: row.id,
    shopId: row.shopId,
    territory: 'mainland_spain',
    businessStructure: 'autonomo',
    regime: (row.regime as SpanishVatRegime) || 'not_confirmed',
    priceInputMode: row.priceInputMode === 'vat_exclusive' ? 'vat_exclusive' : 'vat_inclusive',
    liveCheckoutTaxEnabled: Boolean(row.liveCheckoutTaxEnabled),
    invoicingEnabled: Boolean(row.invoicingEnabled),
    verifactuEnabled: false,
    sellerLegalName: row.sellerLegalName,
    sellerTaxId: row.sellerTaxId,
    sellerAddressLine: row.sellerAddressLine,
    sellerCity: row.sellerCity,
    sellerPostalCode: row.sellerPostalCode,
    defaultInvoiceSeries: row.defaultInvoiceSeries,
    rectificativeInvoiceSeries: row.rectificativeInvoiceSeries,
    regimeEffectiveDate: row.regimeEffectiveDate ? toIso(row.regimeEffectiveDate) : null,
    regimeConfirmedAt: row.regimeConfirmedAt ? toIso(row.regimeConfirmedAt) : null,
    regimeConfirmedByStaffId: row.regimeConfirmedByStaffId ?? null,
    regimeConfirmedByEmail: row.regimeConfirmedByEmail,
    configVersion: row.configVersion,
    notes: row.notes,
    updatedByStaffId: row.updatedByStaffId ?? null,
    updatedByEmail: row.updatedByEmail,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapProductTaxOverride(
  row: typeof productTaxOverrides.$inferSelect,
  productMeta?: { name: string; sku: string }
): ProductTaxOverrideRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    productId: row.productId,
    productName: productMeta?.name,
    productSku: productMeta?.sku,
    taxTreatment: (row.taxTreatment as TaxTreatment) || 'unclassified',
    vatRateBps: row.vatRateBps ?? null,
    recargoRateBps: row.recargoRateBps ?? null,
    effectiveFrom: row.effectiveFrom ? toIso(row.effectiveFrom) : null,
    effectiveTo: row.effectiveTo ? toIso(row.effectiveTo) : null,
    isActive: row.isActive,
    verificationStatus:
      row.verificationStatus === 'verified' ? 'verified' : 'unverified',
    reason: row.reason,
    updatedByStaffId: row.updatedByStaffId ?? null,
    updatedByEmail: row.updatedByEmail,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapTaxHistory(
  row: typeof taxConfigurationHistory.$inferSelect
): TaxConfigurationHistoryRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    changeType: row.changeType as TaxConfigurationHistoryRecord['changeType'],
    targetId: row.targetId,
    effectiveDate: row.effectiveDate ? toIso(row.effectiveDate) : null,
    previousState: row.previousState ?? null,
    newState: row.newState,
    reason: row.reason,
    actorStaffId: row.actorStaffId ?? null,
    actorEmail: row.actorEmail,
    actorRole: row.actorRole,
    createdAt: toIso(row.createdAt),
  };
}

function mapInvoice(row: typeof invoices.$inferSelect): FullInvoiceRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    invoiceSeries: row.invoiceSeries,
    sequenceNumber: row.sequenceNumber,
    invoiceNumber: row.invoiceNumber,
    invoiceType: row.invoiceType === 'rectificative' ? 'rectificative' : 'full',
    status: row.status === 'draft' ? 'draft' : 'issued',
    idempotencyKey: row.idempotencyKey ?? null,
    saleId: row.saleId ?? null,
    saleNumberSnapshot: row.saleNumberSnapshot,
    originalInvoiceId: row.originalInvoiceId ?? null,
    originalInvoiceNumber: row.originalInvoiceNumber ?? null,
    refundId: row.refundId ?? null,
    correctionReason: row.correctionReason,
    invoiceDate: toIso(row.invoiceDate),
    sellerLegalName: row.sellerLegalName,
    sellerTaxId: row.sellerTaxId,
    sellerAddress: row.sellerAddress,
    customerLegalName: row.customerLegalName,
    customerTaxId: row.customerTaxId,
    customerBillingAddress: row.customerBillingAddress,
    currencyCode: 'EUR',
    taxConfigVersion: row.taxConfigVersion,
    taxRegimeSnapshot: row.taxRegimeSnapshot as SpanishVatRegime,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    taxableBaseCents: row.taxableBaseCents,
    totalVatCents: row.totalVatCents,
    totalRecargoCents: row.totalRecargoCents,
    totalPayableCents: row.totalPayableCents,
    vatBreakdown: row.vatBreakdown ?? [],
    lines: row.lines ?? [],
    verifactuMetadata: row.verifactuMetadata ?? PHASE_01_VERIFACTU_METADATA,
    issuedByStaffId: row.issuedByStaffId ?? null,
    issuedByEmail: row.issuedByEmail,
    createdAt: toIso(row.createdAt),
  };
}

function mapSupplierPurchase(
  row: typeof supplierPurchases.$inferSelect,
  itemRows: Array<typeof supplierPurchaseItems.$inferSelect>
): SupplierPurchaseRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    idempotencyKey: row.idempotencyKey ?? null,
    supplierId: row.supplierId ?? null,
    supplierName: row.supplierName,
    supplierTaxId: row.supplierTaxId,
    supplierAddress: row.supplierAddress,
    supplierInvoiceNumber: row.supplierInvoiceNumber,
    invoiceDate: toIso(row.invoiceDate),
    currencyCode: 'EUR',
    taxableBaseCents: row.taxableBaseCents,
    totalVatCents: row.totalVatCents,
    totalRecargoCents: row.totalRecargoCents,
    totalCostCents: row.totalCostCents,
    vatDeductibleStatus:
      (row.vatDeductibleStatus as SupplierVatDeductibilityStatus) || 'pending_review',
    paymentStatus: (row.paymentStatus as SupplierPurchasePaymentStatus) || 'unpaid',
    documentReference: row.documentReference,
    notes: row.notes,
    lines: itemRows.map((i) => ({
      id: i.id,
      purchaseId: i.purchaseId,
      productId: i.productId ?? null,
      description: i.description,
      sku: i.sku,
      quantity: i.quantity,
      unitCostCents: i.unitCostCents,
      taxableBaseCents: i.taxableBaseCents,
      vatRateBps: i.vatRateBps,
      vatCents: i.vatCents,
      recargoApplicable: i.recargoApplicable,
      recargoRateBps: i.recargoRateBps,
      recargoCents: i.recargoCents,
      lineTotalCents: i.lineTotalCents,
      calculatedVatCents: i.calculatedVatCents,
      calculatedRecargoCents: i.calculatedRecargoCents,
      calculatedLineTotalCents: i.calculatedLineTotalCents,
      reconciliationVarianceCents: i.reconciliationVarianceCents,
    })),
    recordedByStaffId: row.recordedByStaffId ?? null,
    recordedByEmail: row.recordedByEmail,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function validateTaxTreatmentPayload(
  taxTreatment: TaxTreatment,
  vatRateBps: number | null,
  recargoRateBps: number | null,
  verificationStatus: TaxVerificationStatus
): void {
  if (verificationStatus === 'verified') {
    if (taxTreatment === 'unclassified') {
      throw new DomainConflictError(
        'Cannot mark an unclassified tax assignment as verified. Choose an explicit tax treatment first.',
        'CANNOT_VERIFY_UNCLASSIFIED',
        400
      );
    }
    try {
      resolveEffectiveRateBps(taxTreatment, vatRateBps);
    } catch (err) {
      throw new DomainConflictError(
        err instanceof Error ? err.message : 'Invalid tax treatment/rate combination.',
        err instanceof TaxCalculationError ? err.code : 'INVALID_TAX_RATE',
        400
      );
    }
  } else if (vatRateBps !== null && (vatRateBps < 0 || vatRateBps > 10_000)) {
    throw new DomainConflictError('VAT rate must be between 0% and 100%.', 'INVALID_TAX_RATE', 400);
  }

  if (recargoRateBps !== null && (recargoRateBps < 0 || recargoRateBps > 10_000)) {
    throw new DomainConflictError(
      'Recargo de equivalencia rate must be between 0% and 100%.',
      'INVALID_RECARGO_RATE',
      400
    );
  }
}

export async function getShopTaxConfiguration(): Promise<ShopTaxConfiguration> {
  const shop = await ensureShopBootstrap();
  const [existing] = await db
    .select()
    .from(shopTaxConfigurations)
    .where(eq(shopTaxConfigurations.shopId, shop.id))
    .limit(1);

  if (existing) {
    return mapShopTaxConfig(existing);
  }

  const [created] = await db
    .insert(shopTaxConfigurations)
    .values({
      shopId: shop.id,
      territory: 'mainland_spain',
      businessStructure: 'autonomo',
      regime: 'not_confirmed',
      priceInputMode: 'vat_inclusive',
      liveCheckoutTaxEnabled: false,
      invoicingEnabled: false,
      verifactuEnabled: false,
      configVersion: 1,
    })
    .onConflictDoNothing()
    .returning();

  if (created) return mapShopTaxConfig(created);

  const [reloaded] = await db
    .select()
    .from(shopTaxConfigurations)
    .where(eq(shopTaxConfigurations.shopId, shop.id))
    .limit(1);
  return mapShopTaxConfig(reloaded);
}

export async function updateShopTaxConfiguration(
  input: UpdateShopTaxConfigurationInput,
  actor: TaxActor
): Promise<ShopTaxConfiguration> {
  const shop = await ensureShopBootstrap();
  const current = await getShopTaxConfiguration();

  const nextRegime = input.regime ?? current.regime;
  const regimeChanged = nextRegime !== current.regime;

  if (nextRegime === 'not_confirmed' && input.liveCheckoutTaxEnabled === true) {
    throw new DomainConflictError(
      'Live checkout VAT calculations cannot be activated while the VAT regime is NOT CONFIRMED.',
      'REGIME_NOT_CONFIRMED',
      409
    );
  }

  if (nextRegime === 'not_confirmed' && input.invoicingEnabled === true) {
    throw new DomainConflictError(
      'Full invoice issuance cannot be activated while the VAT regime is NOT CONFIRMED.',
      'REGIME_NOT_CONFIRMED',
      409
    );
  }

  const nextLiveEnabled =
    nextRegime === 'not_confirmed'
      ? false
      : (input.liveCheckoutTaxEnabled ?? current.liveCheckoutTaxEnabled);

  const nextInvoicingEnabled =
    nextRegime === 'not_confirmed'
      ? false
      : (input.invoicingEnabled ?? current.invoicingEnabled);

  const activatingLiveTax = !current.liveCheckoutTaxEnabled && nextLiveEnabled;
  const activatingInvoicing = !current.invoicingEnabled && nextInvoicingEnabled;

  if (
    ((regimeChanged && nextRegime !== 'not_confirmed') ||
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

  const nextSellerLegalName = (input.sellerLegalName ?? current.sellerLegalName).trim();
  const nextSellerTaxId = (input.sellerTaxId ?? current.sellerTaxId).trim().toUpperCase();
  const nextSellerAddressLine = (input.sellerAddressLine ?? current.sellerAddressLine).trim();
  const nextSellerCity = (input.sellerCity ?? current.sellerCity).trim();
  const nextSellerPostalCode = (input.sellerPostalCode ?? current.sellerPostalCode).trim();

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

  const effectiveDate =
    input.effectiveDate !== undefined
      ? parseOptionalDate(input.effectiveDate)
      : regimeChanged
        ? new Date()
        : current.regimeEffectiveDate
          ? new Date(current.regimeEffectiveDate)
          : null;

  const now = new Date();
  const nextVersion = current.configVersion + 1;

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(shopTaxConfigurations)
      .set({
        regime: nextRegime,
        priceInputMode: input.priceInputMode ?? current.priceInputMode,
        liveCheckoutTaxEnabled: nextLiveEnabled,
        invoicingEnabled: nextInvoicingEnabled,
        verifactuEnabled: false,
        sellerLegalName: nextSellerLegalName,
        sellerTaxId: nextSellerTaxId,
        sellerAddressLine: nextSellerAddressLine,
        sellerCity: nextSellerCity,
        sellerPostalCode: nextSellerPostalCode,
        defaultInvoiceSeries: (input.defaultInvoiceSeries ?? current.defaultInvoiceSeries)
          .trim()
          .toUpperCase() || 'F',
        rectificativeInvoiceSeries: (
          input.rectificativeInvoiceSeries ?? current.rectificativeInvoiceSeries
        )
          .trim()
          .toUpperCase() || 'R',
        regimeEffectiveDate: effectiveDate,
        regimeConfirmedAt:
          nextRegime !== 'not_confirmed'
            ? regimeChanged || !current.regimeConfirmedAt
              ? now
              : new Date(current.regimeConfirmedAt)
            : null,
        regimeConfirmedByStaffId:
          nextRegime !== 'not_confirmed'
            ? regimeChanged || !current.regimeConfirmedAt
              ? actor.staffId
              : current.regimeConfirmedByStaffId
            : null,
        regimeConfirmedByEmail:
          nextRegime !== 'not_confirmed'
            ? regimeChanged || !current.regimeConfirmedAt
              ? actor.email
              : current.regimeConfirmedByEmail
            : '',
        configVersion: nextVersion,
        notes: (input.notes ?? current.notes).trim(),
        updatedByStaffId: actor.staffId,
        updatedByEmail: actor.email,
        updatedAt: now,
      })
      .where(eq(shopTaxConfigurations.shopId, shop.id))
      .returning();

    const mapped = mapShopTaxConfig(updated);

    await tx.insert(taxConfigurationHistory).values({
      shopId: shop.id,
      changeType: 'regime_config',
      targetId: String(shop.id),
      effectiveDate,
      previousState: current as unknown as Record<string, unknown>,
      newState: mapped as unknown as Record<string, unknown>,
      reason: (input.reason ?? (regimeChanged ? `VAT regime updated to ${nextRegime}` : 'Tax configuration updated')).trim(),
      actorStaffId: actor.staffId,
      actorEmail: actor.email,
      actorRole: actor.role,
    });

    return mapped;
  });
}

export async function seedInitialSpanishCategories(): Promise<{
  createdCount: number;
  categories: CategoryTaxSummaryRecord[];
}> {
  const shop = await ensureShopBootstrap();
  const existing = await db
    .select()
    .from(categories)
    .where(eq(categories.shopId, shop.id));
  const existingSlugs = new Set(existing.map((c) => c.slug.toLowerCase()));

  let createdCount = 0;
  for (const seed of INITIAL_SPANISH_CATEGORIES) {
    const slug = slugifyCategory(seed.name);
    if (existingSlugs.has(slug)) continue;
    await db
      .insert(categories)
      .values({
        shopId: shop.id,
        parentId: null,
        name: seed.name,
        slug,
        description: seed.description,
        isActive: true,
        taxTreatment: 'unclassified',
        vatRateBps: null,
        recargoRateBps: null,
        taxVerificationStatus: 'unverified',
      })
      .onConflictDoNothing();
    existingSlugs.add(slug);
    createdCount += 1;
  }

  return {
    createdCount,
    categories: await listCategoriesWithTaxStats(),
  };
}

export async function listCategoriesWithTaxStats(): Promise<CategoryTaxSummaryRecord[]> {
  const shop = await ensureShopBootstrap();
  const [catRows, prodRows, overrideRows] = await Promise.all([
    db.select().from(categories).where(eq(categories.shopId, shop.id)).orderBy(categories.name),
    db.select().from(products).where(eq(products.shopId, shop.id)),
    db.select().from(productTaxOverrides).where(eq(productTaxOverrides.shopId, shop.id)),
  ]);

  const overrideByProdId = new Map(
    overrideRows.filter((o) => o.isActive).map((o) => [o.productId, mapProductTaxOverride(o)])
  );
  const nowIso = new Date().toISOString();

  return catRows.map((cat) => {
    const mappedCat: CategoryRecord = {
      id: cat.id,
      shopId: cat.shopId,
      parentId: cat.parentId ?? null,
      name: cat.name,
      slug: cat.slug,
      description: cat.description,
      isActive: cat.isActive,
      taxTreatment: (cat.taxTreatment as TaxTreatment) ?? 'unclassified',
      vatRateBps: cat.vatRateBps ?? null,
      recargoRateBps: cat.recargoRateBps ?? null,
      taxEffectiveFrom: cat.taxEffectiveFrom ? toIso(cat.taxEffectiveFrom) : null,
      taxEffectiveTo: cat.taxEffectiveTo ? toIso(cat.taxEffectiveTo) : null,
      taxVerificationStatus:
        cat.taxVerificationStatus === 'verified' ? 'verified' : 'unverified',
      taxUpdatedAt: cat.taxUpdatedAt ? toIso(cat.taxUpdatedAt) : null,
      taxUpdatedByStaffId: cat.taxUpdatedByStaffId ?? null,
      taxUpdatedByEmail: cat.taxUpdatedByEmail ?? '',
      createdAt: toIso(cat.createdAt),
      updatedAt: toIso(cat.updatedAt),
    };

    const belonging = prodRows.filter(
      (p) => p.categoryId === cat.id || p.category.toLowerCase() === cat.name.toLowerCase()
    );
    let unverifiedProductCount = 0;
    let overrideProductCount = 0;

    for (const prod of belonging) {
      const ov = overrideByProdId.get(prod.id) ?? null;
      if (ov) overrideProductCount += 1;
      const resolved = resolveProductTaxClassification({
        product: prod,
        category: mappedCat,
        productOverride: ov,
        asOfIso: nowIso,
      });
      if (!resolved.verified) unverifiedProductCount += 1;
    }

    return {
      ...mappedCat,
      taxTreatment: mappedCat.taxTreatment ?? 'unclassified',
      vatRateBps: mappedCat.vatRateBps ?? null,
      recargoRateBps: mappedCat.recargoRateBps ?? null,
      taxEffectiveFrom: mappedCat.taxEffectiveFrom ?? null,
      taxEffectiveTo: mappedCat.taxEffectiveTo ?? null,
      taxVerificationStatus: mappedCat.taxVerificationStatus ?? 'unverified',
      taxUpdatedAt: mappedCat.taxUpdatedAt ?? null,
      taxUpdatedByStaffId: mappedCat.taxUpdatedByStaffId ?? null,
      taxUpdatedByEmail: mappedCat.taxUpdatedByEmail ?? '',
      productCount: belonging.length,
      unverifiedProductCount,
      overrideProductCount,
    };
  });
}

export async function updateCategoryTaxConfig(
  categoryId: number,
  input: UpdateCategoryTaxInput,
  actor: TaxActor
): Promise<CategoryTaxSummaryRecord | null> {
  const shop = await ensureShopBootstrap();
  validateTaxTreatmentPayload(
    input.taxTreatment,
    input.vatRateBps,
    input.recargoRateBps,
    input.taxVerificationStatus
  );

  const effectiveFrom = parseOptionalDate(input.taxEffectiveFrom);
  const effectiveTo = parseOptionalDate(input.taxEffectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo.getTime() < effectiveFrom.getTime()) {
    throw new DomainConflictError(
      'Effective end date must be on or after the effective start date.',
      'INVALID_EFFECTIVE_RANGE',
      400
    );
  }

  const [existing] = await db
    .select()
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.shopId, shop.id)))
    .limit(1);
  if (!existing) return null;

  const now = new Date();
  await db.transaction(async (tx) => {
    const nextName = input.name?.trim() || existing.name;
    await tx
      .update(categories)
      .set({
        name: nextName,
        slug: input.name ? slugifyCategory(nextName) : existing.slug,
        description: input.description !== undefined ? input.description.trim() : existing.description,
        isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
        taxTreatment: input.taxTreatment,
        vatRateBps:
          input.taxTreatment === 'exempt' || input.taxTreatment === 'zero_rated'
            ? 0
            : input.vatRateBps,
        recargoRateBps: input.recargoRateBps,
        taxEffectiveFrom: effectiveFrom,
        taxEffectiveTo: effectiveTo,
        taxVerificationStatus: input.taxVerificationStatus,
        taxUpdatedAt: now,
        taxUpdatedByStaffId: actor.staffId,
        taxUpdatedByEmail: actor.email,
        updatedAt: now,
      })
      .where(eq(categories.id, existing.id));

    await tx.insert(taxConfigurationHistory).values({
      shopId: shop.id,
      changeType: 'category_tax',
      targetId: String(existing.id),
      effectiveDate: effectiveFrom ?? now,
      previousState: {
        name: existing.name,
        taxTreatment: existing.taxTreatment,
        vatRateBps: existing.vatRateBps,
        recargoRateBps: existing.recargoRateBps,
        taxVerificationStatus: existing.taxVerificationStatus,
        isActive: existing.isActive,
      },
      newState: {
        name: nextName,
        taxTreatment: input.taxTreatment,
        vatRateBps:
          input.taxTreatment === 'exempt' || input.taxTreatment === 'zero_rated'
            ? 0
            : input.vatRateBps,
        recargoRateBps: input.recargoRateBps,
        taxVerificationStatus: input.taxVerificationStatus,
        isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
      },
      reason: (input.reason ?? `Updated category "${nextName}" tax configuration`).trim(),
      actorStaffId: actor.staffId,
      actorEmail: actor.email,
      actorRole: actor.role,
    });
  });

  const all = await listCategoriesWithTaxStats();
  return all.find((c) => c.id === categoryId) ?? null;
}

export async function listProductTaxOverrides(): Promise<ProductTaxOverrideRecord[]> {
  const shop = await ensureShopBootstrap();
  const [rows, prodRows] = await Promise.all([
    db
      .select()
      .from(productTaxOverrides)
      .where(eq(productTaxOverrides.shopId, shop.id))
      .orderBy(desc(productTaxOverrides.updatedAt)),
    db.select().from(products).where(eq(products.shopId, shop.id)),
  ]);
  const prodMap = new Map(prodRows.map((p) => [p.id, { name: p.name, sku: p.sku }]));
  return rows.map((r) => mapProductTaxOverride(r, prodMap.get(r.productId)));
}

export async function upsertProductTaxOverride(
  productId: number,
  input: UpsertProductTaxOverrideInput,
  actor: TaxActor
): Promise<ProductTaxOverrideRecord> {
  const shop = await ensureShopBootstrap();
  validateTaxTreatmentPayload(
    input.taxTreatment,
    input.vatRateBps,
    input.recargoRateBps,
    input.verificationStatus
  );

  const effectiveFrom = parseOptionalDate(input.effectiveFrom);
  const effectiveTo = parseOptionalDate(input.effectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo.getTime() < effectiveFrom.getTime()) {
    throw new DomainConflictError(
      'Effective end date must be on or after the effective start date.',
      'INVALID_EFFECTIVE_RANGE',
      400
    );
  }

  const [prod] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
    .limit(1);
  if (!prod) {
    throw new DomainConflictError('Product not found.', 'PRODUCT_NOT_FOUND', 404);
  }

  const normalizedVat =
    input.taxTreatment === 'exempt' || input.taxTreatment === 'zero_rated'
      ? 0
      : input.vatRateBps;
  const now = new Date();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(productTaxOverrides)
      .where(
        and(eq(productTaxOverrides.shopId, shop.id), eq(productTaxOverrides.productId, productId))
      )
      .limit(1);

    let saved: typeof productTaxOverrides.$inferSelect;
    if (existing) {
      const [updated] = await tx
        .update(productTaxOverrides)
        .set({
          taxTreatment: input.taxTreatment,
          vatRateBps: normalizedVat,
          recargoRateBps: input.recargoRateBps,
          effectiveFrom,
          effectiveTo,
          isActive: input.isActive !== undefined ? input.isActive : true,
          verificationStatus: input.verificationStatus,
          reason: (input.reason ?? '').trim(),
          updatedByStaffId: actor.staffId,
          updatedByEmail: actor.email,
          updatedAt: now,
        })
        .where(eq(productTaxOverrides.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [inserted] = await tx
        .insert(productTaxOverrides)
        .values({
          shopId: shop.id,
          productId,
          taxTreatment: input.taxTreatment,
          vatRateBps: normalizedVat,
          recargoRateBps: input.recargoRateBps,
          effectiveFrom,
          effectiveTo,
          isActive: input.isActive !== undefined ? input.isActive : true,
          verificationStatus: input.verificationStatus,
          reason: (input.reason ?? '').trim(),
          updatedByStaffId: actor.staffId,
          updatedByEmail: actor.email,
          updatedAt: now,
        })
        .returning();
      saved = inserted;
    }

    await tx.insert(taxConfigurationHistory).values({
      shopId: shop.id,
      changeType: 'product_override_upsert',
      targetId: String(productId),
      effectiveDate: effectiveFrom ?? now,
      previousState: existing ? (mapProductTaxOverride(existing) as unknown as Record<string, unknown>) : null,
      newState: mapProductTaxOverride(saved, { name: prod.name, sku: prod.sku }) as unknown as Record<string, unknown>,
      reason: (input.reason ?? `Updated product override for ${prod.sku}`).trim(),
      actorStaffId: actor.staffId,
      actorEmail: actor.email,
      actorRole: actor.role,
    });

    return mapProductTaxOverride(saved, { name: prod.name, sku: prod.sku });
  });
}

export async function deleteProductTaxOverride(
  productId: number,
  actor: TaxActor
): Promise<boolean> {
  const shop = await ensureShopBootstrap();
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(productTaxOverrides)
      .where(
        and(eq(productTaxOverrides.shopId, shop.id), eq(productTaxOverrides.productId, productId))
      )
      .limit(1);
    if (!existing) return false;

    await tx.delete(productTaxOverrides).where(eq(productTaxOverrides.id, existing.id));
    await tx.insert(taxConfigurationHistory).values({
      shopId: shop.id,
      changeType: 'product_override_delete',
      targetId: String(productId),
      effectiveDate: new Date(),
      previousState: mapProductTaxOverride(existing) as unknown as Record<string, unknown>,
      newState: { deleted: true, productId },
      reason: 'Removed product-level VAT override',
      actorStaffId: actor.staffId,
      actorEmail: actor.email,
      actorRole: actor.role,
    });
    return true;
  });
}

export async function listTaxConfigurationHistory(
  limit = 100
): Promise<TaxConfigurationHistoryRecord[]> {
  const shop = await ensureShopBootstrap();
  const rows = await db
    .select()
    .from(taxConfigurationHistory)
    .where(eq(taxConfigurationHistory.shopId, shop.id))
    .orderBy(desc(taxConfigurationHistory.createdAt))
    .limit(Math.min(Math.max(limit, 1), 250));
  return rows.map(mapTaxHistory);
}

/**
 * Helper used by checkout & invoice issuance: resolves and computes an immutable SaleTaxSnapshot
 * if and only if the shop's VAT regime is confirmed AND live checkout tax is enabled.
 * Returns null when tax calculations are inactive (regime === 'not_confirmed' or disabled).
 */
export async function computeLiveSaleTaxIfActive(params: {
  shopId: number;
  items: ReadonlyArray<{
    productId: number;
    quantity: number;
    unitPriceCents: number;
    lineDiscountCents?: number;
  }>;
  cartDiscountCents?: number;
  includeRecargoOnSale?: boolean;
  asOfIso?: string;
}): Promise<SaleTaxSnapshot | null> {
  const [configRow] = await db
    .select()
    .from(shopTaxConfigurations)
    .where(eq(shopTaxConfigurations.shopId, params.shopId))
    .limit(1);

  if (!configRow || configRow.regime === 'not_confirmed' || !configRow.liveCheckoutTaxEnabled) {
    return null;
  }

  const productIds = Array.from(new Set(params.items.map((i) => i.productId)));
  const [prodRows, catRows, ovRows] = await Promise.all([
    db
      .select()
      .from(products)
      .where(and(eq(products.shopId, params.shopId), inArray(products.id, productIds))),
    db.select().from(categories).where(eq(categories.shopId, params.shopId)),
    db
      .select()
      .from(productTaxOverrides)
      .where(
        and(
          eq(productTaxOverrides.shopId, params.shopId),
          inArray(productTaxOverrides.productId, productIds)
        )
      ),
  ]);

  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  const catById = new Map(catRows.map((c) => [c.id, c]));
  const catByName = new Map(catRows.map((c) => [c.name.toLowerCase(), c]));
  const ovMap = new Map(ovRows.filter((o) => o.isActive).map((o) => [o.productId, mapProductTaxOverride(o)]));
  const asOf = params.asOfIso ?? new Date().toISOString();

  const taxLines = params.items.map((item) => {
    const prod = prodMap.get(item.productId);
    if (!prod) {
      throw new DomainConflictError(`Product #${item.productId} not found.`, 'PRODUCT_NOT_FOUND', 404);
    }
    const rawCat =
      (prod.categoryId ? catById.get(prod.categoryId) : undefined) ??
      catByName.get(prod.category.toLowerCase()) ??
      null;
    const mappedCat = rawCat
      ? {
          id: rawCat.id,
          name: rawCat.name,
          isActive: rawCat.isActive,
          taxTreatment: (rawCat.taxTreatment as TaxTreatment) ?? 'unclassified',
          vatRateBps: rawCat.vatRateBps ?? null,
          recargoRateBps: rawCat.recargoRateBps ?? null,
          taxEffectiveFrom: rawCat.taxEffectiveFrom ? toIso(rawCat.taxEffectiveFrom) : null,
          taxEffectiveTo: rawCat.taxEffectiveTo ? toIso(rawCat.taxEffectiveTo) : null,
          taxVerificationStatus: (rawCat.taxVerificationStatus === 'verified'
            ? 'verified'
            : 'unverified') as TaxVerificationStatus,
        }
      : null;

    const classification = resolveProductTaxClassification({
      product: prod,
      category: mappedCat,
      productOverride: ovMap.get(prod.id) ?? null,
      asOfIso: asOf,
    });

    return {
      productId: prod.id,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineDiscountCents: item.lineDiscountCents ?? 0,
      classification,
    };
  });

  try {
    return calculateSaleTax({
      regime: configRow.regime as SpanishVatRegime,
      taxConfigVersion: configRow.configVersion,
      priceInputMode:
        configRow.priceInputMode === 'vat_exclusive' ? 'vat_exclusive' : 'vat_inclusive',
      cartDiscountCents: params.cartDiscountCents ?? 0,
      includeRecargoOnSale: Boolean(params.includeRecargoOnSale),
      calculatedAt: asOf,
      lines: taxLines,
    });
  } catch (err) {
    if (err instanceof TaxCalculationError) {
      throw new DomainConflictError(err.message, err.code, 422);
    }
    throw err;
  }
}

export async function listSupplierPurchases(): Promise<SupplierPurchaseRecord[]> {
  const shop = await ensureShopBootstrap();
  const rows = await db
    .select()
    .from(supplierPurchases)
    .where(eq(supplierPurchases.shopId, shop.id))
    .orderBy(desc(supplierPurchases.invoiceDate), desc(supplierPurchases.id));

  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const itemRows = await db
    .select()
    .from(supplierPurchaseItems)
    .where(inArray(supplierPurchaseItems.purchaseId, ids));

  const byPurchase = new Map<number, Array<typeof supplierPurchaseItems.$inferSelect>>();
  for (const item of itemRows) {
    const arr = byPurchase.get(item.purchaseId) ?? [];
    arr.push(item);
    byPurchase.set(item.purchaseId, arr);
  }

  return rows.map((r) => mapSupplierPurchase(r, byPurchase.get(r.id) ?? []));
}

export async function createSupplierPurchase(
  input: CreateSupplierPurchaseInput,
  actor: TaxActor
): Promise<{ purchase: SupplierPurchaseRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();
  const invoiceDate = parseOptionalDate(input.invoiceDate);
  if (!invoiceDate) {
    throw new DomainConflictError('Supplier invoice date is required.', 'INVALID_DATE', 400);
  }
  if (!input.lines || input.lines.length === 0) {
    throw new DomainConflictError(
      'At least one purchase line item is required.',
      'EMPTY_PURCHASE_LINES',
      400
    );
  }

  const normalizedTaxId = input.supplierTaxId.trim().toUpperCase();
  const normalizedInvNumber = input.supplierInvoiceNumber.trim();
  const idempotencyKey = input.idempotencyKey?.trim() || null;

  return db.transaction(async (tx) => {
    if (idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(supplierPurchases)
        .where(
          and(
            eq(supplierPurchases.shopId, shop.id),
            eq(supplierPurchases.idempotencyKey, idempotencyKey)
          )
        )
        .limit(1);
      if (existing) {
        const items = await tx
          .select()
          .from(supplierPurchaseItems)
          .where(eq(supplierPurchaseItems.purchaseId, existing.id));
        return { purchase: mapSupplierPurchase(existing, items), idempotentReplay: true };
      }
    }

    const [dupInvoice] = await tx
      .select()
      .from(supplierPurchases)
      .where(
        and(
          eq(supplierPurchases.shopId, shop.id),
          eq(supplierPurchases.supplierTaxId, normalizedTaxId),
          eq(supplierPurchases.supplierInvoiceNumber, normalizedInvNumber)
        )
      )
      .limit(1);
    if (dupInvoice) {
      throw new DomainConflictError(
        `Supplier invoice ${normalizedInvNumber} for tax ID ${normalizedTaxId} is already recorded.`,
        'DUPLICATE_SUPPLIER_INVOICE',
        409
      );
    }

    const computedLines = input.lines.map((line) => {
      try {
        const calc = calculateSupplierPurchaseLine({
          quantity: line.quantity,
          unitCostCents: line.unitCostCents,
          vatRateBps: line.vatRateBps,
          recargoApplicable: line.recargoApplicable,
          recargoRateBps: line.recargoRateBps ?? null,
          printedTaxableBaseCents: line.printedTaxableBaseCents ?? null,
          printedVatCents: line.printedVatCents ?? null,
          printedRecargoCents: line.printedRecargoCents ?? null,
          printedLineTotalCents: line.printedLineTotalCents ?? null,
        });
        return {
          ...line,
          ...calc,
        };
      } catch (err) {
        if (err instanceof TaxCalculationError) {
          throw new DomainConflictError(err.message, err.code, 400);
        }
        throw err;
      }
    });

    const taxableBaseCents = computedLines.reduce((s, l) => s + l.taxableBaseCents, 0);
    const totalVatCents = computedLines.reduce((s, l) => s + l.vatCents, 0);
    const totalRecargoCents = computedLines.reduce((s, l) => s + l.recargoCents, 0);
    const totalCostCents = computedLines.reduce((s, l) => s + l.lineTotalCents, 0);

    const [inserted] = await tx
      .insert(supplierPurchases)
      .values({
        shopId: shop.id,
        idempotencyKey,
        supplierId: input.supplierId ?? null,
        supplierName: input.supplierName.trim(),
        supplierTaxId: normalizedTaxId,
        supplierAddress: (input.supplierAddress ?? '').trim(),
        supplierInvoiceNumber: normalizedInvNumber,
        invoiceDate,
        currencyCode: 'EUR',
        taxableBaseCents,
        totalVatCents,
        totalRecargoCents,
        totalCostCents,
        vatDeductibleStatus: input.vatDeductibleStatus ?? 'pending_review',
        paymentStatus: input.paymentStatus ?? 'unpaid',
        documentReference: (input.documentReference ?? '').trim(),
        notes: (input.notes ?? '').trim(),
        recordedByStaffId: actor.staffId,
        recordedByEmail: actor.email,
      })
      .returning();

    const insertedItems = await tx
      .insert(supplierPurchaseItems)
      .values(
        computedLines.map((l) => ({
          purchaseId: inserted.id,
          productId: l.productId ?? null,
          description: l.description.trim(),
          sku: (l.sku ?? '').trim(),
          quantity: l.quantity,
          unitCostCents: l.unitCostCents,
          taxableBaseCents: l.taxableBaseCents,
          vatRateBps: l.vatRateBps,
          vatCents: l.vatCents,
          recargoApplicable: l.recargoApplicable,
          recargoRateBps: l.recargoRateBps,
          recargoCents: l.recargoCents,
          lineTotalCents: l.lineTotalCents,
          calculatedVatCents: l.calculatedVatCents,
          calculatedRecargoCents: l.calculatedRecargoCents,
          calculatedLineTotalCents: l.calculatedLineTotalCents,
          reconciliationVarianceCents: l.reconciliationVarianceCents,
        }))
      )
      .returning();

    return {
      purchase: mapSupplierPurchase(inserted, insertedItems),
      idempotentReplay: false,
    };
  });
}

export async function updateSupplierPurchaseStatus(
  purchaseId: number,
  input: {
    paymentStatus?: SupplierPurchasePaymentStatus;
    vatDeductibleStatus?: SupplierVatDeductibilityStatus;
  }
): Promise<SupplierPurchaseRecord | null> {
  const shop = await ensureShopBootstrap();
  const [existing] = await db
    .select()
    .from(supplierPurchases)
    .where(and(eq(supplierPurchases.id, purchaseId), eq(supplierPurchases.shopId, shop.id)))
    .limit(1);
  if (!existing) return null;

  const [updated] = await db
    .update(supplierPurchases)
    .set({
      paymentStatus: input.paymentStatus ?? existing.paymentStatus,
      vatDeductibleStatus: input.vatDeductibleStatus ?? existing.vatDeductibleStatus,
      updatedAt: new Date(),
    })
    .where(eq(supplierPurchases.id, existing.id))
    .returning();

  const items = await db
    .select()
    .from(supplierPurchaseItems)
    .where(eq(supplierPurchaseItems.purchaseId, existing.id));
  return mapSupplierPurchase(updated, items);
}

export async function listInvoices(): Promise<FullInvoiceRecord[]> {
  const shop = await ensureShopBootstrap();
  const rows = await db
    .select()
    .from(invoices)
    .where(eq(invoices.shopId, shop.id))
    .orderBy(desc(invoices.invoiceDate), desc(invoices.id));
  return rows.map(mapInvoice);
}

export async function getInvoiceById(invoiceId: number): Promise<FullInvoiceRecord | null> {
  const shop = await ensureShopBootstrap();
  const [row] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.shopId, shop.id)))
    .limit(1);
  return row ? mapInvoice(row) : null;
}

export async function issueFullInvoice(
  input: IssueFullInvoiceInput,
  actor: TaxActor
): Promise<{ invoice: FullInvoiceRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();
  const config = await getShopTaxConfiguration();

  if (config.regime === 'not_confirmed' || !config.invoicingEnabled) {
    throw new DomainConflictError(
      'Full invoice issuance is disabled until the OWNER confirms the Spanish VAT regime, enables invoicing, and completes seller fiscal details.',
      'INVOICING_NOT_ACTIVATED',
      409
    );
  }
  if (
    !config.sellerLegalName ||
    !config.sellerTaxId ||
    !config.sellerAddressLine ||
    !config.sellerCity ||
    !config.sellerPostalCode
  ) {
    throw new DomainConflictError(
      'Complete seller legal details (legal name, Spanish NIF/CIF, street address, city, and postal code) are required before issuing a full invoice.',
      'INCOMPLETE_SELLER_FISCAL_PROFILE',
      400
    );
  }

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const series = (input.invoiceSeries?.trim() || config.defaultInvoiceSeries || 'F').toUpperCase();
  const invoiceDate = parseOptionalDate(input.invoiceDate) ?? new Date();
  const sellerAddress = [config.sellerAddressLine, config.sellerPostalCode, config.sellerCity]
    .filter(Boolean)
    .join(', ');

  return db.transaction(async (tx) => {
    if (idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.shopId, shop.id), eq(invoices.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (existing) {
        return { invoice: mapInvoice(existing), idempotentReplay: true };
      }
    }

    let saleId: number | null = null;
    let saleNumberSnapshot = '';
    let invoiceLines: InvoiceLineSnapshot[] = [];
    let vatBreakdown: TaxRateBucketBreakdown[] = [];
    let subtotalCents = 0;
    let discountCents = 0;
    let taxableBaseCents = 0;
    let totalVatCents = 0;
    let totalRecargoCents = 0;
    let totalPayableCents = 0;
    let taxConfigVersion = config.configVersion;

    if (input.saleId) {
      const [saleRow] = await tx
        .select()
        .from(sales)
        .where(and(eq(sales.id, input.saleId), eq(sales.shopId, shop.id)))
        .limit(1);
      if (!saleRow) {
        throw new DomainConflictError('Referenced sale not found.', 'SALE_NOT_FOUND', 404);
      }
      if (saleRow.status !== 'completed') {
        throw new DomainConflictError(
          'Full invoices can only be issued for completed sales.',
          'SALE_NOT_COMPLETED',
          409
        );
      }
      const [existingSaleInvoice] = await tx
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.shopId, shop.id),
            eq(invoices.saleId, saleRow.id),
            eq(invoices.invoiceType, 'full')
          )
        )
        .limit(1);
      if (existingSaleInvoice) {
        throw new DomainConflictError(
          `Sale ${saleRow.saleNumber ?? saleRow.id} already has full invoice ${existingSaleInvoice.invoiceNumber}. Issue a rectificative invoice to make corrections.`,
          'SALE_ALREADY_INVOICED',
          409
        );
      }

      saleId = saleRow.id;
      saleNumberSnapshot = saleRow.saleNumber ?? '';
      const saleItemRows = await tx
        .select()
        .from(saleItems)
        .where(eq(saleItems.saleId, saleRow.id));

      const existingSnap = extractSaleTaxSnapshot({
        financialBreakdownSnapshot: saleRow.financialBreakdownSnapshot,
      });

      const snapshot =
        existingSnap ??
        (await computeLiveSaleTaxIfActive({
          shopId: shop.id,
          items: saleItemRows.map((si) => ({
            productId: si.productId,
            quantity: si.quantity,
            unitPriceCents: si.unitPriceCents,
          })),
          cartDiscountCents: 0,
          includeRecargoOnSale: Boolean(input.includeRecargo),
          asOfIso: toIso(invoiceDate),
        }));

      if (!snapshot) {
        throw new DomainConflictError(
          'Cannot issue a full Spanish VAT invoice without a verified tax calculation snapshot.',
          'TAX_SNAPSHOT_REQUIRED',
          409
        );
      }

      if (snapshot.totalPayableCents !== saleRow.totalCents) {
        throw new DomainConflictError(
          `Invoice total (${snapshot.totalPayableCents}c) does not reconcile with completed sale total (${saleRow.totalCents}c).`,
          'INVOICE_SALE_TOTAL_MISMATCH',
          409
        );
      }

      taxConfigVersion = snapshot.taxConfigVersion;
      subtotalCents = snapshot.grossTotalCents;
      discountCents = snapshot.totalDiscountCents;
      taxableBaseCents = snapshot.taxableBaseCents;
      totalVatCents = snapshot.totalVatCents;
      totalRecargoCents = snapshot.totalRecargoCents;
      totalPayableCents = snapshot.totalPayableCents;
      vatBreakdown = snapshot.breakdownByRate;
      invoiceLines = snapshot.lines.map((l, idx) => {
        const si = saleItemRows[idx];
        return {
          productId: l.productId,
          description: si?.productNameSnapshot ?? `Product #${l.productId}`,
          sku: si?.skuSnapshot ?? '',
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          discountCents: l.totalDiscountCents,
          taxTreatment: l.taxTreatment,
          vatRateBps: l.vatRateBps,
          recargoRateBps: l.recargoRateBps,
          taxableBaseCents: l.taxableBaseCents,
          vatCents: l.vatCents,
          recargoCents: l.recargoCents,
          lineTotalCents: l.totalLineCents,
        };
      });
    } else if (input.lines && input.lines.length > 0) {
      const prodIds = Array.from(new Set(input.lines.map((l) => l.productId)));
      const prodRows = await tx
        .select()
        .from(products)
        .where(and(eq(products.shopId, shop.id), inArray(products.id, prodIds)));
      const prodMap = new Map(prodRows.map((p) => [p.id, p]));

      const snapshot = await computeLiveSaleTaxIfActive({
        shopId: shop.id,
        items: input.lines.map((l) => {
          const prod = prodMap.get(l.productId);
          if (!prod) {
            throw new DomainConflictError(`Product #${l.productId} not found.`, 'PRODUCT_NOT_FOUND', 404);
          }
          return {
            productId: prod.id,
            quantity: l.quantity,
            unitPriceCents: l.unitPriceCents ?? prod.unitPriceCents,
            lineDiscountCents: l.lineDiscountCents ?? 0,
          };
        }),
        cartDiscountCents: input.cartDiscountCents ?? 0,
        includeRecargoOnSale: Boolean(input.includeRecargo),
        asOfIso: toIso(invoiceDate),
      });

      if (!snapshot) {
        throw new DomainConflictError(
          'Live tax calculations must be active to calculate invoice lines.',
          'LIVE_TAX_INACTIVE',
          409
        );
      }

      taxConfigVersion = snapshot.taxConfigVersion;
      subtotalCents = snapshot.grossTotalCents;
      discountCents = snapshot.totalDiscountCents;
      taxableBaseCents = snapshot.taxableBaseCents;
      totalVatCents = snapshot.totalVatCents;
      totalRecargoCents = snapshot.totalRecargoCents;
      totalPayableCents = snapshot.totalPayableCents;
      vatBreakdown = snapshot.breakdownByRate;
      invoiceLines = snapshot.lines.map((l, idx) => {
        const prod = prodMap.get(l.productId);
        return {
          productId: l.productId,
          description: input.lines![idx]?.description?.trim() || prod?.name || `Product #${l.productId}`,
          sku: prod?.sku ?? '',
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          discountCents: l.totalDiscountCents,
          taxTreatment: l.taxTreatment,
          vatRateBps: l.vatRateBps,
          recargoRateBps: l.recargoRateBps,
          taxableBaseCents: l.taxableBaseCents,
          vatCents: l.vatCents,
          recargoCents: l.recargoCents,
          lineTotalCents: l.totalLineCents,
        };
      });
    } else {
      throw new DomainConflictError(
        'Provide either a saleId or explicit product lines to issue a full invoice.',
        'INVOICE_SOURCE_REQUIRED',
        400
      );
    }

    // Atomic concurrency-safe sequence increment per (shopId, invoiceSeries)
    const [seqRow] = await tx
      .insert(invoiceSequences)
      .values({
        shopId: shop.id,
        invoiceSeries: series,
        lastSequenceNumber: 1,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [invoiceSequences.shopId, invoiceSequences.invoiceSeries],
        set: {
          lastSequenceNumber: sql`${invoiceSequences.lastSequenceNumber} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    const seqNum = seqRow.lastSequenceNumber;
    const invoiceNumber = formatInvoiceNumber(series, invoiceDate.getUTCFullYear(), seqNum);

    const [inserted] = await tx
      .insert(invoices)
      .values({
        shopId: shop.id,
        invoiceSeries: series,
        sequenceNumber: seqNum,
        invoiceNumber,
        invoiceType: 'full',
        status: 'issued',
        idempotencyKey,
        saleId,
        saleNumberSnapshot,
        invoiceDate,
        sellerLegalName: config.sellerLegalName,
        sellerTaxId: config.sellerTaxId,
        sellerAddress,
        customerLegalName: input.customerLegalName.trim(),
        customerTaxId: (input.customerTaxId ?? '').trim().toUpperCase(),
        customerBillingAddress: (input.customerBillingAddress ?? '').trim(),
        currencyCode: 'EUR',
        taxConfigVersion,
        taxRegimeSnapshot: config.regime,
        subtotalCents,
        discountCents,
        taxableBaseCents,
        totalVatCents,
        totalRecargoCents,
        totalPayableCents,
        vatBreakdown,
        lines: invoiceLines,
        verifactuMetadata: PHASE_01_VERIFACTU_METADATA,
        issuedByStaffId: actor.staffId,
        issuedByEmail: actor.email,
      })
      .returning();

    return { invoice: mapInvoice(inserted), idempotentReplay: false };
  });
}

export async function issueCorrectionInvoice(
  originalInvoiceId: number,
  input: IssueRectificativeInvoiceInput,
  actor: TaxActor
): Promise<{ invoice: FullInvoiceRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();
  const config = await getShopTaxConfiguration();
  if (config.regime === 'not_confirmed' || !config.invoicingEnabled) {
    throw new DomainConflictError(
      'Rectificative invoice issuance is disabled until the OWNER confirms the Spanish VAT regime and enables invoicing.',
      'INVOICING_NOT_ACTIVATED',
      409
    );
  }
  if (
    !config.sellerLegalName ||
    !config.sellerTaxId ||
    !config.sellerAddressLine ||
    !config.sellerCity ||
    !config.sellerPostalCode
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
    config.rectificativeInvoiceSeries ||
    'R'
  ).toUpperCase();
  const invoiceDate = parseOptionalDate(input.invoiceDate) ?? new Date();

  return db.transaction(async (tx) => {
    if (idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.shopId, shop.id), eq(invoices.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (existing) {
        return { invoice: mapInvoice(existing), idempotentReplay: true };
      }
    }

    const [orig] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, originalInvoiceId), eq(invoices.shopId, shop.id)))
      .limit(1);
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

    const negatedLines: InvoiceLineSnapshot[] = (orig.lines ?? []).map((l) => ({
      ...l,
      taxableBaseCents: -Math.abs(l.taxableBaseCents),
      vatCents: -Math.abs(l.vatCents),
      recargoCents: -Math.abs(l.recargoCents),
      lineTotalCents: -Math.abs(l.lineTotalCents),
    }));

    const negatedBreakdown: TaxRateBucketBreakdown[] = (orig.vatBreakdown ?? []).map((b) => ({
      ...b,
      grossBeforeDiscountCents: -Math.abs(b.grossBeforeDiscountCents),
      taxableBaseCents: -Math.abs(b.taxableBaseCents),
      vatCents: -Math.abs(b.vatCents),
      recargoCents: -Math.abs(b.recargoCents),
      totalCents: -Math.abs(b.totalCents),
    }));

    const [seqRow] = await tx
      .insert(invoiceSequences)
      .values({
        shopId: shop.id,
        invoiceSeries: series,
        lastSequenceNumber: 1,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [invoiceSequences.shopId, invoiceSequences.invoiceSeries],
        set: {
          lastSequenceNumber: sql`${invoiceSequences.lastSequenceNumber} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    const seqNum = seqRow.lastSequenceNumber;
    const invoiceNumber = formatInvoiceNumber(series, invoiceDate.getUTCFullYear(), seqNum);

    const [inserted] = await tx
      .insert(invoices)
      .values({
        shopId: shop.id,
        invoiceSeries: series,
        sequenceNumber: seqNum,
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
        invoiceDate,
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
      })
      .returning();

    return { invoice: mapInvoice(inserted), idempotentReplay: false };
  });
}

export async function getSpanishTaxReport(params?: {
  dateFrom?: string | null;
  dateTo?: string | null;
}): Promise<SpanishTaxReportResponse> {
  const shop = await ensureShopBootstrap();
  const [config, saleRows, refundRows, purchases, prodRows, catRows, overrides] =
    await Promise.all([
      getShopTaxConfiguration(),
      db.select().from(sales).where(eq(sales.shopId, shop.id)),
      db.select().from(refunds).where(eq(refunds.shopId, shop.id)),
      listSupplierPurchases(),
      db.select().from(products).where(eq(products.shopId, shop.id)),
      db.select().from(categories).where(eq(categories.shopId, shop.id)),
      listProductTaxOverrides(),
    ]);

  const mappedSales: SaleRecord[] = saleRows.map((s) => ({
    id: s.id,
    shopId: s.shopId,
    saleNumber: s.saleNumber ?? '',
    clientSaleUuid: s.clientSaleUuid,
    terminalId: s.terminalId,
    terminalCodeSnapshot: s.terminalCodeSnapshot,
    staffUserId: s.staffUserId,
    cashierNameSnapshot: s.cashierNameSnapshot,
    status: s.status as SaleRecord['status'],
    currencyCode: 'EUR',
    subtotalCents: s.subtotalCents,
    totalCents: s.totalCents,
    paidCents: s.paidCents,
    remainingDueCents: Math.max(0, s.totalCents - s.paidCents),
    paymentMethod: s.paymentMethod as SaleRecord['paymentMethod'],
    cashTenderedCents: s.cashTenderedCents ?? null,
    changeDueCents: s.changeDueCents ?? null,
    externalCardReference: s.externalCardReference ?? null,
    cancellationReason: s.cancellationReason,
    financialBreakdownSnapshot: s.financialBreakdownSnapshot ?? null,
    fiscalMetadata: s.fiscalMetadata ?? null,
    items: [],
    payments: [],
    occurredAt: toIso(s.occurredAt),
    completedAt: s.completedAt ? toIso(s.completedAt) : null,
    cancelledAt: s.cancelledAt ? toIso(s.cancelledAt) : null,
    syncedAt: toIso(s.syncedAt),
  }));

  const mappedRefunds: RefundRecord[] = refundRows.map((r) => ({
    id: r.id,
    shopId: r.shopId,
    refundNumber: r.refundNumber,
    saleId: r.saleId,
    saleNumberSnapshot: r.saleNumberSnapshot,
    terminalId: r.terminalId,
    terminalCodeSnapshot: r.terminalCodeSnapshot,
    cashShiftId: r.cashShiftId ?? null,
    processedByStaffId: r.processedByStaffId,
    processedByName: r.processedByNameSnapshot,
    authorizedByStaffId: r.authorizedByStaffId,
    authorizedByName: r.authorizedByNameSnapshot,
    authorizedByRole: r.authorizedByRoleSnapshot as RefundRecord['authorizedByRole'],
    refundType: r.refundType as RefundRecord['refundType'],
    refundMethod: r.refundMethod as RefundRecord['refundMethod'],
    amountCents: r.amountCents,
    reason: r.reason,
    restockItems: r.restockItems,
    providerReference: r.providerReference,
    fiscalMetadata: r.fiscalMetadata ?? null,
    items: [],
    createdAt: toIso(r.createdAt),
  }));

  const mappedProducts: ProductRecord[] = prodRows.map((p) => ({
    id: p.id,
    shopId: p.shopId,
    sku: p.sku,
    barcode: p.barcode ?? null,
    name: p.name,
    category: p.category,
    categoryId: p.categoryId ?? null,
    unitPriceCents: p.unitPriceCents,
    stockQuantity: p.stockQuantity,
    lowStockThreshold: p.lowStockThreshold,
    isActive: p.isActive,
    taxProfileRef: p.taxProfileRef ?? null,
    createdAt: toIso(p.createdAt),
    updatedAt: toIso(p.updatedAt),
  }));

  const mappedCategories: CategoryRecord[] = catRows.map((c) => ({
    id: c.id,
    shopId: c.shopId,
    parentId: c.parentId ?? null,
    name: c.name,
    slug: c.slug,
    description: c.description,
    isActive: c.isActive,
    taxTreatment: (c.taxTreatment as TaxTreatment) ?? 'unclassified',
    vatRateBps: c.vatRateBps ?? null,
    recargoRateBps: c.recargoRateBps ?? null,
    taxEffectiveFrom: c.taxEffectiveFrom ? toIso(c.taxEffectiveFrom) : null,
    taxEffectiveTo: c.taxEffectiveTo ? toIso(c.taxEffectiveTo) : null,
    taxVerificationStatus: c.taxVerificationStatus === 'verified' ? 'verified' : 'unverified',
    taxUpdatedAt: c.taxUpdatedAt ? toIso(c.taxUpdatedAt) : null,
    taxUpdatedByStaffId: c.taxUpdatedByStaffId ?? null,
    taxUpdatedByEmail: c.taxUpdatedByEmail ?? '',
    createdAt: toIso(c.createdAt),
    updatedAt: toIso(c.updatedAt),
  }));

  return buildSpanishTaxReport({
    regime: config.regime,
    liveCheckoutTaxEnabled: config.liveCheckoutTaxEnabled,
    dateFrom: params?.dateFrom ?? null,
    dateTo: params?.dateTo ?? null,
    sales: mappedSales,
    refunds: mappedRefunds,
    supplierPurchases: purchases,
    products: mappedProducts,
    categories: mappedCategories,
    productOverrides: overrides,
  });
}

// Re-export pure calculation helper for server-side preview routes
export { calculateSaleTax };

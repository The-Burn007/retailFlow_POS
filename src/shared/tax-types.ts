/**
 * Spanish VAT, Category-Level Tax Configuration, Full Invoicing,
 * and Domestic Spanish Supplier Purchase domain types (Phase 01).
 *
 * Monetary values are always represented as exact integer EUR cents.
 * Tax rates are represented in basis points (1% = 100 bps, 21% = 2100 bps,
 * 5.2% = 520 bps, 1.4% = 140 bps, 0.5% = 50 bps) to eliminate floating-point drift.
 */

export type SpanishTerritory = 'mainland_spain';
export type BusinessStructure = 'autonomo';

export type SpanishVatRegime =
  | 'not_confirmed'
  | 'general_vat'
  | 'recargo_de_equivalencia'
  | 'other_special';

export type TaxTreatment =
  | 'unclassified'
  | 'standard'
  | 'reduced'
  | 'super_reduced'
  | 'other_rate'
  | 'zero_rated'
  | 'exempt';

export type TaxVerificationStatus = 'unverified' | 'verified';

export type PriceInputMode = 'vat_inclusive' | 'vat_exclusive';

export type TaxClassificationSource = 'product_override' | 'category' | 'unverified';

export type SupplierVatDeductibilityStatus =
  | 'pending_review'
  | 'deductible'
  | 'non_deductible';

export type SupplierPurchasePaymentStatus = 'unpaid' | 'partial' | 'paid';

export type InvoiceType = 'full' | 'rectificative';
export type InvoiceStatus = 'draft' | 'issued';

/** Maximum accepted rounding variance between printed Spanish supplier invoice amounts and calculated values (€0.02). */
export const SUPPLIER_RECONCILIATION_TOLERANCE_CENTS = 2;

export type TaxHistoryChangeType =
  | 'regime_config'
  | 'category_tax'
  | 'product_override_upsert'
  | 'product_override_delete';

/**
 * Initial mainland Spain retail categories (African grocery & general merchandise).
 * Deliberately unverified and unclassified until confirmed by the OWNER.
 */
export const INITIAL_SPANISH_CATEGORIES: readonly { name: string; description: string }[] = [
  {
    name: 'Packaged Food',
    description:
      'Shelf-stable packaged groceries (classification varies by product, e.g. staple rice vs processed goods).',
  },
  {
    name: 'Fresh Food',
    description: 'Fresh produce, meats, fish, and perishable food items.',
  },
  {
    name: 'Frozen Food',
    description: 'Frozen food products and ingredients.',
  },
  {
    name: 'Drinks',
    description:
      'Beverages (legal VAT treatment depends on ingredients and statutory classification).',
  },
  {
    name: 'Cosmetics and Skincare',
    description: 'Personal care, body oils, lotions, soaps, and skincare items.',
  },
  {
    name: 'Hair Products and Extensions',
    description: 'Hair care, braids, wigs, weaves, and extensions.',
  },
  {
    name: 'Household and Cleaning Products',
    description: 'Detergents, home supplies, and general household merchandise.',
  },
] as const;

export interface ShopTaxConfiguration {
  id: number;
  shopId: number;
  territory: SpanishTerritory;
  businessStructure: BusinessStructure;
  regime: SpanishVatRegime;
  priceInputMode: PriceInputMode;
  /** Must remain false while regime === 'not_confirmed'; requires explicit owner activation. */
  liveCheckoutTaxEnabled: boolean;
  /** Must remain false until seller legal details and regime are confirmed. */
  invoicingEnabled: boolean;
  /** Deliberately inactive in Phase 01; reserved for future AEAT / VERI*FACTU phase. */
  verifactuEnabled: false;
  sellerLegalName: string;
  sellerTaxId: string;
  sellerAddressLine: string;
  sellerCity: string;
  sellerPostalCode: string;
  defaultInvoiceSeries: string;
  rectificativeInvoiceSeries: string;
  regimeEffectiveDate: string | null;
  regimeConfirmedAt: string | null;
  regimeConfirmedByStaffId: number | null;
  regimeConfirmedByEmail: string;
  configVersion: number;
  notes: string;
  updatedByStaffId: number | null;
  updatedByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export interface CategoryTaxMetadata {
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps: number | null;
  taxEffectiveFrom: string | null;
  taxEffectiveTo: string | null;
  taxVerificationStatus: TaxVerificationStatus;
  taxUpdatedAt: string | null;
  taxUpdatedByStaffId: number | null;
  taxUpdatedByEmail: string;
}

export interface CategoryTaxSummaryRecord extends CategoryTaxMetadata {
  id: number;
  shopId: number;
  parentId: number | null;
  name: string;
  slug: string;
  description: string;
  isActive: boolean;
  productCount: number;
  unverifiedProductCount: number;
  overrideProductCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductTaxOverrideRecord {
  id: number;
  shopId: number;
  productId: number;
  productName?: string;
  productSku?: string;
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isActive: boolean;
  verificationStatus: TaxVerificationStatus;
  reason: string;
  updatedByStaffId: number | null;
  updatedByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedProductTaxClassification {
  productId: number;
  source: TaxClassificationSource;
  verified: boolean;
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  categoryId: number | null;
  categoryName: string | null;
  overrideId: number | null;
  rejectionReason: string | null;
}

export interface TaxConfigurationHistoryRecord {
  id: number;
  shopId: number;
  changeType: TaxHistoryChangeType;
  targetId: string;
  effectiveDate: string | null;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown>;
  reason: string;
  actorStaffId: number | null;
  actorEmail: string;
  actorRole: string;
  createdAt: string;
}

export interface TaxRateBucketBreakdown {
  taxTreatment: TaxTreatment;
  vatRateBps: number;
  recargoRateBps: number;
  grossBeforeDiscountCents: number;
  discountCents: number;
  taxableBaseCents: number;
  vatCents: number;
  recargoCents: number;
  totalCents: number;
  lineCount: number;
}

export interface SaleItemTaxSnapshot {
  productId: number;
  quantity: number;
  unitPriceCents: number;
  priceInputMode: PriceInputMode;
  classificationSource: Exclude<TaxClassificationSource, 'unverified'>;
  taxTreatment: TaxTreatment;
  vatRateBps: number;
  recargoRateBps: number;
  grossLineCents: number;
  lineDiscountCents: number;
  allocatedCartDiscountCents: number;
  totalDiscountCents: number;
  taxableBaseCents: number;
  vatCents: number;
  recargoCents: number;
  totalLineCents: number;
  categoryId: number | null;
  overrideId: number | null;
}

export interface SaleTaxSnapshot {
  schemaVersion: 'es-vat-v1';
  calculatedAt: string;
  territory: SpanishTerritory;
  regime: SpanishVatRegime;
  taxConfigVersion: number;
  priceInputMode: PriceInputMode;
  includeRecargoOnSale: boolean;
  grossTotalCents: number;
  totalDiscountCents: number;
  taxableBaseCents: number;
  totalVatCents: number;
  totalRecargoCents: number;
  totalPayableCents: number;
  breakdownByRate: TaxRateBucketBreakdown[];
  lines: SaleItemTaxSnapshot[];
}

export interface RefundTaxSnapshot {
  schemaVersion: 'es-vat-refund-v1';
  originalSaleId: number;
  originalTaxConfigVersion: number;
  regime: SpanishVatRegime;
  taxableBaseCents: number;
  totalVatCents: number;
  totalRecargoCents: number;
  totalRefundCents: number;
  breakdownByRate: TaxRateBucketBreakdown[];
}

export interface InvoiceLineSnapshot {
  productId: number | null;
  description: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  taxTreatment: TaxTreatment;
  vatRateBps: number;
  recargoRateBps: number;
  taxableBaseCents: number;
  vatCents: number;
  recargoCents: number;
  lineTotalCents: number;
}

export interface VeriFactuReadinessMetadata {
  status: 'inactive_phase_01';
  aeatSubmissionEnabled: false;
  qrGenerationEnabled: false;
  recordSigningEnabled: false;
  chainHashPlaceholder: null;
  note: string;
}

export interface FullInvoiceRecord {
  id: number;
  shopId: number;
  invoiceSeries: string;
  sequenceNumber: number;
  invoiceNumber: string;
  invoiceType: InvoiceType;
  status: InvoiceStatus;
  idempotencyKey: string | null;
  saleId: number | null;
  saleNumberSnapshot: string;
  originalInvoiceId: number | null;
  originalInvoiceNumber: string | null;
  refundId: number | null;
  correctionReason: string;
  invoiceDate: string;
  sellerLegalName: string;
  sellerTaxId: string;
  sellerAddress: string;
  customerLegalName: string;
  customerTaxId: string;
  customerBillingAddress: string;
  currencyCode: 'EUR';
  taxConfigVersion: number;
  taxRegimeSnapshot: SpanishVatRegime;
  subtotalCents: number;
  discountCents: number;
  taxableBaseCents: number;
  totalVatCents: number;
  totalRecargoCents: number;
  totalPayableCents: number;
  vatBreakdown: TaxRateBucketBreakdown[];
  lines: InvoiceLineSnapshot[];
  verifactuMetadata: VeriFactuReadinessMetadata;
  issuedByStaffId: number | null;
  issuedByEmail: string;
  createdAt: string;
}

export interface SupplierPurchaseLineRecord {
  id: number;
  purchaseId: number;
  productId: number | null;
  description: string;
  sku: string;
  quantity: number;
  unitCostCents: number;
  taxableBaseCents: number;
  vatRateBps: number;
  vatCents: number;
  recargoApplicable: boolean;
  recargoRateBps: number;
  recargoCents: number;
  lineTotalCents: number;
  calculatedVatCents: number;
  calculatedRecargoCents: number;
  calculatedLineTotalCents: number;
  reconciliationVarianceCents: number;
}

/**
 * Domestic Spanish supplier purchase record (strictly mainland Spain suppliers;
 * zero import, customs, duty, or FX fields).
 */
export interface SupplierPurchaseRecord {
  id: number;
  shopId: number;
  idempotencyKey: string | null;
  supplierId: number | null;
  supplierName: string;
  supplierTaxId: string;
  supplierAddress: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  currencyCode: 'EUR';
  taxableBaseCents: number;
  totalVatCents: number;
  totalRecargoCents: number;
  totalCostCents: number;
  vatDeductibleStatus: SupplierVatDeductibilityStatus;
  paymentStatus: SupplierPurchasePaymentStatus;
  documentReference: string;
  notes: string;
  lines: SupplierPurchaseLineRecord[];
  recordedByStaffId: number | null;
  recordedByEmail: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaxReportRateRow {
  taxTreatment: TaxTreatment;
  vatRateBps: number;
  salesTaxableBaseCents: number;
  outputVatCents: number;
  salesGrossCents: number;
  refundTaxableBaseCents: number;
  refundVatCents: number;
  netTaxableBaseCents: number;
  netOutputVatCents: number;
  supplierPurchaseBaseCents: number;
  supplierPurchaseVatCents: number;
  potentiallyDeductibleInputVatCents: number;
  supplierRecargoCents: number;
}

export interface TaxReportPeriodSummary {
  periodKey: string;
  label: string;
  salesTaxableBaseCents: number;
  outputVatCents: number;
  refundVatCents: number;
  netOutputVatCents: number;
  supplierPurchaseVatCents: number;
  potentiallyDeductibleInputVatCents: number;
  recargoCents: number;
}

export interface UnclassifiedProductWarning {
  productId: number;
  sku: string;
  name: string;
  category: string;
  categoryId: number | null;
  reason: string;
}

export interface SpanishTaxReportResponse {
  generatedAt: string;
  dateFrom: string | null;
  dateTo: string | null;
  regime: SpanishVatRegime;
  liveCheckoutTaxEnabled: boolean;
  statutoryDisclaimer: string;
  modeloAutomationEnabled: false;
  summary: {
    salesTaxableBaseCents: number;
    salesOutputVatCents: number;
    refundTaxableBaseCents: number;
    refundOutputVatCents: number;
    netOutputVatCents: number;
    supplierPurchaseBaseCents: number;
    supplierVatPaidCents: number;
    potentiallyDeductibleInputVatCents: number;
    nonDeductibleOrPendingSupplierVatCents: number;
    supplierRecargoDeEquivalenciaCents: number;
    salesRecargoDeEquivalenciaCents: number;
    unclassifiedProductsCount: number;
    unverifiedCategoriesCount: number;
    unverifiedOverridesCount: number;
  };
  byVatRate: TaxReportRateRow[];
  monthlySummaries: TaxReportPeriodSummary[];
  quarterlySummaries: TaxReportPeriodSummary[];
  unclassifiedProducts: UnclassifiedProductWarning[];
  unverifiedCategories: Array<{ id: number; name: string; productCount: number }>;
  unverifiedOverrides: Array<{
    overrideId: number;
    productId: number;
    productName: string;
    taxTreatment: TaxTreatment;
  }>;
}

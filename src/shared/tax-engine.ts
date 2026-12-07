/**
 * Reusable Spanish VAT & Recargo de Equivalencia Calculation Engine.
 *
 * Design guarantees:
 * - Pure integer EUR cents using BigInt intermediate arithmetic (zero float drift).
 * - Deterministic commercial half-away-from-zero rounding.
 * - Supports VAT-inclusive and VAT-exclusive pricing.
 * - Supports 4%, 10%, 21%, other legally configured rates, zero-rated, and exempt treatments.
 * - Supports mixed-rate sales, line & cart discounts, quantities, refunds/corrections,
 *   and configurable recargo de equivalencia as a separately identifiable surcharge.
 * - NEVER silently defaults unclassified/unverified products to 21% or any other rate.
 */

import { assertSafeNonNegativeInt, assertSafePositiveInt, bigIntToSafeNumber } from './money.ts';
import {
  SUPPLIER_RECONCILIATION_TOLERANCE_CENTS,
  type CategoryTaxMetadata,
  type PriceInputMode,
  type ProductTaxOverrideRecord,
  type RefundTaxSnapshot,
  type ResolvedProductTaxClassification,
  type SaleItemTaxSnapshot,
  type SaleTaxSnapshot,
  type SpanishTaxReportResponse,
  type SpanishVatRegime,
  type SupplierPurchaseRecord,
  type TaxRateBucketBreakdown,
  type TaxReportPeriodSummary,
  type TaxReportRateRow,
  type TaxTreatment,
  type UnclassifiedProductWarning,
} from './tax-types.ts';
import type { CategoryRecord, ProductRecord, RefundRecord, SaleRecord } from './types.ts';

const BPS_SCALE = 10_000n;

export class TaxCalculationError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'TaxCalculationError';
    this.code = code;
  }
}

/**
 * Deterministic half-away-from-zero integer division on non-negative BigInts:
 * round(numerator / denominator).
 */
export function roundDivHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('Denominator must be positive.');
  }
  if (numerator < 0n) {
    return -roundDivHalfUp(-numerator, denominator);
  }
  return (numerator * 2n + denominator) / (2n * denominator);
}

export function assertValidRateBps(rateBps: number, label: string): number {
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10_000) {
    throw new TaxCalculationError(
      `${label} must be an integer in basis points between 0 and 10000 (0% to 100%).`,
      'INVALID_TAX_RATE'
    );
  }
  return rateBps;
}

export function formatBpsAsPercent(rateBps: number | null | undefined): string {
  if (rateBps === null || rateBps === undefined) return '—';
  const whole = Math.trunc(rateBps / 100);
  const frac = Math.abs(rateBps % 100);
  if (frac === 0) return `${whole}%`;
  const trimmed = String(frac).padStart(2, '0').replace(/0+$/, '');
  return `${whole}.${trimmed}%`;
}

export function isEffectiveOnDate(
  effectiveFrom: string | null | undefined,
  effectiveTo: string | null | undefined,
  asOfIso: string
): boolean {
  const asOfMs = Date.parse(asOfIso);
  if (!Number.isFinite(asOfMs)) return true;
  if (effectiveFrom) {
    const fromMs = Date.parse(effectiveFrom);
    if (Number.isFinite(fromMs) && asOfMs < fromMs) return false;
  }
  if (effectiveTo) {
    const toMs = Date.parse(effectiveTo);
    if (Number.isFinite(toMs) && asOfMs > toMs) return false;
  }
  return true;
}

/**
 * Validates that a tax treatment and rate combination is legally coherent
 * without assuming any default rate when unclassified.
 */
export function resolveEffectiveRateBps(
  treatment: TaxTreatment,
  configuredVatRateBps: number | null
): number {
  if (treatment === 'unclassified') {
    throw new TaxCalculationError(
      'Cannot calculate VAT for an unclassified product or category.',
      'UNCLASSIFIED_TAX_TREATMENT'
    );
  }
  if (treatment === 'exempt' || treatment === 'zero_rated') {
    if (configuredVatRateBps !== null && configuredVatRateBps !== 0) {
      throw new TaxCalculationError(
        `${treatment} treatment requires a 0% VAT rate.`,
        'INVALID_ZERO_OR_EXEMPT_RATE'
      );
    }
    return 0;
  }
  if (configuredVatRateBps === null) {
    throw new TaxCalculationError(
      `Tax treatment "${treatment}" requires an explicit VAT rate in basis points.`,
      'MISSING_VAT_RATE'
    );
  }
  return assertValidRateBps(configuredVatRateBps, 'vatRateBps');
}

/**
 * Resolves a product's tax classification using strict 3-tier priority:
 *  1. Product-specific verified active tax override (within effective dates)
 *  2. Category-level verified active tax assignment (within effective dates)
 *  3. Unverified — NEVER silently assigns 21% or any fallback rate.
 */
export function resolveProductTaxClassification(params: {
  product: Pick<ProductRecord, 'id' | 'name' | 'categoryId' | 'category'>;
  category?: (Pick<CategoryRecord, 'id' | 'name' | 'isActive'> & Partial<CategoryTaxMetadata>) | null;
  productOverride?: ProductTaxOverrideRecord | null;
  asOfIso?: string;
}): ResolvedProductTaxClassification {
  const asOf = params.asOfIso ?? new Date().toISOString();
  const { product, category, productOverride } = params;

  // Priority 1: Product-specific verified active override within effective window
  if (productOverride && productOverride.isActive) {
    const inWindow = isEffectiveOnDate(
      productOverride.effectiveFrom,
      productOverride.effectiveTo,
      asOf
    );
    if (inWindow) {
      if (
        productOverride.verificationStatus === 'verified' &&
        productOverride.taxTreatment !== 'unclassified'
      ) {
        const rateBps =
          productOverride.taxTreatment === 'exempt' ||
          productOverride.taxTreatment === 'zero_rated'
            ? 0
            : productOverride.vatRateBps;
        if (rateBps !== null && rateBps >= 0) {
          return {
            productId: product.id,
            source: 'product_override',
            verified: true,
            taxTreatment: productOverride.taxTreatment,
            vatRateBps: rateBps,
            recargoRateBps: productOverride.recargoRateBps ?? 0,
            effectiveFrom: productOverride.effectiveFrom,
            effectiveTo: productOverride.effectiveTo,
            categoryId: category?.id ?? product.categoryId ?? null,
            categoryName: category?.name ?? product.category ?? null,
            overrideId: productOverride.id,
            rejectionReason: null,
          };
        }
      }
      // An active unverified override explicitly flags the product as unverified
      // rather than silently falling back to a category rate.
      return {
        productId: product.id,
        source: 'unverified',
        verified: false,
        taxTreatment: productOverride.taxTreatment,
        vatRateBps: null,
        recargoRateBps: null,
        effectiveFrom: productOverride.effectiveFrom,
        effectiveTo: productOverride.effectiveTo,
        categoryId: category?.id ?? product.categoryId ?? null,
        categoryName: category?.name ?? product.category ?? null,
        overrideId: productOverride.id,
        rejectionReason: `Product "${product.name}" has an unverified product-level tax override.`,
      };
    }
  }

  // Priority 2: Category-level verified active tax assignment within effective window
  if (category && category.isActive) {
    const inWindow = isEffectiveOnDate(
      category.taxEffectiveFrom,
      category.taxEffectiveTo,
      asOf
    );
    if (
      inWindow &&
      category.taxVerificationStatus === 'verified' &&
      category.taxTreatment &&
      category.taxTreatment !== 'unclassified'
    ) {
      const rateBps =
        category.taxTreatment === 'exempt' || category.taxTreatment === 'zero_rated'
          ? 0
          : (category.vatRateBps ?? null);
      if (rateBps !== null && rateBps >= 0) {
        return {
          productId: product.id,
          source: 'category',
          verified: true,
          taxTreatment: category.taxTreatment,
          vatRateBps: rateBps,
          recargoRateBps: category.recargoRateBps ?? 0,
          effectiveFrom: category.taxEffectiveFrom ?? null,
          effectiveTo: category.taxEffectiveTo ?? null,
          categoryId: category.id,
          categoryName: category.name,
          overrideId: null,
          rejectionReason: null,
        };
      }
    }
  }

  // Priority 3: Unverified — refuse to invent a VAT rate
  return {
    productId: product.id,
    source: 'unverified',
    verified: false,
    taxTreatment: 'unclassified',
    vatRateBps: null,
    recargoRateBps: null,
    effectiveFrom: null,
    effectiveTo: null,
    categoryId: category?.id ?? product.categoryId ?? null,
    categoryName: category?.name ?? product.category ?? null,
    overrideId: null,
    rejectionReason: category
      ? `Neither product "${product.name}" nor category "${category.name}" has a verified active VAT classification.`
      : `Product "${product.name}" has no verified category or product-level VAT classification.`,
  };
}

export interface LineTaxCalculationInput {
  productId: number;
  quantity: number;
  unitPriceCents: number;
  /** Optional explicit line discount in cents (applied in the same priceInputMode). */
  lineDiscountCents?: number;
  classification: ResolvedProductTaxClassification;
}

export interface SaleTaxCalculationInput {
  regime: SpanishVatRegime;
  taxConfigVersion: number;
  priceInputMode: PriceInputMode;
  /** Optional cart-wide discount in cents allocated proportionally across lines. */
  cartDiscountCents?: number;
  /**
   * Whether recargo de equivalencia surcharge is explicitly applicable to the sale
   * (e.g. wholesale supply to a recargo retailer; typically false for B2C retail consumers).
   */
  includeRecargoOnSale?: boolean;
  calculatedAt?: string;
  lines: readonly LineTaxCalculationInput[];
}

/**
 * Computes exact taxable base, VAT, optional recargo, and total for a single net or gross amount.
 */
export function calculateAmountTaxBreakdown(params: {
  amountCents: number;
  priceInputMode: PriceInputMode;
  taxTreatment: TaxTreatment;
  vatRateBps: number | null;
  recargoRateBps?: number | null;
  includeRecargo?: boolean;
}): {
  taxableBaseCents: number;
  vatCents: number;
  recargoCents: number;
  totalCents: number;
  vatRateBps: number;
  recargoRateBps: number;
} {
  const safeAmount = assertSafeNonNegativeInt(params.amountCents, 'amountCents');
  const vatBps = resolveEffectiveRateBps(params.taxTreatment, params.vatRateBps);
  const recBps =
    params.includeRecargo &&
    params.taxTreatment !== 'exempt' &&
    params.taxTreatment !== 'zero_rated' &&
    params.recargoRateBps != null
      ? assertValidRateBps(params.recargoRateBps, 'recargoRateBps')
      : 0;

  const amountBig = BigInt(safeAmount);
  const vatBigRate = BigInt(vatBps);
  const recBigRate = BigInt(recBps);

  if (params.priceInputMode === 'vat_inclusive') {
    // Total = base * (10000 + vatBps + recBps) / 10000
    // Base = round(total * 10000 / (10000 + vatBps + recBps))
    const divisor = BPS_SCALE + vatBigRate + recBigRate;
    const baseBig = roundDivHalfUp(amountBig * BPS_SCALE, divisor);
    const recBig = recBigRate > 0n ? roundDivHalfUp(baseBig * recBigRate, BPS_SCALE) : 0n;
    // VAT absorbs any 1-cent rounding residual so base + vat + recargo === total strictly
    const vatBig = vatBigRate > 0n ? amountBig - baseBig - recBig : 0n;
    const adjustedBase = vatBigRate === 0n && recBigRate === 0n ? amountBig : baseBig;

    return {
      taxableBaseCents: bigIntToSafeNumber(adjustedBase, 'taxableBaseCents'),
      vatCents: bigIntToSafeNumber(vatBig < 0n ? 0n : vatBig, 'vatCents'),
      recargoCents: bigIntToSafeNumber(recBig, 'recargoCents'),
      totalCents: safeAmount,
      vatRateBps: vatBps,
      recargoRateBps: recBps,
    };
  }

  // VAT-exclusive pricing: amountCents IS the taxable base
  const vatBig = vatBigRate > 0n ? roundDivHalfUp(amountBig * vatBigRate, BPS_SCALE) : 0n;
  const recBig = recBigRate > 0n ? roundDivHalfUp(amountBig * recBigRate, BPS_SCALE) : 0n;
  const totalBig = amountBig + vatBig + recBig;

  return {
    taxableBaseCents: safeAmount,
    vatCents: bigIntToSafeNumber(vatBig, 'vatCents'),
    recargoCents: bigIntToSafeNumber(recBig, 'recargoCents'),
    totalCents: bigIntToSafeNumber(totalBig, 'totalCents'),
    vatRateBps: vatBps,
    recargoRateBps: recBps,
  };
}

/**
 * Allocates a cart-wide integer cent discount proportionally across line net-of-line-discount amounts,
 * distributing any rounding remainder deterministically to the largest lines first.
 */
function allocateCartDiscountProportionally(
  lineAmountsCents: readonly number[],
  cartDiscountCents: number
): number[] {
  const safeDiscount = assertSafeNonNegativeInt(cartDiscountCents, 'cartDiscountCents');
  const total = lineAmountsCents.reduce((sum, v) => sum + v, 0);
  if (safeDiscount === 0 || total === 0) {
    return lineAmountsCents.map(() => 0);
  }
  if (safeDiscount > total) {
    throw new TaxCalculationError(
      'Cart discount cannot exceed the sum of line amounts after line discounts.',
      'DISCOUNT_EXCEEDS_SUBTOTAL'
    );
  }

  const totalBig = BigInt(total);
  const discBig = BigInt(safeDiscount);
  const baseAlloc: number[] = [];
  const remainders: Array<{ index: number; rem: bigint; lineAmt: number }> = [];
  let allocatedSum = 0;

  for (let i = 0; i < lineAmountsCents.length; i++) {
    const amt = lineAmountsCents[i];
    const num = BigInt(amt) * discBig;
    const floorVal = Number(num / totalBig);
    const rem = num % totalBig;
    baseAlloc.push(floorVal);
    allocatedSum += floorVal;
    remainders.push({ index: i, rem, lineAmt: amt });
  }

  let leftover = safeDiscount - allocatedSum;
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
    if (b.lineAmt !== a.lineAmt) return b.lineAmt - a.lineAmt;
    return a.index - b.index;
  });

  for (let i = 0; i < remainders.length && leftover > 0; i++) {
    const idx = remainders[i].index;
    if (baseAlloc[idx] < lineAmountsCents[idx]) {
      baseAlloc[idx] += 1;
      leftover -= 1;
    }
  }

  return baseAlloc;
}

/**
 * Authoritative multi-line Spanish VAT & recargo calculation producing an immutable SaleTaxSnapshot.
 * Rejects unverified product classifications instead of silently applying a default rate.
 */
export function calculateSaleTax(input: SaleTaxCalculationInput): SaleTaxSnapshot {
  if (input.lines.length === 0) {
    throw new TaxCalculationError('At least one line item is required for tax calculation.', 'EMPTY_LINES');
  }

  const includeRecargo = Boolean(input.includeRecargoOnSale);
  const calculatedAt = input.calculatedAt ?? new Date().toISOString();

  // Step 1: Validate every line & reject any unverified classification
  const prepared = input.lines.map((line) => {
    if (!line.classification.verified || line.classification.source === 'unverified') {
      throw new TaxCalculationError(
        line.classification.rejectionReason ??
          `Product #${line.productId} has an unverified tax classification.`,
        'UNVERIFIED_PRODUCT_TAX'
      );
    }

    const qty = assertSafePositiveInt(line.quantity, 'quantity');
    const unit = assertSafeNonNegativeInt(line.unitPriceCents, 'unitPriceCents');
    const grossLineCents = bigIntToSafeNumber(BigInt(unit) * BigInt(qty), 'grossLineCents');
    const lineDiscountCents = assertSafeNonNegativeInt(
      line.lineDiscountCents ?? 0,
      'lineDiscountCents'
    );
    if (lineDiscountCents > grossLineCents) {
      throw new TaxCalculationError(
        `Line discount (${lineDiscountCents}) exceeds line gross amount (${grossLineCents}) for product #${line.productId}.`,
        'DISCOUNT_EXCEEDS_LINE'
      );
    }

    const effectiveVatBps = resolveEffectiveRateBps(
      line.classification.taxTreatment,
      line.classification.vatRateBps
    );
    const effectiveRecargoBps =
      includeRecargo &&
      line.classification.taxTreatment !== 'exempt' &&
      line.classification.taxTreatment !== 'zero_rated' &&
      line.classification.recargoRateBps != null
        ? assertValidRateBps(line.classification.recargoRateBps, 'recargoRateBps')
        : 0;

    return {
      line,
      qty,
      unit,
      grossLineCents,
      lineDiscountCents,
      afterLineDiscountCents: grossLineCents - lineDiscountCents,
      effectiveVatBps,
      effectiveRecargoBps,
    };
  });

  // Step 2: Allocate optional cart-level discount proportionally across lines
  const cartDiscounts = allocateCartDiscountProportionally(
    prepared.map((p) => p.afterLineDiscountCents),
    input.cartDiscountCents ?? 0
  );

  // Step 3: Compute line-level tax snapshots
  const lineSnapshots: SaleItemTaxSnapshot[] = prepared.map((p, idx) => {
    const allocatedCartDiscountCents = cartDiscounts[idx];
    const totalDiscountCents = p.lineDiscountCents + allocatedCartDiscountCents;
    const netAmountAfterDiscounts = p.grossLineCents - totalDiscountCents;

    const breakdown = calculateAmountTaxBreakdown({
      amountCents: netAmountAfterDiscounts,
      priceInputMode: input.priceInputMode,
      taxTreatment: p.line.classification.taxTreatment,
      vatRateBps: p.effectiveVatBps,
      recargoRateBps: p.effectiveRecargoBps,
      includeRecargo,
    });

    return {
      productId: p.line.productId,
      quantity: p.qty,
      unitPriceCents: p.unit,
      priceInputMode: input.priceInputMode,
      classificationSource: p.line.classification.source as Exclude<
        ResolvedProductTaxClassification['source'],
        'unverified'
      >,
      taxTreatment: p.line.classification.taxTreatment,
      vatRateBps: breakdown.vatRateBps,
      recargoRateBps: breakdown.recargoRateBps,
      grossLineCents: p.grossLineCents,
      lineDiscountCents: p.lineDiscountCents,
      allocatedCartDiscountCents,
      totalDiscountCents,
      taxableBaseCents: breakdown.taxableBaseCents,
      vatCents: breakdown.vatCents,
      recargoCents: breakdown.recargoCents,
      totalLineCents: breakdown.totalCents,
      categoryId: p.line.classification.categoryId,
      overrideId: p.line.classification.overrideId,
    };
  });

  // Step 4: Group breakdown by (taxTreatment, vatRateBps, recargoRateBps)
  const bucketMap = new Map<string, TaxRateBucketBreakdown>();
  for (const ls of lineSnapshots) {
    const key = `${ls.taxTreatment}:${ls.vatRateBps}:${ls.recargoRateBps}`;
    const existing = bucketMap.get(key);
    if (existing) {
      existing.grossBeforeDiscountCents += ls.grossLineCents;
      existing.discountCents += ls.totalDiscountCents;
      existing.taxableBaseCents += ls.taxableBaseCents;
      existing.vatCents += ls.vatCents;
      existing.recargoCents += ls.recargoCents;
      existing.totalCents += ls.totalLineCents;
      existing.lineCount += 1;
    } else {
      bucketMap.set(key, {
        taxTreatment: ls.taxTreatment,
        vatRateBps: ls.vatRateBps,
        recargoRateBps: ls.recargoRateBps,
        grossBeforeDiscountCents: ls.grossLineCents,
        discountCents: ls.totalDiscountCents,
        taxableBaseCents: ls.taxableBaseCents,
        vatCents: ls.vatCents,
        recargoCents: ls.recargoCents,
        totalCents: ls.totalLineCents,
        lineCount: 1,
      });
    }
  }

  const breakdownByRate = Array.from(bucketMap.values()).sort((a, b) => {
    if (b.vatRateBps !== a.vatRateBps) return b.vatRateBps - a.vatRateBps;
    return a.taxTreatment.localeCompare(b.taxTreatment);
  });

  const grossTotalCents = lineSnapshots.reduce((s, l) => s + l.grossLineCents, 0);
  const totalDiscountCents = lineSnapshots.reduce((s, l) => s + l.totalDiscountCents, 0);
  const taxableBaseCents = lineSnapshots.reduce((s, l) => s + l.taxableBaseCents, 0);
  const totalVatCents = lineSnapshots.reduce((s, l) => s + l.vatCents, 0);
  const totalRecargoCents = lineSnapshots.reduce((s, l) => s + l.recargoCents, 0);
  const totalPayableCents = lineSnapshots.reduce((s, l) => s + l.totalLineCents, 0);

  return {
    schemaVersion: 'es-vat-v1',
    calculatedAt,
    territory: 'mainland_spain',
    regime: input.regime,
    taxConfigVersion: input.taxConfigVersion,
    priceInputMode: input.priceInputMode,
    includeRecargoOnSale: includeRecargo,
    grossTotalCents,
    totalDiscountCents,
    taxableBaseCents,
    totalVatCents,
    totalRecargoCents,
    totalPayableCents,
    breakdownByRate,
    lines: lineSnapshots,
  };
}

/**
 * Computes exact proportional line refund cents from the original payable line total
 * (`saleItem.lineTotalCents`) using BigInt half-away-from-zero rounding, with remainder
 * absorption on the final remaining units so sequential partial refunds sum exactly to
 * the original payable total (preserving VAT-exclusive gross totals and discounts).
 */
export function calculateProportionalRefundLineCents(params: {
  originalLineTotalCents: number;
  originalQuantity: number;
  alreadyRefundedLineCents: number;
  remainingQuantity: number;
  refundQuantity: number;
}): number {
  const origTotal = assertSafeNonNegativeInt(params.originalLineTotalCents, 'originalLineTotalCents');
  const origQty = assertSafePositiveInt(params.originalQuantity, 'originalQuantity');
  const alreadyRefunded = assertSafeNonNegativeInt(
    params.alreadyRefundedLineCents,
    'alreadyRefundedLineCents'
  );
  const remainingQty = assertSafePositiveInt(params.remainingQuantity, 'remainingQuantity');
  const refundQty = assertSafePositiveInt(params.refundQuantity, 'refundQuantity');
  if (refundQty > remainingQty) {
    throw new TaxCalculationError(
      `Refund quantity (${refundQty}) exceeds remaining refundable quantity (${remainingQty}).`,
      'REFUND_QTY_EXCEEDS_REMAINING'
    );
  }

  const remainingCents = Math.max(0, origTotal - alreadyRefunded);
  if (refundQty === remainingQty) {
    return remainingCents;
  }
  const proportional = Number(
    roundDivHalfUp(BigInt(origTotal) * BigInt(refundQty), BigInt(origQty))
  );
  return Math.min(remainingCents, proportional);
}

function computeRefundLineTaxStep(params: {
  origLine: SaleItemTaxSnapshot;
  remQty: number;
  remTotal: number;
  remBase: number;
  remVat: number;
  remRecargo: number;
  stepQty: number;
}): {
  lineTotal: number;
  lineBase: number;
  lineVat: number;
  lineRecargo: number;
} {
  const { origLine, remQty, remTotal, remBase, remVat, remRecargo, stepQty } = params;
  if (stepQty === remQty) {
    return {
      lineTotal: remTotal,
      lineBase: remBase,
      lineVat: remVat,
      lineRecargo: remRecargo,
    };
  }

  const ratioNum = BigInt(stepQty);
  const ratioDen = BigInt(origLine.quantity);

  const lineTotal = Math.min(
    remTotal,
    Number(roundDivHalfUp(BigInt(origLine.totalLineCents) * ratioNum, ratioDen))
  );
  let lineRecargo = Math.min(
    remRecargo,
    lineTotal,
    Number(roundDivHalfUp(BigInt(origLine.recargoCents) * ratioNum, ratioDen))
  );
  let lineVat = Math.min(
    remVat,
    Math.max(0, lineTotal - lineRecargo),
    Number(roundDivHalfUp(BigInt(origLine.vatCents) * ratioNum, ratioDen))
  );
  let lineBase = lineTotal - lineVat - lineRecargo;

  // Preserve inductive non-negativity & remaining-component bounds (never over-refund base/vat/recargo)
  if (lineBase > remBase) {
    let overflow = lineBase - remBase;
    const addVat = Math.min(overflow, remVat - lineVat);
    lineVat += addVat;
    overflow -= addVat;
    const addRecargo = Math.min(overflow, remRecargo - lineRecargo);
    lineRecargo += addRecargo;
    lineBase = lineTotal - lineVat - lineRecargo;
  }

  return { lineTotal, lineBase, lineVat, lineRecargo };
}

/**
 * Calculates proportional tax reversal for a full or partial refund using the
 * original sale's immutable tax snapshot (never re-reading current rates!).
 *
 * When `priorRefundQuantities` is supplied for sequential partial refunds on the same line,
 * deterministic replay guarantees every step satisfies `base + vat + recargo === total`,
 * never exceeds remaining quantities/amounts, and the final refund absorbs any rounding
 * remainder so cumulative refunds equal the original sale snapshot to the exact cent.
 */
export function calculateRefundTaxFromSaleSnapshot(params: {
  originalSaleId: number;
  originalSnapshot: SaleTaxSnapshot;
  refundLines: ReadonlyArray<{
    productId: number;
    quantity: number;
    saleItemIndex?: number;
    priorRefundQuantities?: ReadonlyArray<number>;
  }>;
}): RefundTaxSnapshot {
  const { originalSaleId, originalSnapshot, refundLines } = params;
  const bucketMap = new Map<string, TaxRateBucketBreakdown>();

  const seenLineIndices = new Set<number>();

  for (const rl of refundLines) {
    const qty = assertSafePositiveInt(rl.quantity, 'refundQuantity');
    let origLineIdx = -1;
    if (rl.saleItemIndex !== undefined) {
      if (
        Number.isInteger(rl.saleItemIndex) &&
        rl.saleItemIndex >= 0 &&
        rl.saleItemIndex < originalSnapshot.lines.length &&
        originalSnapshot.lines[rl.saleItemIndex].productId === rl.productId
      ) {
        origLineIdx = rl.saleItemIndex;
      } else {
        throw new TaxCalculationError(
          `Sale item index #${rl.saleItemIndex} does not match product #${rl.productId} in original sale tax snapshot.`,
          'REFUND_LINE_NOT_IN_SNAPSHOT'
        );
      }
    } else {
      const matchingIndices: number[] = [];
      for (let i = 0; i < originalSnapshot.lines.length; i += 1) {
        if (originalSnapshot.lines[i].productId === rl.productId) {
          matchingIndices.push(i);
        }
      }
      if (matchingIndices.length > 1) {
        throw new TaxCalculationError(
          `Product #${rl.productId} appears on multiple sale lines; saleItemIndex is required to prevent ambiguous refund tax allocation.`,
          'AMBIGUOUS_REFUND_LINE'
        );
      }
      if (matchingIndices.length === 1) {
        origLineIdx = matchingIndices[0];
      }
    }

    if (origLineIdx === -1) {
      throw new TaxCalculationError(
        `Product #${rl.productId} not found in original sale tax snapshot.`,
        'REFUND_LINE_NOT_IN_SNAPSHOT'
      );
    }
    if (seenLineIndices.has(origLineIdx)) {
      throw new TaxCalculationError(
        `Duplicate refund line reference for sale line index #${origLineIdx}. Aggregate quantities per sale line before computing refund tax.`,
        'DUPLICATE_REFUND_LINE_INDEX'
      );
    }
    seenLineIndices.add(origLineIdx);
    const origLine = originalSnapshot.lines[origLineIdx];

    let remQty = origLine.quantity;
    let remTotal = origLine.totalLineCents;
    let remBase = origLine.taxableBaseCents;
    let remVat = origLine.vatCents;
    let remRecargo = origLine.recargoCents;

    if (rl.priorRefundQuantities && rl.priorRefundQuantities.length > 0) {
      for (const priorQtyRaw of rl.priorRefundQuantities) {
        const priorQty = assertSafePositiveInt(priorQtyRaw, 'priorRefundQuantity');
        if (priorQty > remQty) {
          throw new TaxCalculationError(
            `Prior refund quantities exceed original quantity (${origLine.quantity}) for product #${rl.productId}.`,
            'REFUND_QTY_EXCEEDS_ORIGINAL'
          );
        }
        const priorStep = computeRefundLineTaxStep({
          origLine,
          remQty,
          remTotal,
          remBase,
          remVat,
          remRecargo,
          stepQty: priorQty,
        });
        remQty -= priorQty;
        remTotal -= priorStep.lineTotal;
        remBase -= priorStep.lineBase;
        remVat -= priorStep.lineVat;
        remRecargo -= priorStep.lineRecargo;
      }
    }

    if (qty > remQty) {
      throw new TaxCalculationError(
        `Refund quantity (${qty}) exceeds remaining refundable quantity (${remQty}) for product #${rl.productId}.`,
        'REFUND_QTY_EXCEEDS_ORIGINAL'
      );
    }

    const { lineTotal, lineBase, lineVat, lineRecargo } = computeRefundLineTaxStep({
      origLine,
      remQty,
      remTotal,
      remBase,
      remVat,
      remRecargo,
      stepQty: qty,
    });

    const key = `${origLine.taxTreatment}:${origLine.vatRateBps}:${origLine.recargoRateBps}`;
    const existing = bucketMap.get(key);
    if (existing) {
      existing.grossBeforeDiscountCents += lineTotal;
      existing.taxableBaseCents += lineBase;
      existing.vatCents += lineVat;
      existing.recargoCents += lineRecargo;
      existing.totalCents += lineTotal;
      existing.lineCount += 1;
    } else {
      bucketMap.set(key, {
        taxTreatment: origLine.taxTreatment,
        vatRateBps: origLine.vatRateBps,
        recargoRateBps: origLine.recargoRateBps,
        grossBeforeDiscountCents: lineTotal,
        discountCents: 0,
        taxableBaseCents: lineBase,
        vatCents: lineVat,
        recargoCents: lineRecargo,
        totalCents: lineTotal,
        lineCount: 1,
      });
    }
  }

  const breakdownByRate = Array.from(bucketMap.values()).sort((a, b) => b.vatRateBps - a.vatRateBps);

  return {
    schemaVersion: 'es-vat-refund-v1',
    originalSaleId,
    originalTaxConfigVersion: originalSnapshot.taxConfigVersion,
    regime: originalSnapshot.regime,
    taxableBaseCents: breakdownByRate.reduce((s, b) => s + b.taxableBaseCents, 0),
    totalVatCents: breakdownByRate.reduce((s, b) => s + b.vatCents, 0),
    totalRecargoCents: breakdownByRate.reduce((s, b) => s + b.recargoCents, 0),
    totalRefundCents: breakdownByRate.reduce((s, b) => s + b.totalCents, 0),
    breakdownByRate,
  };
}

/**
 * Computes domestic Spanish supplier purchase line amounts keeping supplier VAT
 * and recargo de equivalencia strictly separated and identifiable.
 *
 * Phase 01A safety guarantees:
 * - Never assumes VAT or recargo rates.
 * - Requires explicit `recargoApplicable` (true -> recargoRateBps > 0 required;
 *   false -> recargoRateBps must be 0 or omitted).
 * - Supports recording exact printed supplier invoice amounts and reconciles
 *   them against calculated values within ±€0.02 (SUPPLIER_RECONCILIATION_TOLERANCE_CENTS).
 * - Stores both authoritative printed amounts and calculated figures for auditability.
 */
export function calculateSupplierPurchaseLine(params: {
  quantity: number;
  unitCostCents: number;
  vatRateBps: number;
  recargoApplicable: boolean;
  recargoRateBps?: number | null;
  printedTaxableBaseCents?: number | null;
  printedVatCents?: number | null;
  printedRecargoCents?: number | null;
  printedLineTotalCents?: number | null;
}): {
  taxableBaseCents: number;
  vatCents: number;
  recargoCents: number;
  lineTotalCents: number;
  vatRateBps: number;
  recargoRateBps: number;
  calculatedVatCents: number;
  calculatedRecargoCents: number;
  calculatedLineTotalCents: number;
  reconciliationVarianceCents: number;
} {
  const qty = assertSafePositiveInt(params.quantity, 'quantity');
  const unitCost = assertSafeNonNegativeInt(params.unitCostCents, 'unitCostCents');
  const vatBps = assertValidRateBps(params.vatRateBps, 'vatRateBps');

  let recBps = 0;
  if (params.recargoApplicable) {
    if (params.recargoRateBps === null || params.recargoRateBps === undefined) {
      throw new TaxCalculationError(
        'Recargo de equivalencia rate is required when recargo applies to a supplier line.',
        'RECARGO_RATE_REQUIRED'
      );
    }
    recBps = assertValidRateBps(params.recargoRateBps, 'recargoRateBps');
    if (recBps <= 0) {
      throw new TaxCalculationError(
        'Recargo de equivalencia rate must be greater than 0% when recargo applies.',
        'RECARGO_RATE_REQUIRED'
      );
    }
  } else {
    if (
      params.recargoRateBps !== undefined &&
      params.recargoRateBps !== null &&
      params.recargoRateBps !== 0
    ) {
      throw new TaxCalculationError(
        'Recargo rate must be 0 or omitted when recargo de equivalencia does not apply.',
        'RECARGO_RATE_NOT_APPLICABLE'
      );
    }
    if (
      params.printedRecargoCents !== undefined &&
      params.printedRecargoCents !== null &&
      params.printedRecargoCents !== 0
    ) {
      throw new TaxCalculationError(
        'Printed recargo amount must be 0 when recargo de equivalencia does not apply.',
        'RECARGO_AMOUNT_NOT_APPLICABLE'
      );
    }
    recBps = 0;
  }

  const calcBaseBig = BigInt(unitCost) * BigInt(qty);
  const calcBase = bigIntToSafeNumber(calcBaseBig, 'taxableBaseCents');

  const taxableBaseCents =
    params.printedTaxableBaseCents !== undefined && params.printedTaxableBaseCents !== null
      ? assertSafeNonNegativeInt(params.printedTaxableBaseCents, 'printedTaxableBaseCents')
      : calcBase;

  if (Math.abs(taxableBaseCents - calcBase) > SUPPLIER_RECONCILIATION_TOLERANCE_CENTS) {
    throw new TaxCalculationError(
      `Printed taxable base (${taxableBaseCents}c) differs from quantity × unit cost (${calcBase}c) by more than €0.02.`,
      'SUPPLIER_INVOICE_RECONCILIATION_MISMATCH'
    );
  }

  const baseForTaxBig = BigInt(taxableBaseCents);
  const calcVatBig = roundDivHalfUp(baseForTaxBig * BigInt(vatBps), BPS_SCALE);
  const calcRecBig = recBps > 0 ? roundDivHalfUp(baseForTaxBig * BigInt(recBps), BPS_SCALE) : 0n;
  const calcTotalBig = baseForTaxBig + calcVatBig + calcRecBig;

  const calculatedVatCents = bigIntToSafeNumber(calcVatBig, 'calculatedVatCents');
  const calculatedRecargoCents = bigIntToSafeNumber(calcRecBig, 'calculatedRecargoCents');
  const calculatedLineTotalCents = bigIntToSafeNumber(calcTotalBig, 'calculatedLineTotalCents');

  const vatCents =
    params.printedVatCents !== undefined && params.printedVatCents !== null
      ? assertSafeNonNegativeInt(params.printedVatCents, 'printedVatCents')
      : calculatedVatCents;

  const recargoCents =
    params.recargoApplicable &&
    params.printedRecargoCents !== undefined &&
    params.printedRecargoCents !== null
      ? assertSafeNonNegativeInt(params.printedRecargoCents, 'printedRecargoCents')
      : calculatedRecargoCents;

  if (Math.abs(vatCents - calculatedVatCents) > SUPPLIER_RECONCILIATION_TOLERANCE_CENTS) {
    throw new TaxCalculationError(
      `Printed VAT (${vatCents}c) differs from calculated VAT (${calculatedVatCents}c) by more than the €0.02 rounding tolerance.`,
      'SUPPLIER_INVOICE_RECONCILIATION_MISMATCH'
    );
  }

  if (Math.abs(recargoCents - calculatedRecargoCents) > SUPPLIER_RECONCILIATION_TOLERANCE_CENTS) {
    throw new TaxCalculationError(
      `Printed recargo (${recargoCents}c) differs from calculated recargo (${calculatedRecargoCents}c) by more than the €0.02 rounding tolerance.`,
      'SUPPLIER_INVOICE_RECONCILIATION_MISMATCH'
    );
  }

  const summedTotal = taxableBaseCents + vatCents + recargoCents;
  const lineTotalCents =
    params.printedLineTotalCents !== undefined && params.printedLineTotalCents !== null
      ? assertSafeNonNegativeInt(params.printedLineTotalCents, 'printedLineTotalCents')
      : summedTotal;

  if (lineTotalCents !== summedTotal) {
    throw new TaxCalculationError(
      `Printed line total (${lineTotalCents}c) must equal taxable base + VAT + recargo (${summedTotal}c).`,
      'SUPPLIER_INVOICE_TOTAL_MISMATCH'
    );
  }

  if (
    Math.abs(lineTotalCents - calculatedLineTotalCents) >
    SUPPLIER_RECONCILIATION_TOLERANCE_CENTS * 2
  ) {
    throw new TaxCalculationError(
      `Printed line total (${lineTotalCents}c) differs too widely from calculated total (${calculatedLineTotalCents}c).`,
      'SUPPLIER_INVOICE_RECONCILIATION_MISMATCH'
    );
  }

  return {
    taxableBaseCents,
    vatCents,
    recargoCents,
    lineTotalCents,
    vatRateBps: vatBps,
    recargoRateBps: recBps,
    calculatedVatCents,
    calculatedRecargoCents,
    calculatedLineTotalCents,
    reconciliationVarianceCents: lineTotalCents - calculatedLineTotalCents,
  };
}

/**
 * Validates that an offline-captured SaleTaxSnapshot is structurally sound and reconciles
 * with the offline cash sale's total and line count, WITHOUT recalculating using current server rates.
 */
const VALID_OFFLINE_REGIMES = new Set<string>([
  'general_vat',
  'recargo_de_equivalencia',
  'other_special',
]);

const VALID_OFFLINE_PRICE_MODES = new Set<string>(['vat_inclusive', 'vat_exclusive']);

const VALID_OFFLINE_TAX_TREATMENTS = new Set<string>([
  'standard',
  'reduced',
  'super_reduced',
  'zero_rated',
  'exempt',
  'other_rate',
]);

export function validateOfflineSaleTaxSnapshot(params: {
  snapshot: unknown;
  expectedTotalCents: number;
  expectedLineCount: number;
  expectedTaxConfigVersion?: number | null;
  expectedItems?: ReadonlyArray<{ productId: number; quantity: number; unitPriceCents?: number }>;
}): SaleTaxSnapshot {
  const snap = params.snapshot as Partial<SaleTaxSnapshot> | null | undefined;
  if (!snap || typeof snap !== 'object' || snap.schemaVersion !== 'es-vat-v1') {
    throw new TaxCalculationError(
      'Offline tax snapshot must use schemaVersion "es-vat-v1".',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (snap.territory !== 'mainland_spain') {
    throw new TaxCalculationError(
      'Offline tax snapshot territory must be "mainland_spain".',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (typeof snap.regime !== 'string' || !VALID_OFFLINE_REGIMES.has(snap.regime)) {
    throw new TaxCalculationError(
      'Offline tax snapshot must declare a confirmed Spanish VAT regime.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (
    typeof snap.priceInputMode !== 'string' ||
    !VALID_OFFLINE_PRICE_MODES.has(snap.priceInputMode)
  ) {
    throw new TaxCalculationError(
      'Offline tax snapshot must declare a valid priceInputMode ("vat_inclusive" or "vat_exclusive").',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (typeof snap.includeRecargoOnSale !== 'boolean') {
    throw new TaxCalculationError(
      'Offline tax snapshot must declare boolean includeRecargoOnSale.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (!Number.isSafeInteger(snap.taxConfigVersion) || (snap.taxConfigVersion ?? 0) < 1) {
    throw new TaxCalculationError(
      'Offline tax snapshot must carry a valid positive taxConfigVersion.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (
    params.expectedTaxConfigVersion !== undefined &&
    params.expectedTaxConfigVersion !== null &&
    snap.taxConfigVersion !== params.expectedTaxConfigVersion
  ) {
    throw new TaxCalculationError(
      `Offline tax snapshot version (${snap.taxConfigVersion}) does not match payload taxConfigVersion (${params.expectedTaxConfigVersion}).`,
      'OFFLINE_TAX_VERSION_MISMATCH'
    );
  }
  if (!Array.isArray(snap.lines) || snap.lines.length !== params.expectedLineCount) {
    throw new TaxCalculationError(
      'Offline tax snapshot line count does not match the offline cash sale items.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (
    !Number.isSafeInteger(snap.totalPayableCents) ||
    (snap.totalPayableCents ?? -1) < 0 ||
    snap.totalPayableCents !== params.expectedTotalCents
  ) {
    throw new TaxCalculationError(
      `Offline tax snapshot total (${snap.totalPayableCents}) does not reconcile with offline cash sale total (${params.expectedTotalCents}).`,
      'OFFLINE_TAX_SNAPSHOT_TOTAL_MISMATCH'
    );
  }
  if (
    !Number.isSafeInteger(snap.grossTotalCents) ||
    !Number.isSafeInteger(snap.totalDiscountCents) ||
    (snap.grossTotalCents ?? -1) < 0 ||
    (snap.totalDiscountCents ?? -1) < 0 ||
    (snap.totalDiscountCents ?? 0) > (snap.grossTotalCents ?? 0)
  ) {
    throw new TaxCalculationError(
      'Offline tax snapshot grossTotalCents and totalDiscountCents must be valid non-negative integers.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  if (
    !Number.isSafeInteger(snap.taxableBaseCents) ||
    !Number.isSafeInteger(snap.totalVatCents) ||
    !Number.isSafeInteger(snap.totalRecargoCents) ||
    (snap.taxableBaseCents ?? -1) < 0 ||
    (snap.totalVatCents ?? -1) < 0 ||
    (snap.totalRecargoCents ?? -1) < 0 ||
    (snap.taxableBaseCents ?? 0) + (snap.totalVatCents ?? 0) + (snap.totalRecargoCents ?? 0) !==
      snap.totalPayableCents
  ) {
    throw new TaxCalculationError(
      'Offline tax snapshot base + VAT + recargo must be non-negative integers equaling totalPayableCents.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }

  // Validate per-line integrity, rate-to-amount math, and reconciliation with top-level totals
  let sumLineGross = 0;
  let sumLineDiscount = 0;
  let sumLineBase = 0;
  let sumLineVat = 0;
  let sumLineRecargo = 0;
  let sumLineTotal = 0;
  const expectedBuckets = new Map<
    string,
    {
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
  >();

  for (let idx = 0; idx < snap.lines.length; idx += 1) {
    const line = snap.lines[idx] as Partial<SaleItemTaxSnapshot> | null | undefined;
    if (!line || typeof line !== 'object') {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} is invalid.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (
      typeof line.taxTreatment !== 'string' ||
      !VALID_OFFLINE_TAX_TREATMENTS.has(line.taxTreatment)
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} has an invalid or unclassified taxTreatment.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (
      !Number.isSafeInteger(line.productId) ||
      (line.productId ?? 0) <= 0 ||
      !Number.isSafeInteger(line.quantity) ||
      (line.quantity ?? 0) <= 0 ||
      !Number.isSafeInteger(line.unitPriceCents) ||
      (line.unitPriceCents ?? -1) < 0 ||
      !Number.isSafeInteger(line.grossLineCents) ||
      (line.grossLineCents ?? -1) < 0 ||
      !Number.isSafeInteger(line.lineDiscountCents) ||
      (line.lineDiscountCents ?? -1) < 0 ||
      !Number.isSafeInteger(line.allocatedCartDiscountCents) ||
      (line.allocatedCartDiscountCents ?? -1) < 0 ||
      !Number.isSafeInteger(line.totalDiscountCents) ||
      (line.totalDiscountCents ?? -1) < 0 ||
      !Number.isSafeInteger(line.vatRateBps) ||
      (line.vatRateBps ?? -1) < 0 ||
      (line.vatRateBps ?? 10001) > 10000 ||
      !Number.isSafeInteger(line.recargoRateBps) ||
      (line.recargoRateBps ?? -1) < 0 ||
      (line.recargoRateBps ?? 10001) > 10000 ||
      !Number.isSafeInteger(line.taxableBaseCents) ||
      !Number.isSafeInteger(line.vatCents) ||
      !Number.isSafeInteger(line.recargoCents) ||
      !Number.isSafeInteger(line.totalLineCents) ||
      (line.taxableBaseCents ?? -1) < 0 ||
      (line.vatCents ?? -1) < 0 ||
      (line.recargoCents ?? -1) < 0 ||
      (line.totalLineCents ?? -1) < 0
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} contains negative, out-of-range, or non-integer amounts.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (line.priceInputMode !== undefined && line.priceInputMode !== snap.priceInputMode) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} priceInputMode does not match snapshot priceInputMode.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (line.grossLineCents !== (line.unitPriceCents as number) * (line.quantity as number)) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} grossLineCents does not equal unitPriceCents × quantity.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (
      line.totalDiscountCents !==
        (line.lineDiscountCents as number) + (line.allocatedCartDiscountCents as number) ||
      (line.totalDiscountCents as number) > (line.grossLineCents as number)
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} discount totals are inconsistent.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (
      (line.taxableBaseCents as number) +
        (line.vatCents as number) +
        (line.recargoCents as number) !==
      line.totalLineCents
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} base + VAT + recargo does not equal totalLineCents.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    if (params.expectedItems && params.expectedItems[idx]) {
      const expected = params.expectedItems[idx];
      if (line.productId !== expected.productId || line.quantity !== expected.quantity) {
        throw new TaxCalculationError(
          `Offline tax snapshot line #${idx + 1} product/quantity does not match offline sale item.`,
          'INVALID_OFFLINE_TAX_SNAPSHOT'
        );
      }
      if (
        expected.unitPriceCents !== undefined &&
        line.unitPriceCents !== expected.unitPriceCents
      ) {
        throw new TaxCalculationError(
          `Offline tax snapshot line #${idx + 1} unitPriceCents does not match offline sale item.`,
          'INVALID_OFFLINE_TAX_SNAPSHOT'
        );
      }
    }

    // Re-verify tax calculation strictly using the snapshot's own historical rates (never current server rates)
    const netAfterDiscounts = (line.grossLineCents as number) - (line.totalDiscountCents as number);
    const recomputed = calculateAmountTaxBreakdown({
      amountCents: netAfterDiscounts,
      priceInputMode: snap.priceInputMode as PriceInputMode,
      taxTreatment: line.taxTreatment as TaxTreatment,
      vatRateBps: line.vatRateBps as number,
      recargoRateBps: line.recargoRateBps as number,
      includeRecargo: snap.includeRecargoOnSale,
    });
    if (
      line.vatRateBps !== recomputed.vatRateBps ||
      line.recargoRateBps !== recomputed.recargoRateBps ||
      line.taxableBaseCents !== recomputed.taxableBaseCents ||
      line.vatCents !== recomputed.vatCents ||
      line.recargoCents !== recomputed.recargoCents ||
      line.totalLineCents !== recomputed.totalCents
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot line #${idx + 1} tax amounts do not match declared historical tax rates.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }

    sumLineGross += line.grossLineCents as number;
    sumLineDiscount += line.totalDiscountCents as number;
    sumLineBase += line.taxableBaseCents as number;
    sumLineVat += line.vatCents as number;
    sumLineRecargo += line.recargoCents as number;
    sumLineTotal += line.totalLineCents as number;

    const bucketKey = `${line.taxTreatment}:${line.vatRateBps}:${line.recargoRateBps}`;
    const existingBucket = expectedBuckets.get(bucketKey);
    if (existingBucket) {
      existingBucket.grossBeforeDiscountCents += line.grossLineCents as number;
      existingBucket.discountCents += line.totalDiscountCents as number;
      existingBucket.taxableBaseCents += line.taxableBaseCents as number;
      existingBucket.vatCents += line.vatCents as number;
      existingBucket.recargoCents += line.recargoCents as number;
      existingBucket.totalCents += line.totalLineCents as number;
      existingBucket.lineCount += 1;
    } else {
      expectedBuckets.set(bucketKey, {
        taxTreatment: line.taxTreatment as TaxTreatment,
        vatRateBps: line.vatRateBps as number,
        recargoRateBps: line.recargoRateBps as number,
        grossBeforeDiscountCents: line.grossLineCents as number,
        discountCents: line.totalDiscountCents as number,
        taxableBaseCents: line.taxableBaseCents as number,
        vatCents: line.vatCents as number,
        recargoCents: line.recargoCents as number,
        totalCents: line.totalLineCents as number,
        lineCount: 1,
      });
    }
  }

  if (
    sumLineGross !== snap.grossTotalCents ||
    sumLineDiscount !== snap.totalDiscountCents ||
    sumLineBase !== snap.taxableBaseCents ||
    sumLineVat !== snap.totalVatCents ||
    sumLineRecargo !== snap.totalRecargoCents ||
    sumLineTotal !== snap.totalPayableCents
  ) {
    throw new TaxCalculationError(
      'Offline tax snapshot line totals do not reconcile with top-level totals.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }

  // Validate breakdownByRate buckets match lines grouped by (taxTreatment, vatRateBps, recargoRateBps) exactly
  if (!Array.isArray(snap.breakdownByRate) || snap.breakdownByRate.length !== expectedBuckets.size) {
    throw new TaxCalculationError(
      'Offline tax snapshot breakdownByRate must match the exact rate buckets derived from snapshot lines.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }
  const seenBucketKeys = new Set<string>();
  let sumBucketBase = 0;
  let sumBucketVat = 0;
  let sumBucketRecargo = 0;
  let sumBucketTotal = 0;
  for (const bucket of snap.breakdownByRate as Array<Partial<TaxRateBucketBreakdown>>) {
    if (
      !bucket ||
      typeof bucket !== 'object' ||
      typeof bucket.taxTreatment !== 'string' ||
      !VALID_OFFLINE_TAX_TREATMENTS.has(bucket.taxTreatment) ||
      !Number.isSafeInteger(bucket.vatRateBps) ||
      !Number.isSafeInteger(bucket.recargoRateBps) ||
      !Number.isSafeInteger(bucket.grossBeforeDiscountCents) ||
      !Number.isSafeInteger(bucket.discountCents) ||
      !Number.isSafeInteger(bucket.taxableBaseCents) ||
      !Number.isSafeInteger(bucket.vatCents) ||
      !Number.isSafeInteger(bucket.recargoCents) ||
      !Number.isSafeInteger(bucket.totalCents) ||
      !Number.isSafeInteger(bucket.lineCount) ||
      (bucket.grossBeforeDiscountCents ?? -1) < 0 ||
      (bucket.discountCents ?? -1) < 0 ||
      (bucket.taxableBaseCents ?? -1) < 0 ||
      (bucket.vatCents ?? -1) < 0 ||
      (bucket.recargoCents ?? -1) < 0 ||
      (bucket.totalCents ?? -1) < 0 ||
      (bucket.lineCount ?? 0) <= 0 ||
      (bucket.taxableBaseCents as number) +
        (bucket.vatCents as number) +
        (bucket.recargoCents as number) !==
        bucket.totalCents
    ) {
      throw new TaxCalculationError(
        'Offline tax snapshot breakdownByRate contains invalid or inconsistent rate bucket.',
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    const bucketKey = `${bucket.taxTreatment}:${bucket.vatRateBps}:${bucket.recargoRateBps}`;
    if (seenBucketKeys.has(bucketKey)) {
      throw new TaxCalculationError(
        `Offline tax snapshot breakdownByRate contains duplicate rate bucket "${bucketKey}".`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }
    seenBucketKeys.add(bucketKey);

    const expectedBucket = expectedBuckets.get(bucketKey);
    if (
      !expectedBucket ||
      bucket.grossBeforeDiscountCents !== expectedBucket.grossBeforeDiscountCents ||
      bucket.discountCents !== expectedBucket.discountCents ||
      bucket.taxableBaseCents !== expectedBucket.taxableBaseCents ||
      bucket.vatCents !== expectedBucket.vatCents ||
      bucket.recargoCents !== expectedBucket.recargoCents ||
      bucket.totalCents !== expectedBucket.totalCents ||
      bucket.lineCount !== expectedBucket.lineCount
    ) {
      throw new TaxCalculationError(
        `Offline tax snapshot breakdownByRate bucket "${bucketKey}" does not reconcile with snapshot lines.`,
        'INVALID_OFFLINE_TAX_SNAPSHOT'
      );
    }

    sumBucketBase += bucket.taxableBaseCents as number;
    sumBucketVat += bucket.vatCents as number;
    sumBucketRecargo += bucket.recargoCents as number;
    sumBucketTotal += bucket.totalCents as number;
  }
  if (
    sumBucketBase !== snap.taxableBaseCents ||
    sumBucketVat !== snap.totalVatCents ||
    sumBucketRecargo !== snap.totalRecargoCents ||
    sumBucketTotal !== snap.totalPayableCents
  ) {
    throw new TaxCalculationError(
      'Offline tax snapshot breakdownByRate totals do not reconcile with top-level totals.',
      'INVALID_OFFLINE_TAX_SNAPSHOT'
    );
  }

  return snap as SaleTaxSnapshot;
}

export function extractSaleTaxSnapshot(sale: Pick<SaleRecord, 'financialBreakdownSnapshot'>): SaleTaxSnapshot | null {
  const snap = sale.financialBreakdownSnapshot as unknown as SaleTaxSnapshot | null;
  if (snap && typeof snap === 'object' && snap.schemaVersion === 'es-vat-v1') {
    return snap;
  }
  return null;
}

export function extractRefundTaxSnapshot(refund: Pick<RefundRecord, 'fiscalMetadata'>): RefundTaxSnapshot | null {
  const snap = refund.fiscalMetadata as unknown as RefundTaxSnapshot | null;
  if (snap && typeof snap === 'object' && snap.schemaVersion === 'es-vat-refund-v1') {
    return snap;
  }
  return null;
}

function getMonthKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getQuarterKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getUTCFullYear();
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  return `${y}-Q${q}`;
}

function isWithinDateRange(iso: string, dateFrom?: string | null, dateTo?: string | null): boolean {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  if (dateFrom) {
    const fromMs = Date.parse(dateFrom);
    if (Number.isFinite(fromMs) && ms < fromMs) return false;
  }
  if (dateTo) {
    const toMs = Date.parse(dateTo);
    if (Number.isFinite(toMs) && ms > toMs) return false;
  }
  return true;
}

/**
 * Builds the comprehensive Spanish VAT & Recargo operational summary report.
 * Explicitly distinguishes sales VAT collected, supplier VAT paid, potentially
 * deductible input VAT, and recargo de equivalencia. Does NOT calculate full
 * statutory tax liability or prepare Modelo 303 / 309 / 390 filings.
 */
export function buildSpanishTaxReport(params: {
  regime: SpanishVatRegime;
  liveCheckoutTaxEnabled: boolean;
  dateFrom?: string | null;
  dateTo?: string | null;
  sales: readonly SaleRecord[];
  refunds: readonly RefundRecord[];
  supplierPurchases: readonly SupplierPurchaseRecord[];
  products: readonly ProductRecord[];
  categories: readonly (CategoryRecord & Partial<CategoryTaxMetadata>)[];
  productOverrides: readonly ProductTaxOverrideRecord[];
  asOfIso?: string;
}): SpanishTaxReportResponse {
  const generatedAt = params.asOfIso ?? new Date().toISOString();
  const dateFrom = params.dateFrom ?? null;
  const dateTo = params.dateTo ?? null;

  const rateMap = new Map<string, TaxReportRateRow>();
  const monthMap = new Map<string, TaxReportPeriodSummary>();
  const quarterMap = new Map<string, TaxReportPeriodSummary>();

  const getRateRow = (treatment: TaxTreatment, vatRateBps: number): TaxReportRateRow => {
    const key = `${treatment}:${vatRateBps}`;
    let row = rateMap.get(key);
    if (!row) {
      row = {
        taxTreatment: treatment,
        vatRateBps,
        salesTaxableBaseCents: 0,
        outputVatCents: 0,
        salesGrossCents: 0,
        refundTaxableBaseCents: 0,
        refundVatCents: 0,
        netTaxableBaseCents: 0,
        netOutputVatCents: 0,
        supplierPurchaseBaseCents: 0,
        supplierPurchaseVatCents: 0,
        potentiallyDeductibleInputVatCents: 0,
        supplierRecargoCents: 0,
      };
      rateMap.set(key, row);
    }
    return row;
  };

  const getPeriodRow = (
    map: Map<string, TaxReportPeriodSummary>,
    periodKey: string
  ): TaxReportPeriodSummary => {
    let row = map.get(periodKey);
    if (!row) {
      row = {
        periodKey,
        label: periodKey,
        salesTaxableBaseCents: 0,
        outputVatCents: 0,
        refundVatCents: 0,
        netOutputVatCents: 0,
        supplierPurchaseVatCents: 0,
        potentiallyDeductibleInputVatCents: 0,
        recargoCents: 0,
      };
      map.set(periodKey, row);
    }
    return row;
  };

  let salesTaxableBaseCents = 0;
  let salesOutputVatCents = 0;
  let salesRecargoDeEquivalenciaCents = 0;

  for (const sale of params.sales) {
    if (sale.status !== 'completed') continue;
    const occurred = sale.completedAt ?? sale.occurredAt;
    if (!isWithinDateRange(occurred, dateFrom, dateTo)) continue;
    const snap = extractSaleTaxSnapshot(sale);
    if (!snap) continue;

    salesTaxableBaseCents += snap.taxableBaseCents;
    salesOutputVatCents += snap.totalVatCents;
    salesRecargoDeEquivalenciaCents += snap.totalRecargoCents;

    const mRow = getPeriodRow(monthMap, getMonthKey(occurred));
    mRow.salesTaxableBaseCents += snap.taxableBaseCents;
    mRow.outputVatCents += snap.totalVatCents;
    mRow.netOutputVatCents += snap.totalVatCents;
    mRow.recargoCents += snap.totalRecargoCents;

    const qRow = getPeriodRow(quarterMap, getQuarterKey(occurred));
    qRow.salesTaxableBaseCents += snap.taxableBaseCents;
    qRow.outputVatCents += snap.totalVatCents;
    qRow.netOutputVatCents += snap.totalVatCents;
    qRow.recargoCents += snap.totalRecargoCents;

    for (const bucket of snap.breakdownByRate) {
      const r = getRateRow(bucket.taxTreatment, bucket.vatRateBps);
      r.salesTaxableBaseCents += bucket.taxableBaseCents;
      r.outputVatCents += bucket.vatCents;
      r.salesGrossCents += bucket.totalCents;
      r.netTaxableBaseCents += bucket.taxableBaseCents;
      r.netOutputVatCents += bucket.vatCents;
    }
  }

  let refundTaxableBaseCents = 0;
  let refundOutputVatCents = 0;

  for (const refund of params.refunds) {
    if (!isWithinDateRange(refund.createdAt, dateFrom, dateTo)) continue;
    const snap = extractRefundTaxSnapshot(refund);
    if (!snap) continue;

    refundTaxableBaseCents += snap.taxableBaseCents;
    refundOutputVatCents += snap.totalVatCents;

    const mRow = getPeriodRow(monthMap, getMonthKey(refund.createdAt));
    mRow.refundVatCents += snap.totalVatCents;
    mRow.netOutputVatCents -= snap.totalVatCents;

    const qRow = getPeriodRow(quarterMap, getQuarterKey(refund.createdAt));
    qRow.refundVatCents += snap.totalVatCents;
    qRow.netOutputVatCents -= snap.totalVatCents;

    for (const bucket of snap.breakdownByRate) {
      const r = getRateRow(bucket.taxTreatment, bucket.vatRateBps);
      r.refundTaxableBaseCents += bucket.taxableBaseCents;
      r.refundVatCents += bucket.vatCents;
      r.netTaxableBaseCents -= bucket.taxableBaseCents;
      r.netOutputVatCents -= bucket.vatCents;
    }
  }

  let supplierPurchaseBaseCents = 0;
  let supplierVatPaidCents = 0;
  let potentiallyDeductibleInputVatCents = 0;
  let nonDeductibleOrPendingSupplierVatCents = 0;
  let supplierRecargoDeEquivalenciaCents = 0;

  for (const purchase of params.supplierPurchases) {
    if (!isWithinDateRange(purchase.invoiceDate, dateFrom, dateTo)) continue;
    supplierPurchaseBaseCents += purchase.taxableBaseCents;
    supplierVatPaidCents += purchase.totalVatCents;
    supplierRecargoDeEquivalenciaCents += purchase.totalRecargoCents;

    // Under recargo de equivalencia, input VAT on retail merchandise is generally NOT deductible;
    // never automatically treat supplier VAT as deductible unless explicitly reviewed as deductible
    // and not in recargo_de_equivalencia regime.
    const canCountPotentiallyDeductible =
      purchase.vatDeductibleStatus === 'deductible' &&
      params.regime !== 'recargo_de_equivalencia';

    if (canCountPotentiallyDeductible) {
      potentiallyDeductibleInputVatCents += purchase.totalVatCents;
    } else {
      nonDeductibleOrPendingSupplierVatCents += purchase.totalVatCents;
    }

    const mRow = getPeriodRow(monthMap, getMonthKey(purchase.invoiceDate));
    mRow.supplierPurchaseVatCents += purchase.totalVatCents;
    if (canCountPotentiallyDeductible) {
      mRow.potentiallyDeductibleInputVatCents += purchase.totalVatCents;
    }
    mRow.recargoCents += purchase.totalRecargoCents;

    const qRow = getPeriodRow(quarterMap, getQuarterKey(purchase.invoiceDate));
    qRow.supplierPurchaseVatCents += purchase.totalVatCents;
    if (canCountPotentiallyDeductible) {
      qRow.potentiallyDeductibleInputVatCents += purchase.totalVatCents;
    }
    qRow.recargoCents += purchase.totalRecargoCents;

    for (const line of purchase.lines) {
      const treatment: TaxTreatment =
        line.vatRateBps === 2100
          ? 'standard'
          : line.vatRateBps === 1000
            ? 'reduced'
            : line.vatRateBps === 400
              ? 'super_reduced'
              : line.vatRateBps === 0
                ? 'zero_rated'
                : 'other_rate';
      const r = getRateRow(treatment, line.vatRateBps);
      r.supplierPurchaseBaseCents += line.taxableBaseCents;
      r.supplierPurchaseVatCents += line.vatCents;
      if (canCountPotentiallyDeductible) {
        r.potentiallyDeductibleInputVatCents += line.vatCents;
      }
      r.supplierRecargoCents += line.recargoCents;
    }
  }

  // Audit unclassified products, unverified categories, and unverified overrides
  const categoryById = new Map(params.categories.map((c) => [c.id, c]));
  const categoryByName = new Map(params.categories.map((c) => [c.name.toLowerCase(), c]));
  const overrideByProductId = new Map(
    params.productOverrides.filter((o) => o.isActive).map((o) => [o.productId, o])
  );

  const unclassifiedProducts: UnclassifiedProductWarning[] = [];
  for (const prod of params.products) {
    if (!prod.isActive) continue;
    const cat =
      (prod.categoryId ? categoryById.get(prod.categoryId) : undefined) ??
      categoryByName.get(prod.category.toLowerCase()) ??
      null;
    const ov = overrideByProductId.get(prod.id) ?? null;
    const resolved = resolveProductTaxClassification({
      product: prod,
      category: cat,
      productOverride: ov,
      asOfIso: generatedAt,
    });
    if (!resolved.verified) {
      unclassifiedProducts.push({
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        category: prod.category,
        categoryId: prod.categoryId ?? cat?.id ?? null,
        reason: resolved.rejectionReason ?? 'Unverified tax classification.',
      });
    }
  }

  const unverifiedCategories = params.categories
    .filter((c) => c.isActive && c.taxVerificationStatus !== 'verified')
    .map((c) => ({
      id: c.id,
      name: c.name,
      productCount: params.products.filter(
        (p) =>
          p.isActive &&
          (p.categoryId === c.id || p.category.toLowerCase() === c.name.toLowerCase())
      ).length,
    }));

  const productById = new Map(params.products.map((p) => [p.id, p]));
  const unverifiedOverrides = params.productOverrides
    .filter((o) => o.isActive && o.verificationStatus !== 'verified')
    .map((o) => ({
      overrideId: o.id,
      productId: o.productId,
      productName: o.productName ?? productById.get(o.productId)?.name ?? `Product #${o.productId}`,
      taxTreatment: o.taxTreatment,
    }));

  return {
    generatedAt,
    dateFrom,
    dateTo,
    regime: params.regime,
    liveCheckoutTaxEnabled: params.liveCheckoutTaxEnabled,
    statutoryDisclaimer:
      'Operational tax breakdown for verification against official AEAT / Hacienda guidance (or qualified professional review if chosen). RetailFlow POS does not determine total statutory VAT liability under all regimes from sales records alone and does not prepare or submit AEAT Modelo 303, Modelo 309, or Modelo 390.',
    modeloAutomationEnabled: false,
    summary: {
      salesTaxableBaseCents,
      salesOutputVatCents,
      refundTaxableBaseCents,
      refundOutputVatCents,
      netOutputVatCents: salesOutputVatCents - refundOutputVatCents,
      supplierPurchaseBaseCents,
      supplierVatPaidCents,
      potentiallyDeductibleInputVatCents,
      nonDeductibleOrPendingSupplierVatCents,
      supplierRecargoDeEquivalenciaCents,
      salesRecargoDeEquivalenciaCents,
      unclassifiedProductsCount: unclassifiedProducts.length,
      unverifiedCategoriesCount: unverifiedCategories.length,
      unverifiedOverridesCount: unverifiedOverrides.length,
    },
    byVatRate: Array.from(rateMap.values()).sort((a, b) => b.vatRateBps - a.vatRateBps),
    monthlySummaries: Array.from(monthMap.values()).sort((a, b) =>
      a.periodKey.localeCompare(b.periodKey)
    ),
    quarterlySummaries: Array.from(quarterMap.values()).sort((a, b) =>
      a.periodKey.localeCompare(b.periodKey)
    ),
    unclassifiedProducts,
    unverifiedCategories,
    unverifiedOverrides,
  };
}

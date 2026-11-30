/**
 * Decimal-safe monetary arithmetic for RetailFlow POS (EUR integer cents).
 *
 * All authoritative calculations execute over exact integer cents using BigInt
 * intermediate operations so IEEE-754 floating-point drift (e.g. 0.1 + 0.2 !== 0.3)
 * can never occur. Zero VAT or tax arithmetic is performed in Phase 1.
 */

import type { PaymentAttemptStatus, PaymentLegMethod } from './types.ts';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function assertSafeNonNegativeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer in cents.`);
  }
  return value;
}

export function assertSafePositiveInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer.`);
  }
  return value;
}

export function bigIntToSafeNumber(value: bigint, label: string): number {
  if (value < 0n || value > MAX_SAFE_BIGINT) {
    throw new RangeError(`${label} exceeds safe integer bounds.`);
  }
  return Number(value);
}

/**
 * Computes line total = unitPriceCents * quantity using BigInt exact arithmetic.
 */
export function multiplyCentsExact(unitPriceCents: number, quantity: number): number {
  const safePrice = assertSafeNonNegativeInt(unitPriceCents, 'unitPriceCents');
  const safeQty = assertSafePositiveInt(quantity, 'quantity');
  return bigIntToSafeNumber(BigInt(safePrice) * BigInt(safeQty), 'lineTotalCents');
}

/**
 * Sums an array of integer cent values using BigInt exact arithmetic.
 */
export function sumCentsExact(values: readonly number[]): number {
  let acc = 0n;
  for (const val of values) {
    acc += BigInt(assertSafeNonNegativeInt(val, 'amountCents'));
  }
  return bigIntToSafeNumber(acc, 'sumCents');
}

export interface CartCalculationInputLine {
  unitPriceCents: number;
  quantity: number;
}

export interface CartCalculationLineResult {
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export interface CartTotalsResult {
  lines: CartCalculationLineResult[];
  itemCount: number;
  subtotalCents: number;
  /** Equal to subtotalCents in Phase 1 (zero VAT/tax applied). */
  totalCents: number;
}

/**
 * Authoritative cart calculation in exact integer EUR cents.
 * Preserves future extensibility for discounts/tax snapshots without applying tax now.
 */
export function calculateCartTotals(
  items: readonly CartCalculationInputLine[]
): CartTotalsResult {
  let subtotalBig = 0n;
  let itemCount = 0;

  const lines: CartCalculationLineResult[] = items.map((item) => {
    const lineTotalCents = multiplyCentsExact(item.unitPriceCents, item.quantity);
    subtotalBig += BigInt(lineTotalCents);
    itemCount += item.quantity;
    return {
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      lineTotalCents,
    };
  });

  const subtotalCents = bigIntToSafeNumber(subtotalBig, 'subtotalCents');
  return {
    lines,
    itemCount,
    subtotalCents,
    totalCents: subtotalCents,
  };
}

export interface PaymentLegCalculationInput {
  method: PaymentLegMethod;
  status: PaymentAttemptStatus;
  amountCents: number;
  tenderedCents?: number | null;
}

export interface PaymentSettlementSummary {
  approvedCashCents: number;
  approvedCardCents: number;
  approvedTotalCents: number;
  pendingTotalCents: number;
  unknownTotalCents: number;
  remainingDueCents: number;
  cashTenderedTotalCents: number;
  cashChangeDueCents: number;
  isFullySettled: boolean;
  hasUncertainPayment: boolean;
  hasPendingPayment: boolean;
}

/**
 * Computes authoritative settlement state across single or split payment legs.
 * Only `'approved'` payments count toward settling the sale total.
 */
export function calculatePaymentSettlement(
  saleTotalCents: number,
  payments: readonly PaymentLegCalculationInput[]
): PaymentSettlementSummary {
  const safeTotal = BigInt(assertSafeNonNegativeInt(saleTotalCents, 'saleTotalCents'));

  let approvedCash = 0n;
  let approvedCard = 0n;
  let pendingTotal = 0n;
  let unknownTotal = 0n;
  let cashTendered = 0n;
  let cashChange = 0n;

  for (const leg of payments) {
    const amt = BigInt(assertSafeNonNegativeInt(leg.amountCents, 'payment.amountCents'));
    if (leg.status === 'approved') {
      if (leg.method === 'cash') {
        approvedCash += amt;
        const tendered =
          leg.tenderedCents !== undefined && leg.tenderedCents !== null
            ? BigInt(assertSafeNonNegativeInt(leg.tenderedCents, 'payment.tenderedCents'))
            : amt;
        cashTendered += tendered;
        if (tendered > amt) {
          cashChange += tendered - amt;
        }
      } else {
        approvedCard += amt;
      }
    } else if (leg.status === 'pending') {
      pendingTotal += amt;
    } else if (leg.status === 'unknown') {
      unknownTotal += amt;
    }
  }

  const approvedTotal = approvedCash + approvedCard;
  const remaining = safeTotal > approvedTotal ? safeTotal - approvedTotal : 0n;

  // If approved cash itself exceeded the remaining balance beyond recorded tendered change
  const overpayment = approvedTotal > safeTotal ? approvedTotal - safeTotal : 0n;
  const totalChange = cashChange + (approvedCash > 0n ? overpayment : 0n);

  return {
    approvedCashCents: bigIntToSafeNumber(approvedCash, 'approvedCashCents'),
    approvedCardCents: bigIntToSafeNumber(approvedCard, 'approvedCardCents'),
    approvedTotalCents: bigIntToSafeNumber(approvedTotal, 'approvedTotalCents'),
    pendingTotalCents: bigIntToSafeNumber(pendingTotal, 'pendingTotalCents'),
    unknownTotalCents: bigIntToSafeNumber(unknownTotal, 'unknownTotalCents'),
    remainingDueCents: bigIntToSafeNumber(remaining, 'remainingDueCents'),
    cashTenderedTotalCents: bigIntToSafeNumber(cashTendered, 'cashTenderedTotalCents'),
    cashChangeDueCents: bigIntToSafeNumber(totalChange, 'cashChangeDueCents'),
    isFullySettled: safeTotal > 0n && approvedTotal >= safeTotal,
    hasUncertainPayment: unknownTotal > 0n,
    hasPendingPayment: pendingTotal > 0n,
  };
}

/**
 * Formats integer cents into an exact decimal string ("12.50") using pure integer
 * division and modulo (zero floating-point division).
 */
export function formatCentsAsDecimalString(cents: number): string {
  const safe = Number.isSafeInteger(cents) ? cents : Math.trunc(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const euros = Math.trunc(abs / 100);
  const rem = abs % 100;
  return `${sign}${euros}.${String(rem).padStart(2, '0')}`;
}

import { describe, expect, it } from 'vitest';
import {
  calculateCartTotals,
  calculatePaymentSettlement,
  formatCentsAsDecimalString,
  multiplyCentsExact,
  sumCentsExact,
} from '../src/shared/money.ts';

describe('Decimal-Safe Monetary & Cart Calculation Engine (BigInt EUR Cents)', () => {
  it('avoids JavaScript floating-point drift on classic decimal traps', () => {
    // 0.10 + 0.20 in IEEE-754 float is 0.30000000000000004; integer/BigInt cents are exact
    const sum = sumCentsExact([10, 20]);
    expect(sum).toBe(30);
    expect(formatCentsAsDecimalString(sum)).toBe('0.30');

    // 19.99 * 3 = 59.97 exact
    expect(multiplyCentsExact(1999, 3)).toBe(5997);
    expect(formatCentsAsDecimalString(5997)).toBe('59.97');

    // 0.07 * 100 = 7.00 exact (700 cents)
    expect(multiplyCentsExact(7, 100)).toBe(700);
  });

  it('calculates multi-line cart totals and responds accurately to quantity changes', () => {
    const initial = calculateCartTotals([
      { unitPriceCents: 1295, quantity: 2 }, // 25.90
      { unitPriceCents: 450, quantity: 1 }, // 4.50
      { unitPriceCents: 99, quantity: 3 }, // 2.97
    ]);

    expect(initial.lines.map((l) => l.lineTotalCents)).toEqual([2590, 450, 297]);
    expect(initial.subtotalCents).toBe(3337);
    expect(initial.totalCents).toBe(3337);
    expect(initial.itemCount).toBe(6);

    // Increase quantity of line 1 from 2 -> 5 and remove line 2
    const updated = calculateCartTotals([
      { unitPriceCents: 1295, quantity: 5 }, // 64.75
      { unitPriceCents: 99, quantity: 3 }, // 2.97
    ]);
    expect(updated.subtotalCents).toBe(6772);
    expect(updated.totalCents).toBe(6772);
    expect(updated.itemCount).toBe(8);
  });

  it('rejects non-integer floating-point cents or invalid quantities', () => {
    expect(() => multiplyCentsExact(19.99, 1)).toThrow();
    expect(() => multiplyCentsExact(100, 0)).toThrow();
    expect(() => multiplyCentsExact(-50, 1)).toThrow();
    expect(() => sumCentsExact([10, 20.5])).toThrow();
  });

  it('counts only approved payments toward settlement and computes exact cash change across split legs', () => {
    const settlement = calculatePaymentSettlement(5000, [
      { method: 'card', status: 'declined', amountCents: 5000 },
      { method: 'card', status: 'approved', amountCents: 3000 },
      { method: 'cash', status: 'approved', amountCents: 2000, tenderedCents: 5000 },
    ]);

    expect(settlement.approvedTotalCents).toBe(5000);
    expect(settlement.remainingDueCents).toBe(0);
    expect(settlement.cashTenderedTotalCents).toBe(5000);
    expect(settlement.cashChangeDueCents).toBe(3000); // €50 handed over for €20 cash leg -> €30 change
    expect(settlement.isFullySettled).toBe(true);
    expect(settlement.hasPendingPayment).toBe(false);
    expect(settlement.hasUncertainPayment).toBe(false);
  });

  it('flags pending and unknown payments and refuses to mark ticket settled', () => {
    const withPending = calculatePaymentSettlement(2500, [
      { method: 'card', status: 'pending', amountCents: 2500 },
    ]);
    expect(withPending.approvedTotalCents).toBe(0);
    expect(withPending.remainingDueCents).toBe(2500);
    expect(withPending.isFullySettled).toBe(false);
    expect(withPending.hasPendingPayment).toBe(true);

    const withUnknown = calculatePaymentSettlement(2500, [
      { method: 'card', status: 'unknown', amountCents: 2500 },
    ]);
    expect(withUnknown.approvedTotalCents).toBe(0);
    expect(withUnknown.isFullySettled).toBe(false);
    expect(withUnknown.hasUncertainPayment).toBe(true);
  });
});

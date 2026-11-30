import { describe, expect, it } from 'vitest';
import {
  DEV_FIXTURE_CASH_SESSIONS,
  DEV_FIXTURE_DASHBOARD,
  DEV_FIXTURE_INVENTORY,
  DEV_FIXTURE_PRODUCTS,
  DEV_FIXTURE_REPORTS,
  DEV_FIXTURE_SALES,
} from '../src/lib/fixtures/devFixtures.ts';

describe('Development fixture integrity and tax-free Phase 1 boundaries', () => {
  it('stores all product prices in non-negative integer EUR cents with null taxProfileRef', () => {
    expect(DEV_FIXTURE_PRODUCTS.length).toBeGreaterThan(0);
    for (const product of DEV_FIXTURE_PRODUCTS) {
      expect(Number.isInteger(product.unitPriceCents)).toBe(true);
      expect(product.unitPriceCents).toBeGreaterThan(0);
      expect(product.taxProfileRef).toBeNull();
    }
  });

  it('keeps sales, inventory, cash, and reports strictly free of VAT or fiscal calculations', () => {
    const serialized = JSON.stringify({
      dashboard: DEV_FIXTURE_DASHBOARD,
      inventory: DEV_FIXTURE_INVENTORY,
      sales: DEV_FIXTURE_SALES,
      cash: DEV_FIXTURE_CASH_SESSIONS,
      reports: DEV_FIXTURE_REPORTS,
    }).toLowerCase();

    expect(serialized).not.toContain('vatrate');
    expect(serialized).not.toContain('taxamount');
    expect(serialized).not.toContain('verifactu');
    expect(serialized).not.toContain('iva 21');
  });
});

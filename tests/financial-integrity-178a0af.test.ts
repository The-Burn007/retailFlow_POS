import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import {
  calculateProportionalRefundLineCents,
  calculateRefundTaxFromSaleSnapshot,
  calculateSaleTax,
  validateOfflineSaleTaxSnapshot,
} from '../src/shared/tax-engine.ts';
import type { SaleTaxSnapshot } from '../src/shared/tax-types.ts';
import { createNodeSqliteStorageAdapter } from '../src/lib/offline/sqlite-node-driver.ts';
import { processOfflineQueue } from '../src/lib/offline/queue-dispatcher.ts';
import {
  computeOfflineSaleIntegritySeal,
  createDeviceIdentity,
  verifyOfflineSaleIntegritySeal,
} from '../src/lib/offline/local-security.ts';
import type { OfflineCashSaleRecord, SyncOperationAck } from '../src/shared/types.ts';

const activeApps: FastifyInstance[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeApps.length > 0) {
    const app = activeApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function bootstrapEnv() {
  const { repos } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });
  activeApps.push(app);

  const ownerRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Amara Diallo',
      email: 'owner.verify@tienda-africana.es',
      password: 'OwnerPassword123',
      shopName: 'Tienda Africana Madrid',
      preferredLocale: 'es',
    },
  });
  expect(ownerRes.statusCode).toBe(201);
  const ownerToken = ownerRes.json().token as string;

  const terminalsRes = await app.inject({
    method: 'GET',
    url: '/api/terminals',
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  const terminalId = terminalsRes.json()[0].id as number;

  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Lucia Manager',
      email: 'manager.verify@tienda-africana.es',
      role: 'manager',
      preferredLocale: 'es',
      temporaryPassword: 'ManagerTemp123',
    },
  });
  const managerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'manager.verify@tienda-africana.es',
      password: 'ManagerTemp123',
      terminalCode: 'TERM-01',
    },
  });
  const managerToken = managerLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${managerToken}` },
    payload: { currentPassword: 'ManagerTemp123', newPassword: 'ManagerPassword123' },
  });

  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Diego Cashier',
      email: 'cashier.verify@tienda-africana.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'CashierTemp123',
    },
  });
  const cashierLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'cashier.verify@tienda-africana.es',
      password: 'CashierTemp123',
      terminalCode: 'TERM-01',
    },
  });
  const cashierToken = cashierLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashierToken}` },
    payload: { currentPassword: 'CashierTemp123', newPassword: 'CashierPassword123' },
  });

  return { app, repos, ownerToken, managerToken, cashierToken, terminalId };
}

function makeClassification(params: {
  productId: number;
  taxTreatment: 'super_reduced' | 'reduced' | 'standard';
  vatRateBps: number;
  recargoRateBps: number;
  categoryId?: number;
  categoryName?: string;
}) {
  return {
    productId: params.productId,
    source: 'category' as const,
    verified: true,
    taxTreatment: params.taxTreatment,
    vatRateBps: params.vatRateBps,
    recargoRateBps: params.recargoRateBps,
    effectiveFrom: null,
    effectiveTo: null,
    categoryId: params.categoryId ?? 1,
    categoryName: params.categoryName ?? 'Test Category',
    overrideId: null,
    rejectionReason: null,
  };
}

// =============================================================================
// SECTION 1: Independent Partial Refund & Tax Reversal Verification
// =============================================================================
describe('Commit 178a0af Verification — Section 1: Partial Refunds & Tax Reversal', () => {
  it('reconciles one-unit and multi-step refunds across discounted sales, fractional cents, VAT-only, and VAT+recargo, and quantifies sequence path-dependence', () => {
    // 1. Discounted 3-unit VAT-inclusive sale (3 × 350c - 50c line discount = 1000c => 826c base + 174c VAT @ 21%)
    const discountedSale = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 10,
          quantity: 3,
          unitPriceCents: 350,
          lineDiscountCents: 50,
          classification: makeClassification({
            productId: 10,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
          }),
        },
      ],
    });
    expect(discountedSale.totalPayableCents).toBe(1000);
    expect(discountedSale.taxableBaseCents).toBe(826);
    expect(discountedSale.totalVatCents).toBe(174);

    // Compare ALL four economically equivalent refund sequences for the same 3-unit sale
    const sequences = [
      [1, 1, 1],
      [2, 1],
      [1, 2],
      [3],
    ];
    const sequenceResults = new Map<
      string,
      Array<{ total: number; base: number; vat: number; recargo: number }>
    >();

    for (const seq of sequences) {
      const prior: number[] = [];
      const steps: Array<{ total: number; base: number; vat: number; recargo: number }> = [];
      let sumQty = 0;
      let sumTotal = 0;
      let sumBase = 0;
      let sumVat = 0;
      let sumRecargo = 0;

      for (const qty of seq) {
        const res = calculateRefundTaxFromSaleSnapshot({
          originalSaleId: 1,
          originalSnapshot: discountedSale,
          refundLines: [
            { productId: 10, saleItemIndex: 0, quantity: qty, priorRefundQuantities: [...prior] },
          ],
        });
        expect(res.taxableBaseCents).toBeGreaterThanOrEqual(0);
        expect(res.totalVatCents).toBeGreaterThanOrEqual(0);
        expect(res.totalRecargoCents).toBeGreaterThanOrEqual(0);
        expect(res.taxableBaseCents + res.totalVatCents + res.totalRecargoCents).toBe(
          res.totalRefundCents
        );
        steps.push({
          total: res.totalRefundCents,
          base: res.taxableBaseCents,
          vat: res.totalVatCents,
          recargo: res.totalRecargoCents,
        });
        sumQty += qty;
        sumTotal += res.totalRefundCents;
        sumBase += res.taxableBaseCents;
        sumVat += res.totalVatCents;
        sumRecargo += res.totalRecargoCents;
        prior.push(qty);
      }

      // Full-refund totals MUST be identical to the exact cent across EVERY sequence
      expect(sumQty).toBe(3);
      expect(sumTotal).toBe(discountedSale.totalPayableCents);
      expect(sumBase).toBe(discountedSale.taxableBaseCents);
      expect(sumVat).toBe(discountedSale.totalVatCents);
      expect(sumRecargo).toBe(discountedSale.totalRecargoCents);
      sequenceResults.set(seq.join(','), steps);
    }

    // Explicitly verify the documented interim path-dependence at 2 refunded units:
    // [1, 1, 1] after 2 units => 333 + 333 = 666c (base 275+275=550, vat 58+58=116)
    // [2, 1]    after 2 units => 667c             (base 551,         vat 116)
    const seq111 = sequenceResults.get('1,1,1')!;
    const seq21 = sequenceResults.get('2,1')!;
    expect(seq111[0].total + seq111[1].total).toBe(666);
    expect(seq21[0].total).toBe(667);
    expect(seq21[0].total - (seq111[0].total + seq111[1].total)).toBe(1);
    // Final refund absorbs the 1-cent remainder so full-return liability is identical (1000c)
    expect(seq111[2].total).toBe(334);
    expect(seq21[1].total).toBe(333);

    // 2. VAT + Recargo de Equivalencia across all 3 statutory Spanish tiers (4%/0.5%, 10%/1.4%, 21%/5.2%) with cart discount
    const recargoBasket = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 4,
      priceInputMode: 'vat_exclusive',
      includeRecargoOnSale: true,
      cartDiscountCents: 17,
      lines: [
        {
          productId: 21,
          quantity: 3,
          unitPriceCents: 133,
          lineDiscountCents: 2,
          classification: makeClassification({
            productId: 21,
            taxTreatment: 'super_reduced',
            vatRateBps: 400,
            recargoRateBps: 50,
          }),
        },
        {
          productId: 22,
          quantity: 5,
          unitPriceCents: 77,
          lineDiscountCents: 3,
          classification: makeClassification({
            productId: 22,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
          }),
        },
        {
          productId: 23,
          quantity: 7,
          unitPriceCents: 19,
          lineDiscountCents: 1,
          classification: makeClassification({
            productId: 23,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
          }),
        },
      ],
    });

    // Refund every line unit-by-unit and verify exact reconciliation per step and overall
    for (let idx = 0; idx < recargoBasket.lines.length; idx += 1) {
      const line = recargoBasket.lines[idx];
      const prior: number[] = [];
      let t = 0;
      let b = 0;
      let v = 0;
      let r = 0;
      for (let u = 0; u < line.quantity; u += 1) {
        const step = calculateRefundTaxFromSaleSnapshot({
          originalSaleId: 2,
          originalSnapshot: recargoBasket,
          refundLines: [
            {
              productId: line.productId,
              saleItemIndex: idx,
              quantity: 1,
              priorRefundQuantities: [...prior],
            },
          ],
        });
        expect(step.taxableBaseCents).toBeGreaterThanOrEqual(0);
        expect(step.totalVatCents).toBeGreaterThanOrEqual(0);
        expect(step.totalRecargoCents).toBeGreaterThanOrEqual(0);
        expect(step.taxableBaseCents + step.totalVatCents + step.totalRecargoCents).toBe(
          step.totalRefundCents
        );
        t += step.totalRefundCents;
        b += step.taxableBaseCents;
        v += step.totalVatCents;
        r += step.totalRecargoCents;
        prior.push(1);
      }
      expect(t).toBe(line.totalLineCents);
      expect(b).toBe(line.taxableBaseCents);
      expect(v).toBe(line.vatCents);
      expect(r).toBe(line.recargoCents);
    }

    // 3. Extreme uneven / sub-cent distributions (1c / 3 units, 2c / 3 units, 100c / 7 units)
    for (const [origTotal, origQty] of [
      [1, 3],
      [2, 3],
      [100, 7],
      [998, 3],
    ] as const) {
      let refunded = 0;
      for (let rem = origQty; rem >= 1; rem -= 1) {
        const c = calculateProportionalRefundLineCents({
          originalLineTotalCents: origTotal,
          originalQuantity: origQty,
          alreadyRefundedLineCents: refunded,
          remainingQuantity: rem,
          refundQuantity: 1,
        });
        expect(c).toBeGreaterThanOrEqual(0);
        refunded += c;
        expect(refunded).toBeLessThanOrEqual(origTotal);
      }
      expect(refunded).toBe(origTotal);
    }
  });

  it('handles multiple sale lines containing the SAME productId without collision and rejects ambiguous/duplicate line references', async () => {
    // 1. Unit-level guard: omitting saleItemIndex when productId appears twice MUST throw AMBIGUOUS_REFUND_LINE
    const dupProdSnap = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 50,
          quantity: 3,
          unitPriceCents: 350,
          lineDiscountCents: 50, // 1000c
          classification: makeClassification({
            productId: 50,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
          }),
        },
        {
          productId: 50,
          quantity: 2,
          unitPriceCents: 350,
          lineDiscountCents: 0, // 700c
          classification: makeClassification({
            productId: 50,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
          }),
        },
      ],
    });

    expect(() =>
      calculateRefundTaxFromSaleSnapshot({
        originalSaleId: 5,
        originalSnapshot: dupProdSnap,
        refundLines: [{ productId: 50, quantity: 1 }],
      })
    ).toThrow(/saleItemIndex is required/i);

    // Duplicate saleItemIndex in a single refund call MUST be rejected (prevents bypassing qty limit)
    expect(() =>
      calculateRefundTaxFromSaleSnapshot({
        originalSaleId: 5,
        originalSnapshot: dupProdSnap,
        refundLines: [
          { productId: 50, saleItemIndex: 0, quantity: 2 },
          { productId: 50, saleItemIndex: 0, quantity: 2 },
        ],
      })
    ).toThrow(/Duplicate refund line reference/i);

    // 2. End-to-end API test: single sale with TWO separate sale_items rows for the SAME productId
    const { app, ownerToken, terminalId } = await bootstrapEnv();
    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const cat = cats.find((c) => c.name === 'Household and Cleaning Products')!;
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${cat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        taxVerificationStatus: 'verified',
      },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        regime: 'general_vat',
        priceInputMode: 'vat_exclusive',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: false,
        confirmFutureTransactions: true,
      },
    });

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'DUP-LINE-01',
        name: 'Shea Soap Bar',
        category: cat.name,
        categoryId: cat.id,
        purchasePriceCents: 100,
        unitPriceCents: 275, // 3×275=825 net (+173 VAT = 998c); 2×275=550 net (+116 VAT = 666c)
        stockQuantity: 50,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    expect(prodRes.statusCode).toBe(201);
    const productId = prodRes.json().id as number;

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'same-product-two-lines-001',
        terminalId,
        items: [
          { productId, quantity: 3 },
          { productId, quantity: 2 },
        ],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const sale = draftRes.json().sale;
    expect(sale.items).toHaveLength(2);
    expect(sale.items[0].productId).toBe(productId);
    expect(sale.items[1].productId).toBe(productId);
    expect(sale.items[0].lineTotalCents).toBe(998);
    expect(sale.items[1].lineTotalCents).toBe(666);
    expect(sale.totalCents).toBe(1664);

    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-dup-lines-001',
        method: 'cash',
        amountCents: 1664,
        tenderedCents: 2000,
      },
    });
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(confirmRes.statusCode).toBe(200);

    const line0Id = sale.items[0].id as number;
    const line1Id = sale.items[1].id as number;

    // Refund line #1 (qty 1 of 2), then line #0 (qty 2 of 3), then remaining units on both lines together
    const r1 = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'dup-line-ref-1',
        refundMethod: 'cash',
        reason: 'Partial refund on second line',
        items: [{ saleItemId: line1Id, quantity: 1 }],
      },
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().refund.amountCents).toBe(333);

    const r2 = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'dup-line-ref-2',
        refundMethod: 'cash',
        reason: 'Partial refund on first line',
        items: [{ saleItemId: line0Id, quantity: 2 }],
      },
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().refund.amountCents).toBe(665);

    const r3 = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'dup-line-ref-3',
        refundMethod: 'cash',
        reason: 'Final remaining units on both lines',
        items: [
          { saleItemId: line0Id, quantity: 1 },
          { saleItemId: line1Id, quantity: 1 },
        ],
      },
    });
    expect(r3.statusCode).toBe(201);
    expect(r3.json().refund.refundType).toBe('full');

    const refunds = [r1.json().refund, r2.json().refund, r3.json().refund];
    expect(refunds.reduce((s, r) => s + r.amountCents, 0)).toBe(1664);
    expect(refunds.reduce((s, r) => s + r.fiscalMetadata.totalRefundCents, 0)).toBe(1664);
    expect(refunds.reduce((s, r) => s + r.fiscalMetadata.taxableBaseCents, 0)).toBe(
      sale.financialBreakdownSnapshot.taxableBaseCents
    );
    expect(refunds.reduce((s, r) => s + r.fiscalMetadata.totalVatCents, 0)).toBe(
      sale.financialBreakdownSnapshot.totalVatCents
    );
  });

  it('serializes concurrent partial refund requests so cumulative quantity and money never exceed original sale', async () => {
    const { app, ownerToken, terminalId } = await bootstrapEnv();
    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const cat = cats.find((c) => c.name === 'Household and Cleaning Products')!;
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${cat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        taxVerificationStatus: 'verified',
      },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        regime: 'general_vat',
        priceInputMode: 'vat_exclusive',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: false,
        confirmFutureTransactions: true,
      },
    });

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'CONC-REF-01',
        name: 'Concurrent Refund Soap',
        category: cat.name,
        categoryId: cat.id,
        purchasePriceCents: 100,
        unitPriceCents: 275,
        stockQuantity: 40,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    const productId = prodRes.json().id as number;

    // 3-unit sale = 998c (825 base + 173 VAT)
    const draft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'conc-partial-sale-001',
        terminalId,
        items: [{ productId, quantity: 3 }],
      },
    });
    const sale = draft.json().sale;
    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-conc-partial-001',
        method: 'cash',
        amountCents: 998,
        tenderedCents: 1000,
      },
    });
    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const saleItemId = sale.items[0].id as number;

    // Fire 5 simultaneous 1-unit partial refund requests on a 3-unit sale -> strictly 3 succeed (201), 2 fail (409)
    const concurrentResponses = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        app.inject({
          method: 'POST',
          url: `/api/sales/${sale.id}/refunds`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {
            idempotencyKey: `conc-part-key-${i}`,
            refundMethod: 'cash',
            reason: `Concurrent 1-unit refund #${i}`,
            restockItems: true,
            items: [{ saleItemId, quantity: 1 }],
          },
        })
      )
    );

    const succeeded = concurrentResponses.filter((r) => r.statusCode === 201).map((r) => r.json().refund);
    const rejected = concurrentResponses.filter((r) => r.statusCode === 409);

    expect(succeeded).toHaveLength(3);
    expect(rejected).toHaveLength(2);
    expect(succeeded.reduce((s, r) => s + r.amountCents, 0)).toBe(998);
    expect(succeeded.reduce((s, r) => s + r.fiscalMetadata.taxableBaseCents, 0)).toBe(825);
    expect(succeeded.reduce((s, r) => s + r.fiscalMetadata.totalVatCents, 0)).toBe(173);
    expect(succeeded.filter((r) => r.refundType === 'full')).toHaveLength(1);
    for (const r of succeeded) {
      expect(
        r.fiscalMetadata.taxableBaseCents +
          r.fiscalMetadata.totalVatCents +
          r.fiscalMetadata.totalRecargoCents
      ).toBe(r.amountCents);
    }
  });
});

// =============================================================================
// SECTION 2: Independent Offline Tax Integrity Verification
// =============================================================================
describe('Commit 178a0af Verification — Section 2: Offline Tax Integrity & Unsupported Ops', () => {
  it('canonicalizes taxSnapshot key order in integrity seals, rejects all forged/mismatched/unsafe offline snapshots, accepts legacy records, and preserves unsupported ops without discarding', async () => {
    const { app, ownerToken, cashierToken, terminalId } = await bootstrapEnv();

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const cat = cats.find((c) => c.name === 'Household and Cleaning Products')!;
    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'OFF-INT-01',
        name: 'Palm Kernel Soap',
        category: cat.name,
        categoryId: cat.id,
        purchasePriceCents: 400,
        unitPriceCents: 1210, // €12.10 @ 21% => 1000 base + 210 VAT
        stockQuantity: 30,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    const prod = prodRes.json() as { id: number; sku: string; name: string; unitPriceCents: number };

    const validSnap = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 5,
      priceInputMode: 'vat_inclusive',
      calculatedAt: '2026-06-01T10:00:00.000Z',
      lines: [
        {
          productId: prod.id,
          quantity: 1,
          unitPriceCents: 1210,
          classification: makeClassification({
            productId: prod.id,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            categoryId: cat.id,
            categoryName: cat.name,
          }),
        },
      ],
    });

    // 1. Canonical integrity seal verification: reordered nested taxSnapshot keys MUST still verify identically!
    const identity = await createDeviceIdentity('desktop_sqlite', 'Integrity-POS');
    const baseOfflineSale: OfflineCashSaleRecord = {
      clientSaleUuid: 'off-seal-canon-001',
      operationId: 'op_seal_canon_001',
      localReceiptRef: 'LOC-CAN-001',
      deviceId: identity.deviceId,
      terminalId,
      terminalCode: 'TERM-01',
      cashierStaffId: 3,
      cashierName: 'Diego Cashier',
      currencyCode: 'EUR',
      paymentMethod: 'cash',
      subtotalCents: 1210,
      totalCents: 1210,
      cashTenderedCents: 2000,
      changeDueCents: 790,
      items: [
        {
          productId: prod.id,
          variationId: null,
          sku: prod.sku,
          barcode: null,
          name: prod.name,
          unitPriceCents: 1210,
          quantity: 1,
          lineTotalCents: 1210,
        },
      ],
      occurredAt: '2026-06-01T10:00:00.000Z',
      syncStatus: 'pending_sync',
      serverSaleId: null,
      serverSaleNumber: null,
      serverAckId: null,
      conflictWarning: null,
      lastError: null,
      integritySeal: null,
      taxConfigVersion: 5,
      taxSnapshot: validSnap,
      syncedAt: null,
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
    };
    const seal = await computeOfflineSaleIntegritySeal(baseOfflineSale, identity.fingerprint);
    const reorderedSnapshot = Object.fromEntries(
      Object.entries(validSnap).reverse()
    ) as unknown as SaleTaxSnapshot;
    expect(
      await verifyOfflineSaleIntegritySeal(
        { ...baseOfflineSale, integritySeal: seal, taxSnapshot: reorderedSnapshot },
        identity.fingerprint
      )
    ).toBe(true);

    // 2. Unit-level validation of unsafe integers, NaN, Infinity, floats, missing fields, and unconfirmed regime
    for (const badMutator of [
      (s: SaleTaxSnapshot) => ({ ...s, regime: 'not_confirmed' }),
      (s: SaleTaxSnapshot) => ({ ...s, territory: 'canary_islands' }),
      (s: SaleTaxSnapshot) => ({ ...s, totalPayableCents: Number.MAX_SAFE_INTEGER + 2 }),
      (s: SaleTaxSnapshot) => ({ ...s, totalVatCents: Number.NaN }),
      (s: SaleTaxSnapshot) => ({ ...s, taxableBaseCents: Number.POSITIVE_INFINITY }),
      (s: SaleTaxSnapshot) => ({ ...s, totalVatCents: 210.5 }),
      (s: SaleTaxSnapshot) => ({ ...s, breakdownByRate: [] }),
    ]) {
      expect(() =>
        validateOfflineSaleTaxSnapshot({
          snapshot: badMutator(structuredClone(validSnap)),
          expectedTotalCents: 1210,
          expectedLineCount: 1,
          expectedTaxConfigVersion: 5,
          expectedItems: [{ productId: prod.id, quantity: 1, unitPriceCents: 1210 }],
        })
      ).toThrow();
    }

    // 3. API-level rejection of EVERY subtle tamper vector on /api/sync/operations
    const postOfflineSync = (opId: string, uuid: string, extraPayload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/api/sync/operations',
        headers: {
          authorization: `Bearer ${cashierToken}`,
          'x-retailflow-device-id': identity.deviceId,
        },
        payload: {
          operationId: opId,
          deviceId: identity.deviceId,
          entity: 'cash_sale',
          operation: 'create',
          payload: {
            clientSaleUuid: uuid,
            localReceiptRef: `LOC-${opId}`,
            terminalId,
            terminalCode: 'TERM-01',
            paymentMethod: 'cash',
            cashTenderedCents: 2000,
            occurredAt: '2026-06-01T10:00:00.000Z',
            items: [
              {
                productId: prod.id,
                sku: prod.sku,
                name: prod.name,
                unitPriceCents: 1210,
                quantity: 1,
              },
            ],
            ...extraPayload,
          },
        },
      });

    // Vector A: taxSnapshot provided WITHOUT taxConfigVersion -> 400 OFFLINE_TAX_VERSION_REQUIRED
    const snapWithoutVersion = await postOfflineSync('op_no_ver_01', 'uuid_no_ver_01', {
      taxSnapshot: structuredClone(validSnap),
    });
    expect(snapWithoutVersion.statusCode).toBe(400);
    expect(snapWithoutVersion.json().code).toBe('OFFLINE_TAX_VERSION_REQUIRED');

    // Vector B: taxConfigVersion provided WITHOUT taxSnapshot -> 400 OFFLINE_TAX_SNAPSHOT_REQUIRED
    const versionWithoutSnap = await postOfflineSync('op_no_snap_01', 'uuid_no_snap_01', {
      taxConfigVersion: 5,
    });
    expect(versionWithoutSnap.statusCode).toBe(400);
    expect(versionWithoutSnap.json().code).toBe('OFFLINE_TAX_SNAPSHOT_REQUIRED');

    // Vector C: Forged zero VAT on a declared 21% line (1210 base + 0 VAT == 1210 total!) -> MUST BE REJECTED!
    const forgedZeroVat = structuredClone(validSnap);
    forgedZeroVat.taxableBaseCents = 1210;
    forgedZeroVat.totalVatCents = 0;
    forgedZeroVat.lines[0].taxableBaseCents = 1210;
    forgedZeroVat.lines[0].vatCents = 0;
    forgedZeroVat.breakdownByRate[0].taxableBaseCents = 1210;
    forgedZeroVat.breakdownByRate[0].vatCents = 0;
    const forgedZeroVatRes = await postOfflineSync('op_zero_vat_01', 'uuid_zero_vat_01', {
      taxConfigVersion: 5,
      taxSnapshot: forgedZeroVat,
    });
    expect(forgedZeroVatRes.statusCode).toBe(400);
    expect(forgedZeroVatRes.json().code).toBe('INVALID_OFFLINE_TAX_SNAPSHOT');

    // Vector D: Forged breakdownByRate bucket declaring 4% while line declares 21% -> MUST BE REJECTED!
    const forgedBucketRate = structuredClone(validSnap);
    forgedBucketRate.breakdownByRate[0].vatRateBps = 400;
    forgedBucketRate.breakdownByRate[0].taxTreatment = 'super_reduced';
    const forgedBucketRateRes = await postOfflineSync('op_bucket_rate_01', 'uuid_bucket_rate_01', {
      taxConfigVersion: 5,
      taxSnapshot: forgedBucketRate,
    });
    expect(forgedBucketRateRes.statusCode).toBe(400);
    expect(forgedBucketRateRes.json().code).toBe('INVALID_OFFLINE_TAX_SNAPSHOT');

    // Vector E: Legacy offline record WITHOUT taxSnapshot AND WITHOUT taxConfigVersion -> accepted cleanly!
    const legacySync = await postOfflineSync('op_legacy_ok_01', 'uuid_legacy_ok_01', {});
    expect(legacySync.statusCode).toBe(200);
    expect(legacySync.json().status).toBe('applied');
    expect(legacySync.json().sale.financialBreakdownSnapshot).toBeNull();

    // 4. Unsupported offline queue record MUST NEVER be silently discarded (preserved in dead_letter)
    const tempDir = mkdtempSync(join(tmpdir(), 'rf-verify-unsupported-'));
    tempDirs.push(tempDir);
    const storage = createNodeSqliteStorageAdapter(join(tempDir, 'pos.sqlite'));
    await storage.initialize();
    await storage.saveDeviceIdentity(identity);

    await storage.enqueue({
      id: 'op_unsupported_01',
      operationId: 'op_unsupported_01',
      deviceId: identity.deviceId,
      entity: 'unknown_legacy_entity' as unknown as 'cash_sale',
      operation: 'create',
      payload: { legacyNote: 'Must never be silently dropped' },
    });

    const summary = await processOfflineQueue(
      storage,
      {
        submitOperation: async (params) => {
          const res = await app.inject({
            method: 'POST',
            url: '/api/sync/operations',
            headers: {
              authorization: `Bearer ${cashierToken}`,
              'x-retailflow-device-id': params.deviceId,
            },
            payload: params,
          });
          if (res.statusCode >= 400) {
            const body = res.json();
            throw new Error(body.error || `HTTP ${res.statusCode}`);
          }
          return res.json() as SyncOperationAck;
        },
      },
      { maxAttempts: 1, deviceId: identity.deviceId }
    );
    expect(summary.deadLettered).toBe(1);
    const queueAfter = await storage.listQueue();
    expect(queueAfter).toHaveLength(1);
    expect(queueAfter[0].operationId).toBe('op_unsupported_01');
    expect(queueAfter[0].status).toBe('dead_letter');
    await storage.close();
  });
});

// =============================================================================
// SECTION 3 & 5: Backend Financial Authority & Production Restrictions
// =============================================================================
describe('Commit 178a0af Verification — Section 3 & 5: Backend Security Authority & Production Restrictions', () => {
  it('blocks client manipulation of sale totals, tax fields, refund amounts/quantities, tax config versions, and maintains safe production defaults', async () => {
    const { app, ownerToken, managerToken, cashierToken, terminalId } = await bootstrapEnv();

    // 1. Verify production safety defaults strictly untouched
    const defaultCfg = (
      await app.inject({
        method: 'GET',
        url: '/api/tax/config',
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json();
    expect(defaultCfg.regime).toBe('not_confirmed');
    expect(defaultCfg.liveCheckoutTaxEnabled).toBe(false);
    expect(defaultCfg.invoicingEnabled).toBe(false);
    expect(defaultCfg.verifactuEnabled).toBe(false);

    // 2. Client CANNOT manipulate configVersion or enable VeriFactu on PUT /api/tax/config
    const tamperConfigVersion = await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { configVersion: 999 },
    });
    expect(tamperConfigVersion.statusCode).toBe(400);

    const tamperVerifactu = await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { verifactuEnabled: true },
    });
    expect(tamperVerifactu.statusCode).toBe(400);

    // Non-owners CANNOT modify tax config
    for (const token of [managerToken, cashierToken]) {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/tax/config',
        headers: { authorization: `Bearer ${token}` },
        payload: { notes: 'Unauthorized' },
      });
      expect(res.statusCode).toBe(403);
    }

    // Create a product & completed sale
    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'SEC-AUTH-01',
        name: 'Cassava Chips',
        category: 'Snacks',
        purchasePriceCents: 100,
        unitPriceCents: 500,
        stockQuantity: 20,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    const productId = prodRes.json().id as number;

    // 3. Client CANNOT inject totalCents / unitPriceCents / taxableBaseCents / totalVatCents / totalRecargoCents on POST /api/sales
    for (const badField of [
      { totalCents: 1 },
      { subtotalCents: 1 },
      { taxableBaseCents: 0 },
      { totalVatCents: 0 },
      { totalRecargoCents: 0 },
      { taxConfigVersion: 99 },
      { financialBreakdownSnapshot: { fake: true } },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sales',
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          clientSaleUuid: `sec-sale-${Object.keys(badField)[0]}`,
          terminalId,
          items: [{ productId, quantity: 1 }],
          ...badField,
        },
      });
      expect(res.statusCode, `POST /api/sales must reject ${Object.keys(badField)[0]}`).toBe(400);
    }

    const badLinePrice = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sec-sale-item-price',
        terminalId,
        items: [{ productId, quantity: 1, unitPriceCents: 1 }],
      },
    });
    expect(badLinePrice.statusCode).toBe(400);

    // Complete a legitimate 2-unit sale (1000c)
    const saleDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'sec-valid-sale-001',
        terminalId,
        items: [{ productId, quantity: 2 }],
      },
    });
    const sale = saleDraft.json().sale;
    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-sec-valid-001',
        method: 'cash',
        amountCents: 1000,
        tenderedCents: 1000,
      },
    });
    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const saleItemId = sale.items[0].id as number;

    // 4. Client CANNOT manipulate refund amounts, refundType, or fiscalMetadata on POST /api/sales/:id/refunds
    for (const badRefundField of [
      { amountCents: 999999 },
      { refundType: 'full' },
      { taxableBaseCents: 0 },
      { totalVatCents: 0 },
      { totalRecargoCents: 0 },
      { fiscalMetadata: { totalVatCents: 0 } },
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/sales/${sale.id}/refunds`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          refundMethod: 'cash',
          reason: 'Tamper attempt',
          items: [{ saleItemId, quantity: 1 }],
          ...badRefundField,
        },
      });
      expect(
        res.statusCode,
        `POST /api/sales/:id/refunds must reject ${Object.keys(badRefundField)[0]}`
      ).toBe(400);
    }

    // Invalid refund quantities (0, negative, fractional, exceeding original) -> rejected
    for (const badQty of [0, -1, 1.5]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/sales/${sale.id}/refunds`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          refundMethod: 'cash',
          reason: 'Bad quantity',
          items: [{ saleItemId, quantity: badQty }],
        },
      });
      expect(res.statusCode).toBe(400);
    }
    const overQty = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        refundMethod: 'cash',
        reason: 'Over quantity',
        items: [{ saleItemId, quantity: 3 }],
      },
    });
    expect(overQty.statusCode).toBe(409);

    // 5. Client CANNOT inject totalCents / subtotalCents / financialBreakdownSnapshot into offline sync payload
    const syncExtraFields = await app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        operationId: 'op_sync_extra_01',
        deviceId: 'rf_sec_device_01',
        entity: 'cash_sale',
        operation: 'create',
        payload: {
          clientSaleUuid: 'uuid_sync_extra_01',
          localReceiptRef: 'LOC-EXT-01',
          terminalId,
          paymentMethod: 'cash',
          cashTenderedCents: 1000,
          occurredAt: '2026-06-01T10:00:00.000Z',
          totalCents: 1,
          items: [
            {
              productId,
              sku: 'SEC-AUTH-01',
              name: 'Cassava Chips',
              unitPriceCents: 500,
              quantity: 1,
            },
          ],
        },
      },
    });
    expect(syncExtraFields.statusCode).toBe(400);
  });
});

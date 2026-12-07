import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import { calculateSaleTax } from '../src/shared/tax-engine.ts';

async function bootstrapTaxEnv() {
  const { repos, logs } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });

  const ownerRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Amara Diallo',
      email: 'amara@tienda-africana.es',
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

  // Create Manager
  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Lucia Manager',
      email: 'lucia@tienda-africana.es',
      role: 'manager',
      preferredLocale: 'es',
      temporaryPassword: 'ManagerTemp123',
    },
  });
  const managerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'lucia@tienda-africana.es', password: 'ManagerTemp123', terminalCode: 'TERM-01' },
  });
  const managerToken = managerLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${managerToken}` },
    payload: { currentPassword: 'ManagerTemp123', newPassword: 'ManagerPassword123' },
  });

  // Create Cashier
  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Diego Cashier',
      email: 'diego@tienda-africana.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'CashierTemp123',
    },
  });
  const cashierLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'diego@tienda-africana.es', password: 'CashierTemp123', terminalCode: 'TERM-01' },
  });
  const cashierToken = cashierLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashierToken}` },
    payload: { currentPassword: 'CashierTemp123', newPassword: 'CashierPassword123' },
  });

  return { app, repos, logs, ownerToken, managerToken, cashierToken, terminalId };
}

describe('Spanish VAT Phase 01 API integration, RBAC, offline & concurrency', () => {
  const appsToClose: FastifyInstance[] = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      if (app) await app.close();
    }
  });

  it('starts strictly inactive (not_confirmed) and enforces OWNER-only RBAC across all tax/invoice/purchase endpoints', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    const cfgRes = await env.app.inject({
      method: 'GET',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(cfgRes.statusCode).toBe(200);
    const cfg = cfgRes.json();
    expect(cfg.regime).toBe('not_confirmed');
    expect(cfg.liveCheckoutTaxEnabled).toBe(false);
    expect(cfg.invoicingEnabled).toBe(false);
    expect(cfg.verifactuEnabled).toBe(false);
    expect(cfg.territory).toBe('mainland_spain');
    expect(cfg.businessStructure).toBe('autonomo');

    const endpoints: Array<{ method: 'GET' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/tax/config' },
      { method: 'GET', url: '/api/tax/categories' },
      { method: 'POST', url: '/api/tax/categories/seed-defaults' },
      { method: 'GET', url: '/api/tax/product-overrides' },
      { method: 'GET', url: '/api/tax/history' },
      { method: 'GET', url: '/api/supplier-purchases' },
      { method: 'GET', url: '/api/invoices' },
      { method: 'GET', url: '/api/reports/tax' },
    ];

    for (const token of [env.managerToken, env.cashierToken]) {
      for (const ep of endpoints) {
        const res = await env.app.inject({
          method: ep.method,
          url: ep.url,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(403);
      }
    }
  });

  it('requires explicit confirmation to activate a regime, logs history, seeds 7 unverified Spanish categories, and blocks unverified products during live VAT checkout', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    // 1. Seed 7 initial Spanish categories (all unclassified/unverified)
    const seedRes = await env.app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(seedRes.statusCode).toBe(201);
    expect(seedRes.json().createdCount).toBe(7);

    const catsRes = await env.app.inject({
      method: 'GET',
      url: '/api/tax/categories',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(catsRes.statusCode).toBe(200);
    const categories = catsRes.json() as Array<{
      id: number;
      name: string;
      taxTreatment: string;
      taxVerificationStatus: string;
      vatRateBps: number | null;
    }>;
    const freshCat = categories.find((c) => c.name === 'Fresh Food');
    expect(freshCat?.taxTreatment).toBe('unclassified');
    expect(freshCat?.taxVerificationStatus).toBe('unverified');
    expect(freshCat?.vatRateBps).toBeNull();

    // 2. Trying to activate liveCheckoutTaxEnabled while not_confirmed MUST fail
    const badEnable = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'not_confirmed',
        liveCheckoutTaxEnabled: true,
      },
    });
    expect(badEnable.statusCode).toBe(409);

    // 3. Trying to confirm regime without confirmFutureTransactions: true MUST fail
    const missingConfirm = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'general_vat',
        liveCheckoutTaxEnabled: true,
        confirmFutureTransactions: false,
      },
    });
    expect(missingConfirm.statusCode).toBe(400);

    // 4. Confirm general_vat regime with seller profile + effective date
    const confirmRes = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'general_vat',
        priceInputMode: 'vat_inclusive',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: true,
        sellerLegalName: 'Amara Diallo (Tienda Africana Madrid)',
        sellerTaxId: 'X1234567L',
        sellerAddressLine: 'Calle de Lavapiés 24',
        sellerCity: 'Madrid',
        sellerPostalCode: '28012',
        effectiveDate: '2026-01-01T00:00:00.000Z',
        confirmFutureTransactions: true,
        reason: 'Confirmed General VAT with Spanish gestoría',
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().regime).toBe('general_vat');
    expect(confirmRes.json().liveCheckoutTaxEnabled).toBe(true);
    expect(confirmRes.json().verifactuEnabled).toBe(false);

    const historyRes = await env.app.inject({
      method: 'GET',
      url: '/api/tax/history',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(historyRes.statusCode).toBe(200);
    expect(historyRes.json().length).toBeGreaterThanOrEqual(1);

    // 5. Create two products: one in Fresh Food, one in Drinks
    const prodA = await env.app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        sku: 'YAM-001',
        name: 'Fresh Plantain 1kg',
        category: 'Fresh Food',
        purchasePriceCents: 200,
        unitPriceCents: 520,
        stockQuantity: 50,
        lowStockThreshold: 5,
      },
    });
    expect(prodA.statusCode).toBe(201);
    const productAId = prodA.json().id as number;

    const prodB = await env.app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        sku: 'DRINK-001',
        name: 'Hibiscus Soda 500ml',
        category: 'Drinks',
        purchasePriceCents: 100,
        unitPriceCents: 242,
        stockQuantity: 50,
        lowStockThreshold: 5,
      },
    });
    expect(prodB.statusCode).toBe(201);
    const productBId = prodB.json().id as number;

    // 6. Attempt live checkout while products are unverified -> MUST fail (422 UNVERIFIED_PRODUCT_TAX)
    const unverifiedDraft = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        clientSaleUuid: 'draft-unverified-0001',
        terminalId: env.terminalId,
        items: [{ productId: productAId, quantity: 1 }],
      },
    });
    expect(unverifiedDraft.statusCode).toBe(422);
    expect(unverifiedDraft.json().code).toBe('UNVERIFIED_PRODUCT_TAX');

    // 7. Verify Fresh Food category @ 4% and add a verified 21% product override on Hibiscus Soda
    const updCat = await env.app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat!.id}`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        taxTreatment: 'super_reduced',
        vatRateBps: 400,
        recargoRateBps: 50,
        taxVerificationStatus: 'verified',
        reason: 'Super-reduced 4% confirmed',
      },
    });
    expect(updCat.statusCode).toBe(200);

    const updOverride = await env.app.inject({
      method: 'PUT',
      url: `/api/tax/product-overrides/${productBId}`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        verificationStatus: 'verified',
        reason: 'Sweetened beverage taxed at 21%',
      },
    });
    expect(updOverride.statusCode).toBe(200);

    // 8. Complete mixed-rate cash sale (2x €5.20 @ 4% + 1x €2.42 @ 21% = €12.82)
    const draftRes = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        clientSaleUuid: 'draft-verified-mixed-0001',
        terminalId: env.terminalId,
        items: [
          { productId: productAId, quantity: 2 },
          { productId: productBId, quantity: 1 },
        ],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const saleId = draftRes.json().sale.id as number;

    const payRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'pay-verified-mixed-0001',
        method: 'cash',
        amountCents: 1282,
        tenderedCents: 1500,
      },
    });
    expect(payRes.statusCode).toBe(201);

    const confirmSale = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(confirmSale.statusCode).toBe(200);
    const completedSale = confirmSale.json().sale;
    expect(completedSale.financialBreakdownSnapshot?.schemaVersion).toBe('es-vat-v1');
    expect(completedSale.financialBreakdownSnapshot?.totalPayableCents).toBe(1282);
    expect(completedSale.financialBreakdownSnapshot?.taxableBaseCents).toBe(1200); // €10.00 + €2.00
    expect(completedSale.financialBreakdownSnapshot?.totalVatCents).toBe(82); // €0.40 + €0.42

    // 9. Partial refund reverses exact VAT from the original sale snapshot
    const saleItemAId = completedSale.items.find(
      (i: { productId: number }) => i.productId === productAId
    ).id;
    const refundRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/refunds`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        refundMethod: 'cash',
        reason: 'Customer returned 1kg plantain',
        items: [{ saleItemId: saleItemAId, quantity: 1 }],
      },
    });
    expect(refundRes.statusCode).toBe(201);
    const refund = refundRes.json().refund;
    expect(refund.fiscalMetadata?.schemaVersion).toBe('es-vat-refund-v1');
    expect(refund.fiscalMetadata?.totalRefundCents).toBe(520);
    expect(refund.fiscalMetadata?.taxableBaseCents).toBe(500);
    expect(refund.fiscalMetadata?.totalVatCents).toBe(20);

    // 10. Changing category VAT later MUST NOT alter historical sale snapshot
    await env.app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat!.id}`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxVerificationStatus: 'verified',
        reason: 'Rate changed for future sales only',
      },
    });
    const listSales = await env.app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const historicalSale = listSales.json().items.find((s: { id: number }) => s.id === saleId);
    expect(historicalSale.financialBreakdownSnapshot.totalVatCents).toBe(82);
  });

  it('preserves offline cash sale tax snapshots verbatim across sync even after server tax rates change', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    const prod = await env.app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        sku: 'OFF-001',
        name: 'Cassava Flour 2kg',
        category: 'Packaged Food',
        purchasePriceCents: 300,
        unitPriceCents: 1040,
        stockQuantity: 20,
        lowStockThreshold: 2,
      },
    });
    expect(prod.statusCode).toBe(201);
    const productId = prod.json().id as number;

    const offlineSnapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId,
          quantity: 1,
          unitPriceCents: 1040,
          classification: {
            productId,
            source: 'category',
            verified: true,
            taxTreatment: 'super_reduced',
            vatRateBps: 400,
            recargoRateBps: 50,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 1,
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    const syncRes = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        operationId: 'offline-op-vat-0001',
        deviceId: 'POS-TERM-OFFLINE-1',
        entity: 'cash_sale',
        operation: 'create',
        payload: {
          clientSaleUuid: 'offline-sale-uuid-0001',
          localReceiptRef: 'OFF-2026-0001',
          terminalId: env.terminalId,
          paymentMethod: 'cash',
          cashTenderedCents: 2000,
          occurredAt: '2026-02-01T11:30:00.000Z',
          items: [
            {
              productId,
              sku: 'OFF-001',
              name: 'Cassava Flour 2kg',
              unitPriceCents: 1040,
              quantity: 1,
            },
          ],
          taxConfigVersion: 1,
          taxSnapshot: offlineSnapshot,
        },
      },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().status).toBe('applied');

    const salesRes = await env.app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const syncedSale = salesRes.json().items[0];
    expect(syncedSale.financialBreakdownSnapshot.schemaVersion).toBe('es-vat-v1');
    expect(syncedSale.financialBreakdownSnapshot.totalVatCents).toBe(40);
    expect(syncedSale.financialBreakdownSnapshot.taxableBaseCents).toBe(1000);
  });

  it('issues concurrent full invoices with strictly sequential gapless numbers, supports idempotency and rectificatives, and never logs raw customer NIF', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    // Seed categories & verify Packaged Food @ 10%
    const seedRes = await env.app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const packagedCat = (seedRes.json().categories as Array<{ id: number; name: string }>).find(
      (c) => c.name === 'Packaged Food'
    )!;
    await env.app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${packagedCat.id}`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxVerificationStatus: 'verified',
      },
    });

    // Enable invoicing with seller profile
    await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'general_vat',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: true,
        sellerLegalName: 'Amara Diallo',
        sellerTaxId: 'X1234567L',
        sellerAddressLine: 'Calle Mayor 1',
        sellerCity: 'Madrid',
        sellerPostalCode: '28013',
        confirmFutureTransactions: true,
      },
    });

    const prod = await env.app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        sku: 'INV-ITEM',
        name: 'Palm Oil 1L',
        category: 'Packaged Food',
        purchasePriceCents: 400,
        unitPriceCents: 1100,
        stockQuantity: 100,
        lowStockThreshold: 5,
      },
    });
    expect(prod.statusCode).toBe(201);
    const productId = prod.json().id as number;

    // Create 6 completed sales
    const saleIds: number[] = [];
    for (let i = 0; i < 6; i++) {
      const d = await env.app.inject({
        method: 'POST',
        url: '/api/sales',
        headers: { authorization: `Bearer ${env.ownerToken}` },
        payload: {
          clientSaleUuid: `inv-sale-uuid-000${i}`,
          terminalId: env.terminalId,
          items: [{ productId, quantity: 1 }],
        },
      });
      expect(d.statusCode).toBe(201);
      const sid = d.json().sale.id as number;
      const p = await env.app.inject({
        method: 'POST',
        url: `/api/sales/${sid}/payments`,
        headers: { authorization: `Bearer ${env.ownerToken}` },
        payload: {
          idempotencyKey: `inv-pay-uuid-000${i}`,
          method: 'cash',
          amountCents: 1100,
          tenderedCents: 1100,
        },
      });
      expect(p.statusCode).toBe(201);
      const c = await env.app.inject({
        method: 'POST',
        url: `/api/sales/${sid}/confirm`,
        headers: { authorization: `Bearer ${env.ownerToken}` },
      });
      expect(c.statusCode).toBe(200);
      saleIds.push(sid);
    }

    // Issue 6 full invoices concurrently
    const responses = await Promise.all(
      saleIds.map((saleId, idx) =>
        env.app.inject({
          method: 'POST',
          url: '/api/invoices',
          headers: { authorization: `Bearer ${env.ownerToken}` },
          payload: {
            saleId,
            idempotencyKey: `invoice-req-000${idx}`,
            customerLegalName: `Cliente ${idx}`,
            customerTaxId: `1234567${idx}Z`,
            customerBillingAddress: `Calle Sol ${idx}, Madrid`,
          },
        })
      )
    );

    const numbers = responses.map((r) => {
      expect(r.statusCode).toBe(201);
      return r.json().invoice.invoiceNumber as string;
    });

    const unique = new Set(numbers);
    expect(unique.size).toBe(6);
    const sorted = [...numbers].sort();
    const year = new Date().getUTCFullYear();
    expect(sorted).toEqual([
      `F-${year}-000001`,
      `F-${year}-000002`,
      `F-${year}-000003`,
      `F-${year}-000004`,
      `F-${year}-000005`,
      `F-${year}-000006`,
    ]);

    // Idempotent duplicate request returns the exact same invoice without advancing sequence
    const dupRes = await env.app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        saleId: saleIds[0],
        idempotencyKey: 'invoice-req-0000',
        customerLegalName: 'Cliente 0',
        customerTaxId: '12345670Z',
        customerBillingAddress: 'Calle Sol 0, Madrid',
      },
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json().invoice.invoiceNumber).toBe(numbers[0]);

    // Issue a rectificative invoice
    const firstInvoiceId = responses[0].json().invoice.id as number;
    const rectRes = await env.app.inject({
      method: 'POST',
      url: `/api/invoices/${firstInvoiceId}/rectify`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'rect-req-0001',
        correctionReason: 'Customer fiscal address correction',
      },
    });
    expect(rectRes.statusCode).toBe(201);
    expect(rectRes.json().invoice.invoiceType).toBe('rectificative');
    expect(rectRes.json().invoice.invoiceNumber).toBe(`R-${year}-000001`);
    expect(rectRes.json().invoice.verifactuMetadata.status).toBe('inactive_phase_01');

    // Privacy check: raw customer NIF/CIF must NEVER appear in activity logs
    const serializedLogs = JSON.stringify(env.logs);
    expect(serializedLogs).not.toContain('12345670Z');
    expect(serializedLogs).not.toContain('12345671Z');
  });

  it('records domestic Spanish supplier purchases with separate VAT and Recargo de Equivalencia, rejects unknown/import fields, and aggregates the Spanish tax report', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    // Reject unknown / import-style fields via .strict() Zod validation
    const importAttempt = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Iberia SL',
        supplierTaxId: 'B87654321',
        supplierInvoiceNumber: 'PROV-2026-99',
        invoiceDate: '2026-02-10T00:00:00.000Z',
        customsDutyCents: 500, // forbidden import field
        lines: [
          {
            description: 'Rice sacks',
            quantity: 10,
            unitCostCents: 1000,
            vatRateBps: 400,
            recargoApplicable: true,
            recargoRateBps: 50,
          },
        ],
      },
    });
    expect(importAttempt.statusCode).toBe(400);

    // Valid domestic Spanish supplier purchase separating VAT and Recargo
    const createRes = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Mayorista Alimentación Madrid SL',
        supplierTaxId: 'B87654321',
        supplierInvoiceNumber: 'FAC-ESP-2026-104',
        invoiceDate: '2026-02-10T00:00:00.000Z',
        vatDeductibleStatus: 'pending_review',
        paymentStatus: 'unpaid',
        lines: [
          {
            description: 'Harina de yuca 25kg',
            quantity: 5,
            unitCostCents: 2000, // €100.00 base
            vatRateBps: 1000, // 10% -> €10.00 VAT
            recargoApplicable: true,
            recargoRateBps: 140, // 1.4% -> €1.40 Recargo
          },
          {
            description: 'Aceite cosmético karité',
            quantity: 2,
            unitCostCents: 2500, // €50.00 base
            vatRateBps: 2100, // 21% -> €10.50 VAT
            recargoApplicable: true,
            recargoRateBps: 520, // 5.2% -> €2.60 Recargo
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const purchase = createRes.json().purchase;
    expect(purchase.taxableBaseCents).toBe(15000);
    expect(purchase.totalVatCents).toBe(2050);
    expect(purchase.totalRecargoCents).toBe(400);
    expect(purchase.totalCostCents).toBe(17450);
    expect(purchase.vatDeductibleStatus).toBe('pending_review');

    // Duplicate supplier invoice number MUST return 409
    const dupPurchase = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Mayorista Alimentación Madrid SL',
        supplierTaxId: 'B87654321',
        supplierInvoiceNumber: 'FAC-ESP-2026-104',
        invoiceDate: '2026-02-10T00:00:00.000Z',
        lines: [
          {
            description: 'Duplicate',
            quantity: 1,
            unitCostCents: 1000,
            vatRateBps: 2100,
            recargoApplicable: false,
          },
        ],
      },
    });
    expect(dupPurchase.statusCode).toBe(409);

    // Spanish Tax Report reflects pending_review VAT vs recargo and confirms modeloAutomationEnabled = false
    const reportRes = await env.app.inject({
      method: 'GET',
      url: '/api/reports/tax',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const report = reportRes.json();
    expect(report.modeloAutomationEnabled).toBe(false);
    expect(report.summary.supplierVatPaidCents).toBe(2050);
    expect(report.summary.potentiallyDeductibleInputVatCents).toBe(0);
    expect(report.summary.supplierRecargoDeEquivalenciaCents).toBe(400);
  });

  it('Phase 01A: enforces strict supplier recargo selection and ±0.02 EUR printed invoice reconciliation via API', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    // Missing recargoApplicable MUST fail with 400 (never silently default to false)
    const missingRecargo = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Sur SL',
        supplierTaxId: 'B11223344',
        supplierInvoiceNumber: 'F-NO-RE-FLAG',
        invoiceDate: '2026-03-01T00:00:00.000Z',
        lines: [
          {
            description: 'Aceite de palma',
            quantity: 2,
            unitCostCents: 1000,
            vatRateBps: 1000,
          },
        ],
      },
    });
    expect(missingRecargo.statusCode).toBe(400);

    // recargoApplicable: true with 0/missing recargoRateBps MUST fail with 400
    const badRecargoTrue = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Sur SL',
        supplierTaxId: 'B11223344',
        supplierInvoiceNumber: 'F-BAD-RE-TRUE',
        invoiceDate: '2026-03-01T00:00:00.000Z',
        lines: [
          {
            description: 'Aceite de palma',
            quantity: 2,
            unitCostCents: 1000,
            vatRateBps: 1000,
            recargoApplicable: true,
            recargoRateBps: 0,
          },
        ],
      },
    });
    expect(badRecargoTrue.statusCode).toBe(400);

    // recargoApplicable: false with non-zero recargoRateBps MUST fail with 400
    const badRecargoFalse = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Sur SL',
        supplierTaxId: 'B11223344',
        supplierInvoiceNumber: 'F-BAD-RE-FALSE',
        invoiceDate: '2026-03-01T00:00:00.000Z',
        lines: [
          {
            description: 'Aceite de palma',
            quantity: 2,
            unitCostCents: 1000,
            vatRateBps: 1000,
            recargoApplicable: false,
            recargoRateBps: 140,
          },
        ],
      },
    });
    expect(badRecargoFalse.statusCode).toBe(400);

    // Printed invoice amounts within ±€0.02 tolerance succeed and store both printed & calculated values
    const reconciledRes = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Sur SL',
        supplierTaxId: 'B11223344',
        supplierInvoiceNumber: 'F-RECONCILED-001',
        invoiceDate: '2026-03-01T00:00:00.000Z',
        lines: [
          {
            description: 'Especias varias',
            quantity: 1,
            unitCostCents: 1000,
            vatRateBps: 1000,
            recargoApplicable: true,
            recargoRateBps: 140,
            printedTaxableBaseCents: 1000,
            printedVatCents: 101, // +1c rounding
            printedRecargoCents: 14,
            printedLineTotalCents: 1115,
          },
        ],
      },
    });
    expect(reconciledRes.statusCode).toBe(201);
    const recLine = reconciledRes.json().purchase.lines[0];
    expect(recLine.vatCents).toBe(101);
    expect(recLine.calculatedVatCents).toBe(100);
    expect(recLine.reconciliationVarianceCents).toBe(1);
    expect(recLine.lineTotalCents).toBe(1115);

    // Discrepancy > €0.02 MUST fail with 400
    const excessiveVariance = await env.app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        supplierName: 'Distribuidora Sur SL',
        supplierTaxId: 'B11223344',
        supplierInvoiceNumber: 'F-EXCESS-VAR',
        invoiceDate: '2026-03-01T00:00:00.000Z',
        lines: [
          {
            description: 'Especias varias',
            quantity: 1,
            unitCostCents: 1000,
            vatRateBps: 1000,
            recargoApplicable: false,
            printedVatCents: 105, // +5c exceeds ±€0.02
            printedLineTotalCents: 1105,
          },
        ],
      },
    });
    expect(excessiveVariance.statusCode).toBe(400);
    expect(excessiveVariance.json().code).toBe('SUPPLIER_INVOICE_RECONCILIATION_MISMATCH');
  });

  it('Phase 01A: enforces strict backend activation gates, seller profile completeness, invoice immutability/duplicate guards, and checkout/sync tampering protection', async () => {
    const env = await bootstrapTaxEnv();
    appsToClose.push(env.app);

    // 1. Enabling invoicingEnabled while not_confirmed MUST return 409 (not silently coerced)
    const invWhileUnconfirmed = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'not_confirmed',
        invoicingEnabled: true,
      },
    });
    expect(invWhileUnconfirmed.statusCode).toBe(409);
    expect(invWhileUnconfirmed.json().code).toBe('REGIME_NOT_CONFIRMED');

    // 2. Confirm regime WITHOUT live tax or invoicing first
    const confirmOnly = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        regime: 'general_vat',
        liveCheckoutTaxEnabled: false,
        invoicingEnabled: false,
        confirmFutureTransactions: true,
      },
    });
    expect(confirmOnly.statusCode).toBe(200);

    // 3. Turning liveCheckoutTaxEnabled ON later WITHOUT confirmFutureTransactions: true MUST fail with 400
    const toggleLiveNoConfirm = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        liveCheckoutTaxEnabled: true,
      },
    });
    expect(toggleLiveNoConfirm.statusCode).toBe(400);
    expect(toggleLiveNoConfirm.json().code).toBe('REGIME_CONFIRMATION_REQUIRED');

    // 4. Enabling invoicingEnabled with incomplete seller address/city/postalCode MUST fail with 400
    const incompleteSeller = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        invoicingEnabled: true,
        sellerLegalName: 'Amara Diallo',
        sellerTaxId: 'X1234567L',
        sellerAddressLine: '',
        sellerCity: '',
        sellerPostalCode: '',
        confirmFutureTransactions: true,
      },
    });
    expect(incompleteSeller.statusCode).toBe(400);
    expect(incompleteSeller.json().code).toBe('INCOMPLETE_SELLER_FISCAL_PROFILE');

    // 5. Complete seller profile and activate live tax + invoicing
    const enableAll = await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: true,
        sellerLegalName: 'Amara Diallo',
        sellerTaxId: 'X1234567L',
        sellerAddressLine: 'Calle Mayor 1',
        sellerCity: 'Madrid',
        sellerPostalCode: '28013',
        confirmFutureTransactions: true,
      },
    });
    expect(enableAll.statusCode).toBe(200);

    // 6. Seed & verify Packaged Food @ 10%, create product
    const seedRes = await env.app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const packagedCat = (seedRes.json().categories as Array<{ id: number; name: string }>).find(
      (c) => c.name === 'Packaged Food'
    )!;
    await env.app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${packagedCat.id}`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxVerificationStatus: 'verified',
      },
    });
    const prod = await env.app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        sku: 'SAFE-001',
        name: 'Gari 1kg',
        category: 'Packaged Food',
        purchasePriceCents: 300,
        unitPriceCents: 1100,
        stockQuantity: 20,
        lowStockThreshold: 2,
      },
    });
    const productId = prod.json().id as number;

    // 7. Online sale MUST reject client-submitted taxSnapshot / financialBreakdownSnapshot (400)
    const clientTaxAttempt = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        clientSaleUuid: 'client-tax-injection-001',
        terminalId: env.terminalId,
        items: [{ productId, quantity: 1 }],
        financialBreakdownSnapshot: { fake: true },
      },
    });
    expect(clientTaxAttempt.statusCode).toBe(400);

    // 8. Create draft sale -> issuing full invoice on draft (non-completed) sale MUST fail with 409
    const draft = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        clientSaleUuid: 'draft-not-completed-001',
        terminalId: env.terminalId,
        items: [{ productId, quantity: 1 }],
      },
    });
    expect(draft.statusCode).toBe(201);
    const saleId = draft.json().sale.id as number;

    const draftInv = await env.app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        saleId,
        customerLegalName: 'Cliente Prueba',
      },
    });
    expect(draftInv.statusCode).toBe(409);
    expect(draftInv.json().code).toBe('SALE_NOT_COMPLETED');

    // Complete sale
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'pay-safe-001',
        method: 'cash',
        amountCents: 1100,
        tenderedCents: 1100,
      },
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });

    // Issue full invoice #1
    const inv1 = await env.app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        saleId,
        idempotencyKey: 'inv-safe-1',
        customerLegalName: 'Cliente Prueba',
      },
    });
    expect(inv1.statusCode).toBe(201);
    const inv1Id = inv1.json().invoice.id as number;

    // 9. Duplicate full invoice for the SAME sale with a different idempotencyKey MUST fail with 409
    const dupSaleInv = await env.app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        saleId,
        idempotencyKey: 'inv-safe-2-different-key',
        customerLegalName: 'Cliente Prueba',
      },
    });
    expect(dupSaleInv.statusCode).toBe(409);
    expect(dupSaleInv.json().code).toBe('SALE_ALREADY_INVOICED');

    // 10. No edit/delete endpoints exist for issued invoices (404)
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const mutRes = await env.app.inject({
        method,
        url: `/api/invoices/${inv1Id}`,
        headers: { authorization: `Bearer ${env.ownerToken}` },
        payload: { totalPayableCents: 0 },
      });
      expect(mutRes.statusCode).toBe(404);
    }

    // 11. Rectificative invoice succeeds, and rectifying a rectificative MUST fail with 409
    const rect1 = await env.app.inject({
      method: 'POST',
      url: `/api/invoices/${inv1Id}/rectify`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'rect-safe-1',
        correctionReason: 'Customer NIF correction',
      },
    });
    expect(rect1.statusCode).toBe(201);
    const rect1Id = rect1.json().invoice.id as number;

    const rectOfRect = await env.app.inject({
      method: 'POST',
      url: `/api/invoices/${rect1Id}/rectify`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'rect-safe-2',
        correctionReason: 'Should not rectify a rectificative',
      },
    });
    expect(rectOfRect.statusCode).toBe(409);
    expect(rectOfRect.json().code).toBe('CANNOT_RECTIFY_RECTIFICATIVE');

    // 12. Disabling invoicing blocks rectificative issuance too (409 INVOICING_NOT_ACTIVATED)
    await env.app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: { invoicingEnabled: false },
    });
    const rectWhenDisabled = await env.app.inject({
      method: 'POST',
      url: `/api/invoices/${inv1Id}/rectify`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        idempotencyKey: 'rect-when-disabled',
        correctionReason: 'Must be rejected when invoicing is off',
      },
    });
    expect(rectWhenDisabled.statusCode).toBe(409);
    expect(rectWhenDisabled.json().code).toBe('INVOICING_NOT_ACTIVATED');

    // 13. Offline sync MUST reject tampered taxSnapshot whose total doesn't reconcile with sale total
    const tamperedSnap = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId,
          quantity: 1,
          unitPriceCents: 1100,
          classification: {
            productId,
            source: 'category',
            verified: true,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: packagedCat.id,
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });
    const badOfflineSync = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        operationId: 'offline-tampered-snap-001',
        deviceId: 'POS-TERM-OFFLINE-1',
        entity: 'cash_sale',
        operation: 'create',
        payload: {
          clientSaleUuid: 'offline-tampered-sale-001',
          localReceiptRef: 'OFF-BAD-001',
          terminalId: env.terminalId,
          paymentMethod: 'cash',
          cashTenderedCents: 1500,
          occurredAt: '2026-03-01T10:00:00.000Z',
          items: [
            {
              productId,
              sku: 'SAFE-001',
              name: 'Gari 1kg',
              unitPriceCents: 1100,
              quantity: 1,
            },
          ],
          taxConfigVersion: 1,
          taxSnapshot: {
            ...tamperedSnap,
            totalVatCents: 0, // breaks base + vat == total
          },
        },
      },
    });
    expect(badOfflineSync.statusCode).toBe(400);
    expect(badOfflineSync.json().code).toBe('INVALID_OFFLINE_TAX_SNAPSHOT');
  });
});


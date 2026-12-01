import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import type { ReceiptDocument } from '../src/shared/hardware/types.ts';

async function bootstrapAuditEnv(options?: {
  verifyFirebaseToken?: (token: string) => Promise<DecodedIdToken>;
}) {
  const { repos, logs } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({
    repos,
    paymentAdapters,
    verifyFirebaseToken: options?.verifyFirebaseToken,
  });

  // 1. Setup Owner
  const ownerRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Elena Ruiz',
      email: 'elena@retailflow.es',
      password: 'OwnerPassword123',
      shopName: 'RetailFlow Madrid',
      preferredLocale: 'es',
    },
  });
  expect(ownerRes.statusCode).toBe(201);
  const ownerToken = ownerRes.json().token as string;

  // 2. Create Manager and rotate temporary password
  const managerCreate = await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Marta Gomez',
      email: 'marta@retailflow.es',
      role: 'manager',
      preferredLocale: 'es',
      temporaryPassword: 'ManagerTempPass123',
    },
  });
  expect(managerCreate.statusCode).toBe(201);

  const managerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'marta@retailflow.es',
      password: 'ManagerTempPass123',
      terminalCode: 'TERM-01',
    },
  });
  expect(managerLogin.statusCode).toBe(200);
  const managerToken = managerLogin.json().token as string;
  const managerRotate = await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${managerToken}` },
    payload: {
      currentPassword: 'ManagerTempPass123',
      newPassword: 'ManagerPassword123',
    },
  });
  expect(managerRotate.statusCode).toBe(200);

  // 3. Create Cashier and rotate temporary password
  const cashierCreate = await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Carlos Mendez',
      email: 'carlos@retailflow.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'CashierTempPass123',
    },
  });
  expect(cashierCreate.statusCode).toBe(201);

  const cashierLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'carlos@retailflow.es',
      password: 'CashierTempPass123',
      terminalCode: 'TERM-01',
    },
  });
  expect(cashierLogin.statusCode).toBe(200);
  const cashierToken = cashierLogin.json().token as string;
  const cashierRotate = await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashierToken}` },
    payload: {
      currentPassword: 'CashierTempPass123',
      newPassword: 'CashierPassword123',
    },
  });
  expect(cashierRotate.statusCode).toBe(200);

  // 4. Create product with ample stock for checkout & refund tests
  const productRes = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'AUD-001',
      barcode: '8412345678901',
      name: 'Café Molido 250g',
      category: 'Alimentación',
      purchasePriceCents: 300,
      unitPriceCents: 650,
      stockQuantity: 200,
      lowStockThreshold: 10,
      isActive: true,
    },
  });
  expect(productRes.statusCode).toBe(201);
  const product = productRes.json();

  return { app, repos, logs, ownerToken, managerToken, cashierToken, product };
}

let saleCounter = 0;

async function createCompletedCashSale(
  app: FastifyInstance,
  token: string,
  productId: number,
  quantity: number,
  unitPriceCents: number
) {
  saleCounter += 1;
  const clientSaleUuid = `audit-sale-${Date.now()}-${saleCounter}`;
  const draftRes = await app.inject({
    method: 'POST',
    url: '/api/sales',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      clientSaleUuid,
      items: [{ productId, quantity }],
    },
  });
  expect(draftRes.statusCode).toBe(201);
  const sale = draftRes.json().sale;

  const amountCents = quantity * unitPriceCents;
  const payRes = await app.inject({
    method: 'POST',
    url: `/api/sales/${sale.id}/payments`,
    headers: { authorization: `Bearer ${token}` },
    payload: {
      method: 'cash',
      amountCents,
      tenderedCents: amountCents,
      idempotencyKey: `cash-${clientSaleUuid}`,
    },
  });
  expect(payRes.statusCode).toBe(201);

  const confirmRes = await app.inject({
    method: 'POST',
    url: `/api/sales/${sale.id}/confirm`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(confirmRes.statusCode).toBe(200);
  return confirmRes.json().sale;
}

describe('Security, Financial Integrity & Compliance Audit Regressions', () => {
  const appsToClose: FastifyInstance[] = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      if (app) await app.close();
    }
  });

  it('prevents concurrent double-refund race conditions and restocks strictly once', async () => {
    const { app, ownerToken, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const completedSale = await createCompletedCashSale(app, cashierToken, product.id, 3, 650);
    const saleItemId = completedSale.items[0].id as number;

    // Fire 2 simultaneous full refund requests without an idempotencyKey
    const [resA, resB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/sales/${completedSale.id}/refunds`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          items: [{ saleItemId, quantity: 3 }],
          refundMethod: 'cash',
          reason: 'Concurrent refund test A',
          restockItems: true,
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/sales/${completedSale.id}/refunds`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          items: [{ saleItemId, quantity: 3 }],
          refundMethod: 'cash',
          reason: 'Concurrent refund test B',
          restockItems: true,
        },
      }),
    ]);

    const statuses = [resA.statusCode, resB.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const conflictBody = resA.statusCode === 409 ? resA.json() : resB.json();
    expect(conflictBody.code).toBe('SALE_ALREADY_FULLY_REFUNDED');

    // Verify stock was restored strictly once (200 -> 197 -> 200)
    const prodAfter = await app.inject({
      method: 'GET',
      url: '/api/products?search=AUD-001',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(prodAfter.statusCode).toBe(200);
    const prodBody = prodAfter.json();
    const prodList = Array.isArray(prodBody) ? prodBody : prodBody.items;
    const updatedProduct = prodList.find((p: { id: number }) => p.id === product.id);
    expect(updatedProduct.stockQuantity).toBe(200);
  });

  it('replays idempotent partial refunds without duplicate restock and returns fresh refundedCents', async () => {
    const { app, ownerToken, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const completedSale = await createCompletedCashSale(app, cashierToken, product.id, 4, 650);
    const saleItemId = completedSale.items[0].id as number;
    const idempotencyKey = 'refund-idemp-partial-001';

    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${completedSale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Customer returned 1 unit',
        restockItems: true,
        idempotencyKey,
      },
    });
    expect(firstRes.statusCode).toBe(201);
    const firstBody = firstRes.json();
    expect(firstBody.idempotentReplay).toBe(false);
    expect(firstBody.sale.refundedCents).toBe(650);
    expect(firstBody.sale.refundStatus).toBe('partially_refunded');

    const replayRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${completedSale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Customer returned 1 unit',
        restockItems: true,
        idempotencyKey,
      },
    });
    expect(replayRes.statusCode).toBe(200);
    const replayBody = replayRes.json();
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.refund.id).toBe(firstBody.refund.id);
    expect(replayBody.sale.refundedCents).toBe(650);

    // Stock should be 200 - 4 + 1 = 197 (NOT 198)
    const prodAfter = await app.inject({
      method: 'GET',
      url: '/api/products?search=AUD-001',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(prodAfter.statusCode).toBe(200);
    const prodBody = prodAfter.json();
    const prodList = Array.isArray(prodBody) ? prodBody : prodBody.items;
    const updatedProduct = prodList.find((p: { id: number }) => p.id === product.id);
    expect(updatedProduct.stockQuantity).toBe(197);
  });

  it('blocks cash drawer RBAC bypass via printer/test and printer/print endpoints', async () => {
    const { app, managerToken, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const trustedHeaders = (token: string) => ({
      authorization: `Bearer ${token}`,
      'x-retailflow-client': 'retailflow-web',
    });

    // 1. Cashier cannot kick drawer via test print
    const testKickCashier = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/test',
      headers: trustedHeaders(cashierToken),
      payload: {
        openCashDrawer: true,
      },
    });
    expect(testKickCashier.statusCode).toBe(403);
    expect(testKickCashier.json().code).toBe('CASH_DRAWER_PERMISSION_DENIED');

    // 2. Cashier cannot kick drawer via printer/print with forged/non-existent saleNumber
    const fakeReceipt: ReceiptDocument = {
      shopName: 'RetailFlow Madrid',
      saleNumber: 'FORGED-99999',
      occurredAt: new Date().toISOString(),
      cashierName: 'Carlos Mendez',
      terminalCode: 'TERM-01',
      locale: 'es',
      subtotalCents: 650,
      totalCents: 650,
      paidCents: 650,
      changeDueCents: 0,
      items: [{ name: 'Café', sku: 'AUD-001', quantity: 1, unitPriceCents: 650, lineTotalCents: 650 }],
      payments: [
        {
          method: 'cash',
          status: 'approved',
          amountCents: 650,
          tenderedCents: 650,
          changeDueCents: 0,
          providerReference: '',
          isSimulated: false,
        },
      ],
      openCashDrawer: true,
    };

    const printForgedKick = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/print',
      headers: trustedHeaders(cashierToken),
      payload: { receipt: fakeReceipt },
    });
    expect(printForgedKick.statusCode).toBe(403);
    expect(printForgedKick.json().code).toBe('CASH_DRAWER_PERMISSION_DENIED');

    // 3. Cashier CAN kick drawer via printer/print for a genuinely completed cash sale
    const completedSale = await createCompletedCashSale(app, cashierToken, product.id, 1, 650);
    const printValidKick = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/print',
      headers: trustedHeaders(cashierToken),
      payload: {
        receipt: {
          ...fakeReceipt,
          saleNumber: completedSale.saleNumber,
        },
      },
    });
    expect(printValidKick.statusCode).toBe(200);

    // 4. Manager with cash:manage CAN trigger test print with drawer kick
    const testKickManager = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/test',
      headers: trustedHeaders(managerToken),
      payload: {
        openCashDrawer: true,
      },
    });
    expect(testKickManager.statusCode).toBe(200);
  });

  it('rate-limits brute-force manager/owner credential override attempts on refunds', async () => {
    const { app, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const completedSale = await createCompletedCashSale(app, cashierToken, product.id, 1, 650);
    const saleItemId = completedSale.items[0].id as number;

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/sales/${completedSale.id}/refunds`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          items: [{ saleItemId, quantity: 1 }],
          refundMethod: 'cash',
          reason: 'Brute force attempt',
          authorizerEmail: 'marta@retailflow.es',
          authorizerPassword: `WrongPassword${attempt}`,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('REFUND_AUTHORIZATION_INVALID');
    }

    const blockedRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${completedSale.id}/refunds`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Brute force attempt 6',
        authorizerEmail: 'marta@retailflow.es',
        authorizerPassword: 'ManagerPassword123',
      },
    });
    expect(blockedRes.statusCode).toBe(429);
    expect(blockedRes.json().code).toBe('REFUND_OVERRIDE_RATE_LIMITED');
    expect(blockedRes.headers['retry-after']).toBeDefined();
  });

  it('blocks uninvited Firebase Google Sign-In users instead of auto-provisioning staff accounts', async () => {
    const { app } = await bootstrapAuditEnv({
      verifyFirebaseToken: async (token: string) => {
        if (token === 'firebase-intruder-token') {
          return {
            uid: 'firebase-uid-intruder-999',
            email: 'intruder@external-gmail.com',
            name: 'Uninvited User',
          } as unknown as DecodedIdToken;
        }
        throw new Error('Invalid token');
      },
    });
    appsToClose.push(app);

    const res = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: 'Bearer firebase-intruder-token' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('STAFF_NOT_PROVISIONED');
  });

  it('revokes other active sessions when a staff member changes their password', async () => {
    const { app } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const loginA = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'marta@retailflow.es',
        password: 'ManagerPassword123',
      },
    });
    const loginB = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'marta@retailflow.es',
        password: 'ManagerPassword123',
      },
    });
    const tokenA = loginA.json().token as string;
    const tokenB = loginB.json().token as string;

    const changeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {
        currentPassword: 'ManagerPassword123',
        newPassword: 'NewStrongPassword456',
      },
    });
    expect(changeRes.statusCode).toBe(200);

    // Current session (tokenA) remains active
    const meA = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(meA.statusCode).toBe(200);

    // Other session (tokenB) is immediately revoked
    const meB = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(meB.statusCode).toBe(401);
  });

  it('prevents concurrent opening of two cash shifts on the same terminal', async () => {
    const { app, managerToken } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const [openA, openB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/cash-shifts/open',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { openingBalanceCents: 10000, openingNotes: 'Shift A' },
      }),
      app.inject({
        method: 'POST',
        url: '/api/cash-shifts/open',
        headers: { authorization: `Bearer ${managerToken}` },
        payload: { openingBalanceCents: 10000, openingNotes: 'Shift B' },
      }),
    ]);

    const statuses = [openA.statusCode, openB.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const conflictBody = openA.statusCode === 409 ? openA.json() : openB.json();
    expect(conflictBody.code).toBe('SHIFT_ALREADY_OPEN');
  });

  it('aggregates more than 100 sales accurately in reports without silent pagination truncation', async () => {
    const { app, ownerToken, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const totalSalesToCreate = 105;
    for (let i = 0; i < totalSalesToCreate; i += 1) {
      await createCompletedCashSale(app, cashierToken, product.id, 1, 650);
    }

    const reportRes = await app.inject({
      method: 'GET',
      url: '/api/reports/overview?granularity=daily',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const overview = reportRes.json();
    expect(overview.kpis.salesCount).toBe(totalSalesToCreate);
    expect(overview.kpis.grossSalesCents).toBe(totalSalesToCreate * 650);
    expect(overview.kpis.netSalesCents).toBe(totalSalesToCreate * 650);
  });

  it('sets HTTP security headers and sanitizes unhandled 500 server errors', async () => {
    const { app, repos, ownerToken } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const okRes = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['x-content-type-options']).toBe('nosniff');
    expect(okRes.headers['referrer-policy']).toBe('no-referrer');
    expect(okRes.headers['cache-control']).toBe('no-store');

    // Simulate an unhandled SQL failure inside a repository method
    repos.getDashboardSummary = async () => {
      throw new Error('SELECT * FROM internal_secret_table failed: password auth error');
    };

    const errRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(errRes.statusCode).toBe(500);
    expect(errRes.json().error).toBe('An internal server error occurred.');
    expect(JSON.stringify(errRes.json())).not.toContain('internal_secret_table');
  });

  it('confirms strict tax exclusion across sales, refunds, reports, and CSV exports', async () => {
    const { app, ownerToken, cashierToken, product } = await bootstrapAuditEnv();
    appsToClose.push(app);

    const sale = await createCompletedCashSale(app, cashierToken, product.id, 2, 650);
    expect(sale.totalCents).toBe(1300);
    expect(sale).not.toHaveProperty('vatCents');
    expect(sale).not.toHaveProperty('taxCents');
    expect(sale).not.toHaveProperty('taxRate');

    const reportRes = await app.inject({
      method: 'GET',
      url: '/api/reports/overview?granularity=daily',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const reportJson = JSON.stringify(reportRes.json()).toLowerCase();
    expect(reportJson).not.toContain('"vat');
    expect(reportJson).not.toContain('"taxrate');
    expect(reportJson).not.toContain('"igic');
    expect(reportJson).not.toContain('verifactu');

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/reports/export?dataset=sales_series&granularity=daily',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(csvRes.statusCode).toBe(200);
    const headerLine = csvRes.body.split('\n')[0].toLowerCase();
    expect(headerLine).not.toContain('vat');
    expect(headerLine).not.toContain('iva');
    expect(headerLine).not.toContain('tax');
  });
});

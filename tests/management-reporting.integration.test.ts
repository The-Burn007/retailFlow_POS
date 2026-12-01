import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';

async function bootstrapManagementEnv() {
  const { repos, logs } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });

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
  const ownerId = ownerRes.json().staff.id as number;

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
  const managerId = managerCreate.json().id as number;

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

  // 3. Create Cashier 1 & Cashier 2 and rotate temporary passwords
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
  const cashierId = cashierCreate.json().id as number;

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

  const cashier2Create = await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Lucia Vega',
      email: 'lucia@retailflow.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'Cashier2TempPass123',
    },
  });
  expect(cashier2Create.statusCode).toBe(201);

  const cashier2Login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'lucia@retailflow.es',
      password: 'Cashier2TempPass123',
      terminalCode: 'TERM-01',
    },
  });
  expect(cashier2Login.statusCode).toBe(200);
  const cashier2Token = cashier2Login.json().token as string;
  const cashier2Rotate = await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashier2Token}` },
    payload: {
      currentPassword: 'Cashier2TempPass123',
      newPassword: 'Cashier2Password123',
    },
  });
  expect(cashier2Rotate.statusCode).toBe(200);

  // 4. Register second terminal for multi-shift tests
  const term2Res = await app.inject({
    method: 'POST',
    url: '/api/terminals',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      code: 'TERM-02',
      name: 'Checkout 02',
      barcodeInputMode: 'keyboard_wedge',
      receiptPrinterProfile: 'browser_print_preview',
    },
  });
  expect(term2Res.statusCode).toBe(201);
  const term2 = term2Res.json();

  // 5. Seed products (including one low-stock item)
  const prod1Res = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'TEE-BLK-M',
      barcode: '8410000200011',
      name: 'Organic Cotton T-Shirt',
      category: 'Apparel',
      purchasePriceCents: 900,
      unitPriceCents: 1995,
      stockQuantity: 10,
      lowStockThreshold: 2,
      isActive: true,
    },
  });
  expect(prod1Res.statusCode).toBe(201);
  const prod1 = prod1Res.json();

  const prod2Res = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'MUG-CER-01',
      barcode: '8410000200028',
      name: 'Stoneware Coffee Mug',
      category: 'Home',
      purchasePriceCents: 400,
      unitPriceCents: 1250,
      stockQuantity: 3,
      lowStockThreshold: 5,
      isActive: true,
    },
  });
  expect(prod2Res.statusCode).toBe(201);
  const prod2 = prod2Res.json();

  return {
    app,
    repos,
    logs,
    ownerToken,
    ownerId,
    managerToken,
    managerId,
    cashierToken,
    cashierId,
    cashier2Token,
    term2,
    prod1,
    prod2,
  };
}

async function completeCashSale(
  app: FastifyInstance,
  token: string,
  clientSaleUuid: string,
  items: Array<{ productId: number; quantity: number }>,
  tenderedCents?: number
) {
  const draftRes = await app.inject({
    method: 'POST',
    url: '/api/sales',
    headers: { authorization: `Bearer ${token}` },
    payload: { clientSaleUuid, items },
  });
  expect(draftRes.statusCode).toBe(201);
  const sale = draftRes.json().sale;

  const payRes = await app.inject({
    method: 'POST',
    url: `/api/sales/${sale.id}/payments`,
    headers: { authorization: `Bearer ${token}` },
    payload: {
      idempotencyKey: `pay-${clientSaleUuid}-cash`,
      method: 'cash',
      amountCents: sale.totalCents,
      tenderedCents: tenderedCents ?? sale.totalCents,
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

describe('Management, Refunds, Cash Shifts & Reporting Integration Tests', () => {
  const openApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (openApps.length > 0) {
      const app = openApps.pop();
      if (app) await app.close();
    }
  });

  it('enforces refund RBAC, Manager/Owner override authorization, partial & full refunds, and inventory restocking', async () => {
    const env = await bootstrapManagementEnv();
    openApps.push(env.app);

    // Cashier completes a sale of 3 x 1995 = 5985 cents
    const sale = await completeCashSale(env.app, env.cashierToken, 'sale-refund-001', [
      { productId: env.prod1.id, quantity: 3 },
    ]);
    expect(sale.totalCents).toBe(5985);
    const saleItemId = sale.items[0].id as number;

    // Stock after sale should be 10 - 3 = 7
    const afterSaleProd = await env.app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(
      afterSaleProd.json().find((p: { id: number }) => p.id === env.prod1.id).stockQuantity
    ).toBe(7);

    // 1. Cashier without override -> 403 REFUND_AUTHORIZATION_REQUIRED
    const noOverride = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Customer changed size',
        restockItems: true,
      },
    });
    expect(noOverride.statusCode).toBe(403);
    expect(noOverride.json().code).toBe('REFUND_AUTHORIZATION_REQUIRED');

    // 2. Cashier supplying another Cashier's credentials -> 403 REFUND_AUTHORIZATION_INVALID
    const badRoleOverride = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Customer changed size',
        restockItems: true,
        authorizerEmail: 'lucia@retailflow.es',
        authorizerPassword: 'Cashier2Password123',
      },
    });
    expect(badRoleOverride.statusCode).toBe(403);
    expect(badRoleOverride.json().code).toBe('REFUND_AUTHORIZATION_INVALID');

    // 3. Cashier supplying wrong password for Manager -> 403 REFUND_AUTHORIZATION_INVALID
    const badPwdOverride = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Customer changed size',
        restockItems: true,
        authorizerEmail: 'marta@retailflow.es',
        authorizerPassword: 'WrongPassword999',
      },
    });
    expect(badPwdOverride.statusCode).toBe(403);
    expect(badPwdOverride.json().code).toBe('REFUND_AUTHORIZATION_INVALID');

    // 4. Cashier with valid Manager override -> 201 partial refund of 1 unit (1995 cents)
    const partialRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Size exchange return',
        restockItems: true,
        authorizerEmail: 'marta@retailflow.es',
        authorizerPassword: 'ManagerPassword123',
      },
    });
    expect(partialRes.statusCode).toBe(201);
    const partialBody = partialRes.json();
    expect(partialBody.refund.refundType).toBe('partial');
    expect(partialBody.refund.amountCents).toBe(1995);
    expect(partialBody.refund.processedByStaffId).toBe(env.cashierId);
    expect(partialBody.refund.authorizedByStaffId).toBe(env.managerId);
    expect(partialBody.refund.authorizedByRole).toBe('manager');
    expect(partialBody.refund.fiscalMetadata).toBeNull();
    expect(partialBody.sale.totalCents).toBe(5985);
    expect(partialBody.sale.refundedCents).toBe(1995);
    expect(partialBody.sale.netTotalCents).toBe(3990);
    expect(partialBody.sale.refundStatus).toBe('partially_refunded');

    // Stock should now be 7 + 1 = 8
    const afterPartialProd = await env.app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(
      afterPartialProd.json().find((p: { id: number }) => p.id === env.prod1.id).stockQuantity
    ).toBe(8);

    // 5. Attempting to refund 3 more units (only 2 remain) -> 409 REFUND_QUANTITY_EXCEEDED
    const exceedRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        items: [{ saleItemId, quantity: 3 }],
        refundMethod: 'cash',
        reason: 'Excess refund attempt',
        restockItems: true,
      },
    });
    expect(exceedRes.statusCode).toBe(409);
    expect(exceedRes.json().code).toBe('REFUND_QUANTITY_EXCEEDED');

    // 6. Manager directly refunds remaining 2 units -> full refund completed
    const finishRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        items: [{ saleItemId, quantity: 2 }],
        refundMethod: 'card_external',
        providerReference: 'BANK-REF-771',
        reason: 'Remaining items returned',
        restockItems: false,
      },
    });
    expect(finishRes.statusCode).toBe(201);
    expect(finishRes.json().refund.refundType).toBe('full');
    expect(finishRes.json().refund.amountCents).toBe(3990);
    expect(finishRes.json().sale.refundedCents).toBe(5985);
    expect(finishRes.json().sale.netTotalCents).toBe(0);
    expect(finishRes.json().sale.refundStatus).toBe('refunded');

    // 7. Subsequent refund on fully refunded sale -> 409 SALE_ALREADY_FULLY_REFUNDED
    const overRefundRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Duplicate refund attempt',
      },
    });
    expect(overRefundRes.statusCode).toBe(409);
    expect(overRefundRes.json().code).toBe('SALE_ALREADY_FULLY_REFUNDED');

    // Verify denied and approved refund audit logs exist
    expect(env.logs.some((l) => l.action === 'sale.refund_authorization_denied')).toBe(true);
    expect(env.logs.some((l) => l.action === 'sale.refunded')).toBe(true);
  });

  it('reconciles cash shifts accurately across opening balance, cash & split sales, deposits, withdrawals, cash refunds, and closing variance', async () => {
    const env = await bootstrapManagementEnv();
    openApps.push(env.app);

    // 1. Cashier opens shift with €150.00 (15000 cents)
    const openRes = await env.app.inject({
      method: 'POST',
      url: '/api/cash-shifts/open',
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        openingBalanceCents: 15000,
        openingNotes: 'Morning float',
      },
    });
    expect(openRes.statusCode).toBe(201);
    const shift = openRes.json();
    expect(shift.status).toBe('open');
    expect(shift.expectedClosingCents).toBe(15000);

    // 2. Duplicate open shift on same terminal -> 409 SHIFT_ALREADY_OPEN
    const dupOpenRes = await env.app.inject({
      method: 'POST',
      url: '/api/cash-shifts/open',
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        terminalId: shift.terminalId,
        openingBalanceCents: 10000,
      },
    });
    expect(dupOpenRes.statusCode).toBe(409);
    expect(dupOpenRes.json().code).toBe('SHIFT_ALREADY_OPEN');

    // 3. Complete cash sale of 2 x 1995 = 3990 cents (tendered 5000, change 1010 -> net cash 3990)
    const cashSale = await completeCashSale(
      env.app,
      env.cashierToken,
      'sale-shift-cash-001',
      [{ productId: env.prod1.id, quantity: 2 }],
      5000
    );

    // 4. Complete split sale of 2 x 1250 = 2500 cents (1000 cash + 1500 card)
    const splitDraft = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        clientSaleUuid: 'sale-shift-split-001',
        items: [{ productId: env.prod2.id, quantity: 2 }],
      },
    });
    const splitSaleId = splitDraft.json().sale.id as number;
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${splitSaleId}/payments`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        idempotencyKey: 'split-cash-leg',
        method: 'cash',
        amountCents: 1000,
        tenderedCents: 1000,
      },
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${splitSaleId}/payments`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        idempotencyKey: 'split-card-leg',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: 1500,
        simulatedOutcome: 'approved',
      },
    });
    const splitConfirm = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${splitSaleId}/confirm`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
    });
    expect(splitConfirm.statusCode).toBe(200);

    // 5. Cash deposit +5000 cents and withdrawal -2000 cents
    const depositRes = await env.app.inject({
      method: 'POST',
      url: `/api/cash-shifts/${shift.id}/movements`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        movementType: 'deposit',
        amountCents: 5000,
        reason: 'Small change top-up',
      },
    });
    expect(depositRes.statusCode).toBe(201);

    const withdrawalRes = await env.app.inject({
      method: 'POST',
      url: `/api/cash-shifts/${shift.id}/movements`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        movementType: 'withdrawal',
        amountCents: 2000,
        reason: 'Courier COD payment',
      },
    });
    expect(withdrawalRes.statusCode).toBe(201);

    // 6. Cash refund of 1 unit (1995 cents) -> auto-links to active open shift
    const cashRefundRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${cashSale.id}/refunds`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        items: [{ saleItemId: cashSale.items[0].id, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Cash return from drawer',
        restockItems: true,
      },
    });
    expect(cashRefundRes.statusCode).toBe(201);
    expect(cashRefundRes.json().refund.cashShiftId).toBe(shift.id);

    // 7. RBAC: Cashier 2 cannot access Cashier 1's shift or post movements to it
    const otherCashierList = await env.app.inject({
      method: 'GET',
      url: '/api/cash-shifts',
      headers: { authorization: `Bearer ${env.cashier2Token}` },
    });
    expect(otherCashierList.statusCode).toBe(200);
    expect(otherCashierList.json().scope).toBe('own');
    expect(otherCashierList.json().items).toHaveLength(0);

    const forbiddenMov = await env.app.inject({
      method: 'POST',
      url: `/api/cash-shifts/${shift.id}/movements`,
      headers: { authorization: `Bearer ${env.cashier2Token}` },
      payload: {
        movementType: 'withdrawal',
        amountCents: 500,
        reason: 'Unauthorized withdrawal',
      },
    });
    expect(forbiddenMov.statusCode).toBe(403);

    // 8. Verify live reconciliation totals before closing:
    // Opening (15000) + Cash Sales (3990 + 1000 = 4990) + Deposits (5000) - Withdrawals (2000) - Cash Refunds (1995) = 20995
    const listRes = await env.app.inject({
      method: 'GET',
      url: '/api/cash-shifts',
      headers: { authorization: `Bearer ${env.managerToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().scope).toBe('all');
    const liveShift = listRes.json().items.find((s: { id: number }) => s.id === shift.id);
    expect(liveShift.cashSalesCents).toBe(4990);
    expect(liveShift.cashDepositsCents).toBe(5000);
    expect(liveShift.cashWithdrawalsCents).toBe(2000);
    expect(liveShift.cashRefundsCents).toBe(1995);
    expect(liveShift.expectedClosingCents).toBe(20995);

    // 9. Close shift with actual counted cash 20900 -> variance -95 cents
    const closeRes = await env.app.inject({
      method: 'POST',
      url: `/api/cash-shifts/${shift.id}/close`,
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        actualCashCountCents: 20900,
        closingNotes: 'Short 0.95 EUR in coins',
      },
    });
    expect(closeRes.statusCode).toBe(200);
    const closed = closeRes.json();
    expect(closed.status).toBe('closed');
    expect(closed.expectedClosingCents).toBe(20995);
    expect(closed.actualCashCountCents).toBe(20900);
    expect(closed.varianceCents).toBe(-95);

    // 10. Posting movement on closed shift -> 409 SHIFT_CLOSED
    const closedMovRes = await env.app.inject({
      method: 'POST',
      url: `/api/cash-shifts/${shift.id}/movements`,
      headers: { authorization: `Bearer ${env.ownerToken}` },
      payload: {
        movementType: 'deposit',
        amountCents: 100,
        reason: 'Late deposit',
      },
    });
    expect(closedMovRes.statusCode).toBe(409);
    expect(closedMovRes.json().code).toBe('SHIFT_CLOSED');
  });

  it('computes accurate operational reports, filters, dashboard metrics, and formula-safe zero-VAT CSV exports', async () => {
    const env = await bootstrapManagementEnv();
    openApps.push(env.app);

    // Sale 1 by Cashier 1: Cash 2 x 1995 = 3990
    const sale1 = await completeCashSale(env.app, env.cashierToken, 'rep-sale-1', [
      { productId: env.prod1.id, quantity: 2 },
    ]);

    // Sale 2 by Manager: Split 2 x 1250 = 2500 (1000 cash + 1500 card)
    const draft2 = await env.app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        clientSaleUuid: 'rep-sale-2',
        items: [{ productId: env.prod2.id, quantity: 2 }],
      },
    });
    const sale2Id = draft2.json().sale.id as number;
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale2Id}/payments`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        idempotencyKey: 'rep-s2-cash',
        method: 'cash',
        amountCents: 1000,
        tenderedCents: 1000,
      },
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale2Id}/payments`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        idempotencyKey: 'rep-s2-card',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: 1500,
        simulatedOutcome: 'approved',
      },
    });
    await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale2Id}/confirm`,
      headers: { authorization: `Bearer ${env.managerToken}` },
    });

    // Refund 1 unit from Sale 1 with formula-injection attempt in reason to test CSV sanitization
    const refundRes = await env.app.inject({
      method: 'POST',
      url: `/api/sales/${sale1.id}/refunds`,
      headers: { authorization: `Bearer ${env.managerToken}` },
      payload: {
        items: [{ saleItemId: sale1.items[0].id, quantity: 1 }],
        refundMethod: 'cash',
        reason: '=cmd|"/C calc"!A0 returned item',
        restockItems: true,
      },
    });
    expect(refundRes.statusCode).toBe(201);

    // RBAC: Cashier cannot view reports or export CSV
    const cashierReport = await env.app.inject({
      method: 'GET',
      url: '/api/reports/overview',
      headers: { authorization: `Bearer ${env.cashierToken}` },
    });
    expect(cashierReport.statusCode).toBe(403);

    const cashierExport = await env.app.inject({
      method: 'GET',
      url: '/api/reports/export?dataset=sales_series',
      headers: { authorization: `Bearer ${env.cashierToken}` },
    });
    expect(cashierExport.statusCode).toBe(403);

    // Manager fetches full daily overview
    const dailyRes = await env.app.inject({
      method: 'GET',
      url: '/api/reports/overview?granularity=daily',
      headers: { authorization: `Bearer ${env.managerToken}` },
    });
    expect(dailyRes.statusCode).toBe(200);
    const overview = dailyRes.json();

    // Gross = 3990 + 2500 = 6490; Refunds = 1995; Net = 4495; Avg ticket = round(6490/2) = 3245
    expect(overview.kpis.grossSalesCents).toBe(6490);
    expect(overview.kpis.totalRefundsCents).toBe(1995);
    expect(overview.kpis.netSalesCents).toBe(4495);
    expect(overview.kpis.salesCount).toBe(2);
    expect(overview.kpis.refundsCount).toBe(1);
    expect(overview.kpis.averageTransactionValueCents).toBe(3245);

    // Exact Cash vs Card across split ticket: Cash = 3990 + 1000 = 4990, Card = 1500
    expect(overview.paymentBreakdown.cashCents).toBe(4990);
    expect(overview.paymentBreakdown.cardCents).toBe(1500);
    expect(overview.paymentBreakdown.splitSalesCount).toBe(1);

    // Product performance: prod1 sold 2, refunded 1 -> net 1995; prod2 sold 2 -> net 2500
    expect(overview.productPerformance).toHaveLength(2);
    const p1Perf = overview.productPerformance.find(
      (p: { productId: number }) => p.productId === env.prod1.id
    );
    expect(p1Perf.unitsSold).toBe(2);
    expect(p1Perf.unitsRefunded).toBe(1);
    expect(p1Perf.netRevenueCents).toBe(1995);

    // Inventory & low stock: prod1 stock = 9 (10 - 2 + 1), prod2 stock = 1 (3 - 2, threshold 5 -> low stock!)
    // Cost value = 9*900 + 1*400 = 8500; Retail value = 9*1995 + 1*1250 = 19205
    expect(overview.kpis.inventoryCostValueCents).toBe(8500);
    expect(overview.kpis.inventoryRetailValueCents).toBe(19205);
    expect(overview.kpis.lowStockCount).toBe(1);
    expect(overview.lowStockProducts).toHaveLength(1);
    expect(overview.lowStockProducts[0].sku).toBe('MUG-CER-01');
    expect(overview.lowStockProducts[0].deficitUnits).toBe(4);

    // Filter by Cashier 1 -> strictly Sale 1 (gross 3990, refund 1995, net 1995)
    const cashierFiltered = await env.app.inject({
      method: 'GET',
      url: `/api/reports/overview?granularity=weekly&staffUserId=${env.cashierId}`,
      headers: { authorization: `Bearer ${env.managerToken}` },
    });
    expect(cashierFiltered.statusCode).toBe(200);
    expect(cashierFiltered.json().kpis.grossSalesCents).toBe(3990);
    expect(cashierFiltered.json().kpis.netSalesCents).toBe(1995);
    expect(cashierFiltered.json().periodSeries[0].periodKey).toMatch(/^\d{4}-W\d{2}$/);

    // Monthly granularity
    const monthlyRes = await env.app.inject({
      method: 'GET',
      url: '/api/reports/overview?granularity=monthly',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(monthlyRes.statusCode).toBe(200);
    expect(monthlyRes.json().periodSeries[0].periodKey).toMatch(/^\d{4}-\d{2}$/);

    // Enriched Dashboard Summary reflects live DB values
    const dashRes = await env.app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json();
    expect(dash.totalSalesCents).toBe(6490);
    expect(dash.totalRefundsCents).toBe(1995);
    expect(dash.netSalesCents).toBe(4495);
    expect(dash.cashSalesCents).toBe(4990);
    expect(dash.cardSalesCents).toBe(1500);
    expect(dash.inventoryRetailValueCents).toBe(19205);
    expect(dash.recentSales.length).toBeGreaterThanOrEqual(2);

    // CSV exports across all 7 datasets: sanitized + zero VAT/tax columns
    const datasets = [
      'sales_series',
      'product_performance',
      'category_performance',
      'cashier_performance',
      'refunds',
      'low_stock',
      'cash_shifts',
    ] as const;

    for (const dataset of datasets) {
      const csvRes = await env.app.inject({
        method: 'GET',
        url: `/api/reports/export?dataset=${dataset}`,
        headers: { authorization: `Bearer ${env.managerToken}` },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.headers['x-content-options'] ?? csvRes.headers['x-content-type-options']).toBe(
        'nosniff'
      );
      const body = csvRes.body;
      expect(body.toLowerCase()).not.toContain('vat');
      expect(body.toLowerCase()).not.toContain('iva');
      if (dataset === 'refunds') {
        // Formula injection payload neutralized with leading single quote
        expect(body).toContain("'=cmd|");
      }
    }
  });
});

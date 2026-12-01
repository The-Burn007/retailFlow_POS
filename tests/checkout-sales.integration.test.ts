import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';

async function bootstrapCheckoutEnv() {
  const { repos, logs } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });

  // Claim first owner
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

  // Create a cashier and complete mandatory first-login password rotation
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

  // Seed two products
  const prod1Res = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'TEE-BLK-M',
      barcode: '8410000100011',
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
      barcode: '8410000100028',
      name: 'Stoneware Coffee Mug',
      category: 'Home',
      purchasePriceCents: 350,
      unitPriceCents: 850,
      stockQuantity: 15,
      lowStockThreshold: 3,
      isActive: true,
    },
  });
  expect(prod2Res.statusCode).toBe(201);
  const prod2 = prod2Res.json();

  return { app, repos, logs, ownerToken, cashierToken, prod1, prod2 };
}

describe('POS Checkout & Sales Engine — Integration Tests', () => {
  let activeApp: FastifyInstance | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('completes a cash transaction with authoritative price snapshots, exact change, stock deduction, zero VAT fields, and preserves historical price after catalog edits', async () => {
    const { app, ownerToken, cashierToken, prod1, prod2 } = await bootstrapCheckoutEnv();
    activeApp = app;

    // 1. Create draft sale (2x 19.95 + 1x 8.50 = 48.40 EUR = 4840 cents)
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_cash_0001',
        items: [
          { productId: prod1.id, quantity: 2 },
          { productId: prod2.id, quantity: 1 },
        ],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const { sale: draft } = draftRes.json();
    expect(draft.saleNumber).toMatch(/^RF-\d{4}-\d{6}$/);
    expect(draft.subtotalCents).toBe(4840);
    expect(draft.totalCents).toBe(4840);
    expect(draft.cashierNameSnapshot).toBe('Carlos Mendez');
    expect(draft.terminalCodeSnapshot).toBe('TERM-01');
    expect(draft.financialBreakdownSnapshot).toBeNull();
    expect(draft.fiscalMetadata).toBeNull();
    expect(draft.items[0].taxAllocationSnapshot).toBeNull();

    // 2. Record cash payment (€50 tendered for €48.40 -> €1.60 change)
    const payRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${draft.id}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'pay_cash_0001',
        method: 'cash',
        amountCents: 4840,
        tenderedCents: 5000,
      },
    });
    expect(payRes.statusCode).toBe(201);
    expect(payRes.json().payment.status).toBe('approved');
    expect(payRes.json().payment.changeDueCents).toBe(160);
    expect(payRes.json().sale.remainingDueCents).toBe(0);

    // 3. Confirm sale atomically
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${draft.id}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmRes.statusCode).toBe(200);
    const completed = confirmRes.json().sale;
    expect(completed.status).toBe('completed');
    expect(completed.paymentMethod).toBe('cash');
    expect(completed.changeDueCents).toBe(160);
    expect(completed.completedAt).toBeTruthy();

    // 4. Verify stock deducted & audit movement logged
    const productsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const updatedProd1 = productsRes.json().find((p: { id: number }) => p.id === prod1.id);
    const updatedProd2 = productsRes.json().find((p: { id: number }) => p.id === prod2.id);
    expect(updatedProd1.stockQuantity).toBe(8); // 10 - 2
    expect(updatedProd2.stockQuantity).toBe(14); // 15 - 1

    const movementsRes = await app.inject({
      method: 'GET',
      url: '/api/inventory/movements?movementType=sale',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(movementsRes.statusCode).toBe(200);
    expect(movementsRes.json().items.length).toBe(2);
    expect(movementsRes.json().items[0].reference).toBe(completed.saleNumber);

    // 5. Mutate product selling price later -> historical sale snapshot MUST remain unchanged!
    await app.inject({
      method: 'PUT',
      url: `/api/products/${prod1.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: prod1.sku,
        barcode: prod1.barcode,
        name: 'Renamed Cotton T-Shirt',
        category: prod1.category,
        purchasePriceCents: 900,
        unitPriceCents: 2999,
        stockQuantity: 8,
        lowStockThreshold: 2,
        isActive: true,
      },
    });

    const historicalSaleRes = await app.inject({
      method: 'GET',
      url: `/api/sales/${draft.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const historicalItem = historicalSaleRes.json().items[0];
    expect(historicalItem.productNameSnapshot).toBe('Organic Cotton T-Shirt');
    expect(historicalItem.unitPriceCents).toBe(1995);
    expect(historicalItem.lineTotalCents).toBe(3990);
  });

  it('supports split payments (partial card + partial cash with change) and records payment references', async () => {
    const { app, cashierToken, prod1 } = await bootstrapCheckoutEnv();
    activeApp = app;

    // 2x €19.95 = €39.90 (3990 cents)
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_split_0001',
        items: [{ productId: prod1.id, quantity: 2 }],
      },
    });
    const saleId = draftRes.json().sale.id as number;

    // Leg 1: €20.00 via external bank terminal -> starts PENDING (never assumed approved!)
    const cardRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'split_card_leg_1',
        method: 'card',
        adapterId: 'external_bank_terminal',
        amountCents: 2000,
        providerReference: 'BNK-SLIP-7712',
      },
    });
    expect(cardRes.statusCode).toBe(201);
    expect(cardRes.json().payment.status).toBe('pending');
    expect(cardRes.json().sale.status).toBe('pending_payment');
    const cardPaymentId = cardRes.json().payment.id as number;

    // Cannot confirm while card leg is still pending
    const prematureConfirm = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(prematureConfirm.statusCode).toBe(409);
    expect(prematureConfirm.json().code).toBe('PAYMENT_PENDING');

    // Cashier verifies physical bank terminal slip -> confirms approved
    const reconcileRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments/${cardPaymentId}/reconcile`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        action: 'confirm_approved',
        providerReference: 'BNK-SLIP-7712',
      },
    });
    expect(reconcileRes.statusCode).toBe(200);
    expect(reconcileRes.json().sale.paidCents).toBe(2000);
    expect(reconcileRes.json().sale.remainingDueCents).toBe(1990);

    // Leg 2: €19.90 cash (€20.00 tendered -> €0.10 change)
    const cashRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'split_cash_leg_2',
        method: 'cash',
        amountCents: 1990,
        tenderedCents: 2000,
      },
    });
    expect(cashRes.statusCode).toBe(201);
    expect(cashRes.json().sale.remainingDueCents).toBe(0);

    // Confirm split sale
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmRes.statusCode).toBe(200);
    const sale = confirmRes.json().sale;
    expect(sale.status).toBe('completed');
    expect(sale.paymentMethod).toBe('split');
    expect(sale.externalCardReference).toBe('BNK-SLIP-7712');
    expect(sale.changeDueCents).toBe(10);
    expect(sale.payments).toHaveLength(2);
  });

  it('handles declined, cancelled, and uncertain payments safely without duplicating charges or deducting stock', async () => {
    const { app, ownerToken, cashierToken, prod2 } = await bootstrapCheckoutEnv();
    activeApp = app;

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_fail_safety_0001',
        items: [{ productId: prod2.id, quantity: 2 }], // 1700 cents
      },
    });
    const saleId = draftRes.json().sale.id as number;

    // 1. Declined payment
    const declinedRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'fail_leg_declined',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: 1700,
        simulatedOutcome: 'declined',
      },
    });
    expect(declinedRes.statusCode).toBe(201);
    expect(declinedRes.json().payment.status).toBe('declined');
    expect(declinedRes.json().sale.status).toBe('failed');

    // Confirm MUST be rejected
    const confirmAfterDecline = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmAfterDecline.statusCode).toBe(409);
    expect(confirmAfterDecline.json().code).toBe('INSUFFICIENT_APPROVED_PAYMENT');

    // 2. Uncertain (unknown) payment outcome
    const unknownRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'fail_leg_unknown',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: 1700,
        simulatedOutcome: 'unknown',
      },
    });
    expect(unknownRes.statusCode).toBe(201);
    expect(unknownRes.json().payment.status).toBe('unknown');
    expect(unknownRes.json().sale.status).toBe('payment_uncertain');
    const unknownPaymentId = unknownRes.json().payment.id as number;

    // Attempting to send ANOTHER card payment while uncertain MUST be blocked (409)!
    const duplicateChargeAttempt = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'fail_leg_blind_retry',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: 1700,
        simulatedOutcome: 'approved',
      },
    });
    expect(duplicateChargeAttempt.statusCode).toBe(409);
    expect(duplicateChargeAttempt.json().code).toBe('PAYMENT_STATUS_UNCERTAIN');

    // Attempting to confirm while uncertain MUST be blocked (409)!
    const confirmUncertain = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmUncertain.statusCode).toBe(409);
    expect(confirmUncertain.json().code).toBe('PAYMENT_STATUS_UNCERTAIN');

    // Stock MUST still be untouched (15 units)
    const productsBeforeReconcile = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(
      productsBeforeReconcile.json().find((p: { id: number }) => p.id === prod2.id).stockQuantity
    ).toBe(15);

    // Reconcile the uncertain attempt via status query (resolves to approved without sending new charge)
    const reconciledRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments/${unknownPaymentId}/reconcile`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        action: 'query_status',
        simulatedResolvedStatus: 'approved',
      },
    });
    expect(reconciledRes.statusCode).toBe(200);
    expect(reconciledRes.json().payment.status).toBe('approved');
    expect(reconciledRes.json().sale.remainingDueCents).toBe(0);

    // Now confirm succeeds cleanly
    const finalConfirm = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(finalConfirm.statusCode).toBe(200);
    expect(finalConfirm.json().sale.status).toBe('completed');
  });

  it('prevents duplicate submissions on draft creation, payment recording, and sale confirmation (strict idempotency)', async () => {
    const { app, ownerToken, cashierToken, prod1 } = await bootstrapCheckoutEnv();
    activeApp = app;

    // Duplicate draft submission with identical clientSaleUuid
    const draft1 = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_idem_0001',
        items: [{ productId: prod1.id, quantity: 3 }],
      },
    });
    expect(draft1.statusCode).toBe(201);
    expect(draft1.json().idempotentReplay).toBe(false);

    const draft2 = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_idem_0001',
        items: [{ productId: prod1.id, quantity: 3 }],
      },
    });
    expect(draft2.statusCode).toBe(200);
    expect(draft2.json().idempotentReplay).toBe(true);
    expect(draft2.json().sale.id).toBe(draft1.json().sale.id);

    const saleId = draft1.json().sale.id as number;
    const total = draft1.json().sale.totalCents as number;

    // Duplicate payment submission with identical idempotencyKey
    const pay1 = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'idem_pay_key_1',
        method: 'cash',
        amountCents: total,
        tenderedCents: total,
      },
    });
    expect(pay1.statusCode).toBe(201);

    const pay2 = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'idem_pay_key_1',
        method: 'cash',
        amountCents: total,
        tenderedCents: total,
      },
    });
    expect(pay2.statusCode).toBe(200);
    expect(pay2.json().idempotentReplay).toBe(true);
    expect(pay2.json().sale.payments).toHaveLength(1);

    // Duplicate confirm submission -> stock MUST be deducted strictly once (10 - 3 = 7)
    const confirm1 = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirm1.statusCode).toBe(200);
    expect(confirm1.json().idempotentReplay).toBe(false);

    const confirm2 = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirm2.statusCode).toBe(200);
    expect(confirm2.json().idempotentReplay).toBe(true);

    const productsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const prod = productsRes.json().find((p: { id: number }) => p.id === prod1.id);
    expect(prod.stockQuantity).toBe(7); // Deducted once, never twice!
  });

  it('prevents overselling under concurrent checkout confirmations (5 simultaneous buyers for 7 units in stock)', async () => {
    const { app, ownerToken, cashierToken } = await bootstrapCheckoutEnv();
    activeApp = app;

    // Create scarce product with exactly 7 units in stock
    const scarceRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'LIM-JACKET-01',
        barcode: '8410000999001',
        name: 'Limited Wool Jacket',
        category: 'Apparel',
        purchasePriceCents: 4000,
        unitPriceCents: 8900,
        stockQuantity: 7,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    const scarce = scarceRes.json();

    // Prepare 5 paid draft sales each requesting 3 units (total demand = 15 > 7 stock)
    const saleIds: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const d = await app.inject({
        method: 'POST',
        url: '/api/sales',
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          clientSaleUuid: `concurrent_sale_${i}_${Date.now()}`,
          items: [{ productId: scarce.id, quantity: 3 }],
        },
      });
      const id = d.json().sale.id as number;
      await app.inject({
        method: 'POST',
        url: `/api/sales/${id}/payments`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          idempotencyKey: `concurrent_pay_${i}`,
          method: 'cash',
          amountCents: 8900 * 3,
          tenderedCents: 8900 * 3,
        },
      });
      saleIds.push(id);
    }

    // Fire all 5 confirmations simultaneously!
    const results = await Promise.all(
      saleIds.map((id) =>
        app.inject({
          method: 'POST',
          url: `/api/sales/${id}/confirm`,
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      )
    );

    const succeeded = results.filter((r) => r.statusCode === 200);
    const rejected = results.filter(
      (r) => r.statusCode === 409 && r.json().code === 'INSUFFICIENT_STOCK'
    );

    expect(succeeded).toHaveLength(2); // 2 * 3 = 6 units sold
    expect(rejected).toHaveLength(3); // remaining 3 rejected cleanly

    const productsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const updatedScarce = productsRes.json().find((p: { id: number }) => p.id === scarce.id);
    expect(updatedScarce.stockQuantity).toBe(1); // 7 - 6 = 1, zero overselling!
  });

  it('supports sale cancellation before completion, blocks cancelling completed sales, and manages suspended carts + sales history search', async () => {
    const { app, ownerToken, cashierToken, prod1, prod2 } = await bootstrapCheckoutEnv();
    activeApp = app;

    // 1. Suspend a cart -> list -> resume
    const suspendRes = await app.inject({
      method: 'POST',
      url: '/api/sales/suspended',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        label: 'Cliente probador 2',
        items: [{ productId: prod1.id, quantity: 1 }],
      },
    });
    expect(suspendRes.statusCode).toBe(201);
    const heldId = suspendRes.json().id as number;

    const heldList = await app.inject({
      method: 'GET',
      url: '/api/sales/suspended',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(heldList.json()).toHaveLength(1);

    const resumedRes = await app.inject({
      method: 'POST',
      url: `/api/sales/suspended/${heldId}/resume`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(resumedRes.statusCode).toBe(200);
    expect(resumedRes.json().status).toBe('resumed');

    // 2. Open draft with pending external card payment, then cancel before completion
    const draftCancelRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_cancel_before_done',
        items: [{ productId: prod2.id, quantity: 4 }],
      },
    });
    const cancelSaleId = draftCancelRes.json().sale.id as number;

    await app.inject({
      method: 'POST',
      url: `/api/sales/${cancelSaleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'cancel_pending_card_1',
        method: 'card',
        adapterId: 'external_bank_terminal',
        amountCents: 850 * 4,
      },
    });

    const cancelRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${cancelSaleId}/cancel`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { reason: 'Customer forgot wallet' },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().sale.status).toBe('cancelled');
    expect(cancelRes.json().sale.cancellationReason).toBe('Customer forgot wallet');
    expect(cancelRes.json().sale.payments[0].status).toBe('cancelled');

    // Stock of prod2 MUST remain 15 (untouched)
    const productsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(productsRes.json().find((p: { id: number }) => p.id === prod2.id).stockQuantity).toBe(15);

    // 3. Complete another sale and verify cancellation is blocked after completion
    const okDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'sale_completed_no_cancel',
        items: [{ productId: prod2.id, quantity: 1 }],
      },
    });
    const okId = okDraft.json().sale.id as number;
    await app.inject({
      method: 'POST',
      url: `/api/sales/${okId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'ok_cash_1',
        method: 'cash',
        amountCents: 850,
        tenderedCents: 1000,
      },
    });
    await app.inject({
      method: 'POST',
      url: `/api/sales/${okId}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const blockedCancel = await app.inject({
      method: 'POST',
      url: `/api/sales/${okId}/cancel`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { reason: 'Too late' },
    });
    expect(blockedCancel.statusCode).toBe(409);
    expect(blockedCancel.json().code).toBe('SALE_ALREADY_COMPLETED');

    // 4. Sales history search & RBAC scoping:
    // Owner sees both sales; Cashier sees only their own cancelled sale, and cannot view Owner's sale
    const ownerHistory = await app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerHistory.json().total).toBe(2);

    const completedOnly = await app.inject({
      method: 'GET',
      url: '/api/sales?status=completed',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(completedOnly.json().total).toBe(1);

    const cashierHistory = await app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(cashierHistory.json().total).toBe(1);
    expect(cashierHistory.json().items[0].id).toBe(cancelSaleId);

    const cashierPeekOwnerSale = await app.inject({
      method: 'GET',
      url: `/api/sales/${okId}`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(cashierPeekOwnerSale.statusCode).toBe(403);
  });
});

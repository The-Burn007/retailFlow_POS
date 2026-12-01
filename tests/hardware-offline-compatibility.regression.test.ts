import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { HardwareDeviceRegistry } from '../src/server/hardware/printer-service.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { KeyboardWedgeScannerEngine } from '../src/lib/hardware/scanner.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';

async function bootstrapCompatApp(options: {
  productionMode?: boolean;
  simulatedDrawerSupported?: boolean;
} = {}) {
  const { repos, logs } = createInMemoryRepos();
  const isProd = options.productionMode === true;

  const hardwareRegistry = new HardwareDeviceRegistry({
    includeDevSimulators: !isProd,
    allowSimulatorsInProd: !isProd,
    hostPlatform: 'linux',
    simulatedDrawerSupported: options.simulatedDrawerSupported ?? true,
  });

  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: !isProd,
    allowSimulatorInProd: !isProd,
  });

  const app = await createApiApp({
    repos,
    hardwareRegistry,
    paymentAdapters,
  });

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

  const prodRes = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'COMPAT-MUG-01',
      barcode: '8410000100020',
      name: 'Stoneware Coffee Mug',
      category: 'Home',
      purchasePriceCents: 350,
      unitPriceCents: 1200,
      stockQuantity: 10,
      lowStockThreshold: 2,
      isActive: true,
    },
  });
  expect(prodRes.statusCode).toBe(201);
  const product = prodRes.json() as { id: number; name: string; sku: string; unitPriceCents: number };

  return { app, repos, logs, ownerToken, cashierToken, product };
}

describe('Hardware ↔ Offline-First Architecture Compatibility Regressions', () => {
  let activeApp: FastifyInstance | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('Criterion 4: printer failures (paper_out / offline) and retries never duplicate a completed sale or double-deduct stock', async () => {
    const { app, ownerToken, cashierToken, product } = await bootstrapCompatApp();
    activeApp = app;

    // 1. Create draft, pay cash, and confirm sale
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_print_fault_iso_01',
        items: [{ productId: product.id, quantity: 2 }],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const saleId = draftRes.json().sale.id as number;
    const totalCents = draftRes.json().sale.totalCents as number;

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'pay_print_fault_cash_01',
        method: 'cash',
        amountCents: totalCents,
        tenderedCents: totalCents,
      },
    });
    expect(payRes.statusCode).toBe(201);

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmRes.statusCode).toBe(200);
    const completedSale = confirmRes.json().sale;
    expect(completedSale.status).toBe('completed');

    const receiptPayload = {
      saleNumber: completedSale.saleNumber as string,
      occurredAt: completedSale.occurredAt as string,
      shopName: 'RetailFlow Madrid',
      terminalCode: 'TERM-01',
      cashierName: 'Carlos Mendez',
      locale: 'es' as const,
      paperWidthCols: 48 as const,
      subtotalCents: totalCents,
      totalCents,
      paidCents: totalCents,
      changeDueCents: 0,
      items: [
        {
          name: product.name,
          sku: product.sku,
          quantity: 2,
          unitPriceCents: product.unitPriceCents,
          lineTotalCents: totalCents,
        },
      ],
      payments: [
        {
          method: 'cash' as const,
          status: 'approved' as const,
          amountCents: totalCents,
          tenderedCents: totalCents,
          changeDueCents: 0,
          providerReference: '',
          isSimulated: false,
        },
      ],
      openCashDrawer: false,
    };

    const hwHeaders = {
      authorization: `Bearer ${cashierToken}`,
      'x-retailflow-client': 'retailflow-web',
    };

    // 2. Simulate paper_out and printer_offline failures during receipt printing
    const printPaperOut = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/print',
      headers: hwHeaders,
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        receipt: receiptPayload,
        simulateFault: 'paper_out',
      },
    });
    expect(printPaperOut.statusCode).toBe(503);
    expect(printPaperOut.json().errorCode).toBe('PAPER_OUT');

    const printOffline = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/print',
      headers: hwHeaders,
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        receipt: receiptPayload,
        simulateFault: 'offline',
      },
    });
    expect(printOffline.statusCode).toBe(503);
    expect(printOffline.json().errorCode).toBe('PRINTER_OFFLINE');

    // 3. Even if a client mistakenly replays confirm or retries printing after fault recovery:
    const confirmReplay = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(confirmReplay.statusCode).toBe(200);
    expect(confirmReplay.json().idempotentReplay).toBe(true);

    const printRetryOk = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/print',
      headers: hwHeaders,
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        receipt: receiptPayload,
        simulateFault: 'ready',
      },
    });
    expect(printRetryOk.statusCode).toBe(200);
    expect(printRetryOk.json().ok).toBe(true);

    // 4. Verify strictly ONE sale exists and stock was deducted strictly ONCE (10 - 2 = 8)
    const salesList = await app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(salesList.statusCode).toBe(200);
    expect(salesList.json().total).toBe(1);

    const productsList = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const refreshed = productsList.json().find((p: { id: number }) => p.id === product.id);
    expect(refreshed.stockQuantity).toBe(8);
  });

  it('Criterion 2: replaying an uncertain card payment key returns idempotent unknown without recharging, and blocks new charges until reconciled', async () => {
    const { app, cashierToken, product } = await bootstrapCompatApp();
    activeApp = app;

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_uncertain_sync_01',
        items: [{ productId: product.id, quantity: 1 }],
      },
    });
    const saleId = draftRes.json().sale.id as number;
    const totalCents = draftRes.json().sale.totalCents as number;

    // 1. Card payment times out -> recorded as uncertain 'unknown'
    const firstAttempt = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'card_sync_idem_key_001',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: totalCents,
        simulatedOutcome: 'unknown',
      },
    });
    expect(firstAttempt.statusCode).toBe(201);
    expect(firstAttempt.json().payment.status).toBe('unknown');
    expect(firstAttempt.json().sale.status).toBe('payment_uncertain');
    const firstPaymentId = firstAttempt.json().payment.id as number;
    const firstProviderRef = firstAttempt.json().payment.providerReference as string;

    // 2. Simulating a sync worker replaying the SAME idempotencyKey MUST NOT re-submit or approve it
    const sameKeyReplay = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'card_sync_idem_key_001',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: totalCents,
        simulatedOutcome: 'approved',
      },
    });
    expect(sameKeyReplay.statusCode).toBe(200);
    expect(sameKeyReplay.json().idempotentReplay).toBe(true);
    expect(sameKeyReplay.json().payment.id).toBe(firstPaymentId);
    expect(sameKeyReplay.json().payment.status).toBe('unknown');
    expect(sameKeyReplay.json().payment.providerReference).toBe(firstProviderRef);
    expect(sameKeyReplay.json().sale.payments).toHaveLength(1);

    // 3. Simulating a sync retry generating a DIFFERENT key MUST be rejected with 409 PAYMENT_STATUS_UNCERTAIN
    const newKeyAttempt = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'card_sync_idem_key_002',
        method: 'card',
        adapterId: 'dev_simulated_card',
        amountCents: totalCents,
        simulatedOutcome: 'approved',
      },
    });
    expect(newKeyAttempt.statusCode).toBe(409);
    expect(newKeyAttempt.json().code).toBe('PAYMENT_STATUS_UNCERTAIN');

    // 4. Only explicit status reconciliation resolves the uncertain leg without creating a second payment
    const reconciled = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments/${firstPaymentId}/reconcile`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        action: 'query_status',
        simulatedResolvedStatus: 'approved',
      },
    });
    expect(reconciled.statusCode).toBe(200);
    expect(reconciled.json().payment.status).toBe('approved');
    expect(reconciled.json().sale.payments).toHaveLength(1);
  });

  it('Criterion 3: rapid barcode scanner Enter terminators suppress default form submission and duplicate sale UUIDs never create duplicate sales', async () => {
    const capturedScans: string[] = [];
    const engine = new KeyboardWedgeScannerEngine({
      maxInterKeyDelayMs: 50,
      minLength: 8,
      onScan: (evt) => {
        capturedScans.push(evt.normalizedValue);
      },
    });

    const barcode = '8410000100020';
    let now = 1000;
    for (const ch of barcode) {
      const res = engine.handleKey({
        key: ch,
        timestampMs: now,
        isEditableTarget: false,
        isDedicatedScannerInput: false,
        isScannerIgnoredTarget: false,
      });
      expect(res.handled).toBe(false);
      now += 10;
    }

    // Trailing Enter from scanner MUST set shouldPreventDefault=true so focused Checkout buttons cannot fire
    const enterResult = engine.handleKey({
      key: 'Enter',
      timestampMs: now,
      isEditableTarget: false,
      isDedicatedScannerInput: false,
      isScannerIgnoredTarget: false,
    });
    expect(enterResult.handled).toBe(true);
    expect(enterResult.shouldPreventDefault).toBe(true);
    expect(capturedScans).toEqual([barcode]);

    // Verify server-side sale creation idempotency under duplicate clientSaleUuid submission
    const { app, ownerToken, cashierToken, product } = await bootstrapCompatApp();
    activeApp = app;

    const firstDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_scan_dedupe_001',
        items: [{ productId: product.id, quantity: 1 }],
      },
    });
    expect(firstDraft.statusCode).toBe(201);

    const replayDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_scan_dedupe_001',
        items: [{ productId: product.id, quantity: 1 }],
      },
    });
    expect(replayDraft.statusCode).toBe(200);
    expect(replayDraft.json().idempotentReplay).toBe(true);
    expect(replayDraft.json().sale.id).toBe(firstDraft.json().sale.id);

    const salesList = await app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(salesList.json().total).toBe(1);
  });

  it('Criterion 5: cash drawer endpoints reject unauthenticated/untrusted callers, enforce cash:manage on manual opens, allow verified cash sales for cashiers, and audit all attempts', async () => {
    const { app, logs, ownerToken, cashierToken, product } = await bootstrapCompatApp();
    activeApp = app;

    // 1. Unauthenticated caller -> 401 on both command and open routes
    const unauthCommand = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: { 'x-retailflow-client': 'retailflow-web' },
      payload: { command: 'open_pulse', reason: 'Unauth probe' },
    });
    expect(unauthCommand.statusCode).toBe(401);

    const unauthOpen = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: { 'x-retailflow-client': 'retailflow-web' },
      payload: { reason: 'Unauth open probe' },
    });
    expect(unauthOpen.statusCode).toBe(401);

    // 2. Authenticated caller missing X-RetailFlow-Client header -> 403
    const missingHeader = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { command: 'open_pulse', reason: 'Missing trusted header' },
    });
    expect(missingHeader.statusCode).toBe(403);
    expect(missingHeader.json().code).toBe('UNTRUSTED_HARDWARE_CLIENT');

    // 3. Authenticated caller from cross-origin host -> 403
    const evilOrigin = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
        host: 'localhost:3000',
        origin: 'https://rogue-device.local',
      },
      payload: { command: 'open_pulse', reason: 'Cross-origin trigger' },
    });
    expect(evilOrigin.statusCode).toBe(403);
    expect(evilOrigin.json().code).toBe('UNTRUSTED_HARDWARE_ORIGIN');

    // 4. Cashier manual no-sale open -> 403 CASH_DRAWER_PERMISSION_DENIED + audit record
    const cashierDenied = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
      payload: { command: 'open_pulse', reason: 'Unauthorized manual no-sale open' },
    });
    expect(cashierDenied.statusCode).toBe(403);
    expect(cashierDenied.json().code).toBe('CASH_DRAWER_PERMISSION_DENIED');
    expect(logs.some((l) => l.action === 'hardware.cash_drawer_denied')).toBe(true);

    // 5. Owner (cash:manage) manual open succeeds and writes audit record
    const okCmd = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
      payload: { command: 'open_pulse', reason: 'Authorized owner drawer check' },
    });
    expect(okCmd.statusCode).toBe(200);
    expect(logs.some((l) => l.action === 'hardware.cash_drawer_open_pulse')).toBe(true);

    // 6. Cashier opening drawer for a verified completed cash sale succeeds (200)
    const draft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        clientSaleUuid: 'sale_cash_drawer_verified_01',
        items: [{ productId: product.id, quantity: 1 }],
      },
    });
    const saleId = draft.json().sale.id as number;
    const totalCents = draft.json().sale.totalCents as number;
    await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        idempotencyKey: 'cash_verified_drawer_pay_01',
        method: 'cash',
        amountCents: totalCents,
        tenderedCents: totalCents,
      },
    });
    const confirm = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    const completedSaleNumber = confirm.json().sale.saleNumber as string;

    const cashierVerifiedOpen = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        reason: 'Completed cash sale change disbursement',
        saleNumber: completedSaleNumber,
      },
    });
    expect(cashierVerifiedOpen.statusCode).toBe(200);
    expect(cashierVerifiedOpen.json().ok).toBe(true);
  });

  it('Criterion 8: production mode enforces 403 SIMULATOR_DISABLED_IN_PRODUCTION across printer, cash drawer, payment diagnostics, and POS card checkout routes', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      const { app, ownerToken, cashierToken, product } = await bootstrapCompatApp({
        productionMode: true,
      });
      activeApp = app;

      const ownerHwHeaders = {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
      };
      const hwHeaders = {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
      };

      // 0. /api/hardware/status in production MUST exclude all simulated devices (including scanner simulator)
      const statusRes = await app.inject({
        method: 'GET',
        url: '/api/hardware/status',
        headers: ownerHwHeaders,
      });
      expect(statusRes.statusCode).toBe(200);
      const statusBody = statusRes.json();
      expect(statusBody.summary.simulatedCount).toBe(0);
      expect(
        statusBody.devices.some((d: { isSimulated: boolean }) => d.isSimulated)
      ).toBe(false);
      expect(
        statusBody.devices.some((d: { deviceId: string }) => d.deviceId === 'dev_simulated_barcode_scanner')
      ).toBe(false);

      // 1. Simulated ESC/POS printer test -> 403
      const printerTest = await app.inject({
        method: 'POST',
        url: '/api/hardware/printer/test',
        headers: hwHeaders,
        payload: { adapterId: 'dev_simulated_escpos_printer', locale: 'es' },
      });
      expect(printerTest.statusCode).toBe(403);
      expect(printerTest.json().code).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');

      // 2. Simulated cash drawer command (even as Owner with cash:manage) -> 403
      const drawerCmd = await app.inject({
        method: 'POST',
        url: '/api/hardware/cash-drawer/command',
        headers: ownerHwHeaders,
        payload: {
          adapterId: 'dev_simulated_cash_drawer',
          command: 'open_pulse',
          reason: 'Prod probe',
        },
      });
      expect(drawerCmd.statusCode).toBe(403);
      expect(drawerCmd.json().code).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');

      // 3. Simulated cash drawer open (even as Owner with cash:manage) -> 403
      const drawerOpen = await app.inject({
        method: 'POST',
        url: '/api/hardware/cash-drawer/open',
        headers: ownerHwHeaders,
        payload: { adapterId: 'dev_simulated_cash_drawer', reason: 'Prod probe' },
      });
      expect(drawerOpen.statusCode).toBe(403);
      expect(drawerOpen.json().code).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');

      // 4. Simulated payment terminal diagnostic route -> 403
      const paymentSim = await app.inject({
        method: 'POST',
        url: '/api/hardware/payment-terminal/simulate',
        headers: hwHeaders,
        payload: {
          action: 'initiate',
          idempotencyKey: 'prod_sim_probe_01',
          amountCents: 1500,
          scenario: 'approved',
        },
      });
      expect(paymentSim.statusCode).toBe(403);
      expect(paymentSim.json().code).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');

      // 5. Simulated card adapter on POS checkout payment route -> 403
      const draftRes = await app.inject({
        method: 'POST',
        url: '/api/sales',
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          clientSaleUuid: 'sale_prod_sim_block_01',
          items: [{ productId: product.id, quantity: 1 }],
        },
      });
      expect(draftRes.statusCode).toBe(201);
      const saleId = draftRes.json().sale.id as number;

      const prodCardPay = await app.inject({
        method: 'POST',
        url: `/api/sales/${saleId}/payments`,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: {
          idempotencyKey: 'prod_card_sim_block_01',
          method: 'card',
          adapterId: 'dev_simulated_card',
          amountCents: 1200,
          simulatedOutcome: 'approved',
        },
      });
      expect(prodCardPay.statusCode).toBe(403);
      expect(prodCardPay.json().code).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});

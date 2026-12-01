import { describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import { HardwareDeviceRegistry } from '../src/server/hardware/printer-service.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';

async function setupAuthContext(options: { simulatedDrawerSupported?: boolean } = {}) {
  const { repos, logs } = createInMemoryRepos();
  const hardwareRegistry = new HardwareDeviceRegistry({
    includeDevSimulators: true,
    allowSimulatorsInProd: true,
    hostPlatform: 'linux',
    simulatedDrawerSupported: options.simulatedDrawerSupported ?? true,
  });
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });

  const app = await createApiApp({
    repos,
    hardwareRegistry,
    paymentAdapters,
  });

  const setupRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Elena Propietaria',
      email: 'elena@retailflow.es',
      password: 'StrongPassword123',
      shopName: 'RetailFlow Madrid',
      preferredLocale: 'es',
    },
  });
  expect(setupRes.statusCode).toBe(201);
  const { token: ownerToken } = setupRes.json() as { token: string };

  const cashierCreate = await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Carlos Cajero',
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
  const { token: cashierToken } = cashierLogin.json() as { token: string };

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

  return { app, repos, logs, hardwareRegistry, ownerToken, cashierToken };
}

describe('Hardware Integration API & Security Boundaries [Simulated / Mock — Not Physical Hardware]', () => {
  it('blocks unauthenticated requests (401) and untrusted / cross-origin clients (403)', async () => {
    const { app, ownerToken } = await setupAuthContext();

    // 1. Unauthenticated request blocked with 401
    const unauth = await app.inject({
      method: 'GET',
      url: '/api/hardware/status',
    });
    expect(unauth.statusCode).toBe(401);

    // 2. Authenticated request MISSING trusted X-RetailFlow-Client header blocked with 403
    const missingClientHeader = await app.inject({
      method: 'GET',
      url: '/api/hardware/status',
      headers: {
        authorization: `Bearer ${ownerToken}`,
      },
    });
    expect(missingClientHeader.statusCode).toBe(403);
    expect(missingClientHeader.json().code).toBe('UNTRUSTED_HARDWARE_CLIENT');

    // 3. Authenticated request from an untrusted cross-origin host blocked with 403
    const evilOrigin = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
        host: 'localhost:3000',
        origin: 'https://evil-lan-attacker.example',
      },
      payload: { reason: 'Unauthorized drawer probe' },
    });
    expect(evilOrigin.statusCode).toBe(403);
    expect(evilOrigin.json().code).toBe('UNTRUSTED_HARDWARE_ORIGIN');

    // 4. Trusted same-origin authenticated client succeeds
    const trusted = await app.inject({
      method: 'GET',
      url: '/api/hardware/status',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
    });
    expect(trusted.statusCode).toBe(200);
    const body = trusted.json();
    expect(body.runtime.tauriSupported).toBe(false);
    expect(body.runtime.physicalHardwareTested).toBe(false);
    expect(body.securityPolicy.unrestrictedLanEndpointsExposed).toBe(false);
    expect(body.securityPolicy.credentialsStoredServerSideOnly).toBe(true);
  });

  it('prints ESC/POS receipts, handles simulated printer faults cleanly, and audits hardware actions', async () => {
    const { app, logs, cashierToken } = await setupAuthContext();

    // Test receipt print succeeds on simulated ESC/POS adapter
    const testPrint = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/test',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        locale: 'es',
        openCashDrawer: false,
      },
    });
    expect(testPrint.statusCode).toBe(200);
    const okBody = testPrint.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.mode).toBe('simulated');
    expect(okBody.testedOnPhysicalHardware).toBe(false);
    expect(okBody.bytesWritten).toBeGreaterThan(50);
    expect(okBody.escPosPreviewText).toContain('TOTAL (EUR)');

    // Fault handling: paper_out returns structured 503 with PAPER_OUT fault code
    const paperOut = await app.inject({
      method: 'POST',
      url: '/api/hardware/printer/test',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        locale: 'en',
        simulateFault: 'paper_out',
      },
    });
    expect(paperOut.statusCode).toBe(503);
    expect(paperOut.json().ok).toBe(false);
    expect(paperOut.json().errorCode).toBe('PAPER_OUT');

    // Audit trail recorded both print success and print failure
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('hardware.test_print_ok');
    expect(actions).toContain('hardware.test_print_failed');
  });

  it('triggers cash drawer ONLY when supported and enforces cash:manage for manual opens while allowing verified cash sales for cashiers', async () => {
    // Case A: supported simulated printer — Owner (cash:manage) manual open succeeds
    const supportedCtx = await setupAuthContext({ simulatedDrawerSupported: true });
    const ownerManualOpen = await supportedCtx.app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: {
        authorization: `Bearer ${supportedCtx.ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        reason: 'Owner manual float check',
      },
    });
    expect(ownerManualOpen.statusCode).toBe(200);
    expect(ownerManualOpen.json().ok).toBe(true);
    expect(ownerManualOpen.json().supported).toBe(true);
    expect(ownerManualOpen.json().pulseBytesHex).toBe('1B 70 00 19 FA');

    // Cashier attempting manual open with unverified/non-existent saleNumber is denied (403)
    const cashierUnverified = await supportedCtx.app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: {
        authorization: `Bearer ${supportedCtx.cashierToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        adapterId: 'dev_simulated_escpos_printer',
        reason: 'Cash change disbursement',
        saleNumber: 'RF-2026-NONEXISTENT',
      },
    });
    expect(cashierUnverified.statusCode).toBe(403);
    expect(cashierUnverified.json().code).toBe('CASH_DRAWER_PERMISSION_DENIED');

    // Case B: unsupported Windows adapter on Linux host -> 409 CASH_DRAWER_UNSUPPORTED (for authorized Owner)
    const winRefused = await supportedCtx.app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/open',
      headers: {
        authorization: `Bearer ${supportedCtx.ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
      payload: {
        adapterId: 'windows_thermal_printer',
        reason: 'Attempt on unsupported host',
      },
    });
    expect(winRefused.statusCode).toBe(409);
    expect(winRefused.json().supported).toBe(false);
    expect(winRefused.json().errorCode).toBe('CASH_DRAWER_UNSUPPORTED');
  });

  it('keeps payment terminal provider credentials strictly server-side and discloses pending bank SDK dependency', async () => {
    const prevKey = process.env.PAYMENT_TERMINAL_API_KEY;
    const prevMerchant = process.env.PAYMENT_TERMINAL_MERCHANT_ID;
    const prevTerminal = process.env.PAYMENT_TERMINAL_TERMINAL_ID;
    const prevEndpoint = process.env.PAYMENT_TERMINAL_ENDPOINT;

    process.env.PAYMENT_TERMINAL_API_KEY = 'super-secret-bank-token-never-expose';
    process.env.PAYMENT_TERMINAL_MERCHANT_ID = 'MERCHANT-ES-999';
    process.env.PAYMENT_TERMINAL_TERMINAL_ID = 'DAT-01';
    process.env.PAYMENT_TERMINAL_ENDPOINT = 'https://provider.example.invalid/terminal';

    try {
      const { app, ownerToken } = await setupAuthContext();
      const res = await app.inject({
        method: 'GET',
        url: '/api/hardware/payment-terminal/health',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-retailflow-client': 'retailflow-web',
        },
      });
      expect(res.statusCode).toBe(200);
      const rawText = res.body;
      const body = res.json();

      // Raw secrets MUST NEVER appear in the response payload
      expect(rawText).not.toContain('super-secret-bank-token-never-expose');
      expect(rawText).not.toContain('MERCHANT-ES-999');

      // Truthful bank dependency & server-side credentials diagnostics
      expect(body.provider.credentialsConfigured).toBe(true);
      expect(body.provider.serverSideCredentialsOnly).toBe(true);
      expect(body.provider.requiresProviderSdk).toBe(true);
      expect(body.provider.manufacturer).toBeNull();
      expect(body.provider.model).toBeNull();
      expect(body.provider.physicallyConnected).toBe(false);
      expect(body.provider.testedOnPhysicalHardware).toBe(false);
      expect(body.provider.supportedOperations).toEqual([
        'request',
        'status',
        'cancel',
        'reconcile',
      ]);
    } finally {
      if (prevKey === undefined) delete process.env.PAYMENT_TERMINAL_API_KEY;
      else process.env.PAYMENT_TERMINAL_API_KEY = prevKey;
      if (prevMerchant === undefined) delete process.env.PAYMENT_TERMINAL_MERCHANT_ID;
      else process.env.PAYMENT_TERMINAL_MERCHANT_ID = prevMerchant;
      if (prevTerminal === undefined) delete process.env.PAYMENT_TERMINAL_TERMINAL_ID;
      else process.env.PAYMENT_TERMINAL_TERMINAL_ID = prevTerminal;
      if (prevEndpoint === undefined) delete process.env.PAYMENT_TERMINAL_ENDPOINT;
      else process.env.PAYMENT_TERMINAL_ENDPOINT = prevEndpoint;
    }
  });

  it('reports clear simulated vs physical summary counts and generic null manufacturer/model on /api/hardware/status', async () => {
    const { app, ownerToken } = await setupAuthContext();
    const res = await app.inject({
      method: 'GET',
      url: '/api/hardware/status',
      headers: {
        authorization: `Bearer ${ownerToken}`,
        'x-retailflow-client': 'retailflow-web',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.summary.simulatedCount).toBeGreaterThanOrEqual(3);
    expect(body.summary.physicallyConnectedCount).toBe(0);
    expect(body.summary.physicallyTestedCount).toBe(0);
    expect(body.summary.awaitingPhysicalHardwareCount).toBe(4);
    expect(body.cashDrawers.length).toBeGreaterThanOrEqual(2);
    for (const dev of body.devices) {
      expect(dev.manufacturer).toBeNull();
      expect(dev.model).toBeNull();
      expect(dev.physicallyConnected).toBe(false);
      expect(dev.testedOnPhysicalHardware).toBe(false);
    }
  });

  it('executes simulated cash drawer commands (open_pulse, status_query, close_simulated) for cash:manage roles and tracks command history', async () => {
    const { app, ownerToken, cashierToken } = await setupAuthContext();
    const ownerHeaders = {
      authorization: `Bearer ${ownerToken}`,
      'x-retailflow-client': 'retailflow-web',
    };
    const cashierHeaders = {
      authorization: `Bearer ${cashierToken}`,
      'x-retailflow-client': 'retailflow-web',
    };

    const openRes = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: ownerHeaders,
      payload: { command: 'open_pulse', reason: 'Diagnostics open test' },
    });
    expect(openRes.statusCode).toBe(200);
    expect(openRes.json().drawerState).toBe('open_simulated');
    expect(openRes.json().pulseBytesHex).toBe('1B 70 00 19 FA');

    const closeRes = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: ownerHeaders,
      payload: { command: 'close_simulated', reason: 'Diagnostics close test' },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json().drawerState).toBe('closed');

    // Read-only status_query remains accessible to cashier (pos:operate)
    const queryRes = await app.inject({
      method: 'POST',
      url: '/api/hardware/cash-drawer/command',
      headers: cashierHeaders,
      payload: { command: 'status_query', reason: 'Cashier status check' },
    });
    expect(queryRes.statusCode).toBe(200);

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/hardware/cash-drawer/status',
      headers: cashierHeaders,
    });
    expect(statusRes.statusCode).toBe(200);
    const statusBody = statusRes.json();
    expect(statusBody.history.length).toBeGreaterThanOrEqual(2);
    expect(statusBody.drawers.some((d: { isSimulated: boolean }) => d.isSimulated)).toBe(true);
  });

  it('simulates approved, declined, cancelled, and timeout payment terminal outcomes with idempotent status reconciliation', async () => {
    const { app, cashierToken } = await setupAuthContext();
    const headers = {
      authorization: `Bearer ${cashierToken}`,
      'x-retailflow-client': 'retailflow-web',
    };

    // Approved
    const approved = await app.inject({
      method: 'POST',
      url: '/api/hardware/payment-terminal/simulate',
      headers,
      payload: {
        action: 'initiate',
        idempotencyKey: 'diag_pay_approved_01',
        amountCents: 1850,
        scenario: 'approved',
      },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().status).toBe('approved');
    expect(approved.json().isSimulated).toBe(true);
    expect(approved.json().physicallyConnected).toBe(false);

    // Declined
    const declined = await app.inject({
      method: 'POST',
      url: '/api/hardware/payment-terminal/simulate',
      headers,
      payload: {
        action: 'initiate',
        idempotencyKey: 'diag_pay_declined_01',
        amountCents: 1850,
        scenario: 'declined',
      },
    });
    expect(declined.statusCode).toBe(200);
    expect(declined.json().status).toBe('declined');

    // Cancelled
    const cancelled = await app.inject({
      method: 'POST',
      url: '/api/hardware/payment-terminal/simulate',
      headers,
      payload: {
        action: 'initiate',
        idempotencyKey: 'diag_pay_cancelled_01',
        amountCents: 1850,
        scenario: 'cancelled',
      },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');

    // Timeout -> maps safely to uncertain 'unknown', then reconciles via query_status without duplicating
    const timeoutRes = await app.inject({
      method: 'POST',
      url: '/api/hardware/payment-terminal/simulate',
      headers,
      payload: {
        action: 'initiate',
        idempotencyKey: 'diag_pay_timeout_01',
        amountCents: 2400,
        scenario: 'timeout',
      },
    });
    expect(timeoutRes.statusCode).toBe(200);
    const timeoutBody = timeoutRes.json();
    expect(timeoutBody.status).toBe('unknown');
    expect(timeoutBody.failureReason).toMatch(/timeout/i);

    const reconcileRes = await app.inject({
      method: 'POST',
      url: '/api/hardware/payment-terminal/simulate',
      headers,
      payload: {
        action: 'query_status',
        idempotencyKey: 'diag_pay_timeout_01',
        amountCents: 2400,
        scenario: 'timeout',
        providerReference: timeoutBody.providerReference,
        resolvedStatus: 'approved',
      },
    });
    expect(reconcileRes.statusCode).toBe(200);
    expect(reconcileRes.json().status).toBe('approved');
    expect(reconcileRes.json().replayed).toBe(true);
  });
});


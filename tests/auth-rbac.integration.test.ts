import { describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app.ts';
import type { StaffMember, TerminalRecord } from '../src/shared/types.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';

describe('RetailFlow Auth, Staff Management & Backend RBAC Integration', () => {
  it('enforces one-time first-owner setup, login/logout, staff lifecycle, password reset, and OWNER/MANAGER/CASHIER boundaries', async () => {
    const { repos, logs } = createInMemoryRepos();
    const app = await createApiApp({ repos });

    // 1. Setup status before owner exists
    const initialStatus = await app.inject({ method: 'GET', url: '/api/auth/setup-status' });
    expect(initialStatus.statusCode).toBe(200);
    expect(initialStatus.json()).toEqual({ requiresOwnerSetup: true });

    // Unauthenticated access to protected routes must fail with 401
    const unauthStaff = await app.inject({ method: 'GET', url: '/api/staff' });
    expect(unauthStaff.statusCode).toBe(401);

    // 2. Claim First Owner once
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/setup-owner',
      payload: {
        displayName: 'Elena Propietaria',
        email: 'owner@retailflow.es',
        password: 'OwnerPassword2026',
        shopName: 'Tienda Centro Madrid',
        preferredLocale: 'es',
      },
    });
    expect(setupRes.statusCode).toBe(201);
    const setupBody = setupRes.json() as {
      token: string;
      staff: StaffMember;
      permissions: string[];
    };
    expect(setupBody.staff.role).toBe('owner');
    expect(setupBody.token.startsWith('rf_sess_')).toBe(true);
    const ownerToken = setupBody.token;

    // Setup permanently locks once claimed (409)
    const secondSetup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup-owner',
      payload: {
        displayName: 'Attacker',
        email: 'attacker@example.com',
        password: 'AttackerPassword2026',
        shopName: 'Hijack',
        preferredLocale: 'en',
      },
    });
    expect(secondSetup.statusCode).toBe(409);
    expect(secondSetup.json().code).toBe('OWNER_ALREADY_EXISTS');

    const postStatus = await app.inject({ method: 'GET', url: '/api/auth/setup-status' });
    expect(postStatus.json()).toEqual({ requiresOwnerSetup: false });

    // 3. Owner creates Manager and Cashier accounts
    const createManagerRes = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Marcos Encargado',
        email: 'manager@retailflow.es',
        role: 'manager',
        preferredLocale: 'es',
        temporaryPassword: 'ManagerTemp2026',
      },
    });
    expect(createManagerRes.statusCode).toBe(201);
    const manager = createManagerRes.json() as StaffMember;
    expect(manager.mustChangePassword).toBe(true);

    const createCashierRes = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Lucia Cajera',
        email: 'cashier@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'CashierTemp2026',
      },
    });
    expect(createCashierRes.statusCode).toBe(201);
    const cashier = createCashierRes.json() as StaffMember;

    // 4. Manager & Cashier login (and wrong password rejection)
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'manager@retailflow.es', password: 'WrongPassword123' },
    });
    expect(badLogin.statusCode).toBe(401);

    const managerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'manager@retailflow.es',
        password: 'ManagerTemp2026',
        terminalCode: 'TERM-01',
      },
    });
    expect(managerLogin.statusCode).toBe(200);
    const managerToken = managerLogin.json().token as string;

    // Complete mandatory first-login password rotation before role-boundary checks
    const managerRotate = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        currentPassword: 'ManagerTemp2026',
        newPassword: 'ManagerActive2026',
      },
    });
    expect(managerRotate.statusCode).toBe(200);

    const cashierLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'cashier@retailflow.es',
        password: 'CashierTemp2026',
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
        currentPassword: 'CashierTemp2026',
        newPassword: 'CashierActive2026',
      },
    });
    expect(cashierRotate.statusCode).toBe(200);

    // 5. Verify CASHIER backend role boundaries
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/products',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(200);

    const cashierCreateProduct = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        sku: 'SKU-001',
        barcode: null,
        name: 'Taza Ceramica',
        category: 'Hogar',
        unitPriceCents: 990,
        stockQuantity: 10,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    expect(cashierCreateProduct.statusCode).toBe(403);
    expect(cashierCreateProduct.json().code).toBe('PERMISSION_DENIED');

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/dashboard',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/staff',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/reports/operational',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/sales/refund-check',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(403);

    const cashierLogs = await app.inject({
      method: 'GET',
      url: '/api/activity-logs',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(cashierLogs.statusCode).toBe(200);
    expect(cashierLogs.json().scope).toBe('self');

    // 6. Verify MANAGER backend role boundaries (products, reports, refunds allowed; staff/terminals/shop admin denied)
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/dashboard',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode
    ).toBe(200);

    const managerCreateProduct = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'SKU-001',
        barcode: '8412345678901',
        name: 'Taza Ceramica',
        category: 'Hogar',
        unitPriceCents: 990,
        stockQuantity: 10,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    expect(managerCreateProduct.statusCode).toBe(201);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/reports/operational',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/sales/refund-check',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/staff',
          headers: { authorization: `Bearer ${managerToken}` },
        })
      ).statusCode
    ).toBe(200);

    // Owner-only mutations must fail for Manager
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            displayName: 'Unauthorized',
            email: 'unauth@retailflow.es',
            role: 'cashier',
            preferredLocale: 'es',
            temporaryPassword: 'TempPassword2026',
          },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/terminals',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            code: 'TERM-02',
            name: 'Checkout 02',
            barcodeInputMode: 'keyboard_wedge',
            receiptPrinterProfile: 'escpos_80mm_unconfigured',
          },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/shop',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            name: 'Hijack Shop',
            addressLine: '',
            city: '',
            postalCode: '',
            defaultLocale: 'es',
            receiptFooter: '',
          },
        })
      ).statusCode
    ).toBe(403);

    // 7. Terminal registration & status toggle (OWNER only)
    const regTerminal = await app.inject({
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
    expect(regTerminal.statusCode).toBe(201);
    const term2 = regTerminal.json() as TerminalRecord;

    const toggleTerminal = await app.inject({
      method: 'PATCH',
      url: `/api/terminals/${term2.id}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { status: 'inactive' },
    });
    expect(toggleTerminal.statusCode).toBe(200);
    expect(toggleTerminal.json().status).toBe('inactive');

    // 8. Owner self-deactivation & last-owner demotion protection
    const selfDeactivate = await app.inject({
      method: 'PATCH',
      url: `/api/staff/${setupBody.staff.id}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { isActive: false },
    });
    expect(selfDeactivate.statusCode).toBe(400);
    expect(selfDeactivate.json().code).toBe('SELF_DEACTIVATION_BLOCKED');

    const demoteLastOwner = await app.inject({
      method: 'PATCH',
      url: `/api/staff/${setupBody.staff.id}/role`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { role: 'manager' },
    });
    expect(demoteLastOwner.statusCode).toBe(400);
    expect(demoteLastOwner.json().code).toBe('LAST_OWNER_PROTECTED');

    // 9. Deactivate Cashier -> immediately revokes active session & blocks login
    const deactivateCashier = await app.inject({
      method: 'PATCH',
      url: `/api/staff/${cashier.id}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { isActive: false },
    });
    expect(deactivateCashier.statusCode).toBe(200);
    expect(deactivateCashier.json().isActive).toBe(false);

    const revokedCashierReq = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect([401, 403]).toContain(revokedCashierReq.statusCode);

    const deactivatedCashierLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'cashier@retailflow.es', password: 'CashierActive2026' },
    });
    expect(deactivatedCashierLogin.statusCode).toBe(403);
    expect(deactivatedCashierLogin.json().code).toBe('ACCOUNT_DEACTIVATED');

    // Reactivate Cashier
    const reactivateCashier = await app.inject({
      method: 'PATCH',
      url: `/api/staff/${cashier.id}/status`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { isActive: true },
    });
    expect(reactivateCashier.statusCode).toBe(200);

    // 10. Password Reset Flow (request -> Owner issues single-use token -> confirm -> reuse fails)
    const resetRequest = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/request',
      payload: { email: 'manager@retailflow.es' },
    });
    expect(resetRequest.statusCode).toBe(200);
    expect(resetRequest.json().accepted).toBe(true);

    const issueReset = await app.inject({
      method: 'POST',
      url: `/api/staff/${manager.id}/reset-token`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(issueReset.statusCode).toBe(201);
    const resetCode = issueReset.json().resetToken as string;
    expect(resetCode.startsWith('RF-RST-')).toBe(true);

    const confirmReset = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/confirm',
      payload: {
        token: resetCode,
        newPassword: 'ManagerNewPass2026',
      },
    });
    expect(confirmReset.statusCode).toBe(200);

    // Reusing single-use token must fail
    const replayReset = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/confirm',
      payload: {
        token: resetCode,
        newPassword: 'AnotherPassword2026',
      },
    });
    expect(replayReset.statusCode).toBe(400);
    expect(replayReset.json().code).toBe('INVALID_RESET_TOKEN');

    // Old manager session was revoked by password reset
    const oldManagerSessionCheck = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(oldManagerSessionCheck.statusCode).toBe(401);

    // Manager logs in with new password and changes password while authenticated
    const managerRelogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'manager@retailflow.es', password: 'ManagerNewPass2026' },
    });
    expect(managerRelogin.statusCode).toBe(200);
    const managerToken2 = managerRelogin.json().token as string;

    const changePwd = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${managerToken2}` },
      payload: {
        currentPassword: 'ManagerNewPass2026',
        newPassword: 'ManagerRotated2026',
      },
    });
    expect(changePwd.statusCode).toBe(200);

    // 11. Logout revokes session
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${managerToken2}` },
    });
    expect(logoutRes.statusCode).toBe(200);

    const postLogoutMe = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${managerToken2}` },
    });
    expect(postLogoutMe.statusCode).toBe(401);
    expect(postLogoutMe.json().code).toBe('SESSION_REVOKED');

    // 12. Activity logs recorded across shop and visible in full to Owner
    const ownerLogs = await app.inject({
      method: 'GET',
      url: '/api/activity-logs?limit=100',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerLogs.statusCode).toBe(200);
    expect(ownerLogs.json().scope).toBe('all');
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('owner.setup');
    expect(actions).toContain('staff.created');
    expect(actions).toContain('terminal.registered');
    expect(actions).toContain('permission.denied');
    expect(actions).toContain('staff.deactivated');
    expect(actions).toContain('staff.reset_token_issued');
    expect(actions).toContain('auth.password_reset_completed');
    expect(actions).toContain('auth.logout');

    await app.close();
  });

  it('rejects expired sessions with 401 SESSION_EXPIRED', async () => {
    const { repos } = createInMemoryRepos();
    const app = await createApiApp({ repos, sessionTtlMs: 30 });

    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup-owner',
      payload: {
        displayName: 'TTL Owner',
        email: 'ttl-owner@retailflow.es',
        password: 'TtlOwnerPass2026',
        shopName: 'TTL Shop',
        preferredLocale: 'en',
      },
    });
    expect(setup.statusCode).toBe(201);
    const token = setup.json().token as string;

    // Wait for 30ms TTL to elapse
    await new Promise((resolve) => setTimeout(resolve, 60));

    const expiredReq = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(expiredReq.statusCode).toBe(401);
    expect(expiredReq.json().code).toBe('SESSION_EXPIRED');

    await app.close();
  });

  it('enforces server-side 403 PASSWORD_CHANGE_REQUIRED for temporary-password accounts until rotated, while allowing recovery routes and unaffected controls', async () => {
    const { repos } = createInMemoryRepos();
    const app = await createApiApp({
      repos,
      verifyFirebaseToken: async (token: string) => {
        if (token === 'firebase-valid-cashier-token') {
          return {
            uid: 'firebase-uid-google-cashier',
            email: 'google-cashier@retailflow.es',
            name: 'Google Cashier',
          } as unknown as import('firebase-admin/auth').DecodedIdToken;
        }
        throw new Error('Invalid Firebase token');
      },
    });

    // Control 1: First-owner account created via setup-owner (mustChangePassword: false) is unaffected
    const ownerSetup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup-owner',
      payload: {
        displayName: 'Elena Owner',
        email: 'owner@retailflow.es',
        password: 'OwnerPassword2026',
        shopName: 'RetailFlow Madrid',
        preferredLocale: 'es',
      },
    });
    expect(ownerSetup.statusCode).toBe(201);
    expect(ownerSetup.json().staff.mustChangePassword).toBe(false);
    const ownerToken = ownerSetup.json().token as string;

    const ownerDashboard = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerDashboard.statusCode).toBe(200);

    // Owner seeds a product so we can test sales/refund flows too
    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'PWD-001',
        barcode: '8412345678918',
        name: 'Libreta A5',
        category: 'Papelería',
        purchasePriceCents: 200,
        unitPriceCents: 500,
        stockQuantity: 20,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    expect(prodRes.statusCode).toBe(201);
    const product = prodRes.json();

    // Owner creates a Manager with a temporary password (mustChangePassword: true)
    const managerCreate = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Temp Manager',
        email: 'temp-manager@retailflow.es',
        role: 'manager',
        preferredLocale: 'es',
        temporaryPassword: 'TempManagerPass2026',
      },
    });
    expect(managerCreate.statusCode).toBe(201);
    expect(managerCreate.json().mustChangePassword).toBe(true);

    // Owner also creates a second staff member who will sign in via Firebase (mustChangePassword: true initially)
    const googleStaffCreate = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Google Cashier',
        email: 'google-cashier@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'UnusedTempPassword2026',
      },
    });
    expect(googleStaffCreate.statusCode).toBe(201);
    expect(googleStaffCreate.json().mustChangePassword).toBe(true);

    // Owner creates a third staff member who completes password reset before logging in
    const resetStaffCreate = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Reset Staff',
        email: 'reset-staff@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'InitialTempPass2026',
      },
    });
    expect(resetStaffCreate.statusCode).toBe(201);
    const resetStaffId = resetStaffCreate.json().id as number;

    // 1. Temporary-password Manager logs in
    const tempLogin1 = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'temp-manager@retailflow.es',
        password: 'TempManagerPass2026',
        terminalCode: 'TERM-01',
      },
    });
    expect(tempLogin1.statusCode).toBe(200);
    expect(tempLogin1.json().staff.mustChangePassword).toBe(true);
    const tempTokenLogout = tempLogin1.json().token as string;

    // Protected business API operations (reads and write mutations across all subsystems) MUST fail with 403 PASSWORD_CHANGE_REQUIRED
    const blockedEndpoints: Array<{
      method: 'GET' | 'POST' | 'PUT';
      url: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: '/api/dashboard' },
      { method: 'GET', url: '/api/shop' },
      {
        method: 'PUT',
        url: '/api/shop',
        payload: {
          name: 'Blocked Shop Update',
          addressLine: '',
          city: '',
          postalCode: '',
          defaultLocale: 'es',
          receiptFooter: '',
        },
      },
      { method: 'GET', url: '/api/products' },
      {
        method: 'POST',
        url: '/api/products',
        payload: {
          sku: 'BLK-001',
          barcode: null,
          name: 'Blocked Product',
          category: 'General',
          unitPriceCents: 300,
          stockQuantity: 5,
          lowStockThreshold: 1,
          isActive: true,
        },
      },
      {
        method: 'POST',
        url: '/api/inventory/movements',
        payload: {
          productId: product.id,
          movementType: 'stock_in',
          quantityDelta: 2,
          reason: 'Blocked temp password adjustment',
        },
      },
      { method: 'GET', url: '/api/staff' },
      {
        method: 'POST',
        url: '/api/staff',
        payload: {
          displayName: 'Blocked Staff',
          email: 'blocked-staff@retailflow.es',
          role: 'cashier',
          preferredLocale: 'es',
          temporaryPassword: 'TempBlockedPass2026',
        },
      },
      { method: 'GET', url: '/api/terminals' },
      { method: 'GET', url: '/api/activity-logs' },
      { method: 'GET', url: '/api/cash-shifts' },
      {
        method: 'POST',
        url: '/api/cash-shifts/open',
        payload: { terminalCode: 'TERM-01', openingBalanceCents: 10000 },
      },
      { method: 'GET', url: '/api/reports/overview' },
      {
        method: 'POST',
        url: '/api/sales',
        payload: { clientSaleUuid: 'blocked-sale-1', items: [{ productId: product.id, quantity: 1 }] },
      },
      {
        method: 'POST',
        url: '/api/sync/operations',
        payload: {
          operationId: 'blocked-sync-op-1',
          deviceId: 'TERM-01',
          entityType: 'shop',
          action: 'update',
          payload: { name: 'Blocked Sync Update' },
        },
      },
      {
        method: 'GET',
        url: '/api/hardware/status',
        headers: { 'x-retailflow-client': 'retailflow-web' },
      },
      {
        method: 'POST',
        url: '/api/hardware/printer/test',
        headers: { 'x-retailflow-client': 'retailflow-web' },
        payload: {},
      },
      {
        method: 'POST',
        url: '/api/hardware/cash-drawer/open',
        headers: { 'x-retailflow-client': 'retailflow-web' },
        payload: { reason: 'Blocked temp password drawer kick' },
      },
    ];

    for (const ep of blockedEndpoints) {
      const res = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: {
          authorization: `Bearer ${tempTokenLogout}`,
          ...(ep.headers ?? {}),
        },
        payload: ep.payload,
      });
      expect(res.statusCode, `${ep.method} ${ep.url} should be blocked`).toBe(403);
      expect(res.json().code, `${ep.method} ${ep.url} code`).toBe('PASSWORD_CHANGE_REQUIRED');
    }

    // Recovery route 1: GET /api/me remains available so the UI can detect mustChangePassword: true
    const mePending = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tempTokenLogout}` },
    });
    expect(mePending.statusCode).toBe(200);
    expect(mePending.json().staff.mustChangePassword).toBe(true);

    // Recovery route 2: POST /api/auth/logout remains available
    const logoutPending = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${tempTokenLogout}` },
    });
    expect(logoutPending.statusCode).toBe(200);

    const postLogoutCheck = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tempTokenLogout}` },
    });
    expect(postLogoutCheck.statusCode).toBe(401);
    expect(postLogoutCheck.json().code).toBe('SESSION_REVOKED');

    // Re-login twice to test password rotation recovery route + revocation of concurrent temp sessions
    const tempLogin2 = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'temp-manager@retailflow.es',
        password: 'TempManagerPass2026',
        terminalCode: 'TERM-01',
      },
    });
    expect(tempLogin2.statusCode).toBe(200);
    const tempToken = tempLogin2.json().token as string;

    const tempLoginConcurrent = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'temp-manager@retailflow.es',
        password: 'TempManagerPass2026',
        terminalCode: 'TERM-01',
      },
    });
    expect(tempLoginConcurrent.statusCode).toBe(200);
    const tempTokenConcurrent = tempLoginConcurrent.json().token as string;

    // Reusing the exact same temporary password must be rejected
    const reuseAttempt = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${tempToken}` },
      payload: {
        currentPassword: 'TempManagerPass2026',
        newPassword: 'TempManagerPass2026',
      },
    });
    expect(reuseAttempt.statusCode).toBe(400);
    expect(reuseAttempt.json().code).toBe('PASSWORD_REUSE_NOT_ALLOWED');

    // Firebase-authenticated staff with mustChangePassword=true MUST also be blocked until password is changed
    const googleBlockedProductsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
    });
    expect(googleBlockedProductsRes.statusCode).toBe(403);
    expect(googleBlockedProductsRes.json().code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Once the Firebase-authenticated cashier rotates their temporary password via recovery route, access unlocks
    const googleRotateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
      payload: {
        currentPassword: 'UnusedTempPassword2026',
        newPassword: 'GoogleCashierPerm2026',
      },
    });
    expect(googleRotateRes.statusCode).toBe(200);

    // Control 2: Temporary-password Manager cannot approve a cashier refund via credential override
    const googleProductsRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
    });
    expect(googleProductsRes.statusCode).toBe(200);

    const draftSale = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
      payload: {
        clientSaleUuid: 'google-cashier-sale-1',
        items: [{ productId: product.id, quantity: 1 }],
      },
    });
    expect(draftSale.statusCode).toBe(201);
    const saleId = draftSale.json().sale.id as number;
    const saleItemId = draftSale.json().sale.items[0].id as number;

    const paySale = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
      payload: {
        idempotencyKey: 'pay-google-sale-1',
        method: 'cash',
        amountCents: 500,
        tenderedCents: 500,
      },
    });
    expect(paySale.statusCode).toBe(201);

    const confirmSale = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
    });
    expect(confirmSale.statusCode).toBe(200);

    const tempManagerOverride = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/refunds`,
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Override test with unrotated manager password',
        authorizerEmail: 'temp-manager@retailflow.es',
        authorizerPassword: 'TempManagerPass2026',
      },
    });
    expect(tempManagerOverride.statusCode).toBe(403);
    expect(tempManagerOverride.json().code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Recovery route 3: Manager rotates temporary password to a permanent password
    const rotateRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${tempToken}` },
      payload: {
        currentPassword: 'TempManagerPass2026',
        newPassword: 'RotatedManagerPass2026',
      },
    });
    expect(rotateRes.statusCode).toBe(200);

    // Concurrent temporary-password session must be revoked immediately after rotation
    const concurrentAfterRotate = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tempTokenConcurrent}` },
    });
    expect(concurrentAfterRotate.statusCode).toBe(401);
    expect(concurrentAfterRotate.json().code).toBe('SESSION_REVOKED');

    // /api/me now reports mustChangePassword: false
    const meAfterRotate = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: `Bearer ${tempToken}` },
    });
    expect(meAfterRotate.statusCode).toBe(200);
    expect(meAfterRotate.json().staff.mustChangePassword).toBe(false);

    // Previously blocked business operations now succeed with the same session token
    for (const url of ['/api/dashboard', '/api/products', '/api/cash-shifts', '/api/reports/overview']) {
      const okRes = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${tempToken}` },
      });
      expect(okRes.statusCode, `GET ${url} should succeed after rotation`).toBe(200);
    }

    // Rotated Manager can now approve the cashier's refund override
    const rotatedManagerOverride = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/refunds`,
      headers: { authorization: 'Bearer firebase-valid-cashier-token' },
      payload: {
        items: [{ saleItemId, quantity: 1 }],
        refundMethod: 'cash',
        reason: 'Override test after manager rotation',
        authorizerEmail: 'temp-manager@retailflow.es',
        authorizerPassword: 'RotatedManagerPass2026',
      },
    });
    expect(rotatedManagerOverride.statusCode).toBe(201);

    // Control 4: Account completing password reset via reset token (mustChangePassword: false) is unaffected
    const issueReset = await app.inject({
      method: 'POST',
      url: `/api/staff/${resetStaffId}/reset-token`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(issueReset.statusCode).toBe(201);
    const resetToken = issueReset.json().resetToken as string;

    const confirmReset = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/confirm',
      payload: { token: resetToken, newPassword: 'UserChosenPassword2026' },
    });
    expect(confirmReset.statusCode).toBe(200);

    const resetStaffLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'reset-staff@retailflow.es', password: 'UserChosenPassword2026' },
    });
    expect(resetStaffLogin.statusCode).toBe(200);
    expect(resetStaffLogin.json().staff.mustChangePassword).toBe(false);

    const resetStaffProducts = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${resetStaffLogin.json().token as string}` },
    });
    expect(resetStaffProducts.statusCode).toBe(200);

    await app.close();
  });

  it('blocks Firebase-authenticated staff with mustChangePassword=true on protected routes, preserves recovery routes, and allows normal Firebase accounts', async () => {
    const { repos } = createInMemoryRepos();
    const app = await createApiApp({
      repos,
      verifyFirebaseToken: async (token: string) => {
        if (token === 'firebase-temp-staff-token') {
          return {
            uid: 'firebase-uid-temp-staff',
            email: 'firebase-temp@retailflow.es',
            name: 'Firebase Temp Cashier',
          } as unknown as import('firebase-admin/auth').DecodedIdToken;
        }
        if (token === 'firebase-normal-staff-token') {
          return {
            uid: 'firebase-uid-normal-staff',
            email: 'firebase-normal@retailflow.es',
            name: 'Firebase Normal Cashier',
          } as unknown as import('firebase-admin/auth').DecodedIdToken;
        }
        throw new Error('Invalid Firebase token');
      },
    });

    // Bootstrap owner
    const ownerSetup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup-owner',
      payload: {
        displayName: 'Owner Principal',
        email: 'owner-fb@retailflow.es',
        password: 'OwnerPassword2026',
        shopName: 'RetailFlow Firebase Test',
        preferredLocale: 'es',
      },
    });
    expect(ownerSetup.statusCode).toBe(201);
    const ownerToken = ownerSetup.json().token as string;

    // Seed a product for checkout route assertions
    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'FB-001',
        barcode: '8412345678925',
        name: 'Bolígrafo Azul',
        category: 'Papelería',
        purchasePriceCents: 100,
        unitPriceCents: 250,
        stockQuantity: 15,
        lowStockThreshold: 2,
        isActive: true,
      },
    });
    expect(prodRes.statusCode).toBe(201);
    const product = prodRes.json();

    // Provision staff #1 with temporary password (mustChangePassword: true)
    const tempStaffRes = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Firebase Temp Cashier',
        email: 'firebase-temp@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'TempFirebasePass2026',
      },
    });
    expect(tempStaffRes.statusCode).toBe(201);
    expect(tempStaffRes.json().mustChangePassword).toBe(true);

    // Provision staff #2 and clear mustChangePassword via password reset (normal Firebase control)
    const normalStaffRes = await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Firebase Normal Cashier',
        email: 'firebase-normal@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'InitialNormalPass2026',
      },
    });
    expect(normalStaffRes.statusCode).toBe(201);
    const normalStaffId = normalStaffRes.json().id as number;

    const resetIssue = await app.inject({
      method: 'POST',
      url: `/api/staff/${normalStaffId}/reset-token`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(resetIssue.statusCode).toBe(201);

    const resetConfirm = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/confirm',
      payload: {
        token: resetIssue.json().resetToken as string,
        newPassword: 'NormalFirebasePass2026',
      },
    });
    expect(resetConfirm.statusCode).toBe(200);

    // 1. Control: normal Firebase-authenticated staff (mustChangePassword: false) accesses protected routes
    const normalMe = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: 'Bearer firebase-normal-staff-token' },
    });
    expect(normalMe.statusCode).toBe(200);
    expect(normalMe.json().staff.mustChangePassword).toBe(false);

    const normalProducts = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: 'Bearer firebase-normal-staff-token' },
    });
    expect(normalProducts.statusCode).toBe(200);

    // 2. Bypass prevention: Firebase-authenticated staff with mustChangePassword=true MUST receive 403 PASSWORD_CHANGE_REQUIRED
    const blockedRoutes: Array<{
      method: 'GET' | 'POST';
      url: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: '/api/shop' },
      { method: 'GET', url: '/api/products' },
      { method: 'GET', url: '/api/terminals' },
      { method: 'GET', url: '/api/activity-logs' },
      { method: 'GET', url: '/api/cash-shifts' },
      {
        method: 'POST',
        url: '/api/sales',
        payload: { clientSaleUuid: 'fb-blocked-sale-1', items: [{ productId: product.id, quantity: 1 }] },
      },
      {
        method: 'POST',
        url: '/api/sync/operations',
        payload: {
          operationId: 'fb-blocked-sync-1',
          deviceId: 'TERM-01',
          entityType: 'shop',
          action: 'update',
          payload: { name: 'Blocked Sync' },
        },
      },
      {
        method: 'GET',
        url: '/api/hardware/status',
        headers: { 'x-retailflow-client': 'retailflow-web' },
      },
    ];

    for (const route of blockedRoutes) {
      const res = await app.inject({
        method: route.method,
        url: route.url,
        headers: {
          authorization: 'Bearer firebase-temp-staff-token',
          ...(route.headers ?? {}),
        },
        payload: route.payload,
      });
      expect(res.statusCode, `Firebase temp user ${route.method} ${route.url}`).toBe(403);
      expect(res.json().code, `Firebase temp user ${route.method} ${route.url} code`).toBe(
        'PASSWORD_CHANGE_REQUIRED'
      );
    }

    // 3. Permitted recovery routes MUST continue to work for Firebase temp user
    const tempMe = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
    });
    expect(tempMe.statusCode).toBe(200);
    expect(tempMe.json().staff.mustChangePassword).toBe(true);

    const tempLogout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
    });
    expect(tempLogout.statusCode).toBe(200);
    expect(tempLogout.json().ok).toBe(true);

    const tempChangePwd = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
      payload: {
        currentPassword: 'TempFirebasePass2026',
        newPassword: 'RotatedFirebasePass2026',
      },
    });
    expect(tempChangePwd.statusCode).toBe(200);

    // 4. After password rotation, Firebase user now has mustChangePassword=false and can access protected routes
    const unlockedMe = await app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
    });
    expect(unlockedMe.statusCode).toBe(200);
    expect(unlockedMe.json().staff.mustChangePassword).toBe(false);

    const unlockedProducts = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
    });
    expect(unlockedProducts.statusCode).toBe(200);

    const unlockedSale = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: 'Bearer firebase-temp-staff-token' },
      payload: { clientSaleUuid: 'fb-unlocked-sale-1', items: [{ productId: product.id, quantity: 1 }] },
    });
    expect(unlockedSale.statusCode).toBe(201);

    await app.close();
  });
});

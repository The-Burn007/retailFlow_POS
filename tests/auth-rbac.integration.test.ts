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
      payload: { email: 'cashier@retailflow.es', password: 'CashierTemp2026' },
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
});

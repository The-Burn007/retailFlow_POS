import type { FastifyInstance } from 'fastify';
import * as defaultRepos from '../../db/repositories.ts';
import { createAuthGuards } from '../auth-guard.ts';
import {
  generateResetToken,
  generateSessionToken,
  generateStaffUid,
  getResetTokenTtlMs,
  getSessionTtlMs,
  hashOpaqueToken,
  hashPassword,
  verifyPassword,
} from '../crypto.ts';
import { AuthRateLimiter } from '../rate-limit.ts';
import {
  addSalePaymentSchema,
  cancelSaleSchema,
  cashShiftMovementSchema,
  categoryInputSchema,
  changePasswordSchema,
  closeCashShiftSchema,
  createSaleDraftSchema,
  createSaleRefundSchema,
  createStaffSchema,
  createSupplierPurchaseSchema,
  csvImportSchema,
  hardwareCashDrawerCommandSchema,
  hardwareCashDrawerOpenSchema,
  hardwarePaymentSimulateSchema,
  hardwarePrintRequestSchema,
  hardwareTestPrintSchema,
  imageUploadSchema,
  issueFullInvoiceSchema,
  issueRectificativeInvoiceSchema,
  openCashShiftSchema,
  ownerSetupSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  positiveIntParamSchema,
  productInputSchema,
  reconcileSalePaymentSchema,
  reportCsvDatasetSchema,
  shopUpdateSchema,
  staffLoginSchema,
  staffRoleSchema,
  staffStatusSchema,
  stockCountInputSchema,
  stockMovementInputSchema,
  supplierInputSchema,
  suspendSaleSchema,
  syncOfflineCashSalePayloadSchema,
  syncOperationIdSchema,
  syncOperationRequestSchema,
  syncProductUpdatePayloadSchema,
  syncShopUpdatePayloadSchema,
  taxPreviewRequestSchema,
  terminalCreateSchema,
  terminalDevicesUpdateSchema,
  terminalStatusSchema,
  updateCategoryTaxSchema,
  updateShopTaxConfigSchema,
  updateSupplierPurchaseStatusSchema,
  upsertProductTaxOverrideSchema,
} from '../validation.ts';
import {
  createDefaultPaymentAdapterRegistry,
  type PaymentAdapterRegistry,
} from '../payment-adapters.ts';
import {
  createDefaultHardwareDeviceRegistry,
  SimulatedEscPosPrinterAdapter,
  type HardwareDeviceRegistry,
} from '../hardware/printer-service.ts';
import { buildPaymentTerminalDiagnostics } from '../hardware/payment-provider.ts';
import { requireTrustedHardwareClient } from '../hardware/security.ts';
import { readProductImage, saveProductImageBase64 } from '../image-storage.ts';
import {
  parseAndValidateProductsCsv,
  serializeProductsToCsv,
} from '../../shared/csv.ts';
import { exportReportDatasetToCsv } from '../../shared/reporting.ts';
import {
  calculateSaleTax,
  resolveProductTaxClassification,
  TaxCalculationError,
} from '../../shared/tax-engine.ts';
import { getPermissionsForRole, hasPermission } from '../../shared/permissions.ts';
import type { DecodedIdToken } from 'firebase-admin/auth';

export type ApiRepositories = typeof defaultRepos;

export interface ApiRouteOptions {
  repos?: ApiRepositories;
  verifyFirebaseToken?: (token: string) => Promise<DecodedIdToken>;
  rateLimiter?: AuthRateLimiter;
  sessionTtlMs?: number;
  paymentAdapters?: PaymentAdapterRegistry;
  hardwareRegistry?: HardwareDeviceRegistry;
}

export async function registerApiRoutes(
  app: FastifyInstance,
  options: ApiRouteOptions = {}
): Promise<void> {
  const repos = options.repos ?? defaultRepos;
  const rateLimiter = options.rateLimiter ?? new AuthRateLimiter();
  const ipLoginRateLimiter = new AuthRateLimiter(25, 15 * 60 * 1000);
  const refundOverrideLimiter = new AuthRateLimiter(5, 10 * 60 * 1000);
  const paymentAdapters = options.paymentAdapters ?? createDefaultPaymentAdapterRegistry();
  const hardwareRegistry = options.hardwareRegistry ?? createDefaultHardwareDeviceRegistry();
  const resolveSessionTtlMs = () => options.sessionTtlMs ?? getSessionTtlMs();

  // Baseline HTTP security headers (iframe-compatible for preview runtime)
  app.addHook('onSend', async (request, reply, payload) => {
    if (!reply.getHeader('x-content-type-options')) {
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (!reply.getHeader('referrer-policy')) {
      reply.header('Referrer-Policy', 'no-referrer');
    }
    if (!reply.getHeader('permissions-policy')) {
      reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    if (
      request.url.startsWith('/api/') &&
      !request.url.startsWith('/api/uploads/product-images/') &&
      !reply.getHeader('cache-control')
    ) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // Centralized 500 sanitizer so no route catch block can leak raw SQL errors or internals
  // (preserves structured 503 service-unavailable payloads such as printer PAPER_OUT diagnostics)
  app.addHook('preSerialization', async (request, reply, payload) => {
    if (
      reply.statusCode === 500 &&
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload)
    ) {
      const rec = payload as Record<string, unknown>;
      request.log.error(
        { statusCode: reply.statusCode, originalError: rec.error },
        'Sanitized 500 API error response'
      );
      return {
        error: 'An internal server error occurred.',
        code: typeof rec.code === 'string' ? rec.code : 'INTERNAL_SERVER_ERROR',
      };
    }
    return payload;
  });

  // Global error handler ensures unhandled errors never leak SQL schemas or stack traces
  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 500) {
      request.log.error(error, 'Unhandled API server error');
      return reply.code(500).send({
        error: 'An internal server error occurred.',
        code: 'INTERNAL_SERVER_ERROR',
      });
    }
    return reply.code(statusCode).send({
      error: error instanceof Error ? error.message : 'Request failed',
      code: (error as { code?: string }).code ?? 'REQUEST_ERROR',
    });
  });

  const { requireAuth, requireAuthAllowPasswordChange, requirePermission } = createAuthGuards({
    findSessionByTokenHash: repos.findSessionByTokenHash,
    syncAuthenticatedStaff: repos.syncAuthenticatedStaff,
    recordActivityLog: repos.recordActivityLog,
    verifyFirebaseToken: options.verifyFirebaseToken,
  });

  // ---------------------------------------------------------------------------
  // Public Health & First-Owner Setup Status (no sensitive user/DB details)
  // ---------------------------------------------------------------------------
  app.get('/api/health', async () => {
    return { status: 'ok', service: 'retailflow-pos' };
  });

  app.get('/api/auth/setup-status', async (_request, reply) => {
    try {
      const ownerExists = await repos.hasActiveOwner();
      return { requiresOwnerSetup: !ownerExists };
    } catch (error) {
      console.error('Setup status lookup failed:', error);
      return reply.code(500).send({ error: 'Unable to check setup status.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Requirement 9: Secure One-Time First-Owner Setup (locks once claimed)
  // ---------------------------------------------------------------------------
  app.post('/api/auth/setup-owner', async (request, reply) => {
    const limit = rateLimiter.checkAndConsume(`setup:${request.ip}`);
    if (!limit.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(limit.retryAfterSec))
        .send({ error: 'Too many setup attempts. Please wait and try again.' });
    }

    const parsed = ownerSetupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid owner setup payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const ownerExists = await repos.hasActiveOwner();
      if (ownerExists) {
        return reply.code(409).send({
          error: 'Initial owner setup has already been completed.',
          code: 'OWNER_ALREADY_EXISTS',
        });
      }

      const passwordHash = await hashPassword(parsed.data.password);
      const owner = await repos.createFirstOwner({
        uid: generateStaffUid(),
        email: parsed.data.email,
        displayName: parsed.data.displayName,
        passwordHash,
        shopName: parsed.data.shopName,
        preferredLocale: parsed.data.preferredLocale,
      });

      if (!owner) {
        return reply.code(409).send({
          error: 'Initial owner setup has already been completed.',
          code: 'OWNER_ALREADY_EXISTS',
        });
      }

      const shop = await repos.ensureShopBootstrap();
      const defaultTerminal = await repos.findTerminalByCode('TERM-01');
      const { rawToken, tokenHash } = generateSessionToken();
      const expiresAt = new Date(Date.now() + resolveSessionTtlMs());

      const session = await repos.createStaffSession({
        staffUserId: owner.id,
        terminalId: defaultTerminal?.id ?? null,
        tokenHash,
        expiresAt,
        userAgent: String(request.headers['user-agent'] ?? ''),
        ipAddress: request.ip,
      });

      await repos.recordActivityLog({
        shopId: shop.id,
        actorStaffId: owner.id,
        actorEmail: owner.email,
        actorRole: owner.role,
        action: 'owner.setup',
        targetType: 'staff',
        targetId: String(owner.id),
        metadata: { terminalCode: defaultTerminal?.code ?? null },
        ipAddress: request.ip,
      });

      return reply.code(201).send({
        token: rawToken,
        session,
        staff: owner,
        shop,
        permissions: getPermissionsForRole(owner.role),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to complete owner setup';
      return reply.code(500).send({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // Requirement 1 & 5: Secure Staff Login / Logout with Session Expiry
  // ---------------------------------------------------------------------------
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = staffLoginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid login credentials format',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const rateKey = `login:${request.ip}:${parsed.data.email}`;
    const ipRateKey = `login-ip:${request.ip}`;
    const limit = rateLimiter.checkAndConsume(rateKey);
    const ipLimit = ipLoginRateLimiter.checkAndConsume(ipRateKey);
    if (!limit.allowed || !ipLimit.allowed) {
      const retryAfter = Math.max(limit.retryAfterSec, ipLimit.retryAfterSec);
      return reply
        .code(429)
        .header('Retry-After', String(retryAfter))
        .send({
          error: 'Too many sign-in attempts. Please try again later.',
          code: 'RATE_LIMITED',
        });
    }

    try {
      const account = await repos.findStaffAuthByEmail(parsed.data.email);
      if (!account || !account.passwordHash) {
        await repos.recordActivityLog({
          actorEmail: parsed.data.email,
          action: 'auth.login_failed',
          targetType: 'auth',
          metadata: { reason: 'invalid_credentials' },
          ipAddress: request.ip,
        });
        return reply.code(401).send({
          error: 'Invalid email or password',
          code: 'INVALID_CREDENTIALS',
        });
      }

      if (!account.staff.isActive) {
        await repos.recordActivityLog({
          shopId: account.staff.shopId,
          actorStaffId: account.staff.id,
          actorEmail: account.staff.email,
          actorRole: account.staff.role,
          action: 'auth.login_blocked_deactivated',
          targetType: 'staff',
          targetId: String(account.staff.id),
          ipAddress: request.ip,
        });
        return reply.code(403).send({
          error: 'This staff account has been deactivated. Contact the shop owner.',
          code: 'ACCOUNT_DEACTIVATED',
        });
      }

      const valid = await verifyPassword(parsed.data.password, account.passwordHash);
      if (!valid) {
        await repos.recordActivityLog({
          shopId: account.staff.shopId,
          actorStaffId: account.staff.id,
          actorEmail: account.staff.email,
          actorRole: account.staff.role,
          action: 'auth.login_failed',
          targetType: 'staff',
          targetId: String(account.staff.id),
          metadata: { reason: 'wrong_password' },
          ipAddress: request.ip,
        });
        return reply.code(401).send({
          error: 'Invalid email or password',
          code: 'INVALID_CREDENTIALS',
        });
      }

      rateLimiter.reset(rateKey);
      ipLoginRateLimiter.reset(ipRateKey);

      const shop = await repos.ensureShopBootstrap();
      const terminal = parsed.data.terminalCode
        ? await repos.findTerminalByCode(parsed.data.terminalCode)
        : await repos.findTerminalByCode('TERM-01');

      if (parsed.data.terminalCode && (!terminal || terminal.status !== 'active')) {
        return reply.code(400).send({
          error: 'Selected checkout terminal is unavailable or inactive.',
          code: 'INVALID_TERMINAL',
        });
      }

      const { rawToken, tokenHash } = generateSessionToken();
      const expiresAt = new Date(Date.now() + resolveSessionTtlMs());

      const session = await repos.createStaffSession({
        staffUserId: account.staff.id,
        terminalId: terminal?.id ?? null,
        tokenHash,
        expiresAt,
        userAgent: String(request.headers['user-agent'] ?? ''),
        ipAddress: request.ip,
      });

      await repos.recordActivityLog({
        shopId: shop.id,
        actorStaffId: account.staff.id,
        actorEmail: account.staff.email,
        actorRole: account.staff.role,
        action: 'auth.login',
        targetType: 'session',
        targetId: String(session.id),
        metadata: { terminalCode: terminal?.code ?? null },
        ipAddress: request.ip,
      });

      return {
        token: rawToken,
        session,
        staff: account.staff,
        shop,
        permissions: getPermissionsForRole(account.staff.role),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Sign-in failed';
      return reply.code(500).send({ error: message });
    }
  });

  app.post('/api/auth/logout', { preHandler: [requireAuthAllowPasswordChange] }, async (request) => {
    const staff = request.staffUser!;
    if (request.sessionTokenHash) {
      await repos.revokeSessionByTokenHash(request.sessionTokenHash);
    }

    await repos.recordActivityLog({
      shopId: staff.shopId,
      actorStaffId: staff.id,
      actorEmail: staff.email,
      actorRole: staff.role,
      action: 'auth.logout',
      targetType: 'session',
      targetId: String(request.sessionInfo?.id ?? ''),
      ipAddress: request.ip,
    });

    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // Requirement 2: Password Reset & Authenticated Password Change
  // ---------------------------------------------------------------------------
  app.post('/api/auth/password-reset/request', async (request, reply) => {
    const limit = rateLimiter.checkAndConsume(`reset-req:${request.ip}`);
    if (!limit.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(limit.retryAfterSec))
        .send({ error: 'Too many password reset requests. Please try again later.' });
    }

    const parsed = passwordResetRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Enter a valid email address.' });
    }

    try {
      const found = await repos.findStaffAuthByEmail(parsed.data.email);
      if (found && found.staff.isActive) {
        await repos.recordActivityLog({
          shopId: found.staff.shopId,
          actorStaffId: found.staff.id,
          actorEmail: found.staff.email,
          actorRole: found.staff.role,
          action: 'auth.password_reset_requested',
          targetType: 'staff',
          targetId: String(found.staff.id),
          ipAddress: request.ip,
        });
      }
      // Generic response prevents account enumeration
      return {
        accepted: true,
        message:
          'If an active staff account matches this email, the request has been recorded for the shop owner to issue a one-time reset code.',
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to process reset request';
      return reply.code(500).send({ error: message });
    }
  });

  app.post('/api/auth/password-reset/confirm', async (request, reply) => {
    const limit = rateLimiter.checkAndConsume(`reset-confirm:${request.ip}`);
    if (!limit.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(limit.retryAfterSec))
        .send({ error: 'Too many reset attempts. Please wait and try again.' });
    }

    const parsed = passwordResetConfirmSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Invalid reset code or password does not meet strength requirements.',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    try {
      const tokenHash = hashOpaqueToken(parsed.data.token);
      const newHash = await hashPassword(parsed.data.newPassword);
      const staff = await repos.consumePasswordResetToken(tokenHash, newHash);

      if (!staff) {
        return reply.code(400).send({
          error: 'Reset code is invalid, already used, or expired.',
          code: 'INVALID_RESET_TOKEN',
        });
      }

      await repos.recordActivityLog({
        shopId: staff.shopId,
        actorStaffId: staff.id,
        actorEmail: staff.email,
        actorRole: staff.role,
        action: 'auth.password_reset_completed',
        targetType: 'staff',
        targetId: String(staff.id),
        ipAddress: request.ip,
      });

      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Password reset failed';
      return reply.code(500).send({ error: message });
    }
  });

  app.post(
    '/api/auth/change-password',
    { preHandler: [requireAuthAllowPasswordChange] },
    async (request, reply) => {
      const parsed = changePasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid password change request',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      if (parsed.data.newPassword === parsed.data.currentPassword) {
        return reply.code(400).send({
          error: 'New password must be different from the current password.',
          code: 'PASSWORD_REUSE_NOT_ALLOWED',
        });
      }

      const actor = request.staffUser!;
      try {
        const current = await repos.findStaffAuthById(actor.id);
        if (!current || !current.passwordHash) {
          return reply.code(400).send({
            error: 'Password sign-in is not configured for this account.',
          });
        }

        const matches = await verifyPassword(parsed.data.currentPassword, current.passwordHash);
        if (!matches) {
          return reply.code(401).send({ error: 'Current password is incorrect.' });
        }

      const nextHash = await hashPassword(parsed.data.newPassword);
      await repos.updateStaffPassword(actor.id, nextHash, false);
      // Invalidate all other sessions for this staff member immediately after password rotation
      await repos.revokeOtherStaffSessions(actor.id, request.sessionTokenHash);

      await repos.recordActivityLog({
        shopId: actor.shopId,
        actorStaffId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'auth.password_changed',
        targetType: 'staff',
        targetId: String(actor.id),
        ipAddress: request.ip,
      });

      return { ok: true };
    } catch (error) {
      console.error('Password change failed:', error);
      return reply.code(500).send({ error: 'Unable to change password.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Session Profile & Permissions
  // ---------------------------------------------------------------------------
  app.get('/api/me', { preHandler: [requireAuthAllowPasswordChange] }, async (request, reply) => {
    try {
      const shop = await repos.ensureShopBootstrap();
      const staff = request.staffUser!;
      return {
        staff,
        shop,
        session: request.sessionInfo ?? null,
        permissions: getPermissionsForRole(staff.role),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load profile';
      return reply.code(500).send({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // Dashboard (OWNER + MANAGER only; CASHIER denied on backend)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/dashboard',
    { preHandler: [requireAuth, requirePermission('dashboard:view')] },
    async (_request, reply) => {
      try {
        return await repos.getDashboardSummary();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load dashboard';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Shop Configuration (Read: authenticated; Update: OWNER only)
  // ---------------------------------------------------------------------------
  app.get('/api/shop', { preHandler: [requireAuth] }, async (_request, reply) => {
    try {
      return await repos.ensureShopBootstrap();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load shop';
      return reply.code(500).send({ error: message });
    }
  });

  app.put(
    '/api/shop',
    { preHandler: [requireAuth, requirePermission('shop:update')] },
    async (request, reply) => {
      const parsed = shopUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid shop configuration payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        const updated = await repos.updateShopProfile(parsed.data);
        const actor = request.staffUser!;
        await repos.recordActivityLog({
          shopId: updated.id,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'shop.updated',
          targetType: 'shop',
          targetId: String(updated.id),
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to update shop';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Requirement 7: Checkout Terminals (Read: all roles; Register/Manage: OWNER)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/terminals',
    { preHandler: [requireAuth, requirePermission('terminals:view')] },
    async (_request, reply) => {
      try {
        return await repos.listTerminals();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load terminals';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/terminals',
    { preHandler: [requireAuth, requirePermission('terminals:register')] },
    async (request, reply) => {
      const parsed = terminalCreateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid terminal payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        const created = await repos.createTerminal(parsed.data);
        const actor = request.staffUser!;
        await repos.recordActivityLog({
          shopId: created.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'terminal.registered',
          targetType: 'terminal',
          targetId: created.code,
          metadata: { name: created.name },
          ipAddress: request.ip,
        });
        return reply.code(201).send(created);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to create terminal';
        return reply.code(409).send({ error: message });
      }
    }
  );

  app.patch(
    '/api/terminals/:id/status',
    { preHandler: [requireAuth, requirePermission('terminals:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = terminalStatusSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid terminal status request' });
      }
      try {
        const updated = await repos.updateTerminalStatus(idParsed.data, bodyParsed.data.status);
        if (!updated) {
          return reply.code(404).send({ error: 'Terminal not found' });
        }
        const actor = request.staffUser!;
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'terminal.status_updated',
          targetType: 'terminal',
          targetId: updated.code,
          metadata: { status: updated.status },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to update terminal';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.patch(
    '/api/terminals/:id/devices',
    { preHandler: [requireAuth, requirePermission('terminals:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = terminalDevicesUpdateSchema.safeParse(request.body ?? {});
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid terminal device registration payload',
          details: bodyParsed.success ? undefined : bodyParsed.error.flatten().fieldErrors,
        });
      }
      try {
        const updated = await repos.updateTerminalDevices(idParsed.data, bodyParsed.data);
        if (!updated) {
          return reply.code(404).send({ error: 'Terminal not found' });
        }
        const actor = request.staffUser!;
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'terminal.devices_updated',
          targetType: 'terminal',
          targetId: updated.code,
          metadata: {
            assignedPrinterAdapterId: updated.deviceRegistration?.assignedPrinterAdapterId ?? null,
            assignedPrinterName: updated.deviceRegistration?.assignedPrinterName ?? null,
            cashDrawerAdapterId: updated.deviceRegistration?.cashDrawerAdapterId ?? null,
            cashDrawerEnabled: updated.deviceRegistration?.cashDrawerEnabled ?? false,
            cardAdapterId: updated.deviceRegistration?.cardAdapterId ?? 'external_bank_terminal',
          },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Unable to update terminal device registrations';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Requirement 3 & 4: Staff Management (View: OWNER + MANAGER; Manage: OWNER)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/staff',
    { preHandler: [requireAuth, requirePermission('staff:view')] },
    async (_request, reply) => {
      try {
        return await repos.listStaff();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load staff';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/staff',
    { preHandler: [requireAuth, requirePermission('staff:manage')] },
    async (request, reply) => {
      const parsed = createStaffSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid staff creation payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      try {
        const passwordHash = await hashPassword(parsed.data.temporaryPassword);
        const created = await repos.createStaffAccount({
          uid: generateStaffUid(),
          email: parsed.data.email,
          displayName: parsed.data.displayName,
          role: parsed.data.role,
          preferredLocale: parsed.data.preferredLocale,
          passwordHash,
          mustChangePassword: true,
        });

        const actor = request.staffUser!;
        await repos.recordActivityLog({
          shopId: created.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'staff.created',
          targetType: 'staff',
          targetId: String(created.id),
          metadata: { email: created.email, role: created.role },
          ipAddress: request.ip,
        });

        return reply.code(201).send(created);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to create staff account';
        return reply.code(409).send({ error: message });
      }
    }
  );

  app.patch(
    '/api/staff/:id/role',
    { preHandler: [requireAuth, requirePermission('staff:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = staffRoleSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid staff role request' });
      }

      const actor = request.staffUser!;
      try {
        const target = await repos.findStaffById(idParsed.data);
        if (!target) {
          return reply.code(404).send({ error: 'Staff member not found' });
        }

        if (target.role === 'owner' && bodyParsed.data.role !== 'owner') {
          const ownersCount = await repos.countActiveOwners();
          if (ownersCount <= 1) {
            return reply.code(400).send({
              error: 'Cannot demote the last active shop owner.',
              code: 'LAST_OWNER_PROTECTED',
            });
          }
        }

        const updated = await repos.updateStaffRole(idParsed.data, bodyParsed.data.role);
        if (!updated) {
          return reply.code(404).send({ error: 'Staff member not found' });
        }

        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'staff.role_updated',
          targetType: 'staff',
          targetId: String(updated.id),
          metadata: { previousRole: target.role, nextRole: updated.role },
          ipAddress: request.ip,
        });

        return updated;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to update role';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.patch(
    '/api/staff/:id/status',
    { preHandler: [requireAuth, requirePermission('staff:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = staffStatusSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid staff status request' });
      }

      const actor = request.staffUser!;
      try {
        const target = await repos.findStaffById(idParsed.data);
        if (!target) {
          return reply.code(404).send({ error: 'Staff member not found' });
        }

        if (!bodyParsed.data.isActive) {
          if (target.id === actor.id) {
            return reply.code(400).send({
              error: 'You cannot deactivate your own active account.',
              code: 'SELF_DEACTIVATION_BLOCKED',
            });
          }
          if (target.role === 'owner') {
            const ownersCount = await repos.countActiveOwners();
            if (ownersCount <= 1) {
              return reply.code(400).send({
                error: 'Cannot deactivate the last active shop owner.',
                code: 'LAST_OWNER_PROTECTED',
              });
            }
          }
        }

        const updated = await repos.setStaffActiveState(idParsed.data, bodyParsed.data.isActive);
        if (!updated) {
          return reply.code(404).send({ error: 'Staff member not found' });
        }

        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: bodyParsed.data.isActive ? 'staff.reactivated' : 'staff.deactivated',
          targetType: 'staff',
          targetId: String(updated.id),
          metadata: { email: updated.email },
          ipAddress: request.ip,
        });

        return updated;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to update staff status';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // Owner issues a single-use expiring password reset code for a staff member
  app.post(
    '/api/staff/:id/reset-token',
    { preHandler: [requireAuth, requirePermission('staff:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid staff ID' });
      }

      const actor = request.staffUser!;
      try {
        const target = await repos.findStaffById(idParsed.data);
        if (!target) {
          return reply.code(404).send({ error: 'Staff member not found' });
        }
        if (!target.isActive) {
          return reply.code(400).send({
            error: 'Reactivate this staff member before issuing a password reset code.',
          });
        }

        const { rawToken, tokenHash } = generateResetToken();
        const expiresAt = new Date(Date.now() + getResetTokenTtlMs());
        const stored = await repos.storePasswordResetToken({
          staffUserId: target.id,
          issuedByStaffId: actor.id,
          tokenHash,
          expiresAt,
        });

        await repos.recordActivityLog({
          shopId: target.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'staff.reset_token_issued',
          targetType: 'staff',
          targetId: String(target.id),
          metadata: { targetEmail: target.email, expiresAt: stored.expiresAt },
          ipAddress: request.ip,
        });

        return reply.code(201).send({
          staffId: target.id,
          email: target.email,
          resetToken: rawToken,
          expiresAt: stored.expiresAt,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to issue reset token';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Requirement 6: User Activity Logs (OWNER: all logs; MANAGER/CASHIER: own)
  // ---------------------------------------------------------------------------
  app.get('/api/activity-logs', { preHandler: [requireAuth] }, async (request, reply) => {
    const actor = request.staffUser!;
    const query = request.query as { limit?: string };
    const limit = query.limit ? Number.parseInt(query.limit, 10) : 50;

    try {
      const canViewAll = actor.role === 'owner';
      const logs = await repos.listActivityLogs({
        limit: Number.isFinite(limit) ? limit : 50,
        actorStaffId: canViewAll ? undefined : actor.id,
      });
      return {
        scope: canViewAll ? 'all' : 'self',
        items: logs,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load activity logs';
      return reply.code(500).send({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // Product Catalog (Read: all roles; Write: OWNER + MANAGER; CASHIER denied)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/products',
    { preHandler: [requireAuth, requirePermission('products:read')] },
    async (_request, reply) => {
      try {
        return await repos.listProducts();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load products';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/products/paginated',
    { preHandler: [requireAuth, requirePermission('products:read')] },
    async (request, reply) => {
      const q = request.query as {
        search?: string;
        category?: string;
        subcategory?: string;
        supplierId?: string;
        status?: 'all' | 'active' | 'inactive';
        stockFilter?: 'all' | 'low' | 'out' | 'damaged';
        page?: string;
        pageSize?: string;
      };
      try {
        return await repos.listProductsPaginated({
          search: q.search,
          category: q.category,
          subcategory: q.subcategory,
          supplierId: q.supplierId ? Number.parseInt(q.supplierId, 10) : undefined,
          status: q.status,
          stockFilter: q.stockFilter,
          page: q.page ? Number.parseInt(q.page, 10) : 1,
          pageSize: q.pageSize ? Number.parseInt(q.pageSize, 10) : 20,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load products';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/products/export',
    { preHandler: [requireAuth, requirePermission('products:read')] },
    async (_request, reply) => {
      try {
        const allProducts = await repos.listProducts();
        const csv = serializeProductsToCsv(allProducts);
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', 'attachment; filename="retailflow-products.csv"')
          .header('X-Content-Type-Options', 'nosniff')
          .send(csv);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to export CSV';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/products/import',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const parsed = csvImportSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid CSV import payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const validation = parseAndValidateProductsCsv(parsed.data.csvText);
      if (validation.rows.length === 0) {
        return reply.code(400).send({
          error: validation.errors[0]?.message ?? 'No valid product rows found in CSV.',
          errors: validation.errors,
        });
      }

      const actor = request.staffUser!;
      try {
        const result = await repos.importProductsBatch(
          validation.rows,
          parsed.data.updateExistingBySku,
          { staffId: actor.id, email: actor.email }
        );
        const combinedErrors = [...validation.errors, ...result.errors];

        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'products.csv_imported',
          targetType: 'catalog',
          targetId: 'csv',
          metadata: {
            importedCount: result.importedCount,
            updatedCount: result.updatedCount,
            skippedCount: result.skippedCount + validation.errors.length,
          },
          ipAddress: request.ip,
        });

        return reply.code(200).send({
          importedCount: result.importedCount,
          updatedCount: result.updatedCount,
          skippedCount: result.skippedCount + validation.errors.length,
          errors: combinedErrors,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to import products';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/products',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const parsed = productInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid product payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const created = await repos.createProductWithDetails(parsed.data, {
          staffId: actor.id,
          email: actor.email,
        });
        await repos.recordActivityLog({
          shopId: created.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'product.created',
          targetType: 'product',
          targetId: created.sku,
          metadata: { productId: created.id, name: created.name },
          ipAddress: request.ip,
        });
        return reply.code(201).send(created);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to create product';
        return reply.code(409).send({ error: message });
      }
    }
  );

  app.put(
    '/api/products/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = productInputSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid product update request',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const updated = await repos.updateProductWithDetails(idParsed.data, bodyParsed.data, {
          staffId: actor.id,
          email: actor.email,
        });
        if (!updated) {
          return reply.code(404).send({ error: 'Product not found' });
        }
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'product.updated',
          targetType: 'product',
          targetId: updated.sku,
          metadata: { productId: updated.id },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to update product';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.delete(
    '/api/products/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid product ID' });
      }
      const actor = request.staffUser!;
      try {
        const deleted = await repos.deleteProduct(idParsed.data);
        if (!deleted) {
          return reply.code(404).send({ error: 'Product not found' });
        }
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'product.deleted',
          targetType: 'product',
          targetId: String(idParsed.data),
          ipAddress: request.ip,
        });
        return reply.code(204).send();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to delete product';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Product Image Uploads (Magic-byte validated PNG/JPEG/WebP, 2 MB cap)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/uploads/product-images',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const parsed = imageUploadSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid image payload.' });
      }
      try {
        const saved = await saveProductImageBase64(parsed.data.imageData);
        return reply.code(201).send(saved);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Image upload failed.';
        return reply.code(400).send({ error: message });
      }
    }
  );

  app.get('/api/uploads/product-images/:filename', async (request, reply) => {
    const params = request.params as { filename?: string };
    const found = params.filename ? await readProductImage(params.filename) : null;
    if (!found) {
      return reply.code(404).send({ error: 'Image not found' });
    }
    return reply
      .header('Content-Type', found.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .send(found.buffer);
  });

  // ---------------------------------------------------------------------------
  // Categories & Subcategories Management
  // ---------------------------------------------------------------------------
  app.get(
    '/api/categories',
    { preHandler: [requireAuth, requirePermission('products:read')] },
    async (_request, reply) => {
      try {
        return await repos.listCategories();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load categories';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/categories',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const parsed = categoryInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid category payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        const created = await repos.createCategory(parsed.data);
        return reply.code(201).send(created);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to create category';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.put(
    '/api/categories/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = categoryInputSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid category update payload' });
      }
      try {
        const updated = await repos.updateCategory(idParsed.data, bodyParsed.data);
        if (!updated) return reply.code(404).send({ error: 'Category not found' });
        return updated;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to update category';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.delete(
    '/api/categories/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) return reply.code(400).send({ error: 'Invalid category ID' });
      try {
        const deleted = await repos.deleteCategory(idParsed.data);
        if (!deleted) return reply.code(404).send({ error: 'Category not found' });
        return reply.code(204).send();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to delete category';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Suppliers Management
  // ---------------------------------------------------------------------------
  app.get(
    '/api/suppliers',
    { preHandler: [requireAuth, requirePermission('products:read')] },
    async (_request, reply) => {
      try {
        return await repos.listSuppliers();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load suppliers';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/suppliers',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const parsed = supplierInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid supplier payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        const created = await repos.createSupplier(parsed.data);
        return reply.code(201).send(created);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to create supplier';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.put(
    '/api/suppliers/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = supplierInputSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid supplier update payload' });
      }
      try {
        const updated = await repos.updateSupplier(idParsed.data, bodyParsed.data);
        if (!updated) return reply.code(404).send({ error: 'Supplier not found' });
        return updated;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to update supplier';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.delete(
    '/api/suppliers/:id',
    { preHandler: [requireAuth, requirePermission('products:write')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) return reply.code(400).send({ error: 'Invalid supplier ID' });
      try {
        const deleted = await repos.deleteSupplier(idParsed.data);
        if (!deleted) return reply.code(404).send({ error: 'Supplier not found' });
        return reply.code(204).send();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to delete supplier';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Atomic Inventory Management: Movements, Damaged Goods, Stock Counts & Valuation
  // ---------------------------------------------------------------------------
  app.get(
    '/api/inventory/valuation',
    { preHandler: [requireAuth, requirePermission('inventory:manage')] },
    async (_request, reply) => {
      try {
        return await repos.getStockValuation();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to calculate valuation';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/inventory/movements',
    { preHandler: [requireAuth, requirePermission('inventory:manage')] },
    async (request, reply) => {
      const q = request.query as {
        productId?: string;
        movementType?: string;
        page?: string;
        pageSize?: string;
      };
      try {
        return await repos.listStockMovements({
          productId: q.productId ? Number.parseInt(q.productId, 10) : undefined,
          movementType: q.movementType,
          page: q.page ? Number.parseInt(q.page, 10) : 1,
          pageSize: q.pageSize ? Number.parseInt(q.pageSize, 10) : 25,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load stock movement history';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/inventory/movements',
    { preHandler: [requireAuth, requirePermission('inventory:manage')] },
    async (request, reply) => {
      const parsed = stockMovementInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid stock movement payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const result = await repos.recordStockMovement(parsed.data, {
          staffId: actor.id,
          email: actor.email,
        });
        await repos.recordActivityLog({
          shopId: result.product.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: `inventory.${parsed.data.movementType}`,
          targetType: 'product',
          targetId: result.product.sku,
          metadata: {
            delta: result.movement.quantityDelta,
            before: result.movement.quantityBefore,
            after: result.movement.quantityAfter,
            reason: result.movement.reason,
          },
          ipAddress: request.ip,
        });
        return reply.code(201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to record stock movement';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/inventory/counts',
    { preHandler: [requireAuth, requirePermission('inventory:manage')] },
    async (_request, reply) => {
      try {
        return await repos.listStockCounts(25);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load stock counts';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/inventory/counts',
    { preHandler: [requireAuth, requirePermission('inventory:manage')] },
    async (request, reply) => {
      const parsed = stockCountInputSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid stock count payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const count = await repos.submitStockCount(parsed.data, {
          staffId: actor.id,
          email: actor.email,
        });
        await repos.recordActivityLog({
          shopId: count.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'inventory.stock_count',
          targetType: 'stock_count',
          targetId: count.referenceCode,
          metadata: {
            itemsCounted: count.totalItemsCounted,
            varianceUnits: count.totalVarianceUnits,
          },
          ipAddress: request.ip,
        });
        return reply.code(201).send(count);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to save stock count';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // POS Checkout Engine, Payment Adapters, Suspended Carts & Sales History
  // ---------------------------------------------------------------------------
  app.get(
    '/api/pos/adapters',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async () => {
      return paymentAdapters.listAdapterInfo();
    }
  );

  app.get(
    '/api/sales/suspended',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (_request, reply) => {
      try {
        return await repos.listSuspendedSales();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load suspended carts';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/suspended',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const parsed = suspendSaleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid suspended cart payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const created = await repos.createSuspendedSale(parsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });
        await repos.recordActivityLog({
          shopId: created.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'sale.suspended',
          targetType: 'suspended_sale',
          targetId: created.referenceCode,
          metadata: { itemCount: created.items.length, subtotalCents: created.subtotalCents },
          ipAddress: request.ip,
        });
        return reply.code(201).send(created);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to suspend cart';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/suspended/:id/resume',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid suspended sale ID' });
      }
      try {
        const resumed = await repos.resumeSuspendedSale(idParsed.data);
        if (!resumed) {
          return reply.code(404).send({ error: 'Suspended cart not found or already resumed' });
        }
        return resumed;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to resume cart';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.delete(
    '/api/sales/suspended/:id',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid suspended sale ID' });
      }
      try {
        const discarded = await repos.discardSuspendedSale(idParsed.data);
        if (!discarded) {
          return reply.code(404).send({ error: 'Suspended cart not found' });
        }
        return reply.code(204).send();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to discard cart';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/sales',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const actor = request.staffUser!;
      const q = request.query as {
        search?: string;
        status?: string;
        paymentMethod?: string;
        terminalId?: string;
        staffUserId?: string;
        dateFrom?: string;
        dateTo?: string;
        page?: string;
        pageSize?: string;
      };
      const canViewAllSales = hasPermission(actor.role, 'sales:view');
      const requestedStaffId = q.staffUserId ? Number.parseInt(q.staffUserId, 10) : undefined;
      try {
        const result = await repos.listSalesPaginated({
          search: q.search,
          status: q.status,
          paymentMethod: q.paymentMethod,
          terminalId: q.terminalId ? Number.parseInt(q.terminalId, 10) : undefined,
          staffUserId: canViewAllSales
            ? Number.isFinite(requestedStaffId)
              ? requestedStaffId
              : undefined
            : actor.id,
          dateFrom: q.dateFrom,
          dateTo: q.dateTo,
          page: q.page ? Number.parseInt(q.page, 10) : 1,
          pageSize: q.pageSize ? Number.parseInt(q.pageSize, 10) : 20,
        });
        const enrichedItems = await repos.attachRefundSummariesToSales(result.items);
        return {
          ...result,
          items: enrichedItems,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load sales history';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales',
    { preHandler: [requireAuth, requirePermission('sales:create_own')] },
    async (request, reply) => {
      const parsed = createSaleDraftSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid sale draft payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const result = await repos.createOrGetSaleDraft(parsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });
        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to create sale draft';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/sales/:id',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid sale ID' });
      }
      const actor = request.staffUser!;
      try {
        const sale = await repos.getSaleById(idParsed.data);
        if (!sale) {
          return reply.code(404).send({ error: 'Sale not found' });
        }
        if (!hasPermission(actor.role, 'sales:view') && sale.staffUserId !== actor.id) {
          return reply.code(403).send({
            error: 'You do not have permission to view another cashier’s transaction.',
            code: 'PERMISSION_DENIED',
          });
        }
        const [enriched] = await repos.attachRefundSummariesToSales([sale]);
        return enriched;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load sale';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/:id/payments',
    { preHandler: [requireAuth, requirePermission('sales:create_own')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = addSalePaymentSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid payment payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const existingSale = await repos.getSaleById(idParsed.data);
        if (!existingSale) {
          return reply.code(404).send({ error: 'Sale not found' });
        }
        if (!hasPermission(actor.role, 'sales:view') && existingSale.staffUserId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only process payments for your own active checkout ticket.',
            code: 'PERMISSION_DENIED',
          });
        }

        const result = await repos.recordSalePayment(
          idParsed.data,
          bodyParsed.data,
          {
            staffId: actor.id,
            displayName: actor.displayName,
            email: actor.email,
            terminalId: request.sessionInfo?.terminalId ?? null,
          },
          paymentAdapters
        );

        if (!result.idempotentReplay && result.payment.status !== 'approved') {
          await repos.recordActivityLog({
            shopId: result.sale.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: `payment.${result.payment.status}`,
            targetType: 'sale',
            targetId: result.sale.saleNumber,
            metadata: {
              paymentId: result.payment.id,
              method: result.payment.method,
              adapterId: result.payment.adapterId,
              amountCents: result.payment.amountCents,
              providerReference: result.payment.providerReference,
            },
            ipAddress: request.ip,
          });
        }

        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to record payment';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/:id/payments/:paymentId/reconcile',
    { preHandler: [requireAuth, requirePermission('sales:create_own')] },
    async (request, reply) => {
      const params = request.params as { id?: string; paymentId?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const paymentIdParsed = positiveIntParamSchema.safeParse(params.paymentId);
      const bodyParsed = reconcileSalePaymentSchema.safeParse(request.body);
      if (!idParsed.success || !paymentIdParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid payment reconciliation request',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const existingSale = await repos.getSaleById(idParsed.data);
        if (!existingSale) {
          return reply.code(404).send({ error: 'Sale not found' });
        }
        if (!hasPermission(actor.role, 'sales:view') && existingSale.staffUserId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only reconcile payments on your own active checkout ticket.',
            code: 'PERMISSION_DENIED',
          });
        }

        const result = await repos.reconcileSalePayment(
          idParsed.data,
          paymentIdParsed.data,
          bodyParsed.data,
          {
            staffId: actor.id,
            displayName: actor.displayName,
            email: actor.email,
            terminalId: request.sessionInfo?.terminalId ?? null,
          },
          paymentAdapters
        );

        await repos.recordActivityLog({
          shopId: result.sale.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: `payment.reconciled_${result.payment.status}`,
          targetType: 'sale',
          targetId: result.sale.saleNumber,
          metadata: {
            paymentId: result.payment.id,
            action: bodyParsed.data.action,
            providerReference: result.payment.providerReference,
          },
          ipAddress: request.ip,
        });

        return result;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to reconcile payment';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/:id/confirm',
    { preHandler: [requireAuth, requirePermission('sales:create_own')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid sale ID' });
      }
      const actor = request.staffUser!;
      try {
        const existingSale = await repos.getSaleById(idParsed.data);
        if (!existingSale) {
          return reply.code(404).send({ error: 'Sale not found' });
        }
        if (!hasPermission(actor.role, 'sales:view') && existingSale.staffUserId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only confirm your own active checkout ticket.',
            code: 'PERMISSION_DENIED',
          });
        }

        const result = await repos.confirmSale(idParsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });

        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: result.sale.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'sale.completed',
            targetType: 'sale',
            targetId: result.sale.saleNumber,
            metadata: {
              totalCents: result.sale.totalCents,
              paymentMethod: result.sale.paymentMethod,
              terminalCode: result.sale.terminalCodeSnapshot,
              itemCount: result.sale.items.length,
            },
            ipAddress: request.ip,
          });
        }

        return result;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to complete sale';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sales/:id/cancel',
    { preHandler: [requireAuth, requirePermission('sales:create_own')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = cancelSaleSchema.safeParse(request.body ?? {});
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({ error: 'Invalid cancellation request' });
      }
      const actor = request.staffUser!;
      try {
        const existingSale = await repos.getSaleById(idParsed.data);
        if (!existingSale) {
          return reply.code(404).send({ error: 'Sale not found' });
        }
        if (!hasPermission(actor.role, 'sales:view') && existingSale.staffUserId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only cancel your own uncompleted checkout ticket.',
            code: 'PERMISSION_DENIED',
          });
        }

        const result = await repos.cancelSale(
          idParsed.data,
          bodyParsed.data.reason,
          {
            staffId: actor.id,
            displayName: actor.displayName,
            email: actor.email,
            terminalId: request.sessionInfo?.terminalId ?? null,
          },
          paymentAdapters
        );

        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: result.sale.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'sale.cancelled',
            targetType: 'sale',
            targetId: result.sale.saleNumber,
            metadata: { reason: result.sale.cancellationReason },
            ipAddress: request.ip,
          });
        }

        return result;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to cancel sale';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Hardware Device Abstraction APIs (Authenticated + Trusted Client Guarded)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/hardware/status',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (_request, reply) => {
      try {
        return await hardwareRegistry.getSystemSnapshot();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to inspect hardware status';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/hardware/printer/availability',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const q = request.query as { adapterId?: string };
      try {
        if (q.adapterId) {
          const adapter = hardwareRegistry.getPrinterAdapter(q.adapterId);
          return await adapter.checkAvailability();
        }
        return await hardwareRegistry.listPrinterAvailability();
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to check printer availability';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/hardware/printer/print',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const parsed = hardwarePrintRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid hardware receipt print payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;

      // Enforce cash drawer authorization even when triggered via ESC/POS receipt print
      if (parsed.data.receipt.openCashDrawer && !hasPermission(actor.role, 'cash:manage')) {
        const saleVerification = await verifyCompletedCashSaleForDrawer(
          parsed.data.receipt.saleNumber
        );
        if (!saleVerification.verified) {
          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'hardware.cash_drawer_denied',
            targetType: 'printer',
            targetId: parsed.data.adapterId ?? 'default',
            metadata: {
              via: 'printer_print',
              saleNumber: parsed.data.receipt.saleNumber,
              requiredPermission: 'cash:manage',
              verificationReason: saleVerification.reason,
            },
            ipAddress: request.ip,
          });
          return reply.code(403).send({
            error:
              'Opening the cash drawer during receipt print requires a verified completed cash sale or Manager/Owner authorization (cash:manage).',
            code: 'CASH_DRAWER_PERMISSION_DENIED',
            requiredPermission: 'cash:manage',
          });
        }
      }

      try {
        const adapter = hardwareRegistry.getPrinterAdapter(parsed.data.adapterId);
        const result =
          adapter instanceof SimulatedEscPosPrinterAdapter
            ? await adapter.printReceipt(parsed.data.receipt, parsed.data.simulateFault)
            : await adapter.printReceipt(parsed.data.receipt);

        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: result.ok ? 'hardware.receipt_printed' : 'hardware.receipt_print_failed',
          targetType: 'printer',
          targetId: result.adapterId,
          metadata: {
            saleNumber: parsed.data.receipt.saleNumber,
            mode: result.mode,
            bytesWritten: result.bytesWritten,
            drawerTriggered: result.drawerTriggered,
            errorCode: result.errorCode,
          },
          ipAddress: request.ip,
        });

        return reply.code(result.ok ? 200 : 503).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        console.error('Hardware receipt print error:', error);
        return reply.code(500).send({ error: 'Unable to print receipt.' });
      }
    }
  );

  app.post(
    '/api/hardware/printer/test',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const parsed = hardwareTestPrintSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid hardware test print payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;

      // Diagnostic test prints with cash drawer kick require explicit cash:manage permission
      if (parsed.data.openCashDrawer && !hasPermission(actor.role, 'cash:manage')) {
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'hardware.cash_drawer_denied',
          targetType: 'printer',
          targetId: parsed.data.adapterId ?? 'default',
          metadata: {
            via: 'printer_test',
            requiredPermission: 'cash:manage',
          },
          ipAddress: request.ip,
        });
        return reply.code(403).send({
          error:
            'Triggering the cash drawer during a diagnostic test print requires Manager or Owner authorization (cash:manage).',
          code: 'CASH_DRAWER_PERMISSION_DENIED',
          requiredPermission: 'cash:manage',
        });
      }

      try {
        const shop = await repos.ensureShopBootstrap();
        const adapter = hardwareRegistry.getPrinterAdapter(parsed.data.adapterId);
        const now = new Date().toISOString();
        const sampleReceipt = {
          saleNumber: `TEST-${Date.now().toString().slice(-6)}`,
          occurredAt: now,
          shopName: shop.name,
          shopAddressLine: shop.addressLine || undefined,
          shopCityPostal: [shop.postalCode, shop.city].filter(Boolean).join(' ') || undefined,
          terminalCode: parsed.data.terminalCode || 'TERM-01',
          cashierName: actor.displayName,
          locale: parsed.data.locale,
          paperWidthCols: 48 as const,
          subtotalCents: 100,
          totalCents: 100,
          paidCents: 100,
          changeDueCents: 0,
          items: [
            {
              name:
                parsed.data.locale === 'es'
                  ? 'Prueba de impresora térmica 80mm'
                  : '80mm Thermal Printer Diagnostic Test',
              sku: 'HW-TEST-01',
              quantity: 1,
              unitPriceCents: 100,
              lineTotalCents: 100,
            },
          ],
          payments: [
            {
              method: 'cash' as const,
              status: 'approved' as const,
              amountCents: 100,
              tenderedCents: 100,
              changeDueCents: 0,
              providerReference: 'HW-TEST',
              isSimulated: adapter.isSimulated,
            },
          ],
          footerNote:
            parsed.data.locale === 'es'
              ? 'Ticket de diagnóstico (sin valor contable).'
              : 'Diagnostic test ticket (non-transactional).',
          openCashDrawer: parsed.data.openCashDrawer,
        };

        const result =
          adapter instanceof SimulatedEscPosPrinterAdapter
            ? await adapter.printReceipt(sampleReceipt, parsed.data.simulateFault)
            : await adapter.printReceipt(sampleReceipt);

        await repos.recordActivityLog({
          shopId: shop.id,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: result.ok ? 'hardware.test_print_ok' : 'hardware.test_print_failed',
          targetType: 'printer',
          targetId: result.adapterId,
          metadata: {
            mode: result.mode,
            bytesWritten: result.bytesWritten,
            drawerTriggered: result.drawerTriggered,
            errorCode: result.errorCode,
          },
          ipAddress: request.ip,
        });

        return reply.code(result.ok ? 200 : 503).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        console.error('Hardware printer test error:', error);
        return reply.code(500).send({ error: 'Unable to run printer test.' });
      }
    }
  );

  app.get(
    '/api/hardware/cash-drawer/status',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const q = request.query as { adapterId?: string };
      try {
        if (q.adapterId) {
          const adapter = hardwareRegistry.getCashDrawerAdapter(q.adapterId);
          return {
            status: await adapter.checkStatus(),
            history: adapter.getCommandHistory(),
          };
        }
        const drawers = await hardwareRegistry.listCashDrawerStatuses();
        const simulated = hardwareRegistry.getSimulatedCashDrawer();
        return {
          drawers,
          history: simulated ? simulated.getCommandHistory() : [],
        };
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to check cash drawer status';
        return reply.code(500).send({ error: message });
      }
    }
  );

  async function verifyCompletedCashSaleForDrawer(
    saleNumber?: string | null
  ): Promise<{ verified: boolean; reason: string }> {
    const cleaned = saleNumber?.trim();
    if (!cleaned) {
      return { verified: false, reason: 'No completed cash sale number supplied.' };
    }
    const sale = await repos.getSaleByNumber(cleaned);
    if (!sale) {
      return { verified: false, reason: `Sale "${cleaned}" was not found.` };
    }
    if (sale.status !== 'completed') {
      return {
        verified: false,
        reason: `Sale "${cleaned}" is not completed (status: ${sale.status}).`,
      };
    }
    const hasApprovedCashLeg =
      sale.paymentMethod === 'cash' ||
      sale.payments.some((p) => p.method === 'cash' && p.status === 'approved');
    if (!hasApprovedCashLeg) {
      return {
        verified: false,
        reason: `Sale "${cleaned}" does not include an approved cash payment.`,
      };
    }
    return { verified: true, reason: 'Verified completed cash sale.' };
  }

  app.post(
    '/api/hardware/cash-drawer/command',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const parsed = hardwareCashDrawerCommandSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid cash drawer command payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;
      const canManageCash = hasPermission(actor.role, 'cash:manage');

      // Authorization policy:
      // - status_query: read-only, permitted with pos:operate
      // - open_pulse with a verified completed cash saleNumber: permitted with pos:operate
      // - manual no-sale open_pulse or diagnostic close_simulated: requires cash:manage (Manager/Owner)
      if (parsed.data.command !== 'status_query' && !canManageCash) {
        const saleVerification =
          parsed.data.command === 'open_pulse'
            ? await verifyCompletedCashSaleForDrawer(parsed.data.saleNumber)
            : { verified: false, reason: 'Diagnostic drawer command requires cash:manage.' };

        if (!saleVerification.verified) {
          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'hardware.cash_drawer_denied',
            targetType: 'cash_drawer',
            targetId: parsed.data.adapterId ?? 'default',
            metadata: {
              command: parsed.data.command,
              reason: parsed.data.reason,
              saleNumber: parsed.data.saleNumber ?? null,
              requiredPermission: 'cash:manage',
              verificationReason: saleVerification.reason,
            },
            ipAddress: request.ip,
          });
          return reply.code(403).send({
            error:
              'Manual no-sale or diagnostic cash drawer commands require Manager or Owner authorization (cash:manage).',
            code: 'CASH_DRAWER_PERMISSION_DENIED',
            requiredPermission: 'cash:manage',
          });
        }
      }

      try {
        const result = await hardwareRegistry.executeCashDrawerCommand(parsed.data.command, {
          adapterId: parsed.data.adapterId,
          reason: parsed.data.reason,
          saleNumber: parsed.data.saleNumber ?? null,
        });

        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: result.ok
            ? `hardware.cash_drawer_${parsed.data.command}`
            : 'hardware.cash_drawer_rejected',
          targetType: 'cash_drawer',
          targetId: result.adapterId,
          metadata: {
            command: parsed.data.command,
            reason: parsed.data.reason,
            saleNumber: parsed.data.saleNumber ?? null,
            manualNoSale: !parsed.data.saleNumber,
            mode: result.mode,
            drawerState: result.drawerState ?? null,
            supported: result.supported,
            errorCode: result.errorCode,
          },
          ipAddress: request.ip,
        });

        const statusCode = result.ok
          ? 200
          : result.errorCode === 'CASH_DRAWER_UNSUPPORTED'
            ? 409
            : 503;
        return reply.code(statusCode).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to execute cash drawer command';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/hardware/cash-drawer/open',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const parsed = hardwareCashDrawerOpenSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid cash drawer trigger payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;
      const canManageCash = hasPermission(actor.role, 'cash:manage');
      const saleVerification = await verifyCompletedCashSaleForDrawer(parsed.data.saleNumber);

      if (!saleVerification.verified && !canManageCash) {
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'hardware.cash_drawer_denied',
          targetType: 'cash_drawer',
          targetId: parsed.data.adapterId ?? 'default',
          metadata: {
            reason: parsed.data.reason,
            saleNumber: parsed.data.saleNumber ?? null,
            requiredPermission: 'cash:manage',
            verificationReason: saleVerification.reason,
          },
          ipAddress: request.ip,
        });
        return reply.code(403).send({
          error:
            'Manual no-sale cash drawer openings require Manager or Owner authorization (cash:manage).',
          code: 'CASH_DRAWER_PERMISSION_DENIED',
          requiredPermission: 'cash:manage',
        });
      }

      try {
        const result = await hardwareRegistry.executeCashDrawerCommand('open_pulse', {
          adapterId: parsed.data.adapterId,
          reason: parsed.data.reason,
          saleNumber: parsed.data.saleNumber ?? null,
        });

        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: result.ok ? 'hardware.cash_drawer_opened' : 'hardware.cash_drawer_rejected',
          targetType: 'cash_drawer',
          targetId: result.adapterId,
          metadata: {
            reason: parsed.data.reason,
            saleNumber: parsed.data.saleNumber ?? null,
            verifiedCashSale: saleVerification.verified,
            manualNoSale: !saleVerification.verified,
            mode: result.mode,
            supported: result.supported,
            errorCode: result.errorCode,
          },
          ipAddress: request.ip,
        });

        const statusCode = result.ok
          ? 200
          : result.errorCode === 'CASH_DRAWER_UNSUPPORTED'
            ? 409
            : 503;
        return reply.code(statusCode).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to trigger cash drawer';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/hardware/payment-terminal/health',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async () => {
      return {
        provider: buildPaymentTerminalDiagnostics(),
        adapters: paymentAdapters.listAdapterInfo(),
      };
    }
  );

  app.post(
    '/api/hardware/payment-terminal/simulate',
    {
      preHandler: [
        requireAuth,
        requirePermission('pos:operate'),
        requireTrustedHardwareClient,
      ],
    },
    async (request, reply) => {
      const parsed = hardwarePaymentSimulateSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid payment terminal simulation payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;
      try {
        const adapter = paymentAdapters.getCardAdapter('dev_simulated_card');
        const {
          action,
          idempotencyKey,
          amountCents,
          scenario,
          providerReference,
          resolvedStatus,
          terminalCode,
        } = parsed.data;

        const adapterRes =
          action === 'query_status'
            ? await adapter.queryPaymentStatus({
                idempotencyKey,
                providerReference: providerReference ?? '',
                simulatedResolvedStatus: resolvedStatus,
              })
            : action === 'cancel'
              ? await adapter.cancelPendingPayment({
                  idempotencyKey,
                  providerReference: providerReference ?? '',
                })
              : await adapter.initiatePayment({
                  idempotencyKey,
                  saleNumber: `DIAG-${Date.now().toString().slice(-6)}`,
                  amountCents,
                  currencyCode: 'EUR',
                  terminalCode: terminalCode || 'TERM-01',
                  providerReference,
                  simulatedScenario: scenario,
                });

        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: `hardware.payment_sim_${action}`,
          targetType: 'payment_terminal',
          targetId: adapterRes.adapterId,
          metadata: {
            idempotencyKey,
            scenario,
            status: adapterRes.status,
            providerReference: adapterRes.providerReference,
            amountCents,
            replayed: adapterRes.replayed,
          },
          ipAddress: request.ip,
        });

        return reply.code(200).send({
          idempotencyKey,
          adapterId: adapterRes.adapterId,
          scenario,
          status: adapterRes.status,
          providerReference: adapterRes.providerReference,
          failureReason: adapterRes.failureReason,
          amountCents,
          currencyCode: 'EUR' as const,
          isSimulated: true as const,
          physicallyConnected: false as const,
          testedOnPhysicalHardware: false as const,
          replayed: adapterRes.replayed,
          executedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to simulate payment terminal transaction';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Role-Protected Operational Boundaries (Sales/Refunds/Reports/Inventory)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/reports/operational',
    { preHandler: [requireAuth, requirePermission('reports:view')] },
    async () => {
      return { status: 'ready', taxIncluded: false };
    }
  );

  app.post(
    '/api/sales/refund-check',
    { preHandler: [requireAuth, requirePermission('sales:refund')] },
    async (request) => {
      return { permitted: true, actorRole: request.staffUser!.role };
    }
  );

  // ---------------------------------------------------------------------------
  // Offline-First Sync Engine (Idempotent Operation Ledger & Acknowledgements)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/sync/operations/:operationId',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const params = request.params as { operationId?: string };
      const parsedId = syncOperationIdSchema.safeParse(params.operationId);
      if (!parsedId.success) {
        return reply.code(400).send({ error: 'Invalid sync operation identifier' });
      }
      try {
        const ack = await repos.getSyncOperationAck(parsedId.data);
        if (!ack) {
          return reply.code(404).send({
            error: 'Sync operation has not been acknowledged yet.',
            code: 'SYNC_OP_NOT_FOUND',
          });
        }
        return ack;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to look up sync acknowledgement';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/sync/operations',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const parsed = syncOperationRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid sync operation envelope',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actor = request.staffUser!;
      const { operationId, deviceId, entity, operation, payload } = parsed.data;
      const dispatchKey = `${entity}:${operation}`;

      // Hard financial & hardware safety blocks on server side too (defense in depth)
      if (
        entity === 'card_payment' ||
        operation === 'initiate_card_payment' ||
        ((entity === 'sale_payment' || entity === 'payment' || entity === 'cash_sale') &&
          payload.paymentMethod &&
          payload.paymentMethod !== 'cash')
      ) {
        return reply.code(400).send({
          error:
            'Offline card payments cannot be processed or replayed during synchronization. Use online checkout with explicit terminal verification.',
          code: 'OFFLINE_CARD_PAYMENT_FORBIDDEN',
        });
      }

      if (
        entity === 'cash_drawer_pulse' ||
        operation === 'open_pulse' ||
        operation === 'trigger_cash_drawer'
      ) {
        return reply.code(400).send({
          error: 'Deferred cash drawer open pulses are forbidden during synchronization.',
          code: 'CASH_DRAWER_DEFERRED_PULSE_FORBIDDEN',
        });
      }

      const syncActor = {
        staffId: actor.id,
        displayName: actor.displayName,
        email: actor.email,
        terminalId: request.sessionInfo?.terminalId ?? null,
        deviceId,
      };

      try {
        if (dispatchKey === 'cash_sale:create') {
          if (
            !hasPermission(actor.role, 'pos:operate') ||
            !hasPermission(actor.role, 'sales:create_own')
          ) {
            return reply.code(403).send({
              error: 'Insufficient permissions to synchronize POS cash sales.',
              code: 'PERMISSION_DENIED',
              requiredPermission: 'pos:operate',
              currentRole: actor.role,
            });
          }

          const saleParsed = syncOfflineCashSalePayloadSchema.safeParse(payload);
          if (!saleParsed.success) {
            return reply.code(400).send({
              error: 'Invalid offline cash sale payload',
              details: saleParsed.error.flatten().fieldErrors,
            });
          }

          const { taxSnapshot, ...restSalePayload } = saleParsed.data;
          const ack = await repos.syncOfflineCashSale(
            {
              operationId,
              deviceId,
              ...restSalePayload,
              taxSnapshot: (taxSnapshot as import('../../shared/tax-types.ts').SaleTaxSnapshot | null | undefined) ?? null,
            },
            syncActor
          );

          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: `sync.cash_sale.${ack.status}`,
            targetType: 'sale',
            targetId: ack.serverReference ?? saleParsed.data.clientSaleUuid,
            metadata: {
              operationId,
              deviceId,
              clientSaleUuid: saleParsed.data.clientSaleUuid,
              localReceiptRef: saleParsed.data.localReceiptRef,
              status: ack.status,
              warnings: ack.warnings ?? [],
            },
            ipAddress: request.ip,
          });

          return reply.code(ack.status === 'conflict' ? 409 : 200).send(ack);
        }

        if (dispatchKey === 'product:create') {
          if (!hasPermission(actor.role, 'products:write')) {
            return reply.code(403).send({
              error: 'Insufficient permissions to synchronize catalog creations.',
              code: 'PERMISSION_DENIED',
              requiredPermission: 'products:write',
              currentRole: actor.role,
            });
          }

          const prodParsed = productInputSchema.safeParse(payload);
          if (!prodParsed.success) {
            return reply.code(400).send({
              error: 'Invalid offline product create payload',
              details: prodParsed.error.flatten().fieldErrors,
            });
          }

          const ack = await repos.syncProductCreate(
            {
              operationId,
              deviceId,
              sku: prodParsed.data.sku,
              barcode: prodParsed.data.barcode ?? null,
              name: prodParsed.data.name,
              description: prodParsed.data.description,
              category: prodParsed.data.category,
              purchasePriceCents: prodParsed.data.purchasePriceCents,
              unitPriceCents: prodParsed.data.unitPriceCents,
              unitOfMeasure: prodParsed.data.unitOfMeasure,
              stockQuantity: prodParsed.data.stockQuantity,
              lowStockThreshold: prodParsed.data.lowStockThreshold,
              isActive: prodParsed.data.isActive,
            },
            syncActor
          );

          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: `sync.product_create.${ack.status}`,
            targetType: 'product',
            targetId: ack.serverReference ?? prodParsed.data.sku,
            metadata: { operationId, deviceId, status: ack.status },
            ipAddress: request.ip,
          });

          return reply.code(ack.status === 'conflict' ? 409 : 200).send(ack);
        }

        if (dispatchKey === 'product:update') {
          if (!hasPermission(actor.role, 'products:write')) {
            return reply.code(403).send({
              error: 'Insufficient permissions to synchronize product updates.',
              code: 'PERMISSION_DENIED',
              requiredPermission: 'products:write',
              currentRole: actor.role,
            });
          }

          const updateParsed = syncProductUpdatePayloadSchema.safeParse(payload);
          if (!updateParsed.success) {
            return reply.code(400).send({
              error: 'Invalid offline product update payload',
              details: updateParsed.error.flatten().fieldErrors,
            });
          }

          const ack = await repos.syncProductUpdate(
            {
              operationId,
              deviceId,
              productId: updateParsed.data.productId,
              expectedVersion: updateParsed.data.expectedVersion,
              expectedUpdatedAt: updateParsed.data.expectedUpdatedAt,
              sku: updateParsed.data.sku,
              barcode: updateParsed.data.barcode ?? null,
              name: updateParsed.data.name,
              description: updateParsed.data.description,
              category: updateParsed.data.category,
              purchasePriceCents: updateParsed.data.purchasePriceCents,
              unitPriceCents: updateParsed.data.unitPriceCents,
              unitOfMeasure: updateParsed.data.unitOfMeasure,
              stockQuantity: updateParsed.data.stockQuantity,
              lowStockThreshold: updateParsed.data.lowStockThreshold,
              isActive: updateParsed.data.isActive,
            },
            syncActor
          );

          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: `sync.product_update.${ack.status}`,
            targetType: 'product',
            targetId: ack.serverReference ?? String(updateParsed.data.productId),
            metadata: { operationId, deviceId, status: ack.status, conflictReason: ack.conflictReason },
            ipAddress: request.ip,
          });

          return reply.code(ack.status === 'conflict' ? 409 : 200).send(ack);
        }

        if (dispatchKey === 'shop:update') {
          if (!hasPermission(actor.role, 'shop:update')) {
            return reply.code(403).send({
              error: 'Insufficient permissions to synchronize shop settings.',
              code: 'PERMISSION_DENIED',
              requiredPermission: 'shop:update',
              currentRole: actor.role,
            });
          }

          const shopParsed = syncShopUpdatePayloadSchema.safeParse(payload);
          if (!shopParsed.success) {
            return reply.code(400).send({
              error: 'Invalid offline shop update payload',
              details: shopParsed.error.flatten().fieldErrors,
            });
          }

          const ack = await repos.syncShopUpdate(
            {
              operationId,
              deviceId,
              ...shopParsed.data,
            },
            syncActor
          );

          return reply.code(ack.status === 'conflict' ? 409 : 200).send(ack);
        }

        if (dispatchKey === 'terminal:update') {
          if (!hasPermission(actor.role, 'terminals:manage')) {
            return reply.code(403).send({
              error: 'Insufficient permissions to synchronize terminal device assignments.',
              code: 'PERMISSION_DENIED',
              requiredPermission: 'terminals:manage',
              currentRole: actor.role,
            });
          }

          const terminalId = Number(payload.terminalId);
          if (!Number.isInteger(terminalId) || terminalId <= 0) {
            return reply.code(400).send({ error: 'Valid terminalId is required for terminal:update' });
          }

          const devParsed = terminalDevicesUpdateSchema.safeParse(payload);
          if (!devParsed.success) {
            return reply.code(400).send({
              error: 'Invalid terminal device registration payload',
              details: devParsed.error.flatten().fieldErrors,
            });
          }

          const updated = await repos.updateTerminalDevices(terminalId, devParsed.data);
          if (!updated) {
            return reply.code(404).send({ error: 'Terminal not found' });
          }
          return reply.code(200).send({
            ackId: `ack_term_${operationId}`,
            operationId,
            entity: 'terminal',
            operation: 'update',
            status: 'applied',
            serverTime: new Date().toISOString(),
            resourceId: String(updated.id),
            serverReference: updated.code,
          });
        }

        return reply.code(400).send({
          error: `Unsupported sync operation "${dispatchKey}".`,
          code: 'UNSUPPORTED_SYNC_OPERATION',
        });
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to process sync operation';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Management & Reporting Modules: Refunds & Authorization
  // ---------------------------------------------------------------------------
  app.post(
    '/api/sales/:id/refunds',
    { preHandler: [requireAuth, requirePermission('pos:operate')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = createSaleRefundSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid refund request payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }

      const actor = request.staffUser!;
      let authorizer = {
        staffId: actor.id,
        displayName: actor.displayName,
        email: actor.email,
        role: actor.role,
      };

      // Server-side refund authorization enforcement:
      // OWNER / MANAGER have `sales:refund` directly.
      // CASHIER must supply valid active MANAGER/OWNER override credentials.
      if (!hasPermission(actor.role, 'sales:refund')) {
        const { authorizerEmail, authorizerPassword } = bodyParsed.data;
        if (!authorizerEmail || !authorizerPassword) {
          return reply.code(403).send({
            error:
              'Manager or Owner authorization is required to process refunds.',
            code: 'REFUND_AUTHORIZATION_REQUIRED',
            requiredPermission: 'sales:refund',
            currentRole: actor.role,
          });
        }

        const overrideRateKey = `refund-override:${request.ip}:${actor.id}:${authorizerEmail.toLowerCase()}`;
        const overrideLimit = refundOverrideLimiter.checkAndConsume(overrideRateKey);
        if (!overrideLimit.allowed) {
          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'sale.refund_authorization_rate_limited',
            targetType: 'sale',
            targetId: String(idParsed.data),
            metadata: { attemptedAuthorizerEmail: authorizerEmail },
            ipAddress: request.ip,
          });
          return reply
            .code(429)
            .header('Retry-After', String(overrideLimit.retryAfterSec))
            .send({
              error: 'Too many failed refund authorization attempts. Please wait and try again.',
              code: 'REFUND_OVERRIDE_RATE_LIMITED',
            });
        }

        const overrideAuth = await repos.findStaffAuthByEmail(authorizerEmail);
        if (
          !overrideAuth ||
          !overrideAuth.staff.isActive ||
          !overrideAuth.passwordHash ||
          !hasPermission(overrideAuth.staff.role, 'sales:refund') ||
          !(await verifyPassword(authorizerPassword, overrideAuth.passwordHash))
        ) {
          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'sale.refund_authorization_denied',
            targetType: 'sale',
            targetId: String(idParsed.data),
            metadata: { attemptedAuthorizerEmail: authorizerEmail },
            ipAddress: request.ip,
          });
          return reply.code(403).send({
            error: 'Invalid or unauthorized Manager/Owner credentials for refund approval.',
            code: 'REFUND_AUTHORIZATION_INVALID',
          });
        }

        if (overrideAuth.staff.mustChangePassword) {
          return reply.code(403).send({
            error:
              'Authorizing manager or owner must change their temporary password before approving refunds.',
            code: 'PASSWORD_CHANGE_REQUIRED',
          });
        }

        refundOverrideLimiter.reset(overrideRateKey);

        authorizer = {
          staffId: overrideAuth.staff.id,
          displayName: overrideAuth.staff.displayName,
          email: overrideAuth.staff.email,
          role: overrideAuth.staff.role,
        };
      }

      try {
        const result = await repos.createSaleRefund(
          idParsed.data,
          {
            idempotencyKey: bodyParsed.data.idempotencyKey,
            refundMethod: bodyParsed.data.refundMethod,
            reason: bodyParsed.data.reason,
            restockItems: bodyParsed.data.restockItems,
            providerReference: bodyParsed.data.providerReference,
            items: bodyParsed.data.items,
          },
          {
            staffId: actor.id,
            displayName: actor.displayName,
            email: actor.email,
            role: actor.role,
            terminalId: request.sessionInfo?.terminalId ?? null,
          },
          authorizer
        );

        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: actor.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'sale.refunded',
            targetType: 'refund',
            targetId: result.refund.refundNumber,
            metadata: {
              saleId: idParsed.data,
              saleNumber: result.refund.saleNumberSnapshot,
              refundType: result.refund.refundType,
              refundMethod: result.refund.refundMethod,
              amountCents: result.refund.amountCents,
              restockItems: result.refund.restockItems,
              authorizedByStaffId: authorizer.staffId,
              authorizedByEmail: authorizer.email,
              authorizedByRole: authorizer.role,
            },
            ipAddress: request.ip,
          });
        }

        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        console.error('Sale refund processing error:', error);
        return reply.code(500).send({ error: 'Unable to process refund.' });
      }
    }
  );

  app.get(
    '/api/refunds',
    { preHandler: [requireAuth, requirePermission('sales:view')] },
    async (request, reply) => {
      const q = request.query as {
        dateFrom?: string;
        dateTo?: string;
        staffUserId?: string;
        refundMethod?: 'cash' | 'card_external' | 'all';
        limit?: string;
      };
      try {
        const parsedStaffId = q.staffUserId ? Number.parseInt(q.staffUserId, 10) : undefined;
        const parsedLimit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
        const items = await repos.listRefunds({
          dateFrom: q.dateFrom,
          dateTo: q.dateTo,
          staffUserId: Number.isFinite(parsedStaffId) ? parsedStaffId : undefined,
          refundMethod: q.refundMethod,
          limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
        });
        return { items };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load refunds';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Management & Reporting Modules: Cash Management (Shifts & Reconciliation)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/cash-shifts',
    { preHandler: [requireAuth, requirePermission('shifts:own')] },
    async (request, reply) => {
      const actor = request.staffUser!;
      const q = request.query as {
        status?: 'open' | 'closed' | 'all';
        terminalId?: string;
        staffUserId?: string;
        limit?: string;
      };
      const canManageAll = hasPermission(actor.role, 'cash:manage');
      const requestedStaffId = q.staffUserId ? Number.parseInt(q.staffUserId, 10) : undefined;
      const requestedTerminalId = q.terminalId ? Number.parseInt(q.terminalId, 10) : undefined;
      try {
        const items = await repos.listCashShifts({
          status: q.status,
          terminalId: Number.isFinite(requestedTerminalId) ? requestedTerminalId : undefined,
          staffUserId: canManageAll
            ? Number.isFinite(requestedStaffId)
              ? requestedStaffId
              : undefined
            : actor.id,
          limit: q.limit ? Number.parseInt(q.limit, 10) : undefined,
        });
        return { items, scope: canManageAll ? 'all' : 'own' };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load cash shifts';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/cash-shifts/open',
    { preHandler: [requireAuth, requirePermission('shifts:own')] },
    async (request, reply) => {
      const parsed = openCashShiftSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid cash shift opening payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const shift = await repos.openCashShift(parsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          role: actor.role,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'cash_shift.opened',
          targetType: 'cash_shift',
          targetId: shift.shiftCode,
          metadata: {
            terminalCode: shift.terminalCodeSnapshot,
            openingBalanceCents: shift.openingBalanceCents,
          },
          ipAddress: request.ip,
        });
        return reply.code(201).send(shift);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to open cash shift';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/cash-shifts/:id/movements',
    { preHandler: [requireAuth, requirePermission('shifts:own')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = cashShiftMovementSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid cash movement payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const existing = await repos.getCashShiftById(idParsed.data);
        if (!existing) {
          return reply.code(404).send({ error: 'Cash shift not found' });
        }
        if (!hasPermission(actor.role, 'cash:manage') && existing.openedByStaffId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only record cash movements on your own active shift.',
            code: 'PERMISSION_DENIED',
          });
        }
        const updated = await repos.recordCashShiftMovement(idParsed.data, bodyParsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          role: actor.role,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: `cash_shift.${bodyParsed.data.movementType}`,
          targetType: 'cash_shift',
          targetId: updated.shiftCode,
          metadata: {
            amountCents: bodyParsed.data.amountCents,
            reason: bodyParsed.data.reason,
          },
          ipAddress: request.ip,
        });
        return reply.code(201).send(updated);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to record cash movement';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/cash-shifts/:id/close',
    { preHandler: [requireAuth, requirePermission('shifts:own')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = closeCashShiftSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid cash shift close payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const existing = await repos.getCashShiftById(idParsed.data);
        if (!existing) {
          return reply.code(404).send({ error: 'Cash shift not found' });
        }
        if (!hasPermission(actor.role, 'cash:manage') && existing.openedByStaffId !== actor.id) {
          return reply.code(403).send({
            error: 'You can only close your own active cash shift.',
            code: 'PERMISSION_DENIED',
          });
        }
        const closed = await repos.closeCashShift(idParsed.data, bodyParsed.data, {
          staffId: actor.id,
          displayName: actor.displayName,
          email: actor.email,
          role: actor.role,
          terminalId: request.sessionInfo?.terminalId ?? null,
        });
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'cash_shift.closed',
          targetType: 'cash_shift',
          targetId: closed.shiftCode,
          metadata: {
            expectedClosingCents: closed.expectedClosingCents,
            actualCashCountCents: closed.actualCashCountCents,
            varianceCents: closed.varianceCents,
          },
          ipAddress: request.ip,
        });
        return closed;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to close cash shift';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Management & Reporting Modules: Reports & Sanitized CSV Exports (Zero VAT)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/reports/overview',
    { preHandler: [requireAuth, requirePermission('reports:view')] },
    async (request, reply) => {
      const q = request.query as {
        granularity?: 'daily' | 'weekly' | 'monthly';
        dateFrom?: string;
        dateTo?: string;
        staffUserId?: string;
        paymentMethod?: string;
        terminalId?: string;
      };
      try {
        const parsedStaffId = q.staffUserId ? Number.parseInt(q.staffUserId, 10) : undefined;
        const parsedTerminalId = q.terminalId ? Number.parseInt(q.terminalId, 10) : undefined;
        return await repos.getReportsOverview({
          granularity: q.granularity,
          dateFrom: q.dateFrom,
          dateTo: q.dateTo,
          staffUserId: Number.isFinite(parsedStaffId) ? parsedStaffId : undefined,
          paymentMethod: q.paymentMethod,
          terminalId: Number.isFinite(parsedTerminalId) ? parsedTerminalId : undefined,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load reports overview';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/reports/export',
    { preHandler: [requireAuth, requirePermission('reports:view')] },
    async (request, reply) => {
      const q = request.query as {
        dataset?: string;
        granularity?: 'daily' | 'weekly' | 'monthly';
        dateFrom?: string;
        dateTo?: string;
        staffUserId?: string;
        paymentMethod?: string;
        terminalId?: string;
      };
      const datasetParsed = reportCsvDatasetSchema.safeParse(q.dataset ?? 'sales_series');
      if (!datasetParsed.success) {
        return reply.code(400).send({ error: 'Invalid report CSV dataset requested.' });
      }
      try {
        const parsedStaffId = q.staffUserId ? Number.parseInt(q.staffUserId, 10) : undefined;
        const parsedTerminalId = q.terminalId ? Number.parseInt(q.terminalId, 10) : undefined;
        const [overview, shifts] = await Promise.all([
          repos.getReportsOverview({
            granularity: q.granularity,
            dateFrom: q.dateFrom,
            dateTo: q.dateTo,
            staffUserId: Number.isFinite(parsedStaffId) ? parsedStaffId : undefined,
            paymentMethod: q.paymentMethod,
            terminalId: Number.isFinite(parsedTerminalId) ? parsedTerminalId : undefined,
          }),
          datasetParsed.data === 'cash_shifts'
            ? repos.listCashShifts({
                terminalId: Number.isFinite(parsedTerminalId) ? parsedTerminalId : undefined,
                staffUserId: Number.isFinite(parsedStaffId) ? parsedStaffId : undefined,
                limit: 200,
              })
            : Promise.resolve([]),
        ]);

        const { filename, csv } = exportReportDatasetToCsv(datasetParsed.data, overview, shifts);
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .header('X-Content-Type-Options', 'nosniff')
          .send(csv);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to export report CSV';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ===========================================================================
  // Phase 01: Spanish VAT Configuration, Category/Product Tax, Domestic
  // Supplier Purchases, Full Invoicing & Spanish Tax Reporting (OWNER ONLY)
  // ===========================================================================

  app.get(
    '/api/tax/config',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (_request, reply) => {
      try {
        return await repos.getShopTaxConfiguration();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load Spanish VAT configuration';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.put(
    '/api/tax/config',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const parsed = updateShopTaxConfigSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid Spanish VAT configuration payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const updated = await repos.updateShopTaxConfiguration(parsed.data, {
          staffId: actor.id,
          email: actor.email,
          role: actor.role,
        });
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'tax.config.updated',
          targetType: 'shop_tax_config',
          targetId: String(updated.id),
          metadata: {
            regime: updated.regime,
            priceInputMode: updated.priceInputMode,
            liveCheckoutTaxEnabled: updated.liveCheckoutTaxEnabled,
            invoicingEnabled: updated.invoicingEnabled,
            configVersion: updated.configVersion,
            regimeEffectiveDate: updated.regimeEffectiveDate,
          },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to update Spanish VAT configuration';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/tax/categories/seed-defaults',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const actor = request.staffUser!;
      try {
        const result = await repos.seedInitialSpanishCategories();
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'tax.categories.seeded',
          targetType: 'category',
          targetId: 'initial-spanish-categories',
          metadata: {
            createdCount: result.createdCount,
            totalCategories: result.categories.length,
          },
          ipAddress: request.ip,
        });
        return reply.code(201).send(result);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to seed initial Spanish categories';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/tax/categories',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (_request, reply) => {
      try {
        return await repos.listCategoriesWithTaxStats();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load category tax classifications';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.put(
    '/api/tax/categories/:id',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = updateCategoryTaxSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid category tax update payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const updated = await repos.updateCategoryTaxConfig(idParsed.data, bodyParsed.data, {
          staffId: actor.id,
          email: actor.email,
          role: actor.role,
        });
        if (!updated) {
          return reply.code(404).send({ error: 'Category not found' });
        }
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'tax.category.updated',
          targetType: 'category_tax',
          targetId: String(updated.id),
          metadata: {
            categoryName: updated.name,
            taxTreatment: updated.taxTreatment,
            vatRateBps: updated.vatRateBps,
            recargoRateBps: updated.recargoRateBps,
            taxVerificationStatus: updated.taxVerificationStatus,
          },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to update category tax configuration';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/tax/product-overrides',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (_request, reply) => {
      try {
        return await repos.listProductTaxOverrides();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load product tax overrides';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.put(
    '/api/tax/product-overrides/:productId',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const params = request.params as { productId?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.productId);
      const bodyParsed = upsertProductTaxOverrideSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid product tax override payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const saved = await repos.upsertProductTaxOverride(idParsed.data, bodyParsed.data, {
          staffId: actor.id,
          email: actor.email,
          role: actor.role,
        });
        await repos.recordActivityLog({
          shopId: saved.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'tax.product_override.saved',
          targetType: 'product_tax_override',
          targetId: String(saved.productId),
          metadata: {
            taxTreatment: saved.taxTreatment,
            vatRateBps: saved.vatRateBps,
            recargoRateBps: saved.recargoRateBps,
            verificationStatus: saved.verificationStatus,
            isActive: saved.isActive,
          },
          ipAddress: request.ip,
        });
        return saved;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to save product tax override';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.delete(
    '/api/tax/product-overrides/:productId',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const params = request.params as { productId?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.productId);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid product ID' });
      }
      const actor = request.staffUser!;
      try {
        const deleted = await repos.deleteProductTaxOverride(idParsed.data, {
          staffId: actor.id,
          email: actor.email,
          role: actor.role,
        });
        if (!deleted) {
          return reply.code(404).send({ error: 'Product tax override not found' });
        }
        await repos.recordActivityLog({
          shopId: actor.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'tax.product_override.deleted',
          targetType: 'product_tax_override',
          targetId: String(idParsed.data),
          ipAddress: request.ip,
        });
        return reply.code(204).send();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to delete product tax override';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/tax/history',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const q = request.query as { limit?: string };
      const parsedLimit = q.limit ? Number.parseInt(q.limit, 10) : 100;
      try {
        return await repos.listTaxConfigurationHistory(
          Number.isFinite(parsedLimit) ? parsedLimit : 100
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load tax configuration history';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/tax/preview',
    { preHandler: [requireAuth, requirePermission('tax:manage')] },
    async (request, reply) => {
      const parsed = taxPreviewRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid tax preview payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      try {
        const [config, allProducts, allCategories, allOverrides] = await Promise.all([
          repos.getShopTaxConfiguration(),
          repos.listProducts(),
          repos.listCategories(),
          repos.listProductTaxOverrides(),
        ]);
        const asOfIso = parsed.data.asOfDate ?? new Date().toISOString();
        const productById = new Map(allProducts.map((p) => [p.id, p]));
        const catById = new Map(allCategories.map((c) => [c.id, c]));
        const catByName = new Map(allCategories.map((c) => [c.name.trim().toLowerCase(), c]));
        const overrideByProduct = new Map(allOverrides.map((o) => [o.productId, o]));

        const lines = parsed.data.lines.map((line) => {
          const product = productById.get(line.productId);
          if (!product) {
            throw new repos.DomainConflictError(
              `Product #${line.productId} not found.`,
              'PRODUCT_NOT_FOUND',
              404
            );
          }
          const category =
            (product.categoryId !== null && product.categoryId !== undefined
              ? catById.get(product.categoryId)
              : undefined) ??
            catByName.get(product.category.trim().toLowerCase()) ??
            null;
          const classification = resolveProductTaxClassification({
            product,
            category,
            productOverride: overrideByProduct.get(product.id) ?? null,
            asOfIso,
          });
          return {
            productId: product.id,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents ?? product.unitPriceCents,
            lineDiscountCents: line.lineDiscountCents,
            classification,
          };
        });

        const preview = calculateSaleTax({
          regime: config.regime,
          taxConfigVersion: config.configVersion,
          priceInputMode: parsed.data.priceInputMode ?? config.priceInputMode,
          cartDiscountCents: parsed.data.cartDiscountCents,
          includeRecargoOnSale: parsed.data.includeRecargo,
          calculatedAt: asOfIso,
          lines,
        });
        return preview;
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        if (error instanceof TaxCalculationError) {
          return reply.code(422).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to calculate Spanish VAT preview';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Domestic Spanish Supplier Purchases (OWNER ONLY — Zero Import Scope)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/supplier-purchases',
    { preHandler: [requireAuth, requirePermission('supplier_purchases:manage')] },
    async (_request, reply) => {
      try {
        return await repos.listSupplierPurchases();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load supplier purchases';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/supplier-purchases',
    { preHandler: [requireAuth, requirePermission('supplier_purchases:manage')] },
    async (request, reply) => {
      const parsed = createSupplierPurchaseSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid domestic Spanish supplier purchase payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const result = await repos.createSupplierPurchase(parsed.data, {
          staffId: actor.id,
          email: actor.email,
          role: actor.role,
        });
        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: result.purchase.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'supplier_purchase.created',
            targetType: 'supplier_purchase',
            targetId: result.purchase.supplierInvoiceNumber,
            metadata: {
              purchaseId: result.purchase.id,
              supplierName: result.purchase.supplierName,
              taxableBaseCents: result.purchase.taxableBaseCents,
              totalVatCents: result.purchase.totalVatCents,
              totalRecargoCents: result.purchase.totalRecargoCents,
              totalCostCents: result.purchase.totalCostCents,
            },
            ipAddress: request.ip,
          });
        }
        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to create supplier purchase';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.patch(
    '/api/supplier-purchases/:id',
    { preHandler: [requireAuth, requirePermission('supplier_purchases:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = updateSupplierPurchaseStatusSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid supplier purchase status update',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const updated = await repos.updateSupplierPurchaseStatus(idParsed.data, bodyParsed.data);
        if (!updated) {
          return reply.code(404).send({ error: 'Supplier purchase not found' });
        }
        await repos.recordActivityLog({
          shopId: updated.shopId,
          actorStaffId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'supplier_purchase.updated',
          targetType: 'supplier_purchase',
          targetId: updated.supplierInvoiceNumber,
          metadata: {
            paymentStatus: updated.paymentStatus,
            vatDeductibleStatus: updated.vatDeductibleStatus,
          },
          ipAddress: request.ip,
        });
        return updated;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to update supplier purchase';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Full & Rectificative Spanish Invoices (OWNER ONLY — Inactive until confirmed)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/invoices',
    { preHandler: [requireAuth, requirePermission('invoices:manage')] },
    async (_request, reply) => {
      try {
        return await repos.listInvoices();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load invoices';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.get(
    '/api/invoices/:id',
    { preHandler: [requireAuth, requirePermission('invoices:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      if (!idParsed.success) {
        return reply.code(400).send({ error: 'Invalid invoice ID' });
      }
      try {
        const invoice = await repos.getInvoiceById(idParsed.data);
        if (!invoice) {
          return reply.code(404).send({ error: 'Invoice not found' });
        }
        return invoice;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load invoice';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/invoices',
    { preHandler: [requireAuth, requirePermission('invoices:manage')] },
    async (request, reply) => {
      const parsed = issueFullInvoiceSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid full invoice payload',
          details: parsed.error.flatten().fieldErrors,
        });
      }
      const actor = request.staffUser!;
      try {
        const result = await repos.issueFullInvoice(
          {
            ...parsed.data,
            invoiceDate: parsed.data.invoiceDate ?? undefined,
          },
          {
            staffId: actor.id,
            email: actor.email,
            role: actor.role,
          }
        );
        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: result.invoice.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'invoice.issued',
            targetType: 'invoice',
            targetId: result.invoice.invoiceNumber,
            metadata: {
              invoiceId: result.invoice.id,
              invoiceType: result.invoice.invoiceType,
              saleId: result.invoice.saleId,
              totalPayableCents: result.invoice.totalPayableCents,
              totalVatCents: result.invoice.totalVatCents,
              taxConfigVersion: result.invoice.taxConfigVersion,
            },
            ipAddress: request.ip,
          });
        }
        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to issue full invoice';
        return reply.code(500).send({ error: message });
      }
    }
  );

  app.post(
    '/api/invoices/:id/rectify',
    { preHandler: [requireAuth, requirePermission('invoices:manage')] },
    async (request, reply) => {
      const params = request.params as { id?: string };
      const idParsed = positiveIntParamSchema.safeParse(params.id);
      const bodyParsed = issueRectificativeInvoiceSchema.safeParse(request.body);
      if (!idParsed.success || !bodyParsed.success) {
        return reply.code(400).send({
          error: 'Invalid rectificative invoice payload',
          details: !bodyParsed.success ? bodyParsed.error.flatten().fieldErrors : undefined,
        });
      }
      const actor = request.staffUser!;
      try {
        const result = await repos.issueCorrectionInvoice(
          idParsed.data,
          {
            ...bodyParsed.data,
            invoiceDate: bodyParsed.data.invoiceDate ?? undefined,
          },
          {
            staffId: actor.id,
            email: actor.email,
            role: actor.role,
          }
        );
        if (!result.idempotentReplay) {
          await repos.recordActivityLog({
            shopId: result.invoice.shopId,
            actorStaffId: actor.id,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'invoice.rectified',
            targetType: 'invoice',
            targetId: result.invoice.invoiceNumber,
            metadata: {
              invoiceId: result.invoice.id,
              originalInvoiceId: result.invoice.originalInvoiceId,
              originalInvoiceNumber: result.invoice.originalInvoiceNumber,
              totalPayableCents: result.invoice.totalPayableCents,
            },
            ipAddress: request.ip,
          });
        }
        return reply.code(result.idempotentReplay ? 200 : 201).send(result);
      } catch (error) {
        if (error instanceof repos.DomainConflictError) {
          return reply.code(error.status).send({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to issue rectificative invoice';
        return reply.code(500).send({ error: message });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Dedicated Spanish Tax Reporting Endpoint (OWNER ONLY — Keeps /api/reports/overview untouched)
  // ---------------------------------------------------------------------------
  app.get(
    '/api/reports/tax',
    { preHandler: [requireAuth, requirePermission('tax:reports')] },
    async (request, reply) => {
      const q = request.query as { dateFrom?: string; dateTo?: string };
      try {
        return await repos.getSpanishTaxReport({
          dateFrom: q.dateFrom ?? null,
          dateTo: q.dateTo ?? null,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load Spanish tax report';
        return reply.code(500).send({ error: message });
      }
    }
  );
}


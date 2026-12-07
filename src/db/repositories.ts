import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  activityLogs,
  passwordResetTokens,
  products,
  productVariations,
  shops,
  staffSessions,
  staffUsers,
  terminals,
} from './schema.ts';
import { inArray } from 'drizzle-orm';
import { mapFullProduct } from './inventory-repositories.ts';
export {
  DomainConflictError,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  listProductsPaginated,
  createProductWithDetails,
  updateProductWithDetails,
  importProductsBatch,
  recordStockMovement,
  listStockMovements,
  submitStockCount,
  listStockCounts,
  getStockValuation,
} from './inventory-repositories.ts';
export {
  createOrGetSaleDraft,
  recordSalePayment,
  reconcileSalePayment,
  confirmSale,
  cancelSale,
  getSaleById,
  getSaleByNumber,
  listSalesPaginated,
  listSuspendedSales,
  createSuspendedSale,
  resumeSuspendedSale,
  discardSuspendedSale,
} from './sales-repositories.ts';
export {
  getSyncOperationAck,
  syncOfflineCashSale,
  syncProductCreate,
  syncProductUpdate,
  syncShopUpdate,
} from './sync-repositories.ts';
export {
  attachRefundSummariesToSales,
  createSaleRefund,
  listRefunds,
  openCashShift,
  getCashShiftById,
  listCashShifts,
  recordCashShiftMovement,
  closeCashShift,
  getReportsOverview,
  getEnrichedDashboardSummary,
} from './management-repositories.ts';
export {
  getShopTaxConfiguration,
  updateShopTaxConfiguration,
  seedInitialSpanishCategories,
  listCategoriesWithTaxStats,
  updateCategoryTaxConfig,
  listProductTaxOverrides,
  upsertProductTaxOverride,
  deleteProductTaxOverride,
  listTaxConfigurationHistory,
  computeLiveSaleTaxIfActive,
  listSupplierPurchases,
  createSupplierPurchase,
  updateSupplierPurchaseStatus,
  listInvoices,
  getInvoiceById,
  issueFullInvoice,
  issueCorrectionInvoice,
  getSpanishTaxReport,
} from './tax-repositories.ts';
import { getEnrichedDashboardSummary } from './management-repositories.ts';
import type {
  ActivityLogRecord,
  DashboardSummary,
  ProductRecord,
  SessionInfo,
  ShopProfile,
  StaffMember,
  StaffRole,
  SupportedLocale,
  TerminalRecord,
  TerminalStatus,
} from '../shared/types.ts';

function toIso(d: Date): string {
  return d.toISOString();
}

function mapShop(row: typeof shops.$inferSelect): ShopProfile {
  return {
    id: row.id,
    name: row.name,
    addressLine: row.addressLine,
    city: row.city,
    postalCode: row.postalCode,
    countryCode: row.countryCode,
    currencyCode: 'EUR',
    defaultLocale: row.defaultLocale === 'en' ? 'en' : 'es',
    receiptFooter: row.receiptFooter,
    fiscalConfigReserved: row.fiscalConfigReserved ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapTerminal(row: typeof terminals.$inferSelect): TerminalRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    code: row.code,
    name: row.name,
    status: row.status === 'inactive' ? 'inactive' : 'active',
    barcodeInputMode: row.barcodeInputMode === 'manual' ? 'manual' : 'keyboard_wedge',
    receiptPrinterProfile:
      row.receiptPrinterProfile === 'browser_print_preview'
        ? 'browser_print_preview'
        : 'escpos_80mm_unconfigured',
    cardTerminalMode: 'external_bank_terminal',
    deviceRegistration: {
      assignedPrinterAdapterId: row.assignedPrinterAdapterId ?? null,
      assignedPrinterName: row.assignedPrinterName ?? null,
      printerManufacturer: row.printerManufacturer ?? null,
      printerModel: row.printerModel ?? null,
      scannerManufacturer: row.scannerManufacturer ?? null,
      scannerModel: row.scannerModel ?? null,
      cashDrawerAdapterId: row.cashDrawerAdapterId ?? null,
      cashDrawerEnabled: Boolean(row.cashDrawerEnabled),
      cardAdapterId:
        row.cardAdapterId === 'dev_simulated_card'
          ? 'dev_simulated_card'
          : 'external_bank_terminal',
      cardTerminalManufacturer: row.cardTerminalManufacturer ?? null,
      cardTerminalModel: row.cardTerminalModel ?? null,
    },
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapStaff(row: typeof staffUsers.$inferSelect): StaffMember {
  const role: StaffRole =
    row.role === 'owner' || row.role === 'manager' ? row.role : 'cashier';
  return {
    id: row.id,
    uid: row.uid,
    shopId: row.shopId ?? null,
    email: row.email,
    displayName: row.displayName,
    role,
    preferredLocale: row.preferredLocale === 'en' ? 'en' : 'es',
    isActive: row.isActive,
    mustChangePassword: row.mustChangePassword,
    hasPassword: Boolean(row.passwordHash),
    lastLoginAt: row.lastLoginAt ? toIso(row.lastLoginAt) : null,
    deactivatedAt: row.deactivatedAt ? toIso(row.deactivatedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapProduct(row: typeof products.$inferSelect): ProductRecord {
  return mapFullProduct(row, []);
}

function mapActivityLog(row: typeof activityLogs.$inferSelect): ActivityLogRecord {
  return {
    id: row.id,
    shopId: row.shopId ?? null,
    actorStaffId: row.actorStaffId ?? null,
    actorEmail: row.actorEmail,
    actorRole: row.actorRole,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata ?? null,
    ipAddress: row.ipAddress,
    createdAt: toIso(row.createdAt),
  };
}

export async function ensureShopBootstrap(): Promise<ShopProfile> {
  try {
    const existing = await db.select().from(shops).limit(1);
    if (existing.length > 0) {
      return mapShop(existing[0]);
    }

    const inserted = await db
      .insert(shops)
      .values({
        name: 'RetailFlow Shop',
        addressLine: '',
        city: '',
        postalCode: '',
        countryCode: 'ES',
        currencyCode: 'EUR',
        defaultLocale: 'es',
        receiptFooter: '',
        fiscalConfigReserved: null,
      })
      .returning();

    const shop = inserted[0];

    await db
      .insert(terminals)
      .values({
        shopId: shop.id,
        code: 'TERM-01',
        name: 'Checkout 01',
        status: 'active',
        barcodeInputMode: 'keyboard_wedge',
        receiptPrinterProfile: 'escpos_80mm_unconfigured',
        cardTerminalMode: 'external_bank_terminal',
      })
      .onConflictDoNothing({ target: terminals.code });

    return mapShop(shop);
  } catch (error) {
    console.error('Database bootstrap failed:', error);
    throw new Error('Unable to initialize shop configuration.', { cause: error });
  }
}

export async function hasActiveOwner(): Promise<boolean> {
  try {
    const rows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(staffUsers)
      .where(and(eq(staffUsers.role, 'owner'), eq(staffUsers.isActive, true)));
    return (rows[0]?.count ?? 0) > 0;
  } catch (error) {
    console.error('Failed to check owner setup status:', error);
    throw new Error('Unable to check setup status.', { cause: error });
  }
}

export async function countActiveOwners(): Promise<number> {
  try {
    const rows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(staffUsers)
      .where(and(eq(staffUsers.role, 'owner'), eq(staffUsers.isActive, true)));
    return rows[0]?.count ?? 0;
  } catch (error) {
    console.error('Failed to count active owners:', error);
    throw new Error('Unable to verify owner accounts.', { cause: error });
  }
}

/**
 * Atomically claims the first Owner account when no active Owner exists yet.
 * Returns null if an Owner has already been claimed.
 */
export async function createFirstOwner(params: {
  uid: string;
  email: string;
  displayName: string;
  passwordHash: string;
  shopName?: string;
  preferredLocale: SupportedLocale;
}): Promise<StaffMember | null> {
  try {
    const shop = await ensureShopBootstrap();
    return await db.transaction(async (tx) => {
      // Serialize first-owner claim across concurrent requests via PostgreSQL advisory transaction lock
      await tx.execute(sql`SELECT pg_advisory_xact_lock(92837461)`);

      const existingOwners = await tx
        .select({ id: staffUsers.id })
        .from(staffUsers)
        .where(and(eq(staffUsers.role, 'owner'), eq(staffUsers.isActive, true)))
        .limit(1);

      if (existingOwners.length > 0) {
        return null;
      }

      if (params.shopName && params.shopName.trim().length > 0) {
        await tx
          .update(shops)
          .set({ name: params.shopName.trim(), updatedAt: new Date() })
          .where(eq(shops.id, shop.id));
      }

      const normalizedEmail = params.email.trim().toLowerCase();
      const inserted = await tx
        .insert(staffUsers)
        .values({
          uid: params.uid,
          shopId: shop.id,
          email: normalizedEmail,
          displayName: params.displayName.trim(),
          role: 'owner',
          preferredLocale: params.preferredLocale,
          passwordHash: params.passwordHash,
          mustChangePassword: false,
          isActive: true,
          lastLoginAt: new Date(),
        })
        .returning();

      return mapStaff(inserted[0]);
    });
  } catch (error) {
    console.error('Failed to create first owner:', error);
    throw new Error('Unable to complete owner setup.', { cause: error });
  }
}

export async function findStaffAuthByEmail(
  email: string
): Promise<{ staff: StaffMember; passwordHash: string | null } | null> {
  try {
    const normalized = email.trim().toLowerCase();
    const rows = await db
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.email, normalized))
      .limit(1);

    if (!rows[0]) return null;
    return {
      staff: mapStaff(rows[0]),
      passwordHash: rows[0].passwordHash ?? null,
    };
  } catch (error) {
    console.error('Failed to look up staff by email:', error);
    throw new Error('Authentication lookup failed.', { cause: error });
  }
}

export async function findStaffById(id: number): Promise<StaffMember | null> {
  try {
    const rows = await db
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.id, id))
      .limit(1);
    return rows[0] ? mapStaff(rows[0]) : null;
  } catch (error) {
    console.error('Failed to look up staff by id:', error);
    throw new Error('Unable to load staff member.', { cause: error });
  }
}

export async function findStaffAuthById(
  id: number
): Promise<{ staff: StaffMember; passwordHash: string | null } | null> {
  try {
    const rows = await db
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.id, id))
      .limit(1);
    if (!rows[0]) return null;
    return {
      staff: mapStaff(rows[0]),
      passwordHash: rows[0].passwordHash ?? null,
    };
  } catch (error) {
    console.error('Failed to load staff credentials:', error);
    throw new Error('Unable to verify staff credentials.', { cause: error });
  }
}

export async function syncAuthenticatedStaff(params: {
  uid: string;
  email: string;
  displayName: string;
}): Promise<StaffMember | null> {
  try {
    const shop = await ensureShopBootstrap();
    const normalizedEmail = params.email.trim().toLowerCase();

    return await db.transaction(async (tx) => {
      const byUid = await tx
        .select()
        .from(staffUsers)
        .where(eq(staffUsers.uid, params.uid))
        .limit(1);

      if (byUid[0]) {
        const updated = await tx
          .update(staffUsers)
          .set({
            email: normalizedEmail,
            displayName: params.displayName || byUid[0].displayName,
            lastLoginAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(staffUsers.id, byUid[0].id))
          .returning();
        return mapStaff(updated[0]);
      }

      const byEmail = await tx
        .select()
        .from(staffUsers)
        .where(eq(staffUsers.email, normalizedEmail))
        .limit(1);

      if (byEmail[0]) {
        const linked = await tx
          .update(staffUsers)
          .set({
            uid: params.uid,
            displayName: params.displayName || byEmail[0].displayName,
            lastLoginAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(staffUsers.id, byEmail[0].id))
          .returning();
        return mapStaff(linked[0]);
      }

      // Only allow initial first-owner bootstrap if no active owner exists yet.
      // Once an owner exists, external Google accounts MUST be pre-provisioned by the Owner.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(92837461)`);
      const existingOwners = await tx
        .select({ id: staffUsers.id })
        .from(staffUsers)
        .where(and(eq(staffUsers.role, 'owner'), eq(staffUsers.isActive, true)))
        .limit(1);

      if (existingOwners.length > 0) {
        return null;
      }

      const inserted = await tx
        .insert(staffUsers)
        .values({
          uid: params.uid,
          shopId: shop.id,
          email: normalizedEmail,
          displayName: params.displayName || normalizedEmail.split('@')[0] || 'Owner',
          role: 'owner',
          preferredLocale: shop.defaultLocale,
          isActive: true,
          lastLoginAt: new Date(),
        })
        .returning();

      return mapStaff(inserted[0]);
    });
  } catch (error) {
    console.error('Failed to sync authenticated staff user:', error);
    throw new Error('Unable to synchronize staff profile.', { cause: error });
  }
}

export async function createStaffAccount(params: {
  uid: string;
  email: string;
  displayName: string;
  role: StaffRole;
  preferredLocale: SupportedLocale;
  passwordHash: string;
  mustChangePassword: boolean;
}): Promise<StaffMember> {
  try {
    const shop = await ensureShopBootstrap();
    const inserted = await db
      .insert(staffUsers)
      .values({
        uid: params.uid,
        shopId: shop.id,
        email: params.email.trim().toLowerCase(),
        displayName: params.displayName.trim(),
        role: params.role,
        preferredLocale: params.preferredLocale,
        passwordHash: params.passwordHash,
        mustChangePassword: params.mustChangePassword,
        isActive: true,
      })
      .returning();

    return mapStaff(inserted[0]);
  } catch (error) {
    console.error('Failed to create staff account:', error);
    throw new Error('Unable to create staff account. Ensure the email is unique.', {
      cause: error,
    });
  }
}

export async function createStaffSession(params: {
  staffUserId: number;
  terminalId: number | null;
  tokenHash: string;
  expiresAt: Date;
  userAgent: string;
  ipAddress: string;
}): Promise<SessionInfo> {
  try {
    const [session] = await db
      .insert(staffSessions)
      .values({
        staffUserId: params.staffUserId,
        terminalId: params.terminalId,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
        userAgent: params.userAgent.slice(0, 240),
        ipAddress: params.ipAddress.slice(0, 64),
      })
      .returning();

    await db
      .update(staffUsers)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(staffUsers.id, params.staffUserId));

    return {
      id: session.id,
      expiresAt: toIso(session.expiresAt),
      terminalId: session.terminalId ?? null,
    };
  } catch (error) {
    console.error('Failed to create staff session:', error);
    throw new Error('Unable to start session.', { cause: error });
  }
}

export async function findSessionByTokenHash(tokenHash: string): Promise<{
  session: SessionInfo;
  staff: StaffMember;
  expired: boolean;
  revoked: boolean;
} | null> {
  try {
    const rows = await db
      .select({
        session: staffSessions,
        staff: staffUsers,
      })
      .from(staffSessions)
      .innerJoin(staffUsers, eq(staffSessions.staffUserId, staffUsers.id))
      .where(eq(staffSessions.tokenHash, tokenHash))
      .limit(1);

    if (!rows[0]) return null;

    const { session, staff } = rows[0];
    const now = Date.now();
    const expired = session.expiresAt.getTime() <= now;
    const revoked = session.revokedAt !== null;

    if (!expired && !revoked && staff.isActive) {
      // Update last active timestamp quietly
      await db
        .update(staffSessions)
        .set({ lastActiveAt: new Date() })
        .where(eq(staffSessions.id, session.id));
    }

    return {
      session: {
        id: session.id,
        expiresAt: toIso(session.expiresAt),
        terminalId: session.terminalId ?? null,
      },
      staff: mapStaff(staff),
      expired,
      revoked,
    };
  } catch (error) {
    console.error('Failed to verify staff session:', error);
    throw new Error('Session verification failed.', { cause: error });
  }
}

export async function revokeSessionByTokenHash(tokenHash: string): Promise<boolean> {
  try {
    const updated = await db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(staffSessions.tokenHash, tokenHash), isNull(staffSessions.revokedAt)))
      .returning({ id: staffSessions.id });
    return updated.length > 0;
  } catch (error) {
    console.error('Failed to revoke session:', error);
    throw new Error('Unable to end session.', { cause: error });
  }
}

export async function revokeAllStaffSessions(staffUserId: number): Promise<void> {
  try {
    await db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(staffSessions.staffUserId, staffUserId), isNull(staffSessions.revokedAt))
      );
  } catch (error) {
    console.error('Failed to revoke staff sessions:', error);
    throw new Error('Unable to revoke staff sessions.', { cause: error });
  }
}

export async function revokeOtherStaffSessions(
  staffUserId: number,
  keepTokenHash?: string
): Promise<void> {
  try {
    const conditions = [
      eq(staffSessions.staffUserId, staffUserId),
      isNull(staffSessions.revokedAt),
    ];
    if (keepTokenHash) {
      conditions.push(ne(staffSessions.tokenHash, keepTokenHash));
    }
    await db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(and(...conditions));
  } catch (error) {
    console.error('Failed to revoke other staff sessions:', error);
    throw new Error('Unable to revoke other staff sessions.', { cause: error });
  }
}

export async function setStaffActiveState(
  staffId: number,
  isActive: boolean
): Promise<StaffMember | null> {
  try {
    const updated = await db
      .update(staffUsers)
      .set({
        isActive,
        deactivatedAt: isActive ? null : new Date(),
        updatedAt: new Date(),
      })
      .where(eq(staffUsers.id, staffId))
      .returning();

    if (!updated[0]) return null;

    if (!isActive) {
      await revokeAllStaffSessions(staffId);
    }

    return mapStaff(updated[0]);
  } catch (error) {
    console.error('Failed to update staff active state:', error);
    throw new Error('Unable to update staff status.', { cause: error });
  }
}

export async function updateStaffPassword(
  staffId: number,
  passwordHash: string,
  mustChangePassword = false
): Promise<void> {
  try {
    await db
      .update(staffUsers)
      .set({
        passwordHash,
        mustChangePassword,
        updatedAt: new Date(),
      })
      .where(eq(staffUsers.id, staffId));
  } catch (error) {
    console.error('Failed to update staff password:', error);
    throw new Error('Unable to update password.', { cause: error });
  }
}

export async function storePasswordResetToken(params: {
  staffUserId: number;
  issuedByStaffId: number | null;
  tokenHash: string;
  expiresAt: Date;
}): Promise<{ expiresAt: string }> {
  try {
    // Invalidate previous unused tokens for this user
    await db
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokens.staffUserId, params.staffUserId),
          isNull(passwordResetTokens.usedAt)
        )
      );

    const [created] = await db
      .insert(passwordResetTokens)
      .values({
        staffUserId: params.staffUserId,
        issuedByStaffId: params.issuedByStaffId,
        tokenHash: params.tokenHash,
        expiresAt: params.expiresAt,
      })
      .returning();

    return { expiresAt: toIso(created.expiresAt) };
  } catch (error) {
    console.error('Failed to issue password reset token:', error);
    throw new Error('Unable to issue password reset token.', { cause: error });
  }
}

export async function consumePasswordResetToken(
  tokenHash: string,
  newPasswordHash: string
): Promise<StaffMember | null> {
  try {
    const now = new Date();
    return await db.transaction(async (tx) => {
      // Atomic conditional UPDATE prevents concurrent double-consumption of the same single-use token
      const consumed = await tx
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(passwordResetTokens.tokenHash, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, now)
          )
        )
        .returning();

      const token = consumed[0];
      if (!token) {
        return null;
      }

      const [staff] = await tx
        .select()
        .from(staffUsers)
        .where(eq(staffUsers.id, token.staffUserId))
        .limit(1);

      if (!staff || !staff.isActive) {
        return null;
      }

      const [updatedStaff] = await tx
        .update(staffUsers)
        .set({
          passwordHash: newPasswordHash,
          mustChangePassword: false,
          updatedAt: now,
        })
        .where(eq(staffUsers.id, staff.id))
        .returning();

      await tx
        .update(staffSessions)
        .set({ revokedAt: now })
        .where(and(eq(staffSessions.staffUserId, staff.id), isNull(staffSessions.revokedAt)));

      return updatedStaff ? mapStaff(updatedStaff) : null;
    });
  } catch (error) {
    console.error('Failed to consume password reset token:', error);
    throw new Error('Unable to reset password.', { cause: error });
  }
}

export async function recordActivityLog(params: {
  shopId?: number | null;
  actorStaffId?: number | null;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string;
}): Promise<void> {
  try {
    await db.insert(activityLogs).values({
      shopId: params.shopId ?? null,
      actorStaffId: params.actorStaffId ?? null,
      actorEmail: params.actorEmail ?? '',
      actorRole: params.actorRole ?? '',
      action: params.action,
      targetType: params.targetType ?? '',
      targetId: params.targetId ?? '',
      metadata: params.metadata ?? null,
      ipAddress: (params.ipAddress ?? '').slice(0, 64),
    });
  } catch (error) {
    // Activity logging should not crash primary requests, but must be logged on server
    console.error('Failed to record activity log:', error);
  }
}

export async function listActivityLogs(options: {
  limit?: number;
  actorStaffId?: number;
}): Promise<ActivityLogRecord[]> {
  try {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = options.actorStaffId
      ? await db
          .select()
          .from(activityLogs)
          .where(eq(activityLogs.actorStaffId, options.actorStaffId))
          .orderBy(desc(activityLogs.createdAt))
          .limit(limit)
      : await db
          .select()
          .from(activityLogs)
          .orderBy(desc(activityLogs.createdAt))
          .limit(limit);

    return rows.map(mapActivityLog);
  } catch (error) {
    console.error('Failed to load activity logs:', error);
    throw new Error('Unable to load activity logs.', { cause: error });
  }
}

export async function updateShopProfile(input: {
  name: string;
  addressLine: string;
  city: string;
  postalCode: string;
  defaultLocale: SupportedLocale;
  receiptFooter: string;
}): Promise<ShopProfile> {
  try {
    const shop = await ensureShopBootstrap();
    const updated = await db
      .update(shops)
      .set({
        name: input.name,
        addressLine: input.addressLine,
        city: input.city,
        postalCode: input.postalCode,
        defaultLocale: input.defaultLocale,
        receiptFooter: input.receiptFooter,
        updatedAt: new Date(),
      })
      .where(eq(shops.id, shop.id))
      .returning();

    return mapShop(updated[0]);
  } catch (error) {
    console.error('Failed to update shop profile:', error);
    throw new Error('Unable to update shop settings.', { cause: error });
  }
}

export async function listTerminals(): Promise<TerminalRecord[]> {
  try {
    const shop = await ensureShopBootstrap();
    const rows = await db
      .select()
      .from(terminals)
      .where(eq(terminals.shopId, shop.id))
      .orderBy(terminals.id);
    return rows.map(mapTerminal);
  } catch (error) {
    console.error('Failed to list terminals:', error);
    throw new Error('Unable to load checkout terminals.', { cause: error });
  }
}

export async function findTerminalByCode(code: string): Promise<TerminalRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    const rows = await db
      .select()
      .from(terminals)
      .where(and(eq(terminals.shopId, shop.id), eq(terminals.code, code.toUpperCase())))
      .limit(1);
    return rows[0] ? mapTerminal(rows[0]) : null;
  } catch (error) {
    console.error('Failed to find terminal by code:', error);
    throw new Error('Unable to resolve terminal.', { cause: error });
  }
}

export async function createTerminal(input: {
  code: string;
  name: string;
  barcodeInputMode: 'keyboard_wedge' | 'manual';
  receiptPrinterProfile: 'escpos_80mm_unconfigured' | 'browser_print_preview';
}): Promise<TerminalRecord> {
  try {
    const shop = await ensureShopBootstrap();
    const inserted = await db
      .insert(terminals)
      .values({
        shopId: shop.id,
        code: input.code,
        name: input.name,
        status: 'active',
        barcodeInputMode: input.barcodeInputMode,
        receiptPrinterProfile: input.receiptPrinterProfile,
        cardTerminalMode: 'external_bank_terminal',
      })
      .returning();

    return mapTerminal(inserted[0]);
  } catch (error) {
    console.error('Failed to create terminal:', error);
    throw new Error('Unable to register checkout terminal.', { cause: error });
  }
}

export async function updateTerminalStatus(
  terminalId: number,
  status: TerminalStatus
): Promise<TerminalRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    const updated = await db
      .update(terminals)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(terminals.id, terminalId), eq(terminals.shopId, shop.id)))
      .returning();
    return updated[0] ? mapTerminal(updated[0]) : null;
  } catch (error) {
    console.error('Failed to update terminal status:', error);
    throw new Error('Unable to update terminal status.', { cause: error });
  }
}

export async function updateTerminalDevices(
  terminalId: number,
  input: {
    barcodeInputMode?: 'keyboard_wedge' | 'manual';
    receiptPrinterProfile?: 'escpos_80mm_unconfigured' | 'browser_print_preview';
    assignedPrinterAdapterId?: string | null;
    assignedPrinterName?: string | null;
    printerManufacturer?: string | null;
    printerModel?: string | null;
    scannerManufacturer?: string | null;
    scannerModel?: string | null;
    cashDrawerAdapterId?: string | null;
    cashDrawerEnabled?: boolean;
    cardAdapterId?: 'external_bank_terminal' | 'dev_simulated_card';
    cardTerminalManufacturer?: string | null;
    cardTerminalModel?: string | null;
  }
): Promise<TerminalRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    const patch: Partial<typeof terminals.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.barcodeInputMode !== undefined) patch.barcodeInputMode = input.barcodeInputMode;
    if (input.receiptPrinterProfile !== undefined)
      patch.receiptPrinterProfile = input.receiptPrinterProfile;
    if (input.assignedPrinterAdapterId !== undefined)
      patch.assignedPrinterAdapterId = input.assignedPrinterAdapterId;
    if (input.assignedPrinterName !== undefined)
      patch.assignedPrinterName = input.assignedPrinterName;
    if (input.printerManufacturer !== undefined)
      patch.printerManufacturer = input.printerManufacturer;
    if (input.printerModel !== undefined) patch.printerModel = input.printerModel;
    if (input.scannerManufacturer !== undefined)
      patch.scannerManufacturer = input.scannerManufacturer;
    if (input.scannerModel !== undefined) patch.scannerModel = input.scannerModel;
    if (input.cashDrawerAdapterId !== undefined)
      patch.cashDrawerAdapterId = input.cashDrawerAdapterId;
    if (input.cashDrawerEnabled !== undefined) patch.cashDrawerEnabled = input.cashDrawerEnabled;
    if (input.cardAdapterId !== undefined) patch.cardAdapterId = input.cardAdapterId;
    if (input.cardTerminalManufacturer !== undefined)
      patch.cardTerminalManufacturer = input.cardTerminalManufacturer;
    if (input.cardTerminalModel !== undefined) patch.cardTerminalModel = input.cardTerminalModel;

    const updated = await db
      .update(terminals)
      .set(patch)
      .where(and(eq(terminals.id, terminalId), eq(terminals.shopId, shop.id)))
      .returning();
    return updated[0] ? mapTerminal(updated[0]) : null;
  } catch (error) {
    console.error('Failed to update terminal device registrations:', error);
    throw new Error('Unable to update terminal device registrations.', { cause: error });
  }
}

export async function listStaff(): Promise<StaffMember[]> {
  try {
    const rows = await db.select().from(staffUsers).orderBy(staffUsers.id);
    return rows.map(mapStaff);
  } catch (error) {
    console.error('Failed to list staff members:', error);
    throw new Error('Unable to load staff directory.', { cause: error });
  }
}

export async function updateStaffRole(
  staffId: number,
  role: StaffRole
): Promise<StaffMember | null> {
  try {
    const updated = await db
      .update(staffUsers)
      .set({ role, updatedAt: new Date() })
      .where(eq(staffUsers.id, staffId))
      .returning();
    return updated[0] ? mapStaff(updated[0]) : null;
  } catch (error) {
    console.error('Failed to update staff role:', error);
    throw new Error('Unable to update staff role.', { cause: error });
  }
}

export async function listProducts(): Promise<ProductRecord[]> {
  try {
    const shop = await ensureShopBootstrap();
    const rows = await db
      .select()
      .from(products)
      .where(eq(products.shopId, shop.id))
      .orderBy(desc(products.updatedAt));

    const ids = rows.map((r) => r.id);
    const varMap = new Map<number, NonNullable<ProductRecord['variations']>>();
    if (ids.length > 0) {
      const varRows = await db
        .select()
        .from(productVariations)
        .where(inArray(productVariations.productId, ids))
        .orderBy(productVariations.id);
      for (const v of varRows) {
        const list = varMap.get(v.productId) ?? [];
        list.push({
          id: v.id,
          shopId: v.shopId,
          productId: v.productId,
          name: v.name,
          sku: v.sku,
          barcode: v.barcode ?? null,
          attributes: v.attributes ?? {},
          purchasePriceCents: v.purchasePriceCents,
          sellingPriceCents: v.sellingPriceCents,
          stockQuantity: v.stockQuantity,
          lowStockThreshold: v.lowStockThreshold,
          isActive: v.isActive,
          createdAt: toIso(v.createdAt),
          updatedAt: toIso(v.updatedAt),
        });
        varMap.set(v.productId, list);
      }
    }

    return rows.map((row) => mapFullProduct(row, varMap.get(row.id) ?? []));
  } catch (error) {
    console.error('Failed to list products:', error);
    throw new Error('Unable to load product catalog.', { cause: error });
  }
}

export async function createProduct(input: {
  sku: string;
  barcode: string | null;
  name: string;
  category: string;
  unitPriceCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}): Promise<ProductRecord> {
  try {
    const shop = await ensureShopBootstrap();
    const inserted = await db
      .insert(products)
      .values({
        shopId: shop.id,
        sku: input.sku,
        barcode: input.barcode,
        name: input.name,
        category: input.category,
        unitPriceCents: input.unitPriceCents,
        stockQuantity: input.stockQuantity,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        taxProfileRef: null,
      })
      .returning();
    return mapProduct(inserted[0]);
  } catch (error) {
    console.error('Failed to create product:', error);
    throw new Error('Unable to create product. Ensure SKU is unique.', { cause: error });
  }
}

export async function updateProduct(
  productId: number,
  input: {
    sku: string;
    barcode: string | null;
    name: string;
    category: string;
    unitPriceCents: number;
    stockQuantity: number;
    lowStockThreshold: number;
    isActive: boolean;
  }
): Promise<ProductRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    const updated = await db
      .update(products)
      .set({
        sku: input.sku,
        barcode: input.barcode,
        name: input.name,
        category: input.category,
        unitPriceCents: input.unitPriceCents,
        stockQuantity: input.stockQuantity,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        updatedAt: new Date(),
      })
      .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
      .returning();
    return updated[0] ? mapProduct(updated[0]) : null;
  } catch (error) {
    console.error('Failed to update product:', error);
    throw new Error('Unable to update product.', { cause: error });
  }
}

export async function deleteProduct(productId: number): Promise<boolean> {
  try {
    const shop = await ensureShopBootstrap();
    const deleted = await db
      .delete(products)
      .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
      .returning({ id: products.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Failed to delete product:', error);
    throw new Error('Unable to delete product.', { cause: error });
  }
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
  try {
    return await getEnrichedDashboardSummary();
  } catch (error) {
    console.error('Failed to aggregate dashboard summary:', error);
    throw new Error('Unable to load dashboard summary.', { cause: error });
  }
}

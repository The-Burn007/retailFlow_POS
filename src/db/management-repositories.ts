import crypto from 'crypto';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  cashShiftMovements,
  cashShifts,
  products,
  productVariations,
  refundItems,
  refunds,
  salePayments,
  sales,
  staffUsers,
  stockMovements,
  terminals,
} from './schema.ts';
import { ensureShopBootstrap, listProducts } from './repositories.ts';
import { DomainConflictError } from './inventory-repositories.ts';
import {
  getSaleById,
  listCompletedSalesForReporting,
  listSalesPaginated,
} from './sales-repositories.ts';
import {
  buildReportsOverview,
  computeCashVarianceCents,
  computeExpectedClosingCashCents,
} from '../shared/reporting.ts';
import {
  calculateProportionalRefundLineCents,
  calculateRefundTaxFromSaleSnapshot,
  extractSaleTaxSnapshot,
} from '../shared/tax-engine.ts';
import type {
  CashShiftMovementRecord,
  CashShiftMovementType,
  CashShiftRecord,
  CashShiftStatus,
  DashboardSummary,
  RefundItemRecord,
  RefundMethod,
  RefundRecord,
  RefundType,
  ReportGranularity,
  ReportsOverviewResponse,
  SaleRecord,
  StaffRole,
} from '../shared/types.ts';

export interface ManagementActor {
  staffId: number;
  displayName: string;
  email: string;
  role: StaffRole;
  terminalId: number | null;
}

export interface RefundAuthorizer {
  staffId: number;
  displayName: string;
  email: string;
  role: StaffRole;
}

export interface CreateSaleRefundInput {
  idempotencyKey?: string;
  refundMethod: RefundMethod;
  reason: string;
  restockItems: boolean;
  providerReference?: string;
  items: Array<{
    saleItemId: number;
    quantity: number;
  }>;
}

export interface OpenCashShiftInput {
  terminalId?: number | null;
  openingBalanceCents: number;
  openingNotes?: string;
}

export interface RecordCashShiftMovementInput {
  movementType: 'deposit' | 'withdrawal';
  amountCents: number;
  reason: string;
  referenceCode?: string;
}

export interface CloseCashShiftInput {
  actualCashCountCents: number;
  closingNotes?: string;
}

export interface ListCashShiftsOptions {
  status?: CashShiftStatus | 'all';
  terminalId?: number;
  staffUserId?: number;
  limit?: number;
}

export interface ListRefundsOptions {
  dateFrom?: string;
  dateTo?: string;
  staffUserId?: number;
  refundMethod?: RefundMethod | 'all';
  limit?: number;
}

export interface ReportsFilterInput {
  granularity?: ReportGranularity;
  dateFrom?: string;
  dateTo?: string;
  staffUserId?: number;
  paymentMethod?: string;
  terminalId?: number;
}

function toIso(d: Date): string {
  return d.toISOString();
}

function normalizeRole(role: string): StaffRole {
  if (role === 'owner' || role === 'manager') return role;
  return 'cashier';
}

function normalizeRefundType(value: string): RefundType {
  return value === 'partial' ? 'partial' : 'full';
}

function normalizeRefundMethod(value: string): RefundMethod {
  return value === 'card_external' ? 'card_external' : 'cash';
}

function normalizeMovementType(value: string): CashShiftMovementType {
  if (value === 'withdrawal' || value === 'cash_refund') return value;
  return 'deposit';
}

function mapRefundItem(row: typeof refundItems.$inferSelect): RefundItemRecord {
  return {
    id: row.id,
    refundId: row.refundId,
    saleItemId: row.saleItemId,
    productId: row.productId,
    productNameSnapshot: row.productNameSnapshot,
    skuSnapshot: row.skuSnapshot,
    quantity: row.quantity,
    unitPriceCents: row.unitPriceCents,
    lineRefundCents: row.lineRefundCents,
    restocked: row.restocked,
  };
}

function mapRefund(
  row: typeof refunds.$inferSelect,
  items: Array<typeof refundItems.$inferSelect>
): RefundRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    refundNumber: row.refundNumber,
    saleId: row.saleId,
    saleNumberSnapshot: row.saleNumberSnapshot,
    terminalId: row.terminalId,
    terminalCodeSnapshot: row.terminalCodeSnapshot,
    cashShiftId: row.cashShiftId ?? null,
    processedByStaffId: row.processedByStaffId,
    processedByName: row.processedByNameSnapshot,
    authorizedByStaffId: row.authorizedByStaffId,
    authorizedByName: row.authorizedByNameSnapshot,
    authorizedByRole: normalizeRole(row.authorizedByRoleSnapshot),
    refundType: normalizeRefundType(row.refundType),
    refundMethod: normalizeRefundMethod(row.refundMethod),
    amountCents: row.amountCents,
    reason: row.reason,
    restockItems: row.restockItems,
    providerReference: row.providerReference,
    fiscalMetadata: row.fiscalMetadata ?? null,
    items: items.map(mapRefundItem),
    createdAt: toIso(row.createdAt),
  };
}

function mapShiftMovement(row: typeof cashShiftMovements.$inferSelect): CashShiftMovementRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    shiftId: row.shiftId,
    movementType: normalizeMovementType(row.movementType),
    amountCents: row.amountCents,
    reason: row.reason,
    referenceCode: row.referenceCode,
    relatedRefundId: row.relatedRefundId ?? null,
    actorStaffId: row.actorStaffId,
    actorName: row.actorNameSnapshot,
    createdAt: toIso(row.createdAt),
  };
}

/**
 * Computes net cash sales collected for a terminal during `[openedAt, endAt]`
 * using approved `cash` payment legs on `completed` sales (handles split cash+card accurately).
 */
type DbExecutor = Pick<typeof db, 'select'>;

async function computeTerminalCashSalesCents(
  shopId: number,
  terminalId: number,
  openedAt: Date,
  endAt: Date,
  executor: DbExecutor = db
): Promise<number> {
  const rows = await executor
    .select({
      totalCash: sql<number>`coalesce(sum(${salePayments.amountCents}), 0)::int`,
    })
    .from(salePayments)
    .innerJoin(sales, eq(salePayments.saleId, sales.id))
    .where(
      and(
        eq(sales.shopId, shopId),
        eq(sales.terminalId, terminalId),
        eq(sales.status, 'completed'),
        eq(salePayments.method, 'cash'),
        eq(salePayments.status, 'approved'),
        gte(sql`coalesce(${sales.completedAt}, ${sales.occurredAt})`, openedAt),
        lte(sql`coalesce(${sales.completedAt}, ${sales.occurredAt})`, endAt)
      )
    );
  return rows[0]?.totalCash ?? 0;
}

async function hydrateCashShift(
  row: typeof cashShifts.$inferSelect,
  movements: Array<typeof cashShiftMovements.$inferSelect>,
  executor: DbExecutor = db
): Promise<CashShiftRecord> {
  let cashSalesCents = row.cashSalesCents;
  let cashDepositsCents = row.cashDepositsCents;
  let cashWithdrawalsCents = row.cashWithdrawalsCents;
  let cashRefundsCents = row.cashRefundsCents;
  let expectedClosingCents = row.expectedClosingCents;

  // Live-recalculate open shift figures so drawer balance always includes recent cash sales & movements
  if (row.status === 'open') {
    cashSalesCents = await computeTerminalCashSalesCents(
      row.shopId,
      row.terminalId,
      row.openedAt,
      new Date(),
      executor
    );
    cashDepositsCents = movements
      .filter((m) => m.movementType === 'deposit')
      .reduce((sum, m) => sum + m.amountCents, 0);
    cashWithdrawalsCents = movements
      .filter((m) => m.movementType === 'withdrawal')
      .reduce((sum, m) => sum + m.amountCents, 0);
    cashRefundsCents = movements
      .filter((m) => m.movementType === 'cash_refund')
      .reduce((sum, m) => sum + m.amountCents, 0);
    expectedClosingCents = computeExpectedClosingCashCents({
      openingBalanceCents: row.openingBalanceCents,
      cashSalesCents,
      cashDepositsCents,
      cashWithdrawalsCents,
      cashRefundsCents,
    });
  }

  return {
    id: row.id,
    shopId: row.shopId,
    shiftCode: row.shiftCode,
    terminalId: row.terminalId,
    terminalCodeSnapshot: row.terminalCodeSnapshot,
    openedByStaffId: row.openedByStaffId,
    openedByName: row.openedByNameSnapshot,
    closedByStaffId: row.closedByStaffId ?? null,
    closedByName: row.closedByNameSnapshot,
    status: row.status === 'closed' ? 'closed' : 'open',
    openingBalanceCents: row.openingBalanceCents,
    cashSalesCents,
    cashDepositsCents,
    cashWithdrawalsCents,
    cashRefundsCents,
    expectedClosingCents,
    actualCashCountCents: row.actualCashCountCents ?? null,
    varianceCents: row.varianceCents ?? null,
    openingNotes: row.openingNotes,
    closingNotes: row.closingNotes,
    openedAt: toIso(row.openedAt),
    closedAt: row.closedAt ? toIso(row.closedAt) : null,
    movements: movements.map(mapShiftMovement),
  };
}

// -----------------------------------------------------------------------------
// Refunds & Partial Refunds with Authorization + Atomic Restock + Cash Shift Link
// -----------------------------------------------------------------------------

async function attachRefundSummariesToSalesWithExecutor(
  saleList: SaleRecord[],
  executor: DbExecutor
): Promise<SaleRecord[]> {
  if (saleList.length === 0) return saleList;
  const saleIds = saleList.map((s) => s.id);
  const refundRows = await executor
    .select()
    .from(refunds)
    .where(inArray(refunds.saleId, saleIds))
    .orderBy(desc(refunds.createdAt));

  const refundIds = refundRows.map((r) => r.id);
  const itemRows =
    refundIds.length > 0
      ? await executor
          .select()
          .from(refundItems)
          .where(inArray(refundItems.refundId, refundIds))
      : [];

  const itemsByRefundId = new Map<number, Array<typeof refundItems.$inferSelect>>();
  for (const item of itemRows) {
    const arr = itemsByRefundId.get(item.refundId) ?? [];
    arr.push(item);
    itemsByRefundId.set(item.refundId, arr);
  }

  const refundsBySaleId = new Map<number, RefundRecord[]>();
  for (const row of refundRows) {
    const mapped = mapRefund(row, itemsByRefundId.get(row.id) ?? []);
    const arr = refundsBySaleId.get(row.saleId) ?? [];
    arr.push(mapped);
    refundsBySaleId.set(row.saleId, arr);
  }

  return saleList.map((sale) => {
    const saleRefunds = refundsBySaleId.get(sale.id) ?? [];
    const refundedCents = saleRefunds.reduce((sum, r) => sum + r.amountCents, 0);
    const netTotalCents = Math.max(0, sale.totalCents - refundedCents);
    const refundStatus =
      refundedCents <= 0
        ? 'none'
        : refundedCents >= sale.totalCents
          ? 'refunded'
          : 'partially_refunded';
    return {
      ...sale,
      refundedCents,
      netTotalCents,
      refundStatus,
      refunds: saleRefunds,
    };
  });
}

export async function attachRefundSummariesToSales(saleList: SaleRecord[]): Promise<SaleRecord[]> {
  return attachRefundSummariesToSalesWithExecutor(saleList, db);
}

export async function createSaleRefund(
  saleId: number,
  input: CreateSaleRefundInput,
  actor: ManagementActor,
  authorizer: RefundAuthorizer
): Promise<{ refund: RefundRecord; sale: SaleRecord; idempotentReplay?: boolean }> {
  const shop = await ensureShopBootstrap();
  const sale = await getSaleById(saleId);
  if (!sale || sale.shopId !== shop.id) {
    throw new DomainConflictError('Sale transaction not found.', 'SALE_NOT_FOUND', 404);
  }
  if (sale.status !== 'completed') {
    throw new DomainConflictError(
      'Only completed sales can be refunded.',
      'SALE_NOT_REFUNDABLE',
      409
    );
  }

  const cleanIdempotencyKey = input.idempotencyKey?.trim() || null;

  return db.transaction(async (tx) => {
    // 1. Acquire exclusive row lock on the sale so concurrent refund requests serialize strictly
    const lockedSale = await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${sale.id} AND shop_id = ${shop.id} FOR UPDATE`
    );
    if (lockedSale.rows.length === 0) {
      throw new DomainConflictError('Sale transaction not found.', 'SALE_NOT_FOUND', 404);
    }

    // 2. Idempotency replay check (safe retry after network timeout without duplicating refund or restock)
    if (cleanIdempotencyKey) {
      const [existingByKey] = await tx
        .select()
        .from(refunds)
        .where(and(eq(refunds.shopId, shop.id), eq(refunds.idempotencyKey, cleanIdempotencyKey)))
        .limit(1);
      if (existingByKey) {
        if (existingByKey.saleId !== sale.id) {
          throw new DomainConflictError(
            'Idempotency key was already used for a different sale.',
            'REFUND_IDEMPOTENCY_CONFLICT',
            409
          );
        }
        const replayItems = await tx
          .select()
          .from(refundItems)
          .where(eq(refundItems.refundId, existingByKey.id));
        const [enrichedSale] = await attachRefundSummariesToSalesWithExecutor([sale], tx);
        return {
          refund: mapRefund(existingByKey, replayItems),
          sale: enrichedSale,
          idempotentReplay: true,
        };
      }
    }

    // 3. Load existing refunds for this sale inside the locked transaction
    const existingRefunds = await tx
      .select()
      .from(refunds)
      .where(and(eq(refunds.shopId, shop.id), eq(refunds.saleId, sale.id)));

    const existingRefundIds = existingRefunds.map((r) => r.id);
    const existingRefundItems =
      existingRefundIds.length > 0
        ? await tx
            .select()
            .from(refundItems)
            .where(inArray(refundItems.refundId, existingRefundIds))
        : [];

    const sortedExistingRefundItems = [...existingRefundItems].sort(
      (a, b) => a.refundId - b.refundId || a.id - b.id
    );
    const refundedQtyBySaleItem = new Map<number, number>();
    const refundedCentsBySaleItem = new Map<number, number>();
    const priorRefundQtysBySaleItem = new Map<number, number[]>();
    for (const ri of sortedExistingRefundItems) {
      refundedQtyBySaleItem.set(
        ri.saleItemId,
        (refundedQtyBySaleItem.get(ri.saleItemId) ?? 0) + ri.quantity
      );
      refundedCentsBySaleItem.set(
        ri.saleItemId,
        (refundedCentsBySaleItem.get(ri.saleItemId) ?? 0) + ri.lineRefundCents
      );
      const list = priorRefundQtysBySaleItem.get(ri.saleItemId) ?? [];
      list.push(ri.quantity);
      priorRefundQtysBySaleItem.set(ri.saleItemId, list);
    }

    const alreadyRefundedCents = existingRefunds.reduce((sum, r) => sum + r.amountCents, 0);
    if (alreadyRefundedCents >= sale.totalCents) {
      throw new DomainConflictError(
        'This sale has already been fully refunded.',
        'SALE_ALREADY_FULLY_REFUNDED',
        409
      );
    }

    const saleItemsById = new Map(sale.items.map((i) => [i.id, i]));
    const requestedMap = new Map<number, number>();
    for (const reqItem of input.items) {
      requestedMap.set(
        reqItem.saleItemId,
        (requestedMap.get(reqItem.saleItemId) ?? 0) + reqItem.quantity
      );
    }

    if (requestedMap.size === 0) {
      throw new DomainConflictError(
        'Select at least one line item quantity to refund.',
        'REFUND_ITEMS_REQUIRED',
        400
      );
    }

    const validatedLines: Array<{
      saleItemId: number;
      productId: number;
      variationId: number | null;
      productNameSnapshot: string;
      skuSnapshot: string;
      quantity: number;
      unitPriceCents: number;
      lineRefundCents: number;
    }> = [];

    let totalRefundCents = 0;

    for (const [saleItemId, qty] of requestedMap.entries()) {
      const saleItem = saleItemsById.get(saleItemId);
      if (!saleItem) {
        throw new DomainConflictError(
          `Sale line item #${saleItemId} does not belong to this transaction.`,
          'INVALID_SALE_ITEM',
          400
        );
      }
      const alreadyQty = refundedQtyBySaleItem.get(saleItemId) ?? 0;
      const remainingQty = saleItem.quantity - alreadyQty;
      if (qty <= 0 || qty > remainingQty) {
        throw new DomainConflictError(
          `Cannot refund ${qty} units of "${saleItem.productNameSnapshot}"; only ${remainingQty} refundable unit(s) remain.`,
          'REFUND_QUANTITY_EXCEEDED',
          409
        );
      }
      const lineRefundCents = calculateProportionalRefundLineCents({
        originalLineTotalCents: saleItem.lineTotalCents,
        originalQuantity: saleItem.quantity,
        alreadyRefundedLineCents: refundedCentsBySaleItem.get(saleItemId) ?? 0,
        remainingQuantity: remainingQty,
        refundQuantity: qty,
      });
      totalRefundCents += lineRefundCents;
      validatedLines.push({
        saleItemId,
        productId: saleItem.productId,
        variationId: saleItem.variationId ?? null,
        productNameSnapshot: saleItem.productNameSnapshot,
        skuSnapshot: saleItem.skuSnapshot,
        quantity: qty,
        unitPriceCents: saleItem.unitPriceCents,
        lineRefundCents,
      });
    }

    if (totalRefundCents <= 0 || alreadyRefundedCents + totalRefundCents > sale.totalCents) {
      throw new DomainConflictError(
        'Refund amount exceeds the remaining refundable total on this transaction.',
        'REFUND_AMOUNT_EXCEEDED',
        409
      );
    }

    const refundType: RefundType =
      alreadyRefundedCents + totalRefundCents === sale.totalCents ? 'full' : 'partial';

    // Link cash refunds to the refunding terminal's active open cash shift (fallback to sale's original terminal)
    let linkedShiftId: number | null = null;
    if (input.refundMethod === 'cash') {
      const candidateTerminalIds = Array.from(
        new Set(
          [actor.terminalId, sale.terminalId].filter(
            (tid): tid is number => typeof tid === 'number' && tid > 0
          )
        )
      );
      for (const tid of candidateTerminalIds) {
        const openShifts = await tx
          .select()
          .from(cashShifts)
          .where(
            and(
              eq(cashShifts.shopId, shop.id),
              eq(cashShifts.terminalId, tid),
              eq(cashShifts.status, 'open')
            )
          )
          .orderBy(desc(cashShifts.openedAt))
          .limit(1);
        if (openShifts[0]) {
          linkedShiftId = openShifts[0].id;
          break;
        }
      }
    }

    // Collision-free sequential refund number derived from PostgreSQL serial primary key
    const year = new Date().getUTCFullYear();
    const tempRefundNumber = `RF-REF-TMP-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    // Compute immutable proportional tax reversal snapshot ONLY if original sale has a Spanish VAT snapshot
    const originalSaleTaxSnapshot = extractSaleTaxSnapshot(sale);
    const saleItemIndexById = new Map(sale.items.map((item, idx) => [item.id, idx]));
    const refundFiscalMetadata = originalSaleTaxSnapshot
      ? (calculateRefundTaxFromSaleSnapshot({
          originalSaleId: sale.id,
          originalSnapshot: originalSaleTaxSnapshot,
          refundLines: validatedLines.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
            saleItemIndex: saleItemIndexById.get(line.saleItemId),
            priorRefundQuantities: priorRefundQtysBySaleItem.get(line.saleItemId) ?? [],
          })),
        }) as unknown as Record<string, unknown>)
      : null;

    const [insertedRaw] = await tx
      .insert(refunds)
      .values({
        shopId: shop.id,
        refundNumber: tempRefundNumber,
        idempotencyKey: cleanIdempotencyKey,
        saleId: sale.id,
        saleNumberSnapshot: sale.saleNumber,
        terminalId: actor.terminalId ?? sale.terminalId,
        terminalCodeSnapshot: sale.terminalCodeSnapshot,
        cashShiftId: linkedShiftId,
        processedByStaffId: actor.staffId,
        processedByNameSnapshot: actor.displayName,
        authorizedByStaffId: authorizer.staffId,
        authorizedByNameSnapshot: authorizer.displayName,
        authorizedByRoleSnapshot: authorizer.role,
        refundType,
        refundMethod: input.refundMethod,
        amountCents: totalRefundCents,
        reason: input.reason.trim(),
        restockItems: input.restockItems,
        providerReference: (input.providerReference ?? '').trim(),
        fiscalMetadata: refundFiscalMetadata,
      })
      .returning();

    const refundNumber = `RF-REF-${year}-${String(insertedRaw.id).padStart(6, '0')}`;
    const [insertedRefund] = await tx
      .update(refunds)
      .set({ refundNumber })
      .where(eq(refunds.id, insertedRaw.id))
      .returning();

    // Sort lines deterministically by productId ascending before locking rows to prevent deadlocks
    const orderedLines = [...validatedLines].sort((a, b) => a.productId - b.productId);
    const insertedItems: Array<typeof refundItems.$inferSelect> = [];

    for (const line of orderedLines) {
      const [ri] = await tx
        .insert(refundItems)
        .values({
          refundId: insertedRefund.id,
          saleItemId: line.saleItemId,
          productId: line.productId,
          productNameSnapshot: line.productNameSnapshot,
          skuSnapshot: line.skuSnapshot,
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
          lineRefundCents: line.lineRefundCents,
          restocked: input.restockItems,
        })
        .returning();
      insertedItems.push(ri);

      if (input.restockItems) {
        await tx.execute(
          sql`SELECT id FROM products WHERE id = ${line.productId} AND shop_id = ${shop.id} FOR UPDATE`
        );
        const [prodRow] = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, line.productId), eq(products.shopId, shop.id)))
          .limit(1);
        if (prodRow) {
          const before = prodRow.stockQuantity;
          const after = before + line.quantity;
          await tx
            .update(products)
            .set({
              stockQuantity: after,
              version: prodRow.version + 1,
              updatedAt: new Date(),
            })
            .where(eq(products.id, prodRow.id));

          if (line.variationId) {
            await tx.execute(
              sql`SELECT id FROM product_variations WHERE id = ${line.variationId} AND shop_id = ${shop.id} FOR UPDATE`
            );
            const [varRow] = await tx
              .select()
              .from(productVariations)
              .where(eq(productVariations.id, line.variationId))
              .limit(1);
            if (varRow) {
              await tx
                .update(productVariations)
                .set({
                  stockQuantity: varRow.stockQuantity + line.quantity,
                  updatedAt: new Date(),
                })
                .where(eq(productVariations.id, varRow.id));
            }
          }

          await tx.insert(stockMovements).values({
            shopId: shop.id,
            productId: prodRow.id,
            variationId: line.variationId,
            movementType: 'return_restock',
            quantityDelta: line.quantity,
            quantityBefore: before,
            quantityAfter: after,
            unitCostCentsSnapshot: prodRow.purchasePriceCents,
            reason: `Refund ${refundNumber}: ${input.reason.trim()}`,
            reference: refundNumber,
            actorStaffId: actor.staffId,
            actorEmail: actor.email,
          });
        }
      }
    }

    // Lock cash_shifts row FOR UPDATE and record automatic cash_refund movement atomically
    if (linkedShiftId) {
      await tx.execute(
        sql`SELECT id FROM cash_shifts WHERE id = ${linkedShiftId} AND shop_id = ${shop.id} FOR UPDATE`
      );
      const [shiftRow] = await tx
        .select()
        .from(cashShifts)
        .where(eq(cashShifts.id, linkedShiftId))
        .limit(1);

      if (shiftRow && shiftRow.status === 'open') {
        await tx.insert(cashShiftMovements).values({
          shopId: shop.id,
          shiftId: linkedShiftId,
          movementType: 'cash_refund',
          amountCents: totalRefundCents,
          reason: `Cash refund ${refundNumber} (${sale.saleNumber}): ${input.reason.trim()}`,
          referenceCode: refundNumber,
          relatedRefundId: insertedRefund.id,
          actorStaffId: actor.staffId,
          actorNameSnapshot: actor.displayName,
        });

        const nextRefunds = shiftRow.cashRefundsCents + totalRefundCents;
        const nextExpected = computeExpectedClosingCashCents({
          openingBalanceCents: shiftRow.openingBalanceCents,
          cashSalesCents: shiftRow.cashSalesCents,
          cashDepositsCents: shiftRow.cashDepositsCents,
          cashWithdrawalsCents: shiftRow.cashWithdrawalsCents,
          cashRefundsCents: nextRefunds,
        });
        await tx
          .update(cashShifts)
          .set({
            cashRefundsCents: nextRefunds,
            expectedClosingCents: nextExpected,
            updatedAt: new Date(),
          })
          .where(eq(cashShifts.id, linkedShiftId));
      }
    }

    const mappedRefund = mapRefund(insertedRefund, insertedItems);
    // Hydrate inside the same transaction so returned sale.refundedCents includes this new refund immediately
    const [enrichedSale] = await attachRefundSummariesToSalesWithExecutor([sale], tx);
    return {
      refund: mappedRefund,
      sale: enrichedSale,
      idempotentReplay: false,
    };
  });
}

export async function listRefunds(options: ListRefundsOptions = {}): Promise<RefundRecord[]> {
  const shop = await ensureShopBootstrap();
  const conditions = [eq(refunds.shopId, shop.id)];
  if (options.dateFrom) {
    const parsed = new Date(
      options.dateFrom.length === 10 ? `${options.dateFrom}T00:00:00.000Z` : options.dateFrom
    );
    if (!Number.isNaN(parsed.getTime())) conditions.push(gte(refunds.createdAt, parsed));
  }
  if (options.dateTo) {
    const parsed = new Date(
      options.dateTo.length === 10 ? `${options.dateTo}T23:59:59.999Z` : options.dateTo
    );
    if (!Number.isNaN(parsed.getTime())) conditions.push(lte(refunds.createdAt, parsed));
  }
  if (options.staffUserId) {
    conditions.push(eq(refunds.processedByStaffId, options.staffUserId));
  }
  if (options.refundMethod && options.refundMethod !== 'all') {
    conditions.push(eq(refunds.refundMethod, options.refundMethod));
  }

  const limit = Math.min(10_000, Math.max(1, options.limit ?? 200));
  const rows = await db
    .select()
    .from(refunds)
    .where(and(...conditions))
    .orderBy(desc(refunds.createdAt))
    .limit(limit);

  if (rows.length === 0) return [];
  const itemRows = await db
    .select()
    .from(refundItems)
    .where(inArray(refundItems.refundId, rows.map((r) => r.id)));
  const itemsByRefund = new Map<number, Array<typeof refundItems.$inferSelect>>();
  for (const item of itemRows) {
    const arr = itemsByRefund.get(item.refundId) ?? [];
    arr.push(item);
    itemsByRefund.set(item.refundId, arr);
  }

  return rows.map((r) => mapRefund(r, itemsByRefund.get(r.id) ?? []));
}

// -----------------------------------------------------------------------------
// Cash Management (Shifts, Opening Balances, Deposits, Withdrawals, Variance)
// -----------------------------------------------------------------------------

export async function openCashShift(
  input: OpenCashShiftInput,
  actor: ManagementActor
): Promise<CashShiftRecord> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    let terminalRow: typeof terminals.$inferSelect | undefined;

    if (input.terminalId) {
      const rows = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.id, input.terminalId), eq(terminals.shopId, shop.id)))
        .limit(1);
      terminalRow = rows[0];
    } else if (actor.terminalId) {
      const rows = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.id, actor.terminalId), eq(terminals.shopId, shop.id)))
        .limit(1);
      terminalRow = rows[0];
    }

    if (!terminalRow) {
      const rows = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.shopId, shop.id), eq(terminals.status, 'active')))
        .limit(1);
      terminalRow = rows[0];
    }

    if (!terminalRow) {
      throw new DomainConflictError('No active terminal found.', 'NO_ACTIVE_TERMINAL', 400);
    }

    // Lock terminal row so concurrent openCashShift calls on the same terminal serialize cleanly
    await tx.execute(
      sql`SELECT id FROM terminals WHERE id = ${terminalRow.id} AND shop_id = ${shop.id} FOR UPDATE`
    );

    const existingOpen = await tx
      .select()
      .from(cashShifts)
      .where(
        and(
          eq(cashShifts.shopId, shop.id),
          eq(cashShifts.terminalId, terminalRow.id),
          eq(cashShifts.status, 'open')
        )
      )
      .limit(1);

    if (existingOpen[0]) {
      throw new DomainConflictError(
        `Terminal ${terminalRow.code} already has an open cash shift (${existingOpen[0].shiftCode}). Close it before opening a new one.`,
        'SHIFT_ALREADY_OPEN',
        409
      );
    }

    const dateCompact = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const tempCode = `SHIFT-TMP-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    let insertedRaw: typeof cashShifts.$inferSelect;
    try {
      const [row] = await tx
        .insert(cashShifts)
        .values({
          shopId: shop.id,
          shiftCode: tempCode,
          terminalId: terminalRow.id,
          terminalCodeSnapshot: terminalRow.code,
          openedByStaffId: actor.staffId,
          openedByNameSnapshot: actor.displayName,
          status: 'open',
          openingBalanceCents: input.openingBalanceCents,
          cashSalesCents: 0,
          cashDepositsCents: 0,
          cashWithdrawalsCents: 0,
          cashRefundsCents: 0,
          expectedClosingCents: input.openingBalanceCents,
          openingNotes: (input.openingNotes ?? '').trim(),
          closingNotes: '',
        })
        .returning();
      insertedRaw = row;
    } catch (err) {
      const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ??
        (err as { cause?: { code?: string } })?.cause?.code;
      if (pgCode === '23505') {
        throw new DomainConflictError(
          `Terminal ${terminalRow.code} already has an open cash shift. Close it before opening a new one.`,
          'SHIFT_ALREADY_OPEN',
          409
        );
      }
      throw err;
    }

    const shiftCode = `SHIFT-${dateCompact}-${String(insertedRaw.id).padStart(4, '0')}`;
    const [inserted] = await tx
      .update(cashShifts)
      .set({ shiftCode })
      .where(eq(cashShifts.id, insertedRaw.id))
      .returning();

    return hydrateCashShift(inserted, [], tx);
  });
}

export async function getCashShiftById(shiftId: number): Promise<CashShiftRecord | null> {
  const shop = await ensureShopBootstrap();
  const rows = await db
    .select()
    .from(cashShifts)
    .where(and(eq(cashShifts.id, shiftId), eq(cashShifts.shopId, shop.id)))
    .limit(1);
  if (!rows[0]) return null;
  const movements = await db
    .select()
    .from(cashShiftMovements)
    .where(eq(cashShiftMovements.shiftId, shiftId))
    .orderBy(desc(cashShiftMovements.createdAt));
  return hydrateCashShift(rows[0], movements);
}

export async function listCashShifts(
  options: ListCashShiftsOptions = {}
): Promise<CashShiftRecord[]> {
  const shop = await ensureShopBootstrap();
  const conditions = [eq(cashShifts.shopId, shop.id)];
  if (options.status && options.status !== 'all') {
    conditions.push(eq(cashShifts.status, options.status));
  }
  if (options.terminalId) {
    conditions.push(eq(cashShifts.terminalId, options.terminalId));
  }
  if (options.staffUserId) {
    conditions.push(eq(cashShifts.openedByStaffId, options.staffUserId));
  }

  const limit = Math.min(200, Math.max(1, options.limit ?? 100));
  const rows = await db
    .select()
    .from(cashShifts)
    .where(and(...conditions))
    .orderBy(desc(cashShifts.openedAt))
    .limit(limit);

  if (rows.length === 0) return [];
  const movementRows = await db
    .select()
    .from(cashShiftMovements)
    .where(inArray(cashShiftMovements.shiftId, rows.map((r) => r.id)))
    .orderBy(desc(cashShiftMovements.createdAt));

  const movementsByShift = new Map<number, Array<typeof cashShiftMovements.$inferSelect>>();
  for (const m of movementRows) {
    const arr = movementsByShift.get(m.shiftId) ?? [];
    arr.push(m);
    movementsByShift.set(m.shiftId, arr);
  }

  return Promise.all(rows.map((row) => hydrateCashShift(row, movementsByShift.get(row.id) ?? [])));
}

export async function recordCashShiftMovement(
  shiftId: number,
  input: RecordCashShiftMovementInput,
  actor: ManagementActor
): Promise<CashShiftRecord> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM cash_shifts WHERE id = ${shiftId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    const rows = await tx
      .select()
      .from(cashShifts)
      .where(and(eq(cashShifts.id, shiftId), eq(cashShifts.shopId, shop.id)))
      .limit(1);
    const shift = rows[0];
    if (!shift) {
      throw new DomainConflictError('Cash shift not found.', 'SHIFT_NOT_FOUND', 404);
    }
    if (shift.status !== 'open') {
      throw new DomainConflictError(
        'Cannot record cash movements on a closed shift.',
        'SHIFT_CLOSED',
        409
      );
    }

    await tx.insert(cashShiftMovements).values({
      shopId: shop.id,
      shiftId: shift.id,
      movementType: input.movementType,
      amountCents: input.amountCents,
      reason: input.reason.trim(),
      referenceCode: (input.referenceCode ?? '').trim(),
      relatedRefundId: null,
      actorStaffId: actor.staffId,
      actorNameSnapshot: actor.displayName,
    });

    const movements = await tx
      .select()
      .from(cashShiftMovements)
      .where(eq(cashShiftMovements.shiftId, shift.id))
      .orderBy(desc(cashShiftMovements.createdAt));

    const nextDeposits = movements
      .filter((m) => m.movementType === 'deposit')
      .reduce((sum, m) => sum + m.amountCents, 0);
    const nextWithdrawals = movements
      .filter((m) => m.movementType === 'withdrawal')
      .reduce((sum, m) => sum + m.amountCents, 0);
    const nextRefunds = movements
      .filter((m) => m.movementType === 'cash_refund')
      .reduce((sum, m) => sum + m.amountCents, 0);

    const liveCashSales = await computeTerminalCashSalesCents(
      shop.id,
      shift.terminalId,
      shift.openedAt,
      new Date(),
      tx
    );

    const nextExpected = computeExpectedClosingCashCents({
      openingBalanceCents: shift.openingBalanceCents,
      cashSalesCents: liveCashSales,
      cashDepositsCents: nextDeposits,
      cashWithdrawalsCents: nextWithdrawals,
      cashRefundsCents: nextRefunds,
    });

    const [updated] = await tx
      .update(cashShifts)
      .set({
        cashSalesCents: liveCashSales,
        cashDepositsCents: nextDeposits,
        cashWithdrawalsCents: nextWithdrawals,
        cashRefundsCents: nextRefunds,
        expectedClosingCents: nextExpected,
        updatedAt: new Date(),
      })
      .where(eq(cashShifts.id, shift.id))
      .returning();

    return hydrateCashShift(updated, movements, tx);
  });
}

export async function closeCashShift(
  shiftId: number,
  input: CloseCashShiftInput,
  actor: ManagementActor
): Promise<CashShiftRecord> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM cash_shifts WHERE id = ${shiftId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    const rows = await tx
      .select()
      .from(cashShifts)
      .where(and(eq(cashShifts.id, shiftId), eq(cashShifts.shopId, shop.id)))
      .limit(1);
    const shift = rows[0];
    if (!shift) {
      throw new DomainConflictError('Cash shift not found.', 'SHIFT_NOT_FOUND', 404);
    }
    if (shift.status !== 'open') {
      throw new DomainConflictError('Cash shift is already closed.', 'SHIFT_ALREADY_CLOSED', 409);
    }

    const closedAt = new Date();
    const movements = await tx
      .select()
      .from(cashShiftMovements)
      .where(eq(cashShiftMovements.shiftId, shift.id))
      .orderBy(desc(cashShiftMovements.createdAt));

    const cashSalesCents = await computeTerminalCashSalesCents(
      shop.id,
      shift.terminalId,
      shift.openedAt,
      closedAt,
      tx
    );
    const cashDepositsCents = movements
      .filter((m) => m.movementType === 'deposit')
      .reduce((sum, m) => sum + m.amountCents, 0);
    const cashWithdrawalsCents = movements
      .filter((m) => m.movementType === 'withdrawal')
      .reduce((sum, m) => sum + m.amountCents, 0);
    const cashRefundsCents = movements
      .filter((m) => m.movementType === 'cash_refund')
      .reduce((sum, m) => sum + m.amountCents, 0);

    const expectedClosingCents = computeExpectedClosingCashCents({
      openingBalanceCents: shift.openingBalanceCents,
      cashSalesCents,
      cashDepositsCents,
      cashWithdrawalsCents,
      cashRefundsCents,
    });
    const varianceCents = computeCashVarianceCents(
      input.actualCashCountCents,
      expectedClosingCents
    );

    const [updated] = await tx
      .update(cashShifts)
      .set({
        status: 'closed',
        closedByStaffId: actor.staffId,
        closedByNameSnapshot: actor.displayName,
        cashSalesCents,
        cashDepositsCents,
        cashWithdrawalsCents,
        cashRefundsCents,
        expectedClosingCents,
        actualCashCountCents: input.actualCashCountCents,
        varianceCents,
        closingNotes: (input.closingNotes ?? '').trim(),
        closedAt,
        updatedAt: closedAt,
      })
      .where(eq(cashShifts.id, shift.id))
      .returning();

    return hydrateCashShift(updated, movements, tx);
  });
}

// -----------------------------------------------------------------------------
// Reports & Enriched Dashboard Aggregation (Real PostgreSQL Data — Zero VAT)
// -----------------------------------------------------------------------------

export async function getReportsOverview(
  filters: ReportsFilterInput = {}
): Promise<ReportsOverviewResponse> {
  const granularity: ReportGranularity =
    filters.granularity === 'weekly' || filters.granularity === 'monthly'
      ? filters.granularity
      : 'daily';

  const dateFrom = filters.dateFrom?.trim() || undefined;
  const dateTo = filters.dateTo?.trim() || undefined;

  const [completedSales, filteredRefunds, allProducts] = await Promise.all([
    listCompletedSalesForReporting({
      dateFrom,
      dateTo,
      staffUserId: filters.staffUserId,
      paymentMethod: filters.paymentMethod?.trim() || undefined,
      terminalId: filters.terminalId,
    }),
    listRefunds({
      dateFrom,
      dateTo,
      staffUserId: filters.staffUserId,
      limit: 10_000,
    }),
    listProducts(),
  ]);

  return buildReportsOverview({
    sales: completedSales,
    refunds: filteredRefunds,
    products: allProducts,
    filters: {
      granularity,
      dateFrom: dateFrom ?? null,
      dateTo: dateTo ?? null,
      staffUserId: filters.staffUserId ?? null,
      paymentMethod: filters.paymentMethod?.trim() || null,
      terminalId: filters.terminalId ?? null,
    },
  });
}

export async function getEnrichedDashboardSummary(): Promise<DashboardSummary> {
  const shop = await ensureShopBootstrap();
  const [overview, openShifts, terminalsAgg, staffAgg, recentSalesPage] = await Promise.all([
    getReportsOverview({ granularity: 'monthly' }),
    listCashShifts({ status: 'open', limit: 20 }),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(terminals)
      .where(and(eq(terminals.shopId, shop.id), eq(terminals.status, 'active'))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(staffUsers)
      .where(eq(staffUsers.isActive, true)),
    listSalesPaginated({ page: 1, pageSize: 6 }),
  ]);

  const enrichedRecent = await attachRefundSummariesToSales(recentSalesPage.items);

  return {
    totalSalesCents: overview.kpis.grossSalesCents,
    totalRefundsCents: overview.kpis.totalRefundsCents,
    netSalesCents: overview.kpis.netSalesCents,
    salesCount: overview.kpis.salesCount,
    refundsCount: overview.kpis.refundsCount,
    averageTicketCents: overview.kpis.averageTransactionValueCents,
    cashSalesCents: overview.paymentBreakdown.cashCents,
    cardSalesCents: overview.paymentBreakdown.cardCents,
    activeProductsCount: overview.kpis.totalActiveSkus,
    lowStockCount: overview.kpis.lowStockCount,
    outOfStockCount: overview.kpis.outOfStockCount,
    inventoryCostValueCents: overview.kpis.inventoryCostValueCents,
    inventoryRetailValueCents: overview.kpis.inventoryRetailValueCents,
    activeTerminalsCount: terminalsAgg[0]?.count ?? 0,
    activeStaffCount: staffAgg[0]?.count ?? 0,
    openShiftsCount: openShifts.length,
    openShiftExpectedCashCents: openShifts.reduce((sum, s) => sum + s.expectedClosingCents, 0),
    monthlySeries: overview.periodSeries.slice(-6).map((b) => ({
      monthKey: b.periodKey,
      totalCents: b.grossSalesCents,
      refundsCents: b.refundsCents,
      netCents: b.netSalesCents,
      salesCount: b.salesCount,
    })),
    topProducts: overview.productPerformance.slice(0, 5).map((p) => ({
      productId: p.productId,
      name: p.name,
      sku: p.sku,
      unitsSold: p.netUnitsSold,
      revenueCents: p.netRevenueCents,
    })),
    categoryBreakdown: overview.categoryPerformance.slice(0, 6).map((c) => ({
      category: c.category,
      unitsSold: c.unitsSold,
      revenueCents: c.netRevenueCents,
      sharePct: c.sharePct,
    })),
    recentSales: enrichedRecent.map((s) => ({
      id: s.id,
      saleNumber: s.saleNumber,
      cashierName: s.cashierNameSnapshot,
      terminalCode: s.terminalCodeSnapshot,
      paymentMethod: s.paymentMethod,
      totalCents: s.totalCents,
      refundedCents: s.refundedCents ?? 0,
      status: s.status,
      occurredAt: s.completedAt ?? s.occurredAt,
    })),
  };
}

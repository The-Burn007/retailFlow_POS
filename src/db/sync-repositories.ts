import crypto from 'crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  products,
  productVariations,
  saleItems,
  salePayments,
  sales,
  shops,
  stockMovements,
  syncOperations,
  terminals,
} from './schema.ts';
import { ensureShopBootstrap } from './repositories.ts';
import { DomainConflictError, mapFullProduct } from './inventory-repositories.ts';
import { calculateCartTotals } from '../shared/money.ts';
import { TaxCalculationError, validateOfflineSaleTaxSnapshot } from '../shared/tax-engine.ts';
import type {
  SaleItemRecord,
  SalePaymentRecord,
  SaleRecord,
  SyncOperationAck,
  UnitOfMeasure,
} from '../shared/types.ts';

export interface SyncActor {
  staffId: number;
  displayName: string;
  email: string;
  terminalId: number | null;
  deviceId: string;
}

export interface OfflineCashSaleSyncInput {
  operationId: string;
  deviceId: string;
  clientSaleUuid: string;
  localReceiptRef: string;
  terminalId?: number | null;
  terminalCode?: string;
  paymentMethod: string;
  cashTenderedCents: number;
  occurredAt: string;
  taxConfigVersion?: number | null;
  taxSnapshot?: import('../shared/tax-types.ts').SaleTaxSnapshot | null;
  items: Array<{
    productId: number;
    variationId?: number | null;
    sku: string;
    barcode?: string | null;
    name: string;
    unitPriceCents: number;
    quantity: number;
  }>;
}

export interface SyncProductCreateInput {
  operationId: string;
  deviceId: string;
  sku: string;
  barcode: string | null;
  name: string;
  description?: string;
  category: string;
  purchasePriceCents?: number;
  unitPriceCents: number;
  unitOfMeasure?: UnitOfMeasure;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}

export interface SyncProductUpdateInput {
  operationId: string;
  deviceId: string;
  productId: number;
  expectedVersion?: number;
  expectedUpdatedAt?: string;
  sku: string;
  barcode: string | null;
  name: string;
  description?: string;
  category: string;
  purchasePriceCents?: number;
  unitPriceCents: number;
  unitOfMeasure?: UnitOfMeasure;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}

export interface SyncShopUpdateInput {
  operationId: string;
  deviceId: string;
  expectedUpdatedAt?: string;
  name: string;
  addressLine: string;
  city: string;
  postalCode: string;
  defaultLocale: 'es' | 'en';
  receiptFooter: string;
}

const VALID_UNITS = new Set<UnitOfMeasure>([
  'unit',
  'kg',
  'g',
  'l',
  'ml',
  'm',
  'pack',
  'box',
]);

function normalizeUnit(value: string | undefined): UnitOfMeasure {
  return value && VALID_UNITS.has(value as UnitOfMeasure) ? (value as UnitOfMeasure) : 'unit';
}

function mapSavedAckRow(row: typeof syncOperations.$inferSelect): SyncOperationAck {
  const snapshot = (row.responseSnapshot ?? {}) as Record<string, unknown>;
  const warnings = Array.isArray(snapshot.warnings)
    ? snapshot.warnings.filter((w): w is string => typeof w === 'string')
    : undefined;

  return {
    ackId: `ack_${row.id}`,
    operationId: row.operationId,
    entity: row.entity,
    operation: row.operation,
    status:
      row.status === 'applied' ||
      row.status === 'duplicate' ||
      row.status === 'conflict' ||
      row.status === 'rejected'
        ? row.status
        : 'applied',
    serverTime: row.updatedAt.toISOString(),
    resourceId: row.resourceId ?? null,
    serverReference: row.serverReference ?? null,
    conflictCode: typeof snapshot.conflictCode === 'string' ? snapshot.conflictCode : null,
    conflictReason: row.conflictReason ?? null,
    warnings,
    serverSnapshot:
      snapshot.serverSnapshot && typeof snapshot.serverSnapshot === 'object'
        ? (snapshot.serverSnapshot as Record<string, unknown>)
        : null,
    sale:
      snapshot.sale && typeof snapshot.sale === 'object'
        ? (snapshot.sale as SaleRecord)
        : null,
    product:
      snapshot.product && typeof snapshot.product === 'object'
        ? (snapshot.product as SyncOperationAck['product'])
        : null,
  };
}

/**
 * Looks up a previously acknowledged sync operation by `(shop_id, operation_id)`.
 * Used during crash/interrupted-sync recovery before re-dispatching an `in_flight` item.
 */
export async function getSyncOperationAck(operationId: string): Promise<SyncOperationAck | null> {
  const cleaned = operationId.trim();
  if (!cleaned) return null;
  const shop = await ensureShopBootstrap();
  const [row] = await db
    .select()
    .from(syncOperations)
    .where(and(eq(syncOperations.shopId, shop.id), eq(syncOperations.operationId, cleaned)))
    .limit(1);

  if (!row) return null;
  return mapSavedAckRow(row);
}

/**
 * Idempotently synchronizes an offline cash sale to PostgreSQL.
 *
 * Financial safety guarantees:
 * 1. Strictly rejects non-cash payments (`OFFLINE_CARD_PAYMENT_FORBIDDEN`).
 * 2. Deduplicates by `(shop_id, operation_id)` AND `(shop_id, client_sale_uuid)`.
 * 3. NEVER silently overwrites an already completed financial record.
 * 4. Preserves original local identifiers (`clientSaleUuid`, `localReceiptRef`, `occurredAt`,
 *    `originDeviceId`) and historical prices collected offline so cash drawer reconciliation matches.
 * 5. Atomically deducts stock under row locks and records immutable `stock_movements`,
 *    surfacing explicit warnings if concurrent sales depleted stock or catalog price drifted.
 */
export async function syncOfflineCashSale(
  input: OfflineCashSaleSyncInput,
  actor: SyncActor
): Promise<SyncOperationAck> {
  if (input.paymentMethod !== 'cash') {
    throw new DomainConflictError(
      'Offline card or split-card payments are not supported. Only offline cash transactions can be synchronized.',
      'OFFLINE_CARD_PAYMENT_FORBIDDEN',
      400
    );
  }

  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    // 1. Check durable operation ledger first (strict operation-level idempotency)
    const [existingOp] = await tx
      .select()
      .from(syncOperations)
      .where(
        and(eq(syncOperations.shopId, shop.id), eq(syncOperations.operationId, input.operationId))
      )
      .limit(1);

    if (existingOp) {
      const ack = mapSavedAckRow(existingOp);
      return {
        ...ack,
        status: ack.status === 'conflict' || ack.status === 'rejected' ? ack.status : 'duplicate',
      };
    }

    // 2. Check existing sale by clientSaleUuid — NEVER duplicate or overwrite completed financial records
    const [existingSale] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.shopId, shop.id), eq(sales.clientSaleUuid, input.clientSaleUuid)))
      .limit(1);

    if (existingSale) {
      const [itemRows, paymentRows] = await Promise.all([
        tx.select().from(saleItems).where(eq(saleItems.saleId, existingSale.id)),
        tx.select().from(salePayments).where(eq(salePayments.saleId, existingSale.id)),
      ]);

      const mappedSale: SaleRecord = {
        id: existingSale.id,
        shopId: existingSale.shopId,
        saleNumber: existingSale.saleNumber ?? `RF-SALE-${String(existingSale.id).padStart(6, '0')}`,
        clientSaleUuid: existingSale.clientSaleUuid,
        terminalId: existingSale.terminalId,
        terminalCodeSnapshot: existingSale.terminalCodeSnapshot,
        staffUserId: existingSale.staffUserId,
        cashierNameSnapshot: existingSale.cashierNameSnapshot,
        status: existingSale.status as SaleRecord['status'],
        currencyCode: 'EUR',
        subtotalCents: existingSale.subtotalCents,
        totalCents: existingSale.totalCents,
        paidCents: existingSale.paidCents,
        remainingDueCents: Math.max(0, existingSale.totalCents - existingSale.paidCents),
        paymentMethod: existingSale.paymentMethod as SaleRecord['paymentMethod'],
        cashTenderedCents: existingSale.cashTenderedCents ?? null,
        changeDueCents: existingSale.changeDueCents ?? null,
        externalCardReference: existingSale.externalCardReference ?? null,
        cancellationReason: existingSale.cancellationReason,
        financialBreakdownSnapshot: existingSale.financialBreakdownSnapshot ?? null,
        fiscalMetadata: existingSale.fiscalMetadata ?? null,
        occurredAt: existingSale.occurredAt.toISOString(),
        completedAt: existingSale.completedAt ? existingSale.completedAt.toISOString() : null,
        cancelledAt: existingSale.cancelledAt ? existingSale.cancelledAt.toISOString() : null,
        syncedAt: existingSale.syncedAt.toISOString(),
        originDeviceId: existingSale.originDeviceId ?? null,
        localReceiptRef: existingSale.localReceiptRef ?? null,
        createdOffline: existingSale.createdOffline,
        syncOperationId: existingSale.syncOperationId ?? null,
        idempotentReplay: true,
        items: itemRows.map((r): SaleItemRecord => ({
          id: r.id,
          saleId: r.saleId,
          productId: r.productId,
          productStableUidSnapshot: r.productStableUidSnapshot ?? null,
          productNameSnapshot: r.productNameSnapshot,
          skuSnapshot: r.skuSnapshot,
          barcodeSnapshot: r.barcodeSnapshot ?? null,
          unitOfMeasureSnapshot: normalizeUnit(r.unitOfMeasureSnapshot),
          variationId: r.variationId ?? null,
          variationNameSnapshot: r.variationNameSnapshot,
          quantity: r.quantity,
          unitPriceCents: r.unitPriceCents,
          lineTotalCents: r.lineTotalCents,
          taxAllocationSnapshot: r.taxAllocationSnapshot ?? null,
        })),
        payments: paymentRows.map((p): SalePaymentRecord => ({
          id: p.id,
          shopId: p.shopId,
          saleId: p.saleId,
          idempotencyKey: p.idempotencyKey,
          method: p.method === 'card' ? 'card' : 'cash',
          adapterId: p.adapterId as SalePaymentRecord['adapterId'],
          status: p.status as SalePaymentRecord['status'],
          amountCents: p.amountCents,
          tenderedCents: p.tenderedCents ?? null,
          changeDueCents: p.changeDueCents ?? null,
          providerReference: p.providerReference,
          failureReason: p.failureReason,
          isSimulated: p.isSimulated,
          createdAt: p.createdAt.toISOString(),
          updatedAt: p.updatedAt.toISOString(),
        })),
      };

      const incomingTotals = calculateCartTotals(
        input.items.map((l) => ({ unitPriceCents: l.unitPriceCents, quantity: l.quantity }))
      );
      const totalsMismatch = existingSale.totalCents !== incomingTotals.totalCents;

      const status = totalsMismatch ? 'conflict' : 'duplicate';
      const conflictReason = totalsMismatch
        ? `Sale ${mappedSale.saleNumber} (${input.clientSaleUuid}) already exists as a completed record with total ${existingSale.totalCents} cents; incoming payload (${incomingTotals.totalCents} cents) was rejected to preserve immutable financial history.`
        : null;

      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: existingSale.terminalId,
          actorStaffId: actor.staffId,
          entity: 'cash_sale',
          operation: 'create',
          status,
          resourceId: String(existingSale.id),
          serverReference: mappedSale.saleNumber,
          conflictReason,
          responseSnapshot: {
            conflictCode: totalsMismatch ? 'COMPLETED_SALE_IMMUTABLE' : null,
            sale: mappedSale,
            serverSnapshot: {
              saleId: existingSale.id,
              saleNumber: mappedSale.saleNumber,
              totalCents: existingSale.totalCents,
              status: existingSale.status,
            },
          },
        })
        .returning();

      return mapSavedAckRow(opRow);
    }

    // 3. Resolve terminal
    let terminalRow: typeof terminals.$inferSelect | undefined;
    if (input.terminalId) {
      const found = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.id, input.terminalId), eq(terminals.shopId, shop.id)))
        .limit(1);
      terminalRow = found[0];
    }
    if (!terminalRow && input.terminalCode) {
      const found = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.code, input.terminalCode), eq(terminals.shopId, shop.id)))
        .limit(1);
      terminalRow = found[0];
    }
    if (!terminalRow) {
      const found = await tx
        .select()
        .from(terminals)
        .where(and(eq(terminals.shopId, shop.id), eq(terminals.status, 'active')))
        .orderBy(terminals.id)
        .limit(1);
      terminalRow = found[0];
    }
    if (!terminalRow) {
      throw new DomainConflictError(
        'No active checkout terminal is registered for this shop.',
        'NO_ACTIVE_TERMINAL',
        400
      );
    }

    // 4. Lock & inspect products in ascending ID order to avoid deadlocks
    const qtyByProduct = new Map<number, number>();
    for (const item of input.items) {
      qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.quantity);
    }
    const sortedProductIds = Array.from(qtyByProduct.keys()).sort((a, b) => a - b);
    const productRows = await tx
      .select()
      .from(products)
      .where(and(eq(products.shopId, shop.id), inArray(products.id, sortedProductIds)));

    const productMap = new Map(productRows.map((p) => [p.id, p]));
    const warnings: string[] = [];

    for (const productId of sortedProductIds) {
      await tx.execute(
        sql`SELECT id FROM products WHERE id = ${productId} AND shop_id = ${shop.id} FOR UPDATE`
      );
      const [freshRow] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
        .limit(1);
      if (!freshRow) {
        throw new DomainConflictError(
          `Product #${productId} no longer exists in PostgreSQL.`,
          'PRODUCT_NOT_FOUND',
          404
        );
      }
      productMap.set(productId, freshRow);
    }

    // 5. Compute decimal-safe totals using historical offline unit prices (zero VAT)
    const totals = calculateCartTotals(
      input.items.map((l) => ({
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
      }))
    );

    if (input.cashTenderedCents < totals.totalCents) {
      throw new DomainConflictError(
        'Offline cash tendered is less than total sale amount.',
        'INSUFFICIENT_CASH_TENDERED',
        400
      );
    }
    const changeDueCents = input.cashTenderedCents - totals.totalCents;

    // Detect price drift or stock shortage warnings (preserve financial sale record without losing cash ledger!)
    for (const line of input.items) {
      const prod = productMap.get(line.productId)!;
      if (prod.unitPriceCents !== line.unitPriceCents) {
        warnings.push(
          `PRICE_DRIFT: "${prod.name}" sold offline at ${line.unitPriceCents}c vs current catalog price ${prod.unitPriceCents}c.`
        );
      }
    }

    let validatedTaxSnapshot: import('../shared/tax-types.ts').SaleTaxSnapshot | null = null;
    const hasTaxSnapshot = input.taxSnapshot !== undefined && input.taxSnapshot !== null;
    const hasTaxVersion =
      input.taxConfigVersion !== undefined && input.taxConfigVersion !== null;

    if (hasTaxVersion && !hasTaxSnapshot) {
      throw new DomainConflictError(
        'Offline cash sale submitted a taxConfigVersion without a matching taxSnapshot.',
        'OFFLINE_TAX_SNAPSHOT_REQUIRED',
        400
      );
    }
    if (hasTaxSnapshot) {
      if (!hasTaxVersion || !Number.isSafeInteger(input.taxConfigVersion) || (input.taxConfigVersion ?? 0) < 1) {
        throw new DomainConflictError(
          'Offline cash sale with taxSnapshot must also submit a matching positive taxConfigVersion.',
          'OFFLINE_TAX_VERSION_REQUIRED',
          400
        );
      }
      try {
        validatedTaxSnapshot = validateOfflineSaleTaxSnapshot({
          snapshot: input.taxSnapshot,
          expectedTotalCents: totals.totalCents,
          expectedLineCount: input.items.length,
          expectedTaxConfigVersion: input.taxConfigVersion,
          expectedItems: input.items.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
          })),
        });
      } catch (err) {
        if (err instanceof TaxCalculationError) {
          throw new DomainConflictError(err.message, err.code, 400);
        }
        throw err;
      }
    }

    const now = new Date();
    const occurredAt = Number.isNaN(Date.parse(input.occurredAt))
      ? now
      : new Date(input.occurredAt);
    const year = occurredAt.getUTCFullYear();
    const tempNumber = `RF-OFFLINE-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    const [insertedSale] = await tx
      .insert(sales)
      .values({
        shopId: shop.id,
        saleNumber: tempNumber,
        clientSaleUuid: input.clientSaleUuid,
        terminalId: terminalRow.id,
        terminalCodeSnapshot: input.terminalCode || terminalRow.code,
        staffUserId: actor.staffId,
        cashierNameSnapshot: actor.displayName,
        status: 'completed',
        currencyCode: 'EUR',
        subtotalCents: validatedTaxSnapshot
          ? validatedTaxSnapshot.taxableBaseCents
          : totals.subtotalCents,
        totalCents: totals.totalCents,
        paidCents: totals.totalCents,
        paymentMethod: 'cash',
        cashTenderedCents: input.cashTenderedCents,
        changeDueCents,
        externalCardReference: '',
        cancellationReason: '',
        financialBreakdownSnapshot: validatedTaxSnapshot
          ? (validatedTaxSnapshot as unknown as typeof sales.$inferInsert.financialBreakdownSnapshot)
          : null,
        fiscalMetadata: null,
        originDeviceId: input.deviceId || actor.deviceId,
        localReceiptRef: input.localReceiptRef,
        createdOffline: true,
        syncOperationId: input.operationId,
        occurredAt,
        completedAt: occurredAt,
        syncedAt: now,
      })
      .returning();

    const finalSaleNumber = `RF-${year}-${String(insertedSale.id).padStart(6, '0')}`;
    const [numberedSale] = await tx
      .update(sales)
      .set({ saleNumber: finalSaleNumber })
      .where(eq(sales.id, insertedSale.id))
      .returning();

    const insertedItems = await tx
      .insert(saleItems)
      .values(
        input.items.map((line, idx) => {
          const prod = productMap.get(line.productId)!;
          const origLineTax = validatedTaxSnapshot?.lines[idx] ?? null;
          return {
            saleId: numberedSale.id,
            productId: prod.id,
            productStableUidSnapshot: prod.stableUid,
            productNameSnapshot: line.name || prod.name,
            skuSnapshot: line.sku || prod.sku,
            barcodeSnapshot: line.barcode ?? prod.barcode,
            unitOfMeasureSnapshot: prod.unitOfMeasure,
            variationId: line.variationId ?? null,
            variationNameSnapshot: '',
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: totals.lines[idx].lineTotalCents,
            taxAllocationSnapshot: origLineTax
              ? (origLineTax as unknown as Record<string, unknown>)
              : null,
          };
        })
      )
      .returning();

    const [insertedPayment] = await tx
      .insert(salePayments)
      .values({
        shopId: shop.id,
        saleId: numberedSale.id,
        idempotencyKey: `offline_cash_${input.clientSaleUuid}`,
        method: 'cash',
        adapterId: 'cash_drawer',
        status: 'approved',
        amountCents: totals.totalCents,
        tenderedCents: input.cashTenderedCents,
        changeDueCents,
        providerReference: input.localReceiptRef || 'OFFLINE-CASH',
        failureReason: '',
        isSimulated: false,
      })
      .returning();

    // 6. Deduct stock atomically & record stock movement audit trail
    for (const productId of sortedProductIds) {
      const prod = productMap.get(productId)!;
      const requiredQty = qtyByProduct.get(productId)!;
      const availableQty = prod.stockQuantity;
      const nextStock = Math.max(0, availableQty - requiredQty);
      const actualDelta = nextStock - availableQty;

      if (availableQty < requiredQty) {
        warnings.push(
          `STOCK_SHORTAGE: "${prod.name}" had ${availableQty} in stock when offline sale of ${requiredQty} synced (clamped to 0; manual inventory count recommended).`
        );
      }

      await tx
        .update(products)
        .set({
          stockQuantity: nextStock,
          version: prod.version + 1,
          updatedAt: now,
        })
        .where(eq(products.id, productId));

      await tx.insert(stockMovements).values({
        shopId: shop.id,
        productId,
        variationId: null,
        movementType: 'sale',
        quantityBefore: availableQty,
        quantityDelta: actualDelta,
        quantityAfter: nextStock,
        reason: `Offline cash sale ${finalSaleNumber} (${input.localReceiptRef})`,
        reference: finalSaleNumber,
        actorStaffId: actor.staffId,
        actorEmail: actor.email,
      });
    }

    // Deduct variation stock atomically if any offline sale line referenced a variation
    const qtyByVariation = new Map<number, number>();
    for (const line of input.items) {
      if (line.variationId) {
        qtyByVariation.set(
          line.variationId,
          (qtyByVariation.get(line.variationId) ?? 0) + line.quantity
        );
      }
    }
    const sortedVariationIds = Array.from(qtyByVariation.keys()).sort((a, b) => a - b);
    for (const variationId of sortedVariationIds) {
      await tx.execute(
        sql`SELECT id FROM product_variations WHERE id = ${variationId} AND shop_id = ${shop.id} FOR UPDATE`
      );
      const [varRow] = await tx
        .select()
        .from(productVariations)
        .where(and(eq(productVariations.id, variationId), eq(productVariations.shopId, shop.id)))
        .limit(1);
      if (varRow) {
        const deducted = qtyByVariation.get(variationId)!;
        const nextVarQty = Math.max(0, varRow.stockQuantity - deducted);
        await tx
          .update(productVariations)
          .set({ stockQuantity: nextVarQty, updatedAt: now })
          .where(eq(productVariations.id, variationId));
      }
    }

    const mappedSale: SaleRecord = {
      id: numberedSale.id,
      shopId: numberedSale.shopId,
      saleNumber: finalSaleNumber,
      clientSaleUuid: numberedSale.clientSaleUuid,
      terminalId: numberedSale.terminalId,
      terminalCodeSnapshot: numberedSale.terminalCodeSnapshot,
      staffUserId: numberedSale.staffUserId,
      cashierNameSnapshot: numberedSale.cashierNameSnapshot,
      status: 'completed',
      currencyCode: 'EUR',
      subtotalCents: numberedSale.subtotalCents,
      totalCents: numberedSale.totalCents,
      paidCents: numberedSale.paidCents,
      remainingDueCents: 0,
      paymentMethod: 'cash',
      cashTenderedCents: numberedSale.cashTenderedCents ?? null,
      changeDueCents: numberedSale.changeDueCents ?? null,
      externalCardReference: null,
      cancellationReason: '',
      financialBreakdownSnapshot: numberedSale.financialBreakdownSnapshot ?? null,
      fiscalMetadata: numberedSale.fiscalMetadata ?? null,
      occurredAt: numberedSale.occurredAt.toISOString(),
      completedAt: numberedSale.completedAt ? numberedSale.completedAt.toISOString() : null,
      cancelledAt: null,
      syncedAt: numberedSale.syncedAt.toISOString(),
      originDeviceId: numberedSale.originDeviceId ?? null,
      localReceiptRef: numberedSale.localReceiptRef ?? null,
      createdOffline: true,
      syncOperationId: input.operationId,
      items: insertedItems.map((r): SaleItemRecord => ({
        id: r.id,
        saleId: r.saleId,
        productId: r.productId,
        productStableUidSnapshot: r.productStableUidSnapshot ?? null,
        productNameSnapshot: r.productNameSnapshot,
        skuSnapshot: r.skuSnapshot,
        barcodeSnapshot: r.barcodeSnapshot ?? null,
        unitOfMeasureSnapshot: normalizeUnit(r.unitOfMeasureSnapshot),
        variationId: r.variationId ?? null,
        variationNameSnapshot: r.variationNameSnapshot,
        quantity: r.quantity,
        unitPriceCents: r.unitPriceCents,
        lineTotalCents: r.lineTotalCents,
        taxAllocationSnapshot: r.taxAllocationSnapshot ?? null,
      })),
      payments: [
        {
          id: insertedPayment.id,
          shopId: insertedPayment.shopId,
          saleId: insertedPayment.saleId,
          idempotencyKey: insertedPayment.idempotencyKey,
          method: 'cash',
          adapterId: 'cash_drawer',
          status: 'approved',
          amountCents: insertedPayment.amountCents,
          tenderedCents: insertedPayment.tenderedCents ?? null,
          changeDueCents: insertedPayment.changeDueCents ?? null,
          providerReference: insertedPayment.providerReference,
          failureReason: '',
          isSimulated: false,
          createdAt: insertedPayment.createdAt.toISOString(),
          updatedAt: insertedPayment.updatedAt.toISOString(),
        },
      ],
    };

    const [opRow] = await tx
      .insert(syncOperations)
      .values({
        shopId: shop.id,
        operationId: input.operationId,
        deviceId: input.deviceId || actor.deviceId,
        terminalId: terminalRow.id,
        actorStaffId: actor.staffId,
        entity: 'cash_sale',
        operation: 'create',
        status: 'applied',
        resourceId: String(numberedSale.id),
        serverReference: finalSaleNumber,
        conflictReason: warnings.length > 0 ? warnings.join(' ') : null,
        responseSnapshot: {
          warnings,
          sale: mappedSale,
        },
      })
      .returning();

    return mapSavedAckRow(opRow);
  });
}

/**
 * Idempotent offline product create with SKU/barcode conflict detection.
 */
export async function syncProductCreate(
  input: SyncProductCreateInput,
  actor: SyncActor
): Promise<SyncOperationAck> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const [existingOp] = await tx
      .select()
      .from(syncOperations)
      .where(
        and(eq(syncOperations.shopId, shop.id), eq(syncOperations.operationId, input.operationId))
      )
      .limit(1);

    if (existingOp) {
      const ack = mapSavedAckRow(existingOp);
      return {
        ...ack,
        status: ack.status === 'conflict' || ack.status === 'rejected' ? ack.status : 'duplicate',
      };
    }

    // Check SKU conflict
    const [skuClash] = await tx
      .select()
      .from(products)
      .where(and(eq(products.shopId, shop.id), eq(products.sku, input.sku)))
      .limit(1);

    if (skuClash) {
      const conflictReason = `SKU "${input.sku}" already exists on the server ("${skuClash.name}").`;
      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: actor.terminalId,
          actorStaffId: actor.staffId,
          entity: 'product',
          operation: 'create',
          status: 'conflict',
          resourceId: String(skuClash.id),
          serverReference: skuClash.sku,
          conflictReason,
          responseSnapshot: {
            conflictCode: 'SKU_CONFLICT',
            serverSnapshot: mapFullProduct(skuClash) as unknown as Record<string, unknown>,
          },
        })
        .returning();
      return mapSavedAckRow(opRow);
    }

    if (input.barcode) {
      const [barcodeClash] = await tx
        .select()
        .from(products)
        .where(and(eq(products.shopId, shop.id), eq(products.barcode, input.barcode)))
        .limit(1);
      if (barcodeClash) {
        const conflictReason = `Barcode "${input.barcode}" is already assigned to "${barcodeClash.name}".`;
        const [opRow] = await tx
          .insert(syncOperations)
          .values({
            shopId: shop.id,
            operationId: input.operationId,
            deviceId: input.deviceId || actor.deviceId,
            terminalId: actor.terminalId,
            actorStaffId: actor.staffId,
            entity: 'product',
            operation: 'create',
            status: 'conflict',
            resourceId: String(barcodeClash.id),
            serverReference: barcodeClash.sku,
            conflictReason,
            responseSnapshot: {
              conflictCode: 'BARCODE_CONFLICT',
              serverSnapshot: mapFullProduct(barcodeClash) as unknown as Record<string, unknown>,
            },
          })
          .returning();
        return mapSavedAckRow(opRow);
      }
    }

    const [inserted] = await tx
      .insert(products)
      .values({
        stableUid: `prod_${crypto.randomUUID()}`,
        shopId: shop.id,
        sku: input.sku,
        barcode: input.barcode,
        name: input.name,
        description: input.description ?? '',
        category: input.category,
        purchasePriceCents: input.purchasePriceCents ?? 0,
        unitPriceCents: input.unitPriceCents,
        unitOfMeasure: input.unitOfMeasure ?? 'unit',
        stockQuantity: input.stockQuantity,
        damagedQuantity: 0,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        version: 1,
        taxProfileRef: null,
      })
      .returning();

    const mapped = mapFullProduct(inserted);
    const [opRow] = await tx
      .insert(syncOperations)
      .values({
        shopId: shop.id,
        operationId: input.operationId,
        deviceId: input.deviceId || actor.deviceId,
        terminalId: actor.terminalId,
        actorStaffId: actor.staffId,
        entity: 'product',
        operation: 'create',
        status: 'applied',
        resourceId: String(inserted.id),
        serverReference: inserted.sku,
        conflictReason: null,
        responseSnapshot: {
          product: mapped,
        },
      })
      .returning();

    return mapSavedAckRow(opRow);
  });
}

/**
 * Idempotent offline product update with optimistic concurrency (`expectedVersion` /
 * `expectedUpdatedAt`) conflict detection so simultaneous multi-device edits never
 * silently overwrite each other.
 */
export async function syncProductUpdate(
  input: SyncProductUpdateInput,
  actor: SyncActor
): Promise<SyncOperationAck> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const [existingOp] = await tx
      .select()
      .from(syncOperations)
      .where(
        and(eq(syncOperations.shopId, shop.id), eq(syncOperations.operationId, input.operationId))
      )
      .limit(1);

    if (existingOp) {
      const ack = mapSavedAckRow(existingOp);
      return {
        ...ack,
        status: ack.status === 'conflict' || ack.status === 'rejected' ? ack.status : 'duplicate',
      };
    }

    await tx.execute(
      sql`SELECT id FROM products WHERE id = ${input.productId} AND shop_id = ${shop.id} FOR UPDATE`
    );

    const [current] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, input.productId), eq(products.shopId, shop.id)))
      .limit(1);

    if (!current) {
      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: actor.terminalId,
          actorStaffId: actor.staffId,
          entity: 'product',
          operation: 'update',
          status: 'conflict',
          resourceId: String(input.productId),
          serverReference: input.sku,
          conflictReason: `Product #${input.productId} was deleted on the server before this offline update synced.`,
          responseSnapshot: {
            conflictCode: 'RESOURCE_DELETED',
            serverSnapshot: null,
          },
        })
        .returning();
      return mapSavedAckRow(opRow);
    }

    const versionMismatch =
      typeof input.expectedVersion === 'number' && current.version !== input.expectedVersion;
    const timestampMismatch =
      !versionMismatch &&
      typeof input.expectedUpdatedAt === 'string' &&
      input.expectedUpdatedAt.length > 0 &&
      current.updatedAt.toISOString() !== input.expectedUpdatedAt &&
      Date.parse(current.updatedAt.toISOString()) > Date.parse(input.expectedUpdatedAt);

    if (versionMismatch || timestampMismatch) {
      const currentMapped = mapFullProduct(current);
      const conflictReason = `Simultaneous update conflict on "${current.name}" (${current.sku}): server is at version ${current.version} (expected ${input.expectedVersion ?? 'older snapshot'}). Local changes were not overwritten.`;
      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: actor.terminalId,
          actorStaffId: actor.staffId,
          entity: 'product',
          operation: 'update',
          status: 'conflict',
          resourceId: String(current.id),
          serverReference: current.sku,
          conflictReason,
          responseSnapshot: {
            conflictCode: 'VERSION_CONFLICT',
            serverSnapshot: currentMapped as unknown as Record<string, unknown>,
          },
        })
        .returning();
      return mapSavedAckRow(opRow);
    }

    // Check SKU/barcode collision with another product
    const [skuClash] = await tx
      .select()
      .from(products)
      .where(
        and(eq(products.shopId, shop.id), eq(products.sku, input.sku), ne(products.id, current.id))
      )
      .limit(1);
    if (skuClash) {
      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: actor.terminalId,
          actorStaffId: actor.staffId,
          entity: 'product',
          operation: 'update',
          status: 'conflict',
          resourceId: String(current.id),
          serverReference: current.sku,
          conflictReason: `SKU "${input.sku}" conflicts with existing product "${skuClash.name}".`,
          responseSnapshot: {
            conflictCode: 'SKU_CONFLICT',
            serverSnapshot: mapFullProduct(skuClash) as unknown as Record<string, unknown>,
          },
        })
        .returning();
      return mapSavedAckRow(opRow);
    }

    if (input.barcode) {
      const [barcodeClash] = await tx
        .select()
        .from(products)
        .where(
          and(
            eq(products.shopId, shop.id),
            eq(products.barcode, input.barcode),
            ne(products.id, current.id)
          )
        )
        .limit(1);
      if (barcodeClash) {
        const [opRow] = await tx
          .insert(syncOperations)
          .values({
            shopId: shop.id,
            operationId: input.operationId,
            deviceId: input.deviceId || actor.deviceId,
            terminalId: actor.terminalId,
            actorStaffId: actor.staffId,
            entity: 'product',
            operation: 'update',
            status: 'conflict',
            resourceId: String(current.id),
            serverReference: current.sku,
            conflictReason: `Barcode "${input.barcode}" conflicts with existing product "${barcodeClash.name}".`,
            responseSnapshot: {
              conflictCode: 'BARCODE_CONFLICT',
              serverSnapshot: mapFullProduct(barcodeClash) as unknown as Record<string, unknown>,
            },
          })
          .returning();
        return mapSavedAckRow(opRow);
      }
    }

    const [updated] = await tx
      .update(products)
      .set({
        sku: input.sku,
        barcode: input.barcode,
        name: input.name,
        description: input.description ?? current.description,
        category: input.category,
        purchasePriceCents: input.purchasePriceCents ?? current.purchasePriceCents,
        unitPriceCents: input.unitPriceCents,
        unitOfMeasure: input.unitOfMeasure ?? current.unitOfMeasure,
        stockQuantity: input.stockQuantity,
        lowStockThreshold: input.lowStockThreshold,
        isActive: input.isActive,
        version: current.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(products.id, current.id), eq(products.shopId, shop.id)))
      .returning();

    if (updated.stockQuantity !== current.stockQuantity) {
      await tx.insert(stockMovements).values({
        shopId: shop.id,
        productId: updated.id,
        variationId: null,
        movementType: 'adjustment',
        quantityBefore: current.stockQuantity,
        quantityDelta: updated.stockQuantity - current.stockQuantity,
        quantityAfter: updated.stockQuantity,
        unitCostCentsSnapshot: updated.purchasePriceCents,
        reason: `Offline product sync update (${input.operationId})`,
        reference: input.operationId,
        actorStaffId: actor.staffId,
        actorEmail: actor.email,
      });
    }

    const mapped = mapFullProduct(updated);
    const [opRow] = await tx
      .insert(syncOperations)
      .values({
        shopId: shop.id,
        operationId: input.operationId,
        deviceId: input.deviceId || actor.deviceId,
        terminalId: actor.terminalId,
        actorStaffId: actor.staffId,
        entity: 'product',
        operation: 'update',
        status: 'applied',
        resourceId: String(updated.id),
        serverReference: updated.sku,
        conflictReason: null,
        responseSnapshot: {
          product: mapped,
        },
      })
      .returning();

    return mapSavedAckRow(opRow);
  });
}

/**
 * Idempotent offline shop profile update with optimistic timestamp check.
 */
export async function syncShopUpdate(
  input: SyncShopUpdateInput,
  actor: SyncActor
): Promise<SyncOperationAck> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const [existingOp] = await tx
      .select()
      .from(syncOperations)
      .where(
        and(eq(syncOperations.shopId, shop.id), eq(syncOperations.operationId, input.operationId))
      )
      .limit(1);

    if (existingOp) {
      const ack = mapSavedAckRow(existingOp);
      return {
        ...ack,
        status: ack.status === 'conflict' || ack.status === 'rejected' ? ack.status : 'duplicate',
      };
    }

    const [currentShop] = await tx.select().from(shops).where(eq(shops.id, shop.id)).limit(1);
    if (
      currentShop &&
      input.expectedUpdatedAt &&
      Date.parse(currentShop.updatedAt.toISOString()) > Date.parse(input.expectedUpdatedAt)
    ) {
      const [opRow] = await tx
        .insert(syncOperations)
        .values({
          shopId: shop.id,
          operationId: input.operationId,
          deviceId: input.deviceId || actor.deviceId,
          terminalId: actor.terminalId,
          actorStaffId: actor.staffId,
          entity: 'shop',
          operation: 'update',
          status: 'conflict',
          resourceId: String(shop.id),
          serverReference: currentShop.name,
          conflictReason: `Shop profile was modified more recently on the server (${currentShop.updatedAt.toISOString()}).`,
          responseSnapshot: {
            conflictCode: 'VERSION_CONFLICT',
            serverSnapshot: {
              id: currentShop.id,
              name: currentShop.name,
              addressLine: currentShop.addressLine,
              city: currentShop.city,
              postalCode: currentShop.postalCode,
              defaultLocale: currentShop.defaultLocale,
              receiptFooter: currentShop.receiptFooter,
              updatedAt: currentShop.updatedAt.toISOString(),
            },
          },
        })
        .returning();
      return mapSavedAckRow(opRow);
    }

    const [updated] = await tx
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

    const [opRow] = await tx
      .insert(syncOperations)
      .values({
        shopId: shop.id,
        operationId: input.operationId,
        deviceId: input.deviceId || actor.deviceId,
        terminalId: actor.terminalId,
        actorStaffId: actor.staffId,
        entity: 'shop',
        operation: 'update',
        status: 'applied',
        resourceId: String(updated.id),
        serverReference: updated.name,
        conflictReason: null,
        responseSnapshot: {
          serverSnapshot: {
            id: updated.id,
            name: updated.name,
            updatedAt: updated.updatedAt.toISOString(),
          },
        },
      })
      .returning();

    return mapSavedAckRow(opRow);
  });
}

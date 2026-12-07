import crypto from 'crypto';
import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  products,
  productVariations,
  saleItems,
  salePayments,
  sales,
  stockMovements,
  suspendedSales,
  terminals,
} from './schema.ts';
import { ensureShopBootstrap } from './repositories.ts';
import { DomainConflictError } from './inventory-repositories.ts';
import { computeLiveSaleTaxIfActive } from './tax-repositories.ts';
import { calculateCartTotals, calculatePaymentSettlement } from '../shared/money.ts';
import type { PaymentAdapterRegistry } from '../server/payment-adapters.ts';
import type {
  CardAdapterId,
  PaginatedResult,
  PaymentAttemptStatus,
  PaymentLegMethod,
  PaymentMethod,
  SaleItemRecord,
  SalePaymentRecord,
  SaleRecord,
  SaleStatus,
  SuspendedSaleItemSnapshot,
  SuspendedSaleRecord,
  UnitOfMeasure,
} from '../shared/types.ts';

export interface SaleActor {
  staffId: number;
  displayName: string;
  email: string;
  terminalId: number | null;
}

export interface CreateSaleDraftInput {
  clientSaleUuid: string;
  terminalId?: number | null;
  items: Array<{
    productId: number;
    variationId?: number | null;
    quantity: number;
  }>;
}

export interface AddSalePaymentInput {
  idempotencyKey: string;
  method: PaymentLegMethod;
  amountCents: number;
  tenderedCents?: number | null;
  adapterId?: Exclude<CardAdapterId, 'cash_drawer'>;
  providerReference?: string;
  simulatedOutcome?: PaymentAttemptStatus;
}

export interface ReconcileSalePaymentInput {
  action: 'query_status' | 'confirm_approved' | 'confirm_declined' | 'confirm_cancelled';
  providerReference?: string;
  failureReason?: string;
  simulatedResolvedStatus?: PaymentAttemptStatus;
}

export interface SuspendSaleInput {
  label: string;
  terminalId?: number | null;
  items: Array<{
    productId: number;
    variationId?: number | null;
    quantity: number;
  }>;
}

export interface ListSalesOptions {
  search?: string;
  status?: string;
  paymentMethod?: string;
  terminalId?: number;
  staffUserId?: number;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  pageSize?: number;
}

function toIso(d: Date): string {
  return d.toISOString();
}

function normalizeSaleStatus(value: string): SaleStatus {
  if (
    value === 'open' ||
    value === 'pending_payment' ||
    value === 'payment_uncertain' ||
    value === 'completed' ||
    value === 'cancelled' ||
    value === 'failed'
  ) {
    return value;
  }
  return 'open';
}

function normalizePaymentMethod(value: string): PaymentMethod {
  if (value === 'external_card_terminal' || value === 'split') {
    return value;
  }
  return 'cash';
}

function normalizeAttemptStatus(value: string): PaymentAttemptStatus {
  if (
    value === 'pending' ||
    value === 'approved' ||
    value === 'declined' ||
    value === 'cancelled' ||
    value === 'unknown'
  ) {
    return value;
  }
  return 'unknown';
}

function normalizeAdapterId(value: string): CardAdapterId {
  if (value === 'external_bank_terminal' || value === 'dev_simulated_card') {
    return value;
  }
  return 'cash_drawer';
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

function normalizeUnitOfMeasure(value: string): UnitOfMeasure {
  return VALID_UNITS.has(value as UnitOfMeasure) ? (value as UnitOfMeasure) : 'unit';
}

function mapSaleItem(row: typeof saleItems.$inferSelect): SaleItemRecord {
  return {
    id: row.id,
    saleId: row.saleId,
    productId: row.productId,
    productStableUidSnapshot: row.productStableUidSnapshot ?? null,
    productNameSnapshot: row.productNameSnapshot,
    skuSnapshot: row.skuSnapshot,
    barcodeSnapshot: row.barcodeSnapshot ?? null,
    unitOfMeasureSnapshot: normalizeUnitOfMeasure(row.unitOfMeasureSnapshot || 'unit'),
    variationId: row.variationId ?? null,
    variationNameSnapshot: row.variationNameSnapshot || '',
    quantity: row.quantity,
    unitPriceCents: row.unitPriceCents,
    lineTotalCents: row.lineTotalCents,
    taxAllocationSnapshot: row.taxAllocationSnapshot ?? null,
  };
}

function mapSalePayment(row: typeof salePayments.$inferSelect): SalePaymentRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    saleId: row.saleId,
    idempotencyKey: row.idempotencyKey,
    method: row.method === 'card' ? 'card' : 'cash',
    adapterId: normalizeAdapterId(row.adapterId),
    status: normalizeAttemptStatus(row.status),
    amountCents: row.amountCents,
    tenderedCents: row.tenderedCents ?? null,
    changeDueCents: row.changeDueCents ?? null,
    providerReference: row.providerReference,
    failureReason: row.failureReason,
    isSimulated: row.isSimulated,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapSaleRecord(
  row: typeof sales.$inferSelect,
  items: SaleItemRecord[],
  payments: SalePaymentRecord[]
): SaleRecord {
  const settlement = calculatePaymentSettlement(row.totalCents, payments);
  return {
    id: row.id,
    shopId: row.shopId,
    saleNumber: row.saleNumber ?? `RF-SALE-${String(row.id).padStart(6, '0')}`,
    clientSaleUuid: row.clientSaleUuid,
    terminalId: row.terminalId,
    terminalCodeSnapshot: row.terminalCodeSnapshot,
    staffUserId: row.staffUserId,
    cashierNameSnapshot: row.cashierNameSnapshot,
    status: normalizeSaleStatus(row.status),
    currencyCode: 'EUR',
    subtotalCents: row.subtotalCents,
    totalCents: row.totalCents,
    paidCents: row.paidCents,
    remainingDueCents: settlement.remainingDueCents,
    paymentMethod: normalizePaymentMethod(row.paymentMethod),
    cashTenderedCents: row.cashTenderedCents ?? null,
    changeDueCents: row.changeDueCents ?? null,
    externalCardReference: row.externalCardReference ?? null,
    cancellationReason: row.cancellationReason,
    financialBreakdownSnapshot: row.financialBreakdownSnapshot ?? null,
    fiscalMetadata: row.fiscalMetadata ?? null,
    occurredAt: toIso(row.occurredAt),
    completedAt: row.completedAt ? toIso(row.completedAt) : null,
    cancelledAt: row.cancelledAt ? toIso(row.cancelledAt) : null,
    syncedAt: toIso(row.syncedAt),
    originDeviceId: row.originDeviceId ?? null,
    localReceiptRef: row.localReceiptRef ?? null,
    createdOffline: row.createdOffline ?? false,
    syncOperationId: row.syncOperationId ?? null,
    items,
    payments,
  };
}

function derivePaymentMethod(payments: SalePaymentRecord[]): PaymentMethod {
  const approved = payments.filter((p) => p.status === 'approved');
  const hasApprovedCash = approved.some((p) => p.method === 'cash');
  const hasApprovedCard = approved.some((p) => p.method === 'card');

  if (hasApprovedCash && hasApprovedCard) {
    return 'split';
  }
  if (hasApprovedCard) {
    return 'external_card_terminal';
  }
  if (hasApprovedCash) {
    return 'cash';
  }
  const hasAnyCard = payments.some((p) => p.method === 'card');
  return hasAnyCard ? 'external_card_terminal' : 'cash';
}

function deriveDraftSaleStatus(
  totalCents: number,
  payments: SalePaymentRecord[]
): SaleStatus {
  const settlement = calculatePaymentSettlement(totalCents, payments);
  if (settlement.hasUncertainPayment) {
    return 'payment_uncertain';
  }
  if (settlement.hasPendingPayment) {
    return 'pending_payment';
  }
  if (
    settlement.approvedTotalCents === 0 &&
    payments.length > 0 &&
    payments.every((p) => p.status === 'declined' || p.status === 'cancelled')
  ) {
    return 'failed';
  }
  return 'open';
}

function latestCardReference(payments: SalePaymentRecord[]): string {
  for (let i = payments.length - 1; i >= 0; i -= 1) {
    const leg = payments[i];
    if (leg.method === 'card' && leg.providerReference.trim().length > 0) {
      return leg.providerReference.trim();
    }
  }
  return '';
}

async function resolveActiveTerminal(
  tx: Pick<typeof db, 'select'>,
  shopId: number,
  preferredTerminalId: number | null | undefined
): Promise<typeof terminals.$inferSelect> {
  if (preferredTerminalId) {
    const found = await tx
      .select()
      .from(terminals)
      .where(and(eq(terminals.id, preferredTerminalId), eq(terminals.shopId, shopId)))
      .limit(1);
    if (!found[0] || found[0].status !== 'active') {
      throw new DomainConflictError(
        'Selected checkout terminal is unavailable or inactive.',
        'INVALID_TERMINAL',
        400
      );
    }
    return found[0];
  }

  const activeRows = await tx
    .select()
    .from(terminals)
    .where(and(eq(terminals.shopId, shopId), eq(terminals.status, 'active')))
    .orderBy(terminals.id)
    .limit(1);

  if (!activeRows[0]) {
    throw new DomainConflictError(
      'No active checkout terminal is registered for this shop.',
      'NO_ACTIVE_TERMINAL',
      400
    );
  }
  return activeRows[0];
}

async function hydrateSaleInTx(
  tx: Pick<typeof db, 'select'>,
  saleRow: typeof sales.$inferSelect
): Promise<SaleRecord> {
  const [itemRows, paymentRows] = await Promise.all([
    tx
      .select()
      .from(saleItems)
      .where(eq(saleItems.saleId, saleRow.id))
      .orderBy(saleItems.id),
    tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleRow.id))
      .orderBy(salePayments.id),
  ]);

  return mapSaleRecord(
    saleRow,
    itemRows.map(mapSaleItem),
    paymentRows.map(mapSalePayment)
  );
}

/**
 * Creates a draft sale (`status = 'open'`) with server-authoritative product prices
 * and immutable item snapshots. Strictly idempotent by `clientSaleUuid`.
 */
export async function createOrGetSaleDraft(
  input: CreateSaleDraftInput,
  actor: SaleActor
): Promise<{ sale: SaleRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    // 1. Idempotency check by clientSaleUuid
    const existing = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.shopId, shop.id), eq(sales.clientSaleUuid, input.clientSaleUuid)))
      .limit(1);

    if (existing[0]) {
      const sale = await hydrateSaleInTx(tx, existing[0]);
      return { sale, idempotentReplay: true };
    }

    // 2. Resolve active terminal
    const terminal = await resolveActiveTerminal(
      tx,
      shop.id,
      input.terminalId ?? actor.terminalId
    );

    // 3. Load products & optional variations authoritatively from PostgreSQL
    const productIds = Array.from(new Set(input.items.map((i) => i.productId)));
    const productRows = await tx
      .select()
      .from(products)
      .where(and(eq(products.shopId, shop.id), inArray(products.id, productIds)));

    const productMap = new Map(productRows.map((p) => [p.id, p]));

    const variationIds = Array.from(
      new Set(
        input.items
          .map((i) => i.variationId)
          .filter((v): v is number => typeof v === 'number' && v > 0)
      )
    );
    const variationMap = new Map<number, typeof productVariations.$inferSelect>();
    if (variationIds.length > 0) {
      const varRows = await tx
        .select()
        .from(productVariations)
        .where(and(eq(productVariations.shopId, shop.id), inArray(productVariations.id, variationIds)));
      for (const v of varRows) {
        variationMap.set(v.id, v);
      }
    }

    // 4. Validate products & prepare authoritative snapshots
    const resolvedLines = input.items.map((line) => {
      const product = productMap.get(line.productId);
      if (!product) {
        throw new DomainConflictError(
          `Product #${line.productId} does not exist.`,
          'PRODUCT_NOT_FOUND',
          404
        );
      }
      if (!product.isActive) {
        throw new DomainConflictError(
          `Product "${product.name}" is inactive and cannot be sold.`,
          'PRODUCT_INACTIVE',
          400
        );
      }

      let variation: typeof productVariations.$inferSelect | null = null;
      if (line.variationId) {
        const foundVar = variationMap.get(line.variationId);
        if (!foundVar || foundVar.productId !== product.id || !foundVar.isActive) {
          throw new DomainConflictError(
            `Variation #${line.variationId} is invalid or inactive for "${product.name}".`,
            'INVALID_VARIATION',
            400
          );
        }
        variation = foundVar;
      }

      const unitPriceCents =
        variation && variation.sellingPriceCents > 0
          ? variation.sellingPriceCents
          : product.unitPriceCents;

      return {
        product,
        variation,
        quantity: line.quantity,
        unitPriceCents,
      };
    });

    // 5. Decimal-safe BigInt total computation + Phase 01 Spanish VAT snapshot (strictly null while unconfirmed/inactive)
    const totals = calculateCartTotals(
      resolvedLines.map((l) => ({
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
      }))
    );

    const occurredAt = new Date();
    const liveTaxSnapshot = await computeLiveSaleTaxIfActive({
      shopId: shop.id,
      items: resolvedLines.map((l) => ({
        productId: l.product.id,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
      })),
      asOfIso: occurredAt.toISOString(),
    });

    const authoritativeTotalCents = liveTaxSnapshot
      ? liveTaxSnapshot.totalPayableCents
      : totals.totalCents;

    const year = occurredAt.getUTCFullYear();
    const tempNumber = `RF-PENDING-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    const [inserted] = await tx
      .insert(sales)
      .values({
        shopId: shop.id,
        saleNumber: tempNumber,
        clientSaleUuid: input.clientSaleUuid,
        terminalId: terminal.id,
        terminalCodeSnapshot: terminal.code,
        staffUserId: actor.staffId,
        cashierNameSnapshot: actor.displayName,
        status: 'open',
        currencyCode: 'EUR',
        subtotalCents: liveTaxSnapshot ? liveTaxSnapshot.taxableBaseCents : totals.subtotalCents,
        totalCents: authoritativeTotalCents,
        paidCents: 0,
        paymentMethod: 'cash',
        cashTenderedCents: null,
        changeDueCents: null,
        externalCardReference: '',
        cancellationReason: '',
        financialBreakdownSnapshot: liveTaxSnapshot
          ? (liveTaxSnapshot as unknown as typeof sales.$inferInsert.financialBreakdownSnapshot)
          : null,
        fiscalMetadata: null,
        occurredAt,
      })
      .returning();

    const finalSaleNumber = `RF-${year}-${String(inserted.id).padStart(6, '0')}`;
    const [numberedSale] = await tx
      .update(sales)
      .set({ saleNumber: finalSaleNumber })
      .where(eq(sales.id, inserted.id))
      .returning();

    const insertedItems = await tx
      .insert(saleItems)
      .values(
        resolvedLines.map((line, idx) => ({
          saleId: numberedSale.id,
          productId: line.product.id,
          productStableUidSnapshot: line.product.stableUid,
          productNameSnapshot: line.product.name,
          skuSnapshot: line.variation ? line.variation.sku : line.product.sku,
          barcodeSnapshot: line.variation
            ? line.variation.barcode ?? line.product.barcode
            : line.product.barcode,
          unitOfMeasureSnapshot: line.product.unitOfMeasure,
          variationId: line.variation?.id ?? null,
          variationNameSnapshot: line.variation?.name ?? '',
          quantity: line.quantity,
          unitPriceCents: line.unitPriceCents,
          lineTotalCents: liveTaxSnapshot
            ? liveTaxSnapshot.lines[idx].totalLineCents
            : totals.lines[idx].lineTotalCents,
          taxAllocationSnapshot: liveTaxSnapshot
            ? (liveTaxSnapshot.lines[idx] as unknown as Record<string, unknown>)
            : null,
        }))
      )
      .returning();

    return {
      sale: mapSaleRecord(numberedSale, insertedItems.map(mapSaleItem), []),
      idempotentReplay: false,
    };
  });
}

/**
 * Records a single payment leg (cash or card) against a draft sale.
 * Enforces idempotency by `idempotencyKey` and blocks blind duplicate requests
 * when any existing payment is in an uncertain (`unknown`) state.
 */
export async function recordSalePayment(
  saleId: number,
  input: AddSalePaymentInput,
  _actor: SaleActor,
  adapterRegistry: PaymentAdapterRegistry
): Promise<{ sale: SaleRecord; payment: SalePaymentRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();

  // Phase 1: Atomic DB lock + validation + (cash commit OR card pending-intent commit BEFORE external provider call)
  const phase1 = await db.transaction(async (tx) => {
    // Lock sale row to serialize concurrent payment legs on the same ticket
    const locked = await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${saleId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    if (locked.rows.length === 0) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    const [saleRow] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
      .limit(1);

    if (!saleRow) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    const existingPaymentsRaw = await tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleRow.id))
      .orderBy(salePayments.id);
    const existingPayments = existingPaymentsRaw.map(mapSalePayment);

    // 1. Idempotency replay check by idempotencyKey
    const duplicate = existingPayments.find((p) => p.idempotencyKey === input.idempotencyKey);
    if (duplicate) {
      const hydrated = await hydrateSaleInTx(tx, saleRow);
      return {
        kind: 'done' as const,
        sale: hydrated,
        payment: duplicate,
        idempotentReplay: true,
      };
    }

    // 2. Reject payments on already finalized sales
    if (saleRow.status === 'completed') {
      throw new DomainConflictError(
        'Cannot add payments to a completed sale.',
        'SALE_ALREADY_COMPLETED',
        409
      );
    }
    if (saleRow.status === 'cancelled') {
      throw new DomainConflictError(
        'Cannot add payments to a cancelled sale.',
        'SALE_CANCELLED',
        409
      );
    }

    // 3. Payment safety: NEVER allow a new payment while an uncertain or pending card payment exists
    const currentSettlement = calculatePaymentSettlement(saleRow.totalCents, existingPayments);
    if (currentSettlement.hasUncertainPayment) {
      throw new DomainConflictError(
        'An uncertain card payment exists on this sale. Check terminal status or reconcile it before initiating another payment.',
        'PAYMENT_STATUS_UNCERTAIN',
        409
      );
    }

    if (input.method === 'card' && currentSettlement.hasPendingPayment) {
      throw new DomainConflictError(
        'A card payment is already pending on this sale. Confirm, cancel, or check its status first.',
        'PAYMENT_PENDING',
        409
      );
    }

    if (currentSettlement.remainingDueCents <= 0) {
      throw new DomainConflictError(
        'Sale total is already covered by approved payments.',
        'SALE_ALREADY_PAID',
        409
      );
    }

    if (input.amountCents > currentSettlement.remainingDueCents) {
      throw new DomainConflictError(
        'Payment amount exceeds the remaining balance due.',
        input.method === 'card' ? 'CARD_EXCEEDS_DUE' : 'PAYMENT_EXCEEDS_DUE',
        400
      );
    }

    if (input.method === 'cash') {
      const tendered = input.tenderedCents ?? input.amountCents;
      if (tendered < input.amountCents) {
        throw new DomainConflictError(
          'Cash tendered must be at least the cash amount being paid.',
          'INSUFFICIENT_CASH_TENDERED',
          400
        );
      }
      const changeDue = tendered - input.amountCents;

      const [row] = await tx
        .insert(salePayments)
        .values({
          shopId: shop.id,
          saleId: saleRow.id,
          idempotencyKey: input.idempotencyKey,
          method: 'cash',
          adapterId: 'cash_drawer',
          status: 'approved',
          amountCents: input.amountCents,
          tenderedCents: tendered,
          changeDueCents: changeDue,
          providerReference: input.providerReference?.trim() || 'CASH',
          failureReason: '',
          isSimulated: false,
        })
        .returning();

      const mappedNewPayment = mapSalePayment(row);
      const nextPayments = [...existingPayments, mappedNewPayment];
      const nextSettlement = calculatePaymentSettlement(saleRow.totalCents, nextPayments);
      const nextStatus = deriveDraftSaleStatus(saleRow.totalCents, nextPayments);
      const nextMethod = derivePaymentMethod(nextPayments);
      const nextCardRef = latestCardReference(nextPayments);

      const [updatedSale] = await tx
        .update(sales)
        .set({
          paidCents: nextSettlement.approvedTotalCents,
          paymentMethod: nextMethod,
          cashTenderedCents:
            nextSettlement.cashTenderedTotalCents > 0
              ? nextSettlement.cashTenderedTotalCents
              : null,
          changeDueCents:
            nextSettlement.cashTenderedTotalCents > 0
              ? nextSettlement.cashChangeDueCents
              : null,
          externalCardReference: nextCardRef,
          status: nextStatus,
        })
        .where(eq(sales.id, saleRow.id))
        .returning();

      const hydrated = await hydrateSaleInTx(tx, updatedSale);
      return {
        kind: 'done' as const,
        sale: hydrated,
        payment: mappedNewPayment,
        idempotentReplay: false,
      };
    }

    // Card payment: validate adapter availability (e.g., 403 SIMULATOR_DISABLED_IN_PRODUCTION) BEFORE inserting intent
    const adapterId = input.adapterId ?? 'external_bank_terminal';
    const adapter = adapterRegistry.getCardAdapter(adapterId);

    // Persist durable 'pending' intent BEFORE contacting the external payment provider
    const [intentRow] = await tx
      .insert(salePayments)
      .values({
        shopId: shop.id,
        saleId: saleRow.id,
        idempotencyKey: input.idempotencyKey,
        method: 'card',
        adapterId: adapter.adapterId,
        status: 'pending',
        amountCents: input.amountCents,
        tenderedCents: null,
        changeDueCents: null,
        providerReference: input.providerReference?.trim() || '',
        failureReason: '',
        isSimulated: adapter.isSimulated,
      })
      .returning();

    await tx
      .update(sales)
      .set({
        status: 'pending_payment',
        paymentMethod: derivePaymentMethod([...existingPayments, mapSalePayment(intentRow)]),
      })
      .where(eq(sales.id, saleRow.id));

    return {
      kind: 'dispatch_card' as const,
      adapter,
      intentPaymentId: intentRow.id,
      saleNumber: saleRow.saleNumber ?? `RF-SALE-${saleRow.id}`,
      terminalCode: saleRow.terminalCodeSnapshot,
    };
  });

  if (phase1.kind === 'done') {
    return {
      sale: phase1.sale,
      payment: phase1.payment,
      idempotentReplay: phase1.idempotentReplay,
    };
  }

  // Phase 2: Invoke external payment terminal adapter OUTSIDE the DB transaction.
  // Any unexpected transport exception transitions the persisted intent to 'unknown' (never deletes it).
  let resolvedStatus: PaymentAttemptStatus = 'unknown';
  let resolvedProviderReference = input.providerReference?.trim() || '';
  let resolvedFailureReason = '';
  let resolvedIsSimulated = phase1.adapter.isSimulated;
  let resolvedAdapterId = phase1.adapter.adapterId;

  try {
    const adapterResult = await phase1.adapter.initiatePayment({
      idempotencyKey: input.idempotencyKey,
      saleNumber: phase1.saleNumber,
      amountCents: input.amountCents,
      currencyCode: 'EUR',
      terminalCode: phase1.terminalCode,
      providerReference: input.providerReference,
      simulatedOutcome: input.simulatedOutcome,
    });
    resolvedStatus = adapterResult.status;
    resolvedProviderReference = adapterResult.providerReference;
    resolvedFailureReason = adapterResult.failureReason;
    resolvedIsSimulated = adapterResult.isSimulated;
    resolvedAdapterId = adapterResult.adapterId;
  } catch (error) {
    resolvedStatus = 'unknown';
    resolvedFailureReason =
      error instanceof Error
        ? `Payment terminal communication interrupted: ${error.message}. Verify terminal status before retrying.`
        : 'Payment terminal communication interrupted. Verify terminal status before retrying.';
  }

  // Phase 3: Atomically record adapter outcome on the persisted payment intent
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${saleId} AND shop_id = ${shop.id} FOR UPDATE`
    );

    const [updatedPaymentRow] = await tx
      .update(salePayments)
      .set({
        adapterId: resolvedAdapterId,
        status: resolvedStatus,
        providerReference: resolvedProviderReference,
        failureReason: resolvedFailureReason,
        isSimulated: resolvedIsSimulated,
        updatedAt: new Date(),
      })
      .where(and(eq(salePayments.id, phase1.intentPaymentId), eq(salePayments.saleId, saleId)))
      .returning();

    const [saleRow] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
      .limit(1);

    const allPaymentsRaw = await tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleId))
      .orderBy(salePayments.id);
    const allPayments = allPaymentsRaw.map(mapSalePayment);
    const nextSettlement = calculatePaymentSettlement(saleRow.totalCents, allPayments);
    const nextStatus = deriveDraftSaleStatus(saleRow.totalCents, allPayments);
    const nextMethod = derivePaymentMethod(allPayments);
    const nextCardRef = latestCardReference(allPayments);

    const [updatedSale] = await tx
      .update(sales)
      .set({
        paidCents: nextSettlement.approvedTotalCents,
        paymentMethod: nextMethod,
        cashTenderedCents:
          nextSettlement.cashTenderedTotalCents > 0
            ? nextSettlement.cashTenderedTotalCents
            : null,
        changeDueCents:
          nextSettlement.cashTenderedTotalCents > 0
            ? nextSettlement.cashChangeDueCents
            : null,
        externalCardReference: nextCardRef,
        status: nextStatus,
      })
      .where(eq(sales.id, saleId))
      .returning();

    const hydrated = await hydrateSaleInTx(tx, updatedSale);
    return {
      sale: hydrated,
      payment: mapSalePayment(updatedPaymentRow),
      idempotentReplay: false,
    };
  });
}

/**
 * Reconciles a `pending` or `unknown` card payment leg without ever creating a duplicate charge.
 */
export async function reconcileSalePayment(
  saleId: number,
  paymentId: number,
  input: ReconcileSalePaymentInput,
  _actor: SaleActor,
  adapterRegistry: PaymentAdapterRegistry
): Promise<{ sale: SaleRecord; payment: SalePaymentRecord; unchanged: boolean }> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${saleId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    if (locked.rows.length === 0) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    const [saleRow] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
      .limit(1);

    if (!saleRow) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }
    if (saleRow.status === 'completed' || saleRow.status === 'cancelled') {
      throw new DomainConflictError(
        'Cannot reconcile payments on a finalized sale.',
        'SALE_FINALIZED',
        409
      );
    }

    const paymentRows = await tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleRow.id))
      .orderBy(salePayments.id);

    const targetRow = paymentRows.find((p) => p.id === paymentId);
    if (!targetRow) {
      throw new DomainConflictError('Payment attempt not found on this sale.', 'PAYMENT_NOT_FOUND', 404);
    }

    const currentStatus = normalizeAttemptStatus(targetRow.status);
    if (currentStatus !== 'pending' && currentStatus !== 'unknown') {
      const hydrated = await hydrateSaleInTx(tx, saleRow);
      return { sale: hydrated, payment: mapSalePayment(targetRow), unchanged: true };
    }

    let nextStatus: PaymentAttemptStatus = currentStatus;
    let nextReference = input.providerReference?.trim() || targetRow.providerReference;
    let nextReason = input.failureReason?.trim() ?? targetRow.failureReason;

    if (input.action === 'query_status') {
      if (targetRow.adapterId === 'cash_drawer') {
        nextStatus = 'approved';
      } else {
        const adapter = adapterRegistry.getCardAdapter(
          targetRow.adapterId === 'dev_simulated_card'
            ? 'dev_simulated_card'
            : 'external_bank_terminal'
        );
        const queryResult = await adapter.queryPaymentStatus({
          idempotencyKey: targetRow.idempotencyKey,
          providerReference: targetRow.providerReference,
          simulatedResolvedStatus: input.simulatedResolvedStatus,
        });
        nextStatus = queryResult.status;
        nextReference = queryResult.providerReference || nextReference;
        nextReason = queryResult.failureReason;
      }
    } else if (input.action === 'confirm_approved') {
      nextStatus = 'approved';
      nextReason = '';
    } else if (input.action === 'confirm_declined') {
      nextStatus = 'declined';
      nextReason = nextReason || 'Declined at card terminal.';
    } else if (input.action === 'confirm_cancelled') {
      if (targetRow.adapterId !== 'cash_drawer') {
        const adapter = adapterRegistry.getCardAdapter(
          targetRow.adapterId === 'dev_simulated_card'
            ? 'dev_simulated_card'
            : 'external_bank_terminal'
        );
        await adapter.cancelPendingPayment({
          idempotencyKey: targetRow.idempotencyKey,
          providerReference: targetRow.providerReference,
        });
      }
      nextStatus = 'cancelled';
      nextReason = nextReason || 'Cancelled before confirmation.';
    }

    const [updatedPayment] = await tx
      .update(salePayments)
      .set({
        status: nextStatus,
        providerReference: nextReference,
        failureReason: nextReason,
        updatedAt: new Date(),
      })
      .where(eq(salePayments.id, targetRow.id))
      .returning();

    const mappedPayments = paymentRows.map((p) =>
      p.id === updatedPayment.id ? mapSalePayment(updatedPayment) : mapSalePayment(p)
    );
    const nextSettlement = calculatePaymentSettlement(saleRow.totalCents, mappedPayments);
    const nextSaleStatus = deriveDraftSaleStatus(saleRow.totalCents, mappedPayments);
    const nextMethod = derivePaymentMethod(mappedPayments);
    const nextCardRef = latestCardReference(mappedPayments);

    const [updatedSale] = await tx
      .update(sales)
      .set({
        paidCents: nextSettlement.approvedTotalCents,
        paymentMethod: nextMethod,
        cashTenderedCents:
          nextSettlement.cashTenderedTotalCents > 0
            ? nextSettlement.cashTenderedTotalCents
            : null,
        changeDueCents:
          nextSettlement.cashTenderedTotalCents > 0
            ? nextSettlement.cashChangeDueCents
            : null,
        externalCardReference: nextCardRef,
        status: nextSaleStatus,
      })
      .where(eq(sales.id, saleRow.id))
      .returning();

    const hydrated = await hydrateSaleInTx(tx, updatedSale);
    return {
      sale: hydrated,
      payment: mapSalePayment(updatedPayment),
      unchanged: false,
    };
  });
}

/**
 * Atomically confirms a paid draft sale, deducts product stock under row-level locks,
 * records `stock_movements` audit rows, and marks `sales.status = 'completed'`.
 * Idempotent if called again on an already-completed sale (never double-deducts stock).
 */
export async function confirmSale(
  saleId: number,
  actor: SaleActor
): Promise<{ sale: SaleRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${saleId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    if (locked.rows.length === 0) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    const [saleRow] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
      .limit(1);

    if (!saleRow) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    // Idempotent replay: already completed
    if (saleRow.status === 'completed') {
      const hydrated = await hydrateSaleInTx(tx, saleRow);
      return { sale: hydrated, idempotentReplay: true };
    }

    if (saleRow.status === 'cancelled') {
      throw new DomainConflictError(
        'Cannot confirm a cancelled sale.',
        'SALE_CANCELLED',
        409
      );
    }

    const paymentRows = await tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleRow.id))
      .orderBy(salePayments.id);
    const payments = paymentRows.map(mapSalePayment);
    const settlement = calculatePaymentSettlement(saleRow.totalCents, payments);

    if (settlement.hasUncertainPayment) {
      throw new DomainConflictError(
        'Cannot complete sale while a card payment status is uncertain.',
        'PAYMENT_STATUS_UNCERTAIN',
        409
      );
    }
    if (settlement.hasPendingPayment) {
      throw new DomainConflictError(
        'Cannot complete sale while a card payment is still pending confirmation.',
        'PAYMENT_PENDING',
        409
      );
    }
    if (!settlement.isFullySettled) {
      throw new DomainConflictError(
        'Approved payments do not cover the total sale amount.',
        'INSUFFICIENT_APPROVED_PAYMENT',
        409
      );
    }

    const itemRows = await tx
      .select()
      .from(saleItems)
      .where(eq(saleItems.saleId, saleRow.id))
      .orderBy(saleItems.id);

    if (itemRows.length === 0) {
      throw new DomainConflictError('Cannot complete an empty sale.', 'EMPTY_SALE', 400);
    }

    // Aggregate quantities per productId sorted ascending to prevent deadlocks
    const qtyByProduct = new Map<number, number>();
    const qtyByVariation = new Map<number, number>();
    for (const item of itemRows) {
      if (item.productId) {
        qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.quantity);
      }
      if (item.variationId) {
        qtyByVariation.set(
          item.variationId,
          (qtyByVariation.get(item.variationId) ?? 0) + item.quantity
        );
      }
    }

    const sortedProductIds = Array.from(qtyByProduct.keys()).sort((a, b) => a - b);
    const lockedProducts = new Map<number, typeof products.$inferSelect>();

    for (const productId of sortedProductIds) {
      const prodLock = await tx.execute(
        sql`SELECT id FROM products WHERE id = ${productId} AND shop_id = ${shop.id} FOR UPDATE`
      );
      if (prodLock.rows.length === 0) {
        throw new DomainConflictError(
          `Product #${productId} is no longer available.`,
          'PRODUCT_NOT_FOUND',
          404
        );
      }
      const [productRow] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
        .limit(1);

      const requiredQty = qtyByProduct.get(productId) ?? 0;
      if (!productRow || !productRow.isActive) {
        throw new DomainConflictError(
          `Product "${productRow?.name ?? productId}" is inactive.`,
          'PRODUCT_INACTIVE',
          409
        );
      }
      if (productRow.stockQuantity < requiredQty) {
        throw new DomainConflictError(
          `Insufficient stock for "${productRow.name}" (${productRow.stockQuantity} available, ${requiredQty} requested).`,
          'INSUFFICIENT_STOCK',
          409
        );
      }
      lockedProducts.set(productId, productRow);
    }

    const now = new Date();
    const saleRef = saleRow.saleNumber ?? `RF-SALE-${saleRow.id}`;

    // Deduct stock atomically and log audit trail
    for (const productId of sortedProductIds) {
      const productRow = lockedProducts.get(productId)!;
      const requiredQty = qtyByProduct.get(productId)!;
      const nextStock = productRow.stockQuantity - requiredQty;

      await tx
        .update(products)
        .set({ stockQuantity: nextStock, version: productRow.version + 1, updatedAt: now })
        .where(eq(products.id, productId));

      await tx.insert(stockMovements).values({
        shopId: shop.id,
        productId,
        variationId: null,
        movementType: 'sale',
        quantityBefore: productRow.stockQuantity,
        quantityDelta: -requiredQty,
        quantityAfter: nextStock,
        reason: `POS sale ${saleRef}`,
        reference: saleRef,
        actorStaffId: actor.staffId,
        actorEmail: actor.email,
      });
    }

    // Lock and deduct variation stock atomically if any variation lines were sold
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

    const [completedSale] = await tx
      .update(sales)
      .set({
        status: 'completed',
        paidCents: settlement.approvedTotalCents,
        paymentMethod: derivePaymentMethod(payments),
        cashTenderedCents:
          settlement.cashTenderedTotalCents > 0 ? settlement.cashTenderedTotalCents : null,
        changeDueCents:
          settlement.cashTenderedTotalCents > 0 ? settlement.cashChangeDueCents : null,
        externalCardReference: latestCardReference(payments),
        financialBreakdownSnapshot: saleRow.financialBreakdownSnapshot ?? null,
        fiscalMetadata: saleRow.fiscalMetadata ?? null,
        completedAt: now,
      })
      .where(eq(sales.id, saleRow.id))
      .returning();

    const hydrated = await hydrateSaleInTx(tx, completedSale);
    return { sale: hydrated, idempotentReplay: false };
  });
}

/**
 * Cancels an uncompleted sale before completion. Never modifies stock.
 */
export async function cancelSale(
  saleId: number,
  reason: string,
  _actor: SaleActor,
  adapterRegistry: PaymentAdapterRegistry
): Promise<{ sale: SaleRecord; idempotentReplay: boolean }> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id FROM sales WHERE id = ${saleId} AND shop_id = ${shop.id} FOR UPDATE`
    );
    if (locked.rows.length === 0) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    const [saleRow] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
      .limit(1);

    if (!saleRow) {
      throw new DomainConflictError('Sale not found.', 'SALE_NOT_FOUND', 404);
    }

    if (saleRow.status === 'completed') {
      throw new DomainConflictError(
        'Completed sales cannot be cancelled before completion.',
        'SALE_ALREADY_COMPLETED',
        409
      );
    }

    if (saleRow.status === 'cancelled') {
      const hydrated = await hydrateSaleInTx(tx, saleRow);
      return { sale: hydrated, idempotentReplay: true };
    }

    const paymentRows = await tx
      .select()
      .from(salePayments)
      .where(eq(salePayments.saleId, saleRow.id));

    const now = new Date();
    for (const p of paymentRows) {
      if (p.status === 'pending') {
        if (p.adapterId !== 'cash_drawer') {
          try {
            const adapter = adapterRegistry.getCardAdapter(
              p.adapterId === 'dev_simulated_card'
                ? 'dev_simulated_card'
                : 'external_bank_terminal'
            );
            await adapter.cancelPendingPayment({
              idempotencyKey: p.idempotencyKey,
              providerReference: p.providerReference,
            });
          } catch {
            // Ensure cancellation still records cleanly in DB
          }
        }
        await tx
          .update(salePayments)
          .set({
            status: 'cancelled',
            failureReason: 'Sale cancelled before completion.',
            updatedAt: now,
          })
          .where(eq(salePayments.id, p.id));
      }
    }

    const [cancelledSale] = await tx
      .update(sales)
      .set({
        status: 'cancelled',
        cancellationReason: reason.trim() || 'Cancelled before completion',
        cancelledAt: now,
      })
      .where(eq(sales.id, saleRow.id))
      .returning();

    const hydrated = await hydrateSaleInTx(tx, cancelledSale);
    return { sale: hydrated, idempotentReplay: false };
  });
}

export async function getSaleById(saleId: number): Promise<SaleRecord | null> {
  const shop = await ensureShopBootstrap();
  const [saleRow] = await db
    .select()
    .from(sales)
    .where(and(eq(sales.id, saleId), eq(sales.shopId, shop.id)))
    .limit(1);

  if (!saleRow) return null;
  return hydrateSaleInTx(db, saleRow);
}

export async function getSaleByNumber(saleNumber: string): Promise<SaleRecord | null> {
  const cleaned = saleNumber.trim();
  if (!cleaned) return null;
  const shop = await ensureShopBootstrap();
  const [saleRow] = await db
    .select()
    .from(sales)
    .where(and(eq(sales.saleNumber, cleaned), eq(sales.shopId, shop.id)))
    .limit(1);

  if (!saleRow) return null;
  return hydrateSaleInTx(db, saleRow);
}

export async function listSalesPaginated(
  options: ListSalesOptions = {}
): Promise<PaginatedResult<SaleRecord>> {
  const shop = await ensureShopBootstrap();
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(Math.max(1, options.pageSize ?? 20), 100);

  const conditions = [eq(sales.shopId, shop.id)];

  if (options.search && options.search.trim().length > 0) {
    const pattern = `%${options.search.trim()}%`;
    conditions.push(
      or(
        ilike(sales.saleNumber, pattern),
        ilike(sales.cashierNameSnapshot, pattern),
        ilike(sales.terminalCodeSnapshot, pattern),
        ilike(sales.externalCardReference, pattern)
      )!
    );
  }

  if (options.status && options.status !== 'all') {
    conditions.push(eq(sales.status, options.status));
  }

  if (options.paymentMethod && options.paymentMethod !== 'all') {
    conditions.push(eq(sales.paymentMethod, options.paymentMethod));
  }

  if (options.terminalId && Number.isFinite(options.terminalId)) {
    conditions.push(eq(sales.terminalId, options.terminalId));
  }

  if (options.staffUserId && Number.isFinite(options.staffUserId)) {
    conditions.push(eq(sales.staffUserId, options.staffUserId));
  }

  if (options.dateFrom) {
    const parsedFrom = new Date(options.dateFrom);
    if (!Number.isNaN(parsedFrom.getTime())) {
      conditions.push(gte(sales.occurredAt, parsedFrom));
    }
  }

  if (options.dateTo) {
    const parsedTo = new Date(options.dateTo);
    if (!Number.isNaN(parsedTo.getTime())) {
      conditions.push(lte(sales.occurredAt, parsedTo));
    }
  }

  const whereClause = and(...conditions);

  const [countResult, rows] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(sales)
      .where(whereClause),
    db
      .select()
      .from(sales)
      .where(whereClause)
      .orderBy(desc(sales.occurredAt), desc(sales.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);

  const total = countResult[0]?.count ?? 0;
  const saleIds = rows.map((r) => r.id);

  const itemsBySale = new Map<number, SaleItemRecord[]>();
  const paymentsBySale = new Map<number, SalePaymentRecord[]>();

  if (saleIds.length > 0) {
    const [allItems, allPayments] = await Promise.all([
      db
        .select()
        .from(saleItems)
        .where(inArray(saleItems.saleId, saleIds))
        .orderBy(saleItems.id),
      db
        .select()
        .from(salePayments)
        .where(inArray(salePayments.saleId, saleIds))
        .orderBy(salePayments.id),
    ]);

    for (const item of allItems) {
      const list = itemsBySale.get(item.saleId) ?? [];
      list.push(mapSaleItem(item));
      itemsBySale.set(item.saleId, list);
    }

    for (const payment of allPayments) {
      const list = paymentsBySale.get(payment.saleId) ?? [];
      list.push(mapSalePayment(payment));
      paymentsBySale.set(payment.saleId, list);
    }
  }

  return {
    items: rows.map((row) =>
      mapSaleRecord(row, itemsBySale.get(row.id) ?? [], paymentsBySale.get(row.id) ?? [])
    ),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/**
 * Un-clamped, filter-aware completed-sales loader exclusively for operational reporting
 * and dashboard aggregation so reports never suffer silent 100-row pagination truncation.
 */
export async function listCompletedSalesForReporting(options: {
  dateFrom?: string;
  dateTo?: string;
  staffUserId?: number;
  paymentMethod?: string;
  terminalId?: number;
} = {}): Promise<SaleRecord[]> {
  const shop = await ensureShopBootstrap();
  const conditions = [eq(sales.shopId, shop.id), eq(sales.status, 'completed')];

  if (options.paymentMethod && options.paymentMethod !== 'all') {
    conditions.push(eq(sales.paymentMethod, options.paymentMethod));
  }
  if (options.terminalId && Number.isFinite(options.terminalId)) {
    conditions.push(eq(sales.terminalId, options.terminalId));
  }
  if (options.staffUserId && Number.isFinite(options.staffUserId)) {
    conditions.push(eq(sales.staffUserId, options.staffUserId));
  }
  if (options.dateFrom) {
    const rawFrom =
      options.dateFrom.length === 10 ? `${options.dateFrom}T00:00:00.000Z` : options.dateFrom;
    const parsedFrom = new Date(rawFrom);
    if (!Number.isNaN(parsedFrom.getTime())) {
      conditions.push(gte(sql`coalesce(${sales.completedAt}, ${sales.occurredAt})`, parsedFrom));
    }
  }
  if (options.dateTo) {
    const rawTo =
      options.dateTo.length === 10 ? `${options.dateTo}T23:59:59.999Z` : options.dateTo;
    const parsedTo = new Date(rawTo);
    if (!Number.isNaN(parsedTo.getTime())) {
      conditions.push(lte(sql`coalesce(${sales.completedAt}, ${sales.occurredAt})`, parsedTo));
    }
  }

  const rows = await db
    .select()
    .from(sales)
    .where(and(...conditions))
    .orderBy(desc(sales.occurredAt), desc(sales.id));

  if (rows.length === 0) return [];

  const itemsBySale = new Map<number, SaleItemRecord[]>();
  const paymentsBySale = new Map<number, SalePaymentRecord[]>();

  // Batch child fetches in chunks of 1000 sale IDs to stay well within PostgreSQL bind parameter limits
  const CHUNK_SIZE = 1000;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunkIds = rows.slice(i, i + CHUNK_SIZE).map((r) => r.id);
    const [chunkItems, chunkPayments] = await Promise.all([
      db
        .select()
        .from(saleItems)
        .where(inArray(saleItems.saleId, chunkIds))
        .orderBy(saleItems.id),
      db
        .select()
        .from(salePayments)
        .where(inArray(salePayments.saleId, chunkIds))
        .orderBy(salePayments.id),
    ]);

    for (const item of chunkItems) {
      const list = itemsBySale.get(item.saleId) ?? [];
      list.push(mapSaleItem(item));
      itemsBySale.set(item.saleId, list);
    }
    for (const payment of chunkPayments) {
      const list = paymentsBySale.get(payment.saleId) ?? [];
      list.push(mapSalePayment(payment));
      paymentsBySale.set(payment.saleId, list);
    }
  }

  return rows.map((row) =>
    mapSaleRecord(row, itemsBySale.get(row.id) ?? [], paymentsBySale.get(row.id) ?? [])
  );
}

function mapSuspendedSale(row: typeof suspendedSales.$inferSelect): SuspendedSaleRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    terminalId: row.terminalId,
    terminalCodeSnapshot: row.terminalCodeSnapshot,
    staffUserId: row.staffUserId,
    cashierNameSnapshot: row.cashierNameSnapshot,
    referenceCode: row.referenceCode,
    label: row.label,
    items: Array.isArray(row.itemsSnapshot) ? row.itemsSnapshot : [],
    subtotalCents: row.subtotalCents,
    status:
      row.status === 'resumed' || row.status === 'discarded' ? row.status : 'suspended',
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function listSuspendedSales(): Promise<SuspendedSaleRecord[]> {
  const shop = await ensureShopBootstrap();
  const rows = await db
    .select()
    .from(suspendedSales)
    .where(and(eq(suspendedSales.shopId, shop.id), eq(suspendedSales.status, 'suspended')))
    .orderBy(desc(suspendedSales.createdAt))
    .limit(50);

  return rows.map(mapSuspendedSale);
}

export async function createSuspendedSale(
  input: SuspendSaleInput,
  actor: SaleActor
): Promise<SuspendedSaleRecord> {
  const shop = await ensureShopBootstrap();

  return db.transaction(async (tx) => {
    const terminal = await resolveActiveTerminal(
      tx,
      shop.id,
      input.terminalId ?? actor.terminalId
    );

    const productIds = Array.from(new Set(input.items.map((i) => i.productId)));
    const productRows = await tx
      .select()
      .from(products)
      .where(and(eq(products.shopId, shop.id), inArray(products.id, productIds)));
    const productMap = new Map(productRows.map((p) => [p.id, p]));

    const variationIds = Array.from(
      new Set(
        input.items
          .map((i) => i.variationId)
          .filter((v): v is number => typeof v === 'number' && v > 0)
      )
    );
    const variationMap = new Map<number, typeof productVariations.$inferSelect>();
    if (variationIds.length > 0) {
      const varRows = await tx
        .select()
        .from(productVariations)
        .where(and(eq(productVariations.shopId, shop.id), inArray(productVariations.id, variationIds)));
      for (const v of varRows) {
        variationMap.set(v.id, v);
      }
    }

    const snapshots: SuspendedSaleItemSnapshot[] = input.items.map((line) => {
      const product = productMap.get(line.productId);
      if (!product) {
        throw new DomainConflictError(
          `Product #${line.productId} does not exist.`,
          'PRODUCT_NOT_FOUND',
          404
        );
      }
      const variation = line.variationId ? variationMap.get(line.variationId) ?? null : null;
      const unitPriceCents =
        variation && variation.sellingPriceCents > 0
          ? variation.sellingPriceCents
          : product.unitPriceCents;

      return {
        productId: product.id,
        variationId: variation?.id ?? null,
        sku: variation ? variation.sku : product.sku,
        barcode: variation ? variation.barcode ?? product.barcode : product.barcode,
        name: product.name,
        quantity: line.quantity,
        unitPriceCents,
      };
    });

    const totals = calculateCartTotals(
      snapshots.map((s) => ({ unitPriceCents: s.unitPriceCents, quantity: s.quantity }))
    );

    const refCode = `HOLD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const [inserted] = await tx
      .insert(suspendedSales)
      .values({
        shopId: shop.id,
        terminalId: terminal.id,
        terminalCodeSnapshot: terminal.code,
        staffUserId: actor.staffId,
        cashierNameSnapshot: actor.displayName,
        referenceCode: refCode,
        label: input.label.trim() || refCode,
        itemsSnapshot: snapshots,
        subtotalCents: totals.subtotalCents,
        status: 'suspended',
      })
      .returning();

    return mapSuspendedSale(inserted);
  });
}

export async function resumeSuspendedSale(id: number): Promise<SuspendedSaleRecord | null> {
  const shop = await ensureShopBootstrap();
  const [updated] = await db
    .update(suspendedSales)
    .set({ status: 'resumed', updatedAt: new Date() })
    .where(
      and(
        eq(suspendedSales.id, id),
        eq(suspendedSales.shopId, shop.id),
        eq(suspendedSales.status, 'suspended')
      )
    )
    .returning();

  return updated ? mapSuspendedSale(updated) : null;
}

export async function discardSuspendedSale(id: number): Promise<boolean> {
  const shop = await ensureShopBootstrap();
  const updated = await db
    .update(suspendedSales)
    .set({ status: 'discarded', updatedAt: new Date() })
    .where(
      and(
        eq(suspendedSales.id, id),
        eq(suspendedSales.shopId, shop.id),
        eq(suspendedSales.status, 'suspended')
      )
    )
    .returning({ id: suspendedSales.id });

  return updated.length > 0;
}

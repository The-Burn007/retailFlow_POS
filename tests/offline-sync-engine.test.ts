import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import {
  NodeSqliteExecutor,
  createNodeSqliteStorageAdapter,
} from '../src/lib/offline/sqlite-node-driver.ts';
import {
  LATEST_SQLITE_SCHEMA_VERSION,
  getSqliteSchemaVersion,
  runSqliteMigrations,
} from '../src/lib/offline/sqlite-migrations.ts';
import {
  computeBackoffDelayMs,
  processOfflineQueue,
  recoverInterruptedSyncOperations,
} from '../src/lib/offline/queue-dispatcher.ts';
import {
  computeOfflineSaleIntegritySeal,
  createDeviceIdentity,
  detectForbiddenSecretKeys,
  sanitizeForLocalStorage,
  verifyOfflineSaleIntegritySeal,
} from '../src/lib/offline/local-security.ts';
import type {
  CheckoutDraftCheckpoint,
  OfflineCashSaleRecord,
  ProductRecord,
  SyncOperationAck,
} from '../src/shared/types.ts';

interface TestEnv {
  app: FastifyInstance;
  ownerToken: string;
  cashierToken: string;
  prod1: ProductRecord;
  prod2: ProductRecord;
  tempDir: string;
  dbPath: string;
}

const activeApps: FastifyInstance[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeApps.length > 0) {
    const app = activeApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function bootstrapOfflineEnv(): Promise<TestEnv> {
  const { repos } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });
  activeApps.push(app);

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
  const prod1 = prod1Res.json() as ProductRecord;

  const prod2Res = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: 'MUG-CER-01',
      barcode: '8410000100028',
      name: 'Ceramic Coffee Mug',
      category: 'Homeware',
      purchasePriceCents: 450,
      unitPriceCents: 1250,
      stockQuantity: 3,
      lowStockThreshold: 2,
      isActive: true,
    },
  });
  expect(prod2Res.statusCode).toBe(201);
  const prod2 = prod2Res.json() as ProductRecord;

  const tempDir = mkdtempSync(join(tmpdir(), 'retailflow-offline-'));
  tempDirs.push(tempDir);

  return {
    app,
    ownerToken,
    cashierToken,
    prod1,
    prod2,
    tempDir,
    dbPath: join(tempDir, 'retailflow-pos.sqlite'),
  };
}

function makeFastifySyncHandlers(app: FastifyInstance, token: string) {
  return {
    submitOperation: async (params: {
      operationId: string;
      deviceId: string;
      entity: string;
      operation: string;
      payload: Record<string, unknown>;
    }): Promise<SyncOperationAck> => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/sync/operations',
        headers: {
          authorization: `Bearer ${token}`,
          'x-retailflow-device-id': params.deviceId,
        },
        payload: params,
      });
      const body = res.json();
      if (res.statusCode === 200 || res.statusCode === 409) {
        return body as SyncOperationAck;
      }
      throw new Error(body?.error || `HTTP ${res.statusCode}`);
    },
    checkOperationAck: async (operationId: string): Promise<SyncOperationAck | null> => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/sync/operations/${encodeURIComponent(operationId)}`,
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.statusCode === 404) return null;
      if (res.statusCode === 200) return res.json() as SyncOperationAck;
      throw new Error(`Unexpected ack lookup status ${res.statusCode}`);
    },
  };
}

async function createLocalOfflineCashSale(
  adapter: ReturnType<typeof createNodeSqliteStorageAdapter>,
  params: {
    clientSaleUuid: string;
    operationId: string;
    localReceiptRef: string;
    deviceId: string;
    deviceFingerprint: string;
    product: ProductRecord;
    quantity: number;
    cashTenderedCents: number;
    occurredAt?: string;
    overrideUnitPriceCents?: number;
  }
): Promise<OfflineCashSaleRecord> {
  const occurredAt = params.occurredAt ?? new Date().toISOString();
  const unitPriceCents = params.overrideUnitPriceCents ?? params.product.unitPriceCents;
  const lineTotalCents = unitPriceCents * params.quantity;
  const totalCents = lineTotalCents;
  const changeDueCents = Math.max(0, params.cashTenderedCents - totalCents);

  const items = [
    {
      productId: params.product.id,
      variationId: null,
      sku: params.product.sku,
      barcode: params.product.barcode ?? null,
      name: params.product.name,
      unitPriceCents,
      quantity: params.quantity,
      lineTotalCents,
    },
  ];

  const baseRecord: OfflineCashSaleRecord = {
    clientSaleUuid: params.clientSaleUuid,
    operationId: params.operationId,
    localReceiptRef: params.localReceiptRef,
    deviceId: params.deviceId,
    terminalId: null,
    terminalCode: 'TERM-01',
    cashierStaffId: 2,
    cashierName: 'Carlos Mendez',
    paymentMethod: 'cash',
    currencyCode: 'EUR',
    subtotalCents: totalCents,
    totalCents,
    cashTenderedCents: params.cashTenderedCents,
    changeDueCents,
    items,
    occurredAt,
    syncStatus: 'pending_sync',
    serverSaleId: null,
    serverSaleNumber: null,
    serverAckId: null,
    conflictWarning: null,
    lastError: null,
    integritySeal: '',
    createdAt: occurredAt,
    updatedAt: occurredAt,
    syncedAt: null,
  };

  baseRecord.integritySeal = await computeOfflineSaleIntegritySeal(
    baseRecord,
    params.deviceFingerprint
  );

  await adapter.saveOfflineCashSale(baseRecord);

  // Optimistic local cached stock deduction
  const cached = await adapter.getCachedProducts();
  const match = cached.find((p) => p.id === params.product.id);
  if (match) {
    await adapter.upsertCachedProduct({
      ...match,
      stockQuantity: Math.max(0, match.stockQuantity - params.quantity),
    });
  }

  await adapter.enqueue({
    id: params.operationId,
    operationId: params.operationId,
    deviceId: params.deviceId,
    entity: 'cash_sale',
    operation: 'create',
    payload: {
      clientSaleUuid: baseRecord.clientSaleUuid,
      localReceiptRef: baseRecord.localReceiptRef,
      terminalId: baseRecord.terminalId,
      terminalCode: baseRecord.terminalCode,
      paymentMethod: 'cash',
      cashTenderedCents: baseRecord.cashTenderedCents,
      occurredAt: baseRecord.occurredAt,
      items: items.map((i) => ({
        productId: i.productId,
        variationId: i.variationId,
        sku: i.sku,
        barcode: i.barcode,
        name: i.name,
        unitPriceCents: i.unitPriceCents,
        quantity: i.quantity,
      })),
    },
  });

  return baseRecord;
}

describe('RetailFlow POS Offline-First & Sync Engine Suite', () => {
  it('1. Internet disconnection during checkout: supports offline product lookup, cash sale + integrity seal, and blocks offline card payments', async () => {
    const env = await bootstrapOfflineEnv();
    const adapter = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter.initialize();

    const identity = await createDeviceIdentity('desktop_sqlite', 'Desk-01');
    await adapter.saveDeviceIdentity(identity);
    await adapter.saveCachedProducts([env.prod1, env.prod2]);

    // Fast indexed offline product lookup by barcode and SKU
    const byBarcode = await adapter.lookupCachedProductByCode('8410000100011');
    expect(byBarcode?.id).toBe(env.prod1.id);
    const bySku = await adapter.lookupCachedProductByCode('mug-cer-01');
    expect(bySku?.id).toBe(env.prod2.id);

    // Complete offline cash checkout while disconnected
    const offlineSale = await createLocalOfflineCashSale(adapter, {
      clientSaleUuid: 'off_sale_disconnect_01',
      operationId: 'op_cash_disconnect_01',
      localReceiptRef: 'OFF-DESK01-0001',
      deviceId: identity.deviceId,
      deviceFingerprint: identity.fingerprint,
      product: env.prod1,
      quantity: 2,
      cashTenderedCents: 5000,
    });

    expect(offlineSale.totalCents).toBe(3990);
    expect(offlineSale.changeDueCents).toBe(1010);
    expect(await verifyOfflineSaleIntegritySeal(offlineSale, identity.fingerprint)).toBe(true);

    // Tampering with stored total invalidates the integrity seal
    expect(
      await verifyOfflineSaleIntegritySeal(
        { ...offlineSale, totalCents: 100 },
        identity.fingerprint
      )
    ).toBe(false);

    // Cached stock was reduced locally from 10 -> 8
    const updatedLocalProd = await adapter.lookupCachedProductByCode('TEE-BLK-M');
    expect(updatedLocalProd?.stockQuantity).toBe(8);

    // Queue holds the pending offline cash sale
    const queue = await adapter.listQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].entity).toBe('cash_sale');
    expect(queue[0].status).toBe('pending');

    // Attempt to queue an offline card payment -> blocked locally by sync dispatcher (dead-lettered, never dispatched)
    await adapter.enqueue({
      id: 'op_illegal_card_01',
      operationId: 'op_illegal_card_01',
      deviceId: identity.deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: {
        clientSaleUuid: 'off_card_illegal_01',
        localReceiptRef: 'OFF-CARD-0001',
        paymentMethod: 'card',
        cashTenderedCents: 1995,
        occurredAt: new Date().toISOString(),
        items: [
          {
            productId: env.prod1.id,
            sku: env.prod1.sku,
            name: env.prod1.name,
            unitPriceCents: env.prod1.unitPriceCents,
            quantity: 1,
          },
        ],
      },
    });

    let submittedOps: string[] = [];
    const summary = await processOfflineQueue(adapter, {
      submitOperation: async (params) => {
        submittedOps.push(params.operationId);
        return makeFastifySyncHandlers(env.app, env.cashierToken).submitOperation(params);
      },
    });

    expect(submittedOps).toEqual(['op_cash_disconnect_01']); // Illegal card op was NEVER sent
    expect(summary.deadLettered).toBe(1);
    const remainingQueue = await adapter.listQueue();
    expect(remainingQueue).toHaveLength(1);
    expect(remainingQueue[0].operationId).toBe('op_illegal_card_01');
    expect(remainingQueue[0].status).toBe('dead_letter');
    expect(remainingQueue[0].lastError).toContain('CARD_PAYMENT_AUTO_REPLAY_FORBIDDEN');

    // Defense in depth: direct API submission of offline card payment is also rejected with 400
    const directCardRes = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        operationId: 'op_direct_card_attack_01',
        deviceId: identity.deviceId,
        entity: 'cash_sale',
        operation: 'create',
        payload: {
          clientSaleUuid: 'off_card_direct_01',
          localReceiptRef: 'OFF-CARD-0002',
          paymentMethod: 'card',
          cashTenderedCents: 1995,
          occurredAt: new Date().toISOString(),
          items: [
            {
              productId: env.prod1.id,
              sku: env.prod1.sku,
              name: env.prod1.name,
              unitPriceCents: env.prod1.unitPriceCents,
              quantity: 1,
            },
          ],
        },
      },
    });
    expect(directCardRes.statusCode).toBe(400);
    expect(directCardRes.json().code).toBe('OFFLINE_CARD_PAYMENT_FORBIDDEN');

    await adapter.close();
  });

  it('2. Internet restoration: flushes queued offline cash sales & product mutations with authoritative server acknowledgements', async () => {
    const env = await bootstrapOfflineEnv();
    const adapter = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter.initialize();

    const identity = await createDeviceIdentity('desktop_sqlite', 'Desk-Restore');
    await adapter.saveDeviceIdentity(identity);
    await adapter.saveCachedProducts([env.prod1, env.prod2]);

    await createLocalOfflineCashSale(adapter, {
      clientSaleUuid: 'off_sale_restore_01',
      operationId: 'op_cash_restore_01',
      localReceiptRef: 'OFF-RST-0001',
      deviceId: identity.deviceId,
      deviceFingerprint: identity.fingerprint,
      product: env.prod1,
      quantity: 3,
      cashTenderedCents: 6000,
    });

    await adapter.enqueue({
      id: 'op_prod_create_restore_01',
      operationId: 'op_prod_create_restore_01',
      deviceId: identity.deviceId,
      entity: 'product',
      operation: 'create',
      payload: {
        sku: 'CAP-NVY-01',
        barcode: '8410000100099',
        name: 'Navy Canvas Cap',
        category: 'Accessories',
        purchasePriceCents: 500,
        unitPriceCents: 1495,
        stockQuantity: 15,
        lowStockThreshold: 3,
        isActive: true,
      },
    });

    // Connection restored -> flush using owner token (has both pos:operate and products:write)
    const summary = await processOfflineQueue(
      adapter,
      makeFastifySyncHandlers(env.app, env.ownerToken),
      { deviceId: identity.deviceId }
    );

    expect(summary.synced).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.conflicts).toBe(0);
    expect(await adapter.listQueue()).toHaveLength(0);

    // Local offline sale ledger now holds authoritative server sale number & ack ID
    const localSale = await adapter.getOfflineCashSale('off_sale_restore_01');
    expect(localSale?.syncStatus).toBe('synced');
    expect(localSale?.serverSaleNumber).toMatch(/^RF-\d{4}-\d{6}$/);
    expect(localSale?.serverAckId).toBeTruthy();
    expect(localSale?.localReceiptRef).toBe('OFF-RST-0001');

    // Server product stock decreased cleanly from 10 -> 7 and new product exists
    const productsRes = await env.app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(productsRes.statusCode).toBe(200);
    const items = productsRes.json() as ProductRecord[];
    const syncedProd1 = items.find((p) => p.sku === 'TEE-BLK-M');
    const createdCap = items.find((p) => p.sku === 'CAP-NVY-01');
    expect(syncedProd1?.stockQuantity).toBe(7);
    expect(createdCap?.name).toBe('Navy Canvas Cap');

    // Server sales history preserves offline provenance fields
    const salesRes = await env.app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(salesRes.statusCode).toBe(200);
    const salesList = salesRes.json().items;
    expect(salesList).toHaveLength(1);
    expect(salesList[0].createdOffline).toBe(true);
    expect(salesList[0].localReceiptRef).toBe('OFF-RST-0001');
    expect(salesList[0].originDeviceId).toBe(identity.deviceId);
    expect(salesList[0].syncOperationId).toBe('op_cash_restore_01');

    await adapter.close();
  });

  it('3. Duplicate sync events: idempotently returns duplicate ack without double sales/stock deductions and protects immutable completed sales from overwrite', async () => {
    const env = await bootstrapOfflineEnv();
    const handlers = makeFastifySyncHandlers(env.app, env.cashierToken);
    const deviceId = 'rf_desk_dup_test_01';

    const salePayload = {
      clientSaleUuid: 'off_sale_dup_uuid_01',
      localReceiptRef: 'OFF-DUP-0001',
      terminalCode: 'TERM-01',
      paymentMethod: 'cash',
      cashTenderedCents: 4000,
      occurredAt: new Date().toISOString(),
      items: [
        {
          productId: env.prod1.id,
          sku: env.prod1.sku,
          barcode: env.prod1.barcode,
          name: env.prod1.name,
          unitPriceCents: env.prod1.unitPriceCents,
          quantity: 2,
        },
      ],
    };

    // First delivery -> applied
    const ack1 = await handlers.submitOperation({
      operationId: 'op_dup_exact_001',
      deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: salePayload,
    });
    expect(ack1.status).toBe('applied');
    expect(ack1.serverReference).toMatch(/^RF-/);

    // Exact replay with same operationId -> duplicate, identical sale number
    const ack2 = await handlers.submitOperation({
      operationId: 'op_dup_exact_001',
      deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: salePayload,
    });
    expect(ack2.status).toBe('duplicate');
    expect(ack2.serverReference).toBe(ack1.serverReference);

    // Replay with NEW operationId but SAME clientSaleUuid & matching totals -> duplicate, still 1 sale
    const ack3 = await handlers.submitOperation({
      operationId: 'op_dup_new_opid_002',
      deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: salePayload,
    });
    expect(ack3.status).toBe('duplicate');
    expect(ack3.serverReference).toBe(ack1.serverReference);

    // Replay with NEW operationId, SAME clientSaleUuid, but TAMPERED total/quantity -> explicit 409 conflict; never overwrites completed financial record!
    const tamperedAck = await handlers.submitOperation({
      operationId: 'op_dup_tamper_003',
      deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: {
        ...salePayload,
        items: [{ ...salePayload.items[0], quantity: 1 }],
      },
    });
    expect(tamperedAck.status).toBe('conflict');
    expect(tamperedAck.conflictCode).toBe('COMPLETED_SALE_IMMUTABLE');

    // Verify strictly 1 sale and strictly 1 stock deduction (10 - 2 = 8)
    const salesRes = await env.app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(salesRes.json().items).toHaveLength(1);
    expect(salesRes.json().items[0].totalCents).toBe(3990);

    const prodRes = await env.app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const prodList = prodRes.json() as ProductRecord[];
    expect(prodList.find((p) => p.id === env.prod1.id)?.stockQuantity).toBe(8);
  });

  it('4. Application crash recovery: survives abrupt SQLite close with active checkout checkpoint & in_flight sync operations (both pre-commit and post-commit crashes)', async () => {
    const env = await bootstrapOfflineEnv();
    const handlers = makeFastifySyncHandlers(env.app, env.cashierToken);

    // --- Boot 1: Cashier has active cart + two offline cash sales marked in_flight before crash ---
    const adapter1 = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter1.initialize();
    const identity = await createDeviceIdentity('desktop_sqlite', 'Crash-Test-POS');
    await adapter1.saveDeviceIdentity(identity);
    await adapter1.saveCachedProducts([env.prod1, env.prod2]);

    const checkpoint: CheckoutDraftCheckpoint = {
      id: 'active_pos_cart',
      clientSaleUuid: 'draft_crash_cart_01',
      terminalCode: 'TERM-01',
      checkoutMode: 'cash',
      cashTenderedRaw: '20.00',
      lines: [
        {
          productId: env.prod2.id,
          sku: env.prod2.sku,
          name: env.prod2.name,
          unitPriceCents: env.prod2.unitPriceCents,
          quantity: 1,
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    await adapter1.saveCheckoutCheckpoint(checkpoint);

    // Sale A: server ALREADY committed before client crashed mid-HTTP-response
    const saleA = await createLocalOfflineCashSale(adapter1, {
      clientSaleUuid: 'off_crash_post_commit_A',
      operationId: 'op_crash_post_commit_A',
      localReceiptRef: 'OFF-CR-000A',
      deviceId: identity.deviceId,
      deviceFingerprint: identity.fingerprint,
      product: env.prod1,
      quantity: 1,
      cashTenderedCents: 2000,
    });
    await adapter1.markQueueItemInFlight(saleA.operationId, 'lease_before_crash_A');
    // Server received & committed Sale A before crash
    const serverAckA = await handlers.submitOperation({
      operationId: saleA.operationId,
      deviceId: identity.deviceId,
      entity: 'cash_sale',
      operation: 'create',
      payload: (await adapter1.listQueue()).find((q) => q.operationId === saleA.operationId)!
        .payload,
    });
    expect(serverAckA.status).toBe('applied');

    // Sale B: client crashed BEFORE request reached server
    const saleB = await createLocalOfflineCashSale(adapter1, {
      clientSaleUuid: 'off_crash_pre_commit_B',
      operationId: 'op_crash_pre_commit_B',
      localReceiptRef: 'OFF-CR-000B',
      deviceId: identity.deviceId,
      deviceFingerprint: identity.fingerprint,
      product: env.prod1,
      quantity: 1,
      cashTenderedCents: 2000,
    });
    await adapter1.markQueueItemInFlight(saleB.operationId, 'lease_before_crash_B');

    // Simulate abrupt process crash (close SQLite file immediately without cleanup)
    await adapter1.close();

    // --- Boot 2: Fresh SQLite adapter instance opens same database file ---
    const adapter2 = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter2.initialize();

    // Verify device identity and active checkout cart checkpoint survived crash intact
    const restoredIdentity = await adapter2.getDeviceIdentity();
    expect(restoredIdentity?.deviceId).toBe(identity.deviceId);
    const restoredCart = await adapter2.getCheckoutCheckpoint();
    expect(restoredCart?.clientSaleUuid).toBe('draft_crash_cart_01');
    expect(restoredCart?.lines[0].sku).toBe(env.prod2.sku);

    // Track which operations actually get POSTed during recovery + flush
    const postedOps: string[] = [];
    const recovery = await recoverInterruptedSyncOperations(adapter2, handlers.checkOperationAck);
    expect(recovery.recoveredCount).toBe(2);
    expect(recovery.reconciledFromServerAck).toBe(1); // Sale A reconciled solely from GET ack lookup!

    // Sale A is already marked synced locally without re-POSTing
    const restoredSaleA = await adapter2.getOfflineCashSale('off_crash_post_commit_A');
    expect(restoredSaleA?.syncStatus).toBe('synced');
    expect(restoredSaleA?.serverSaleNumber).toBe(serverAckA.serverReference);

    // Sale B was reset from in_flight -> pending
    const remainingAfterRecovery = await adapter2.listQueue();
    expect(remainingAfterRecovery).toHaveLength(1);
    expect(remainingAfterRecovery[0].operationId).toBe('op_crash_pre_commit_B');
    expect(remainingAfterRecovery[0].status).toBe('pending');

    // Flush now sends ONLY Sale B
    const flushSummary = await processOfflineQueue(adapter2, {
      checkOperationAck: handlers.checkOperationAck,
      submitOperation: async (params) => {
        postedOps.push(params.operationId);
        return handlers.submitOperation(params);
      },
    });
    expect(postedOps).toEqual(['op_crash_pre_commit_B']);
    expect(flushSummary.synced).toBe(1);
    expect(await adapter2.listQueue()).toHaveLength(0);

    // Total sales on server: strictly 2 (Sale A + Sale B), stock 10 - 2 = 8
    const salesRes = await env.app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    expect(salesRes.json().items).toHaveLength(2);

    const prodRes = await env.app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${env.ownerToken}` },
    });
    const prodList = prodRes.json() as ProductRecord[];
    expect(prodList.find((p) => p.id === env.prod1.id)?.stockQuantity).toBe(8);

    await adapter2.close();
  });

  it('5. Simultaneous updates: detects optimistic-version product conflicts without overwriting, and preserves concurrent offline cash sales with stock shortage reconciliation warnings', async () => {
    const env = await bootstrapOfflineEnv();
    const ownerHandlers = makeFastifySyncHandlers(env.app, env.ownerToken);
    const cashierHandlers = makeFastifySyncHandlers(env.app, env.cashierToken);

    const adapterA = createNodeSqliteStorageAdapter(join(env.tempDir, 'term-a.sqlite'));
    const adapterB = createNodeSqliteStorageAdapter(join(env.tempDir, 'term-b.sqlite'));
    await adapterA.initialize();
    await adapterB.initialize();

    const idA = await createDeviceIdentity('desktop_sqlite', 'Terminal A');
    const idB = await createDeviceIdentity('desktop_sqlite', 'Terminal B');
    await adapterA.saveCachedProducts([env.prod1, env.prod2]);
    await adapterB.saveCachedProducts([env.prod1, env.prod2]);

    // --- Part A: Concurrent product edits (both terminals start from version 1) ---
    expect(env.prod1.version).toBe(1);

    // Terminal A updates product price to 24.95 -> succeeds and bumps version to 2
    await adapterA.enqueue({
      id: 'op_termA_prod_edit_01',
      operationId: 'op_termA_prod_edit_01',
      deviceId: idA.deviceId,
      entity: 'product',
      operation: 'update',
      payload: {
        productId: env.prod1.id,
        expectedVersion: 1,
        sku: env.prod1.sku,
        barcode: env.prod1.barcode,
        name: 'Organic Cotton T-Shirt (Summer Edit)',
        category: env.prod1.category,
        purchasePriceCents: env.prod1.purchasePriceCents,
        unitPriceCents: 2495,
        stockQuantity: env.prod1.stockQuantity,
        lowStockThreshold: env.prod1.lowStockThreshold,
        isActive: true,
      },
    });
    const flushA = await processOfflineQueue(adapterA, ownerHandlers);
    expect(flushA.synced).toBe(1);
    expect(flushA.acks[0].product?.version).toBe(2);

    // Terminal B tries to sync stale offline edit (still expecting version 1) -> explicit conflict!
    await adapterB.enqueue({
      id: 'op_termB_prod_edit_stale',
      operationId: 'op_termB_prod_edit_stale',
      deviceId: idB.deviceId,
      entity: 'product',
      operation: 'update',
      payload: {
        productId: env.prod1.id,
        expectedVersion: 1,
        sku: env.prod1.sku,
        barcode: env.prod1.barcode,
        name: 'Stale Offline Rename',
        category: env.prod1.category,
        purchasePriceCents: env.prod1.purchasePriceCents,
        unitPriceCents: 1500,
        stockQuantity: env.prod1.stockQuantity,
        lowStockThreshold: env.prod1.lowStockThreshold,
        isActive: true,
      },
    });
    const flushB = await processOfflineQueue(adapterB, ownerHandlers);
    expect(flushB.conflicts).toBe(1);
    expect(flushB.synced).toBe(0);

    // Terminal A's authoritative edit was NOT overwritten on server
    const allProds1 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/products',
        headers: { authorization: `Bearer ${env.ownerToken}` },
      })
    ).json() as ProductRecord[];
    const serverProd1 = allProds1.find((p) => p.id === env.prod1.id)!;
    expect(serverProd1.name).toBe('Organic Cotton T-Shirt (Summer Edit)');
    expect(serverProd1.unitPriceCents).toBe(2495);
    expect(serverProd1.version).toBe(2);

    // Terminal B recorded an open explicit conflict record in SQLite
    const conflictsB = await adapterB.listConflicts();
    expect(conflictsB).toHaveLength(1);
    expect(conflictsB[0].conflictCode).toBe('VERSION_CONFLICT');
    expect(conflictsB[0].status).toBe('open');
    expect(conflictsB[0].serverSnapshot?.name).toBe('Organic Cotton T-Shirt (Summer Edit)');

    // --- Part B: Concurrent offline cash sales exceeding available stock (prod2 has stock = 3) ---
    // Terminal A sells 2 mugs offline; Terminal B sells 2 mugs offline (total 4 > 3 stock)
    await createLocalOfflineCashSale(adapterA, {
      clientSaleUuid: 'off_concurrent_mug_A',
      operationId: 'op_concurrent_mug_A',
      localReceiptRef: 'OFF-A-MUG',
      deviceId: idA.deviceId,
      deviceFingerprint: idA.fingerprint,
      product: env.prod2,
      quantity: 2,
      cashTenderedCents: 3000,
    });
    await createLocalOfflineCashSale(adapterB, {
      clientSaleUuid: 'off_concurrent_mug_B',
      operationId: 'op_concurrent_mug_B',
      localReceiptRef: 'OFF-B-MUG',
      deviceId: idB.deviceId,
      deviceFingerprint: idB.fingerprint,
      product: env.prod2,
      quantity: 2,
      cashTenderedCents: 3000,
    });

    const saleFlushA = await processOfflineQueue(adapterA, cashierHandlers);
    const saleFlushB = await processOfflineQueue(adapterB, cashierHandlers);

    // BOTH completed physical cash sales MUST be preserved (never silently dropped)
    expect(saleFlushA.synced).toBe(1);
    expect(saleFlushB.synced).toBe(1);

    // Second sale returns explicit stock shortage reconciliation warning
    expect(saleFlushB.acks[0].warnings?.length).toBeGreaterThan(0);
    expect(saleFlushB.acks[0].warnings?.[0]).toContain('STOCK_SHORTAGE');

    // Stock clamps safely at 0 (never negative) and reconciliation notice is saved locally
    const allProds2 = (
      await env.app.inject({
        method: 'GET',
        url: '/api/products',
        headers: { authorization: `Bearer ${env.ownerToken}` },
      })
    ).json() as ProductRecord[];
    const serverProd2 = allProds2.find((p) => p.id === env.prod2.id)!;
    expect(serverProd2.stockQuantity).toBe(0);

    const conflictsAfterB = await adapterB.listConflicts();
    expect(
      conflictsAfterB.some((c) => c.conflictCode === 'OFFLINE_SALE_RECONCILIATION_WARNING')
    ).toBe(true);

    await adapterA.close();
    await adapterB.close();
  });

  it('6. Failed synchronisation: applies exponential backoff with jitter, skips premature retries, dead-letters after maxAttempts, and recovers on explicit retry', async () => {
    const env = await bootstrapOfflineEnv();
    const adapter = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter.initialize();

    const identity = await createDeviceIdentity('desktop_sqlite', 'Backoff-POS');
    await adapter.saveCachedProducts([env.prod1]);

    // Verify exponential backoff + jitter math deterministically
    const d1Min = computeBackoffDelayMs(1, { baseDelayMs: 1000, maxDelayMs: 10000, jitterRatio: 0.25, randomFn: () => 0 });
    const d1Max = computeBackoffDelayMs(1, { baseDelayMs: 1000, maxDelayMs: 10000, jitterRatio: 0.25, randomFn: () => 1 });
    const d3Mid = computeBackoffDelayMs(3, { baseDelayMs: 1000, maxDelayMs: 10000, jitterRatio: 0.25, randomFn: () => 0.5 });
    const d8Cap = computeBackoffDelayMs(8, { baseDelayMs: 1000, maxDelayMs: 10000, jitterRatio: 0.25, randomFn: () => 0.5 });
    expect(d1Min).toBe(750);
    expect(d1Max).toBe(1250);
    expect(d3Mid).toBe(4000);
    expect(d8Cap).toBe(10000);

    await createLocalOfflineCashSale(adapter, {
      clientSaleUuid: 'off_sale_backoff_01',
      operationId: 'op_sale_backoff_01',
      localReceiptRef: 'OFF-BO-0001',
      deviceId: identity.deviceId,
      deviceFingerprint: identity.fingerprint,
      product: env.prod1,
      quantity: 1,
      cashTenderedCents: 2000,
    });

    let clockMs = Date.parse('2026-11-30T12:00:00.000Z');
    const failingSubmit = async () => {
      throw new Error('HTTP 503 Service Temporarily Unavailable');
    };

    // Attempt 1 fails -> schedules nextRetryAt = +1000ms (jitter=0.5)
    const r1 = await processOfflineQueue(
      adapter,
      { submitOperation: failingSubmit },
      {
        maxAttempts: 3,
        baseDelayMs: 1000,
        maxDelayMs: 10000,
        jitterRatio: 0.25,
        randomFn: () => 0.5,
        nowMs: () => clockMs,
      }
    );
    expect(r1.failed).toBe(1);
    expect(r1.deadLettered).toBe(0);

    // Premature retry 500ms later MUST be skipped due to backoff schedule
    clockMs += 500;
    const skippedRun = await processOfflineQueue(
      adapter,
      { submitOperation: failingSubmit },
      { maxAttempts: 3, baseDelayMs: 1000, randomFn: () => 0.5, nowMs: () => clockMs }
    );
    expect(skippedRun.skippedBackoff).toBe(1);
    expect(skippedRun.failed).toBe(0);

    // Advance past backoff window -> Attempt 2 fails (schedules +2000ms)
    clockMs += 600;
    const r2 = await processOfflineQueue(
      adapter,
      { submitOperation: failingSubmit },
      { maxAttempts: 3, baseDelayMs: 1000, randomFn: () => 0.5, nowMs: () => clockMs }
    );
    expect(r2.failed).toBe(1);
    expect(r2.deadLettered).toBe(0);

    // Advance past 2000ms window -> Attempt 3 hits maxAttempts=3 -> dead_letter (preserved, NOT deleted!)
    clockMs += 2100;
    const r3 = await processOfflineQueue(
      adapter,
      { submitOperation: failingSubmit },
      { maxAttempts: 3, baseDelayMs: 1000, randomFn: () => 0.5, nowMs: () => clockMs }
    );
    expect(r3.failed).toBe(1);
    expect(r3.deadLettered).toBe(1);

    const deadQueue = await adapter.listQueue();
    expect(deadQueue).toHaveLength(1);
    expect(deadQueue[0].status).toBe('dead_letter');
    expect(deadQueue[0].attempts).toBe(3);

    // Subsequent automatic flush skips dead-letter items until operator explicitly resets for retry
    const skipDead = await processOfflineQueue(
      adapter,
      makeFastifySyncHandlers(env.app, env.cashierToken),
      { maxAttempts: 3, nowMs: () => clockMs + 60_000 }
    );
    expect(skipDead.skippedDeadLetter).toBe(1);
    expect(skipDead.synced).toBe(0);

    // Operator clicks Retry -> server is healthy -> recovers cleanly!
    await adapter.resetQueueItemForRetry('op_sale_backoff_01');
    const recovered = await processOfflineQueue(
      adapter,
      makeFastifySyncHandlers(env.app, env.cashierToken),
      { maxAttempts: 3, nowMs: () => clockMs + 60_000 }
    );
    expect(recovered.synced).toBe(1);
    expect(await adapter.listQueue()).toHaveLength(0);
    expect((await adapter.getOfflineCashSale('off_sale_backoff_01'))?.syncStatus).toBe('synced');

    await adapter.close();
  });

  it('7. Database migration: upgrades on-disk SQLite cleanly from v1 -> v2 -> v3 preserving all legacy products, shop cache, and queued operations idempotently', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'retailflow-migration-'));
    tempDirs.push(tempDir);
    const migrationDbPath = join(tempDir, 'legacy-v1.sqlite');

    // Step 1: Initialize database at schema v1 ONLY and populate legacy v1 rows
    const execV1 = new NodeSqliteExecutor(migrationDbPath);
    const m1 = await runSqliteMigrations(execV1, 1);
    expect(m1.fromVersion).toBe(0);
    expect(m1.toVersion).toBe(1);
    expect(m1.appliedVersions).toEqual([1]);

    const legacyProduct: ProductRecord = {
      id: 42,
      shopId: 1,
      sku: 'LEGACY-001',
      barcode: '8499999000042',
      name: 'Legacy Cached Scarf',
      description: 'Created on v1 SQLite schema',
      category: 'Apparel',
      categoryId: null,
      subcategoryId: null,
      supplierId: null,
      imageUrl: null,
      purchasePriceCents: 600,
      unitPriceCents: 1500,
      unitOfMeasure: 'unit',
      stockQuantity: 12,
      lowStockThreshold: 3,
      isActive: true,
      taxProfileRef: null,
      version: 1,
      createdAt: '2026-01-10T10:00:00.000Z',
      updatedAt: '2026-01-10T10:00:00.000Z',
    };

    await execV1.execute(
      `INSERT INTO products (id, sku, barcode, name, category, unit_price_cents, stock_quantity, is_active, version, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        legacyProduct.id,
        legacyProduct.sku,
        legacyProduct.barcode,
        legacyProduct.name,
        legacyProduct.category,
        legacyProduct.unitPriceCents,
        legacyProduct.stockQuantity,
        1,
        1,
        JSON.stringify(legacyProduct),
        legacyProduct.updatedAt,
      ]
    );

    await execV1.execute(
      `INSERT INTO shop_cache (key, payload_json, updated_at) VALUES (?, ?, ?)`,
      [
        'active',
        JSON.stringify({
          id: 1,
          name: 'Legacy Shop',
          businessType: 'retail',
          country: 'ES',
          currency: 'EUR',
          defaultLocale: 'es',
          updatedAt: '2026-01-10T10:00:00.000Z',
        }),
        '2026-01-10T10:00:00.000Z',
      ]
    );

    await execV1.execute(
      `INSERT INTO sync_queue (id, entity, operation, payload_json, created_at, attempts, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        'legacy_q_001',
        'product',
        'create',
        JSON.stringify({ sku: 'QUEUED-V1', name: 'Pending v1 Item' }),
        '2026-01-10T10:05:00.000Z',
        1,
        'Offline during v1',
      ]
    );
    await execV1.close();

    // Step 2: Reopen with full SqliteOfflineStorageAdapter -> auto-migrates v1 -> v2 -> v3
    const adapterUpgraded = createNodeSqliteStorageAdapter(migrationDbPath);
    const upgradeResult = await adapterUpgraded.initialize();
    expect(upgradeResult.fromVersion).toBe(1);
    expect(upgradeResult.toVersion).toBe(LATEST_SQLITE_SCHEMA_VERSION);
    expect(upgradeResult.appliedVersions).toEqual([2, 3]);

    // Verify all legacy data survived untouched + new columns backfilled
    const migratedProducts = await adapterUpgraded.getCachedProducts();
    expect(migratedProducts).toHaveLength(1);
    expect(migratedProducts[0].sku).toBe('LEGACY-001');

    const migratedShop = await adapterUpgraded.getCachedShop();
    expect(migratedShop?.name).toBe('Legacy Shop');

    const migratedQueue = await adapterUpgraded.listQueue();
    expect(migratedQueue).toHaveLength(1);
    expect(migratedQueue[0].id).toBe('legacy_q_001');
    expect(migratedQueue[0].operationId).toBe('legacy_q_001');
    expect(migratedQueue[0].status).toBe('pending');
    expect(migratedQueue[0].maxAttempts).toBe(5);

    // Verify new v3 tables are operational
    const deviceId = await createDeviceIdentity('desktop_sqlite', 'Upgraded-POS');
    await adapterUpgraded.saveDeviceIdentity(deviceId);
    expect((await adapterUpgraded.getDeviceIdentity())?.deviceId).toBe(deviceId.deviceId);
    await adapterUpgraded.close();

    // Step 3: Re-running migrations on an already-current v3 DB is an idempotent no-op
    const execCheck = new NodeSqliteExecutor(migrationDbPath);
    expect(await getSqliteSchemaVersion(execCheck)).toBe(LATEST_SQLITE_SCHEMA_VERSION);
    const rerun = await runSqliteMigrations(execCheck);
    expect(rerun.appliedVersions).toEqual([]);
    expect(rerun.fromVersion).toBe(LATEST_SQLITE_SCHEMA_VERSION);
    expect(rerun.toVersion).toBe(LATEST_SQLITE_SCHEMA_VERSION);
    await execCheck.close();
  });

  it('Security invariants: strips forbidden bank credentials/tokens before local persistence and enforces server-side RBAC on /api/sync/operations', async () => {
    const env = await bootstrapOfflineEnv();
    const adapter = createNodeSqliteStorageAdapter(env.dbPath);
    await adapter.initialize();

    const dirtyPayload = {
      terminalCode: 'TERM-01',
      bankApiKey: 'sk_live_bank_secret_12345',
      merchantSecret: 'merch_sec_999',
      password: 'PlaintextPassword!',
      bearerToken: 'rf_session_token_abc',
      nested: {
        cardNumber: '4111111111111111',
        cvv: '999',
        safeField: 'kept_value',
      },
    };

    expect(detectForbiddenSecretKeys(dirtyPayload)).toEqual([
      'bankApiKey',
      'merchantSecret',
      'password',
      'bearerToken',
      'nested.cardNumber',
      'nested.cvv',
    ]);

    const cleaned = sanitizeForLocalStorage(dirtyPayload);
    expect(detectForbiddenSecretKeys(cleaned)).toEqual([]);
    expect(cleaned).toEqual({
      terminalCode: 'TERM-01',
      nested: { safeField: 'kept_value' },
    });

    // Persisting a queue item containing forbidden keys strips them automatically before writing to SQLite
    await adapter.enqueue({
      id: 'op_sanitize_check_01',
      operationId: 'op_sanitize_check_01',
      deviceId: 'rf_desk_sec_01',
      entity: 'shop',
      operation: 'update',
      payload: dirtyPayload,
    });
    const storedItem = (await adapter.listQueue())[0];
    expect(detectForbiddenSecretKeys(storedItem.payload)).toEqual([]);
    expect((storedItem.payload as Record<string, unknown>).bankApiKey).toBeUndefined();
    expect((storedItem.payload as Record<string, unknown>).merchantSecret).toBeUndefined();

    // Server-side RBAC on /api/sync/operations: Cashier CANNOT sync product:update or shop:update
    const cashierProdSync = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        operationId: 'op_rbac_cashier_prod_01',
        deviceId: 'rf_desk_sec_01',
        entity: 'product',
        operation: 'update',
        payload: {
          productId: env.prod1.id,
          sku: env.prod1.sku,
          name: 'Unauthorized Price Hack',
          category: env.prod1.category,
          purchasePriceCents: 100,
          unitPriceCents: 1,
          stockQuantity: 10,
          lowStockThreshold: 2,
          isActive: true,
        },
      },
    });
    expect(cashierProdSync.statusCode).toBe(403);
    expect(cashierProdSync.json().code).toBe('PERMISSION_DENIED');

    const cashierShopSync = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: { authorization: `Bearer ${env.cashierToken}` },
      payload: {
        operationId: 'op_rbac_cashier_shop_01',
        deviceId: 'rf_desk_sec_01',
        entity: 'shop',
        operation: 'update',
        payload: {
          name: 'Hijacked Shop',
          businessType: 'retail',
          country: 'ES',
          currency: 'EUR',
          defaultLocale: 'es',
        },
      },
    });
    expect(cashierShopSync.statusCode).toBe(403);
    expect(cashierShopSync.json().code).toBe('PERMISSION_DENIED');

    // Unauthenticated sync request is rejected with 401
    const anonSync = await env.app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      payload: {
        operationId: 'op_rbac_anon_01',
        deviceId: 'rf_desk_sec_01',
        entity: 'cash_sale',
        operation: 'create',
        payload: {},
      },
    });
    expect(anonSync.statusCode).toBe(401);

    await adapter.close();
  });
});

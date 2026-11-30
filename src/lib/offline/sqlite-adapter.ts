import type {
  CheckoutDraftCheckpoint,
  DeviceIdentityRecord,
  LocalDeviceRegistrationRecord,
  OfflineCashSaleRecord,
  OfflineConflictRecord,
  OfflineHardwareAuditRecord,
  OfflinePrintJobRecord,
  OfflineQueueItem,
  PersistedCardPaymentAttempt,
  ProductRecord,
  ShopProfile,
  TerminalRecord,
} from '../../shared/types.ts';
import type {
  CachedHardwareSnapshotRecord,
  HardwareSystemSnapshot,
} from '../../shared/hardware/types.ts';
import type { MarkQueueErrorOptions, OfflineStorageAdapter } from './storage-adapter.ts';
import {
  LATEST_SQLITE_SCHEMA_VERSION,
  runSqliteMigrations,
  type MigrationRunResult,
  type SqliteExecutor,
} from './sqlite-migrations.ts';
import { sanitizeForLocalStorage } from './local-security.ts';

const DEFAULT_MAX_ATTEMPTS = 5;

function generateId(prefix: string): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function safeParseJson<T>(raw: string): T {
  return JSON.parse(raw) as T;
}

/**
 * SQLite-backed implementation of `OfflineStorageAdapter` for RetailFlow Desktop POS.
 *
 * Capabilities:
 * - WAL mode + atomic transactions + versioned non-destructive migrations (`v1 -> v2 -> v3`)
 * - Cached product catalog with fast indexed barcode/SKU lookup
 * - Durable offline cash transactions & sync queue with crash-recovery lease reconciliation
 * - Strict parameterized `?` queries and forbidden-credential stripping on every write
 */
export class SqliteOfflineStorageAdapter implements OfflineStorageAdapter {
  readonly driverName = 'sqlite' as const;
  private readonly executor: SqliteExecutor;
  private initialized = false;

  constructor(executor: SqliteExecutor) {
    this.executor = executor;
  }

  async initialize(targetVersion: number = LATEST_SQLITE_SCHEMA_VERSION): Promise<MigrationRunResult> {
    const result = await runSqliteMigrations(this.executor, targetVersion);
    this.initialized = true;
    return result;
  }

  private async ensureReady(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  async close(): Promise<void> {
    if (this.executor.close) {
      await this.executor.close();
    }
  }

  // ---------------------------------------------------------------------------
  // Catalog & Shop Cache + Fast Offline Product Lookup
  // ---------------------------------------------------------------------------
  async getCachedProducts(): Promise<ProductRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM products ORDER BY name ASC`
    );
    return rows.map((r) => safeParseJson<ProductRecord>(r.payload_json));
  }

  async saveCachedProducts(products: ProductRecord[]): Promise<void> {
    await this.ensureReady();
    const sanitized = products.map((p) => sanitizeForLocalStorage(p));
    await this.executor.transaction(async () => {
      await this.executor.execute(`DELETE FROM products`);
      for (const product of sanitized) {
        await this.executor.execute(
          `INSERT INTO products (
            id, sku, barcode, name, category, unit_price_cents, stock_quantity,
            is_active, version, payload_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            product.id,
            product.sku,
            product.barcode ?? null,
            product.name,
            product.category,
            product.unitPriceCents,
            product.stockQuantity,
            product.isActive ? 1 : 0,
            product.version ?? 1,
            JSON.stringify(product),
            product.updatedAt || new Date().toISOString(),
          ]
        );
      }
    });
  }

  async upsertCachedProduct(product: ProductRecord): Promise<void> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(product);
    await this.executor.execute(
      `INSERT INTO products (
        id, sku, barcode, name, category, unit_price_cents, stock_quantity,
        is_active, version, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sku = excluded.sku,
        barcode = excluded.barcode,
        name = excluded.name,
        category = excluded.category,
        unit_price_cents = excluded.unit_price_cents,
        stock_quantity = excluded.stock_quantity,
        is_active = excluded.is_active,
        version = excluded.version,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
      [
        safe.id,
        safe.sku,
        safe.barcode ?? null,
        safe.name,
        safe.category,
        safe.unitPriceCents,
        safe.stockQuantity,
        safe.isActive ? 1 : 0,
        safe.version ?? 1,
        JSON.stringify(safe),
        safe.updatedAt || new Date().toISOString(),
      ]
    );
  }

  async deleteCachedProduct(productId: number): Promise<void> {
    await this.ensureReady();
    await this.executor.execute(`DELETE FROM products WHERE id = ?`, [productId]);
  }

  async lookupCachedProductByCode(code: string): Promise<ProductRecord | null> {
    await this.ensureReady();
    const cleaned = code.trim().toLowerCase();
    if (!cleaned) return null;
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM products
       WHERE LOWER(barcode) = ? OR LOWER(sku) = ?
       LIMIT 1`,
      [cleaned, cleaned]
    );
    return row ? safeParseJson<ProductRecord>(row.payload_json) : null;
  }

  async getCachedShop(): Promise<ShopProfile | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM shop_cache WHERE key = ?`,
      ['active']
    );
    return row ? safeParseJson<ShopProfile>(row.payload_json) : null;
  }

  async saveCachedShop(shop: ShopProfile): Promise<void> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(shop);
    await this.executor.execute(
      `INSERT INTO shop_cache (key, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      ['active', JSON.stringify(safe), new Date().toISOString()]
    );
  }

  // ---------------------------------------------------------------------------
  // Durable Sync Queue with Lease / Backoff / Crash Recovery
  // ---------------------------------------------------------------------------
  async listQueue(): Promise<OfflineQueueItem[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{
      id: string;
      operation_id: string | null;
      entity: string;
      operation: string;
      payload_json: string;
      created_at: string;
      attempts: number;
      last_error: string | null;
      status: string;
      last_attempt_at: string | null;
      next_retry_at: string | null;
      lease_id: string | null;
      device_id: string | null;
      max_attempts: number | null;
    }>(`SELECT * FROM sync_queue ORDER BY created_at ASC`);

    return rows.map((row) => ({
      id: row.id,
      operationId: row.operation_id ?? row.id,
      entity: row.entity,
      operation: row.operation,
      payload: safeParseJson<Record<string, unknown>>(row.payload_json),
      createdAt: row.created_at,
      attempts: Number(row.attempts ?? 0),
      lastError: row.last_error ?? null,
      status: (row.status as OfflineQueueItem['status']) ?? 'pending',
      lastAttemptAt: row.last_attempt_at ?? null,
      nextRetryAt: row.next_retry_at ?? null,
      leaseId: row.lease_id ?? null,
      deviceId: row.device_id ?? null,
      maxAttempts: Number(row.max_attempts ?? DEFAULT_MAX_ATTEMPTS),
    }));
  }

  async enqueue(
    item: Omit<
      OfflineQueueItem,
      'id' | 'createdAt' | 'attempts' | 'lastError' | 'status' | 'lastAttemptAt'
    > & { id?: string }
  ): Promise<OfflineQueueItem> {
    await this.ensureReady();
    const id = item.id ?? item.operationId ?? generateId('op');
    const createdAt = new Date().toISOString();
    const safePayload = sanitizeForLocalStorage(item.payload);
    const maxAttempts = item.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

    const record: OfflineQueueItem = {
      id,
      operationId: id,
      entity: item.entity,
      operation: item.operation,
      payload: safePayload,
      createdAt,
      attempts: 0,
      lastError: null,
      status: 'pending',
      lastAttemptAt: null,
      nextRetryAt: item.nextRetryAt ?? null,
      leaseId: null,
      deviceId: item.deviceId ?? null,
      maxAttempts,
    };

    await this.executor.execute(
      `INSERT INTO sync_queue (
        id, operation_id, entity, operation, payload_json, created_at,
        attempts, last_error, status, last_attempt_at, next_retry_at,
        lease_id, device_id, max_attempts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.operationId,
        record.entity,
        record.operation,
        JSON.stringify(record.payload),
        record.createdAt,
        record.attempts,
        record.lastError,
        record.status,
        record.lastAttemptAt,
        record.nextRetryAt,
        record.leaseId,
        record.deviceId,
        record.maxAttempts,
      ]
    );

    return record;
  }

  async removeQueueItem(id: string): Promise<void> {
    await this.ensureReady();
    await this.executor.execute(`DELETE FROM sync_queue WHERE id = ?`, [id]);
  }

  async markQueueItemInFlight(id: string, leaseId: string): Promise<OfflineQueueItem | null> {
    await this.ensureReady();
    const now = new Date().toISOString();
    await this.executor.execute(
      `UPDATE sync_queue
       SET status = 'in_flight', lease_id = ?, last_attempt_at = ?
       WHERE id = ?`,
      [leaseId, now, id]
    );
    const items = await this.listQueue();
    return items.find((i) => i.id === id) ?? null;
  }

  async recoverInterruptedInFlightItems(): Promise<OfflineQueueItem[]> {
    await this.ensureReady();
    const all = await this.listQueue();
    const interrupted = all.filter((i) => i.status === 'in_flight');
    if (interrupted.length === 0) return [];

    await this.executor.transaction(async () => {
      for (const item of interrupted) {
        await this.executor.execute(
          `UPDATE sync_queue
           SET status = 'pending', lease_id = NULL, next_retry_at = NULL
           WHERE id = ?`,
          [item.id]
        );
      }
    });

    return interrupted.map((i) => ({
      ...i,
      status: 'pending',
      leaseId: null,
      nextRetryAt: null,
    }));
  }

  async markQueueItemError(
    id: string,
    errorMessage: string,
    options: MarkQueueErrorOptions = {}
  ): Promise<OfflineQueueItem | null> {
    await this.ensureReady();
    const items = await this.listQueue();
    const existing = items.find((i) => i.id === id);
    if (!existing) return null;

    const maxAttempts = options.maxAttempts ?? existing.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const nextAttempts = existing.attempts + 1;
    const isDeadLetter = options.deadLetter === true || nextAttempts >= maxAttempts;
    const nextStatus =
      options.status ?? (isDeadLetter ? 'dead_letter' : 'failed');
    const now = new Date().toISOString();

    await this.executor.execute(
      `UPDATE sync_queue
       SET attempts = ?, last_error = ?, status = ?, last_attempt_at = ?,
           next_retry_at = ?, lease_id = NULL, max_attempts = ?
       WHERE id = ?`,
      [
        nextAttempts,
        errorMessage,
        nextStatus,
        now,
        nextStatus === 'dead_letter' || nextStatus === 'conflict'
          ? null
          : options.nextRetryAt ?? null,
        maxAttempts,
        id,
      ]
    );

    return {
      ...existing,
      attempts: nextAttempts,
      lastError: errorMessage,
      status: nextStatus,
      lastAttemptAt: now,
      nextRetryAt:
        nextStatus === 'dead_letter' || nextStatus === 'conflict'
          ? null
          : options.nextRetryAt ?? null,
      leaseId: null,
      maxAttempts,
    };
  }

  async resetQueueItemForRetry(id: string): Promise<OfflineQueueItem | null> {
    await this.ensureReady();
    const items = await this.listQueue();
    const existing = items.find((i) => i.id === id);
    if (!existing) return null;

    await this.executor.execute(
      `UPDATE sync_queue
       SET attempts = 0, last_error = NULL, status = 'pending',
           last_attempt_at = NULL, next_retry_at = NULL, lease_id = NULL
       WHERE id = ?`,
      [id]
    );

    return {
      ...existing,
      attempts: 0,
      lastError: null,
      status: 'pending',
      lastAttemptAt: null,
      nextRetryAt: null,
      leaseId: null,
    };
  }

  // ---------------------------------------------------------------------------
  // Durable Offline Cash Sales
  // ---------------------------------------------------------------------------
  async listOfflineCashSales(): Promise<OfflineCashSaleRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM offline_cash_sales ORDER BY occurred_at DESC`
    );
    return rows.map((r) => safeParseJson<OfflineCashSaleRecord>(r.payload_json));
  }

  async getOfflineCashSale(clientSaleUuid: string): Promise<OfflineCashSaleRecord | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM offline_cash_sales WHERE client_sale_uuid = ?`,
      [clientSaleUuid]
    );
    return row ? safeParseJson<OfflineCashSaleRecord>(row.payload_json) : null;
  }

  async saveOfflineCashSale(sale: OfflineCashSaleRecord): Promise<OfflineCashSaleRecord> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(sale);
    await this.executor.execute(
      `INSERT INTO offline_cash_sales (
        client_sale_uuid, operation_id, local_receipt_ref, sync_status,
        server_sale_number, occurred_at, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(client_sale_uuid) DO UPDATE SET
        sync_status = excluded.sync_status,
        server_sale_number = excluded.server_sale_number,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
      [
        safe.clientSaleUuid,
        safe.operationId,
        safe.localReceiptRef,
        safe.syncStatus,
        safe.serverSaleNumber ?? null,
        safe.occurredAt,
        JSON.stringify(safe),
        safe.updatedAt || new Date().toISOString(),
      ]
    );
    return safe;
  }

  async updateOfflineCashSale(
    clientSaleUuid: string,
    patch: Partial<OfflineCashSaleRecord>
  ): Promise<OfflineCashSaleRecord | null> {
    await this.ensureReady();
    const existing = await this.getOfflineCashSale(clientSaleUuid);
    if (!existing) return null;
    const updated: OfflineCashSaleRecord = {
      ...existing,
      ...sanitizeForLocalStorage(patch),
      updatedAt: new Date().toISOString(),
    };
    return this.saveOfflineCashSale(updated);
  }

  // ---------------------------------------------------------------------------
  // Sync Conflicts
  // ---------------------------------------------------------------------------
  async listConflicts(): Promise<OfflineConflictRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM sync_conflicts ORDER BY detected_at DESC`
    );
    return rows.map((r) => safeParseJson<OfflineConflictRecord>(r.payload_json));
  }

  async saveConflict(conflict: OfflineConflictRecord): Promise<OfflineConflictRecord> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(conflict);
    await this.executor.execute(
      `INSERT INTO sync_conflicts (
        id, operation_id, entity, status, payload_json, detected_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        payload_json = excluded.payload_json,
        resolved_at = excluded.resolved_at`,
      [
        safe.id,
        safe.operationId,
        safe.entity,
        safe.status,
        JSON.stringify(safe),
        safe.detectedAt,
        safe.resolvedAt ?? null,
      ]
    );
    return safe;
  }

  async resolveConflict(
    id: string,
    status: OfflineConflictRecord['status'],
    resolutionNote: string | null = null
  ): Promise<OfflineConflictRecord | null> {
    await this.ensureReady();
    const conflicts = await this.listConflicts();
    const existing = conflicts.find((c) => c.id === id);
    if (!existing) return null;
    const updated: OfflineConflictRecord = {
      ...existing,
      status,
      resolutionNote,
      resolvedAt: new Date().toISOString(),
    };
    return this.saveConflict(updated);
  }

  // ---------------------------------------------------------------------------
  // Device Identity & Crash-Recovery Checkout Checkpoint
  // ---------------------------------------------------------------------------
  async getDeviceIdentity(): Promise<DeviceIdentityRecord | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM device_identity WHERE key = ?`,
      ['active']
    );
    return row ? safeParseJson<DeviceIdentityRecord>(row.payload_json) : null;
  }

  async saveDeviceIdentity(identity: DeviceIdentityRecord): Promise<DeviceIdentityRecord> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(identity);
    await this.executor.execute(
      `INSERT INTO device_identity (key, device_id, payload_json, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         device_id = excluded.device_id,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      ['active', safe.deviceId, JSON.stringify(safe), new Date().toISOString()]
    );
    return safe;
  }

  async getCheckoutCheckpoint(): Promise<CheckoutDraftCheckpoint | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM checkout_checkpoints ORDER BY updated_at DESC LIMIT 1`
    );
    return row ? safeParseJson<CheckoutDraftCheckpoint>(row.payload_json) : null;
  }

  async saveCheckoutCheckpoint(
    checkpoint: CheckoutDraftCheckpoint
  ): Promise<CheckoutDraftCheckpoint> {
    await this.ensureReady();
    const safe = sanitizeForLocalStorage(checkpoint);
    await this.executor.execute(
      `INSERT INTO checkout_checkpoints (id, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [safe.id || 'active_pos_cart', JSON.stringify(safe), safe.updatedAt || new Date().toISOString()]
    );
    return safe;
  }

  async clearCheckoutCheckpoint(): Promise<void> {
    await this.ensureReady();
    await this.executor.execute(`DELETE FROM checkout_checkpoints`);
  }

  // ---------------------------------------------------------------------------
  // Print Jobs, Hardware Audit, Snapshots, Terminals, Card Attempts
  // ---------------------------------------------------------------------------
  async listPrintJobs(): Promise<OfflinePrintJobRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM print_jobs ORDER BY created_at ASC`
    );
    return rows.map((r) => safeParseJson<OfflinePrintJobRecord>(r.payload_json));
  }

  async enqueuePrintJob(
    job: Omit<
      OfflinePrintJobRecord,
      'id' | 'status' | 'attempts' | 'lastError' | 'createdAt' | 'updatedAt'
    >
  ): Promise<OfflinePrintJobRecord> {
    await this.ensureReady();
    const now = new Date().toISOString();
    const record: OfflinePrintJobRecord = sanitizeForLocalStorage({
      ...job,
      id: generateId('print'),
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await this.executor.execute(
      `INSERT INTO print_jobs (id, sale_number, status, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [record.id, record.saleNumber, record.status, JSON.stringify(record), now, now]
    );
    return record;
  }

  async updatePrintJobStatus(
    id: string,
    update: {
      status: OfflinePrintJobRecord['status'];
      lastError?: string | null;
      incrementAttempts?: boolean;
    }
  ): Promise<OfflinePrintJobRecord | null> {
    await this.ensureReady();
    const jobs = await this.listPrintJobs();
    const existing = jobs.find((j) => j.id === id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: OfflinePrintJobRecord = {
      ...existing,
      status: update.status,
      attempts: update.incrementAttempts ? existing.attempts + 1 : existing.attempts,
      lastError: update.lastError !== undefined ? update.lastError : existing.lastError,
      updatedAt: now,
    };
    await this.executor.execute(
      `UPDATE print_jobs SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?`,
      [updated.status, JSON.stringify(updated), now, id]
    );
    return updated;
  }

  async removePrintJob(id: string): Promise<void> {
    await this.ensureReady();
    await this.executor.execute(`DELETE FROM print_jobs WHERE id = ?`, [id]);
  }

  async listHardwareAuditEvents(): Promise<OfflineHardwareAuditRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM hardware_audit_events ORDER BY created_at ASC`
    );
    return rows.map((r) => safeParseJson<OfflineHardwareAuditRecord>(r.payload_json));
  }

  async enqueueHardwareAuditEvent(
    event: Omit<
      OfflineHardwareAuditRecord,
      'id' | 'status' | 'attempts' | 'lastError' | 'createdAt' | 'updatedAt'
    >
  ): Promise<OfflineHardwareAuditRecord> {
    await this.ensureReady();
    const now = new Date().toISOString();
    const record: OfflineHardwareAuditRecord = sanitizeForLocalStorage({
      ...event,
      id: generateId('hwaudit'),
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await this.executor.execute(
      `INSERT INTO hardware_audit_events (id, status, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [record.id, record.status, JSON.stringify(record), now, now]
    );
    return record;
  }

  async markHardwareAuditEventStatus(
    id: string,
    status: OfflineHardwareAuditRecord['status'],
    lastError: string | null = null
  ): Promise<OfflineHardwareAuditRecord | null> {
    await this.ensureReady();
    const list = await this.listHardwareAuditEvents();
    const existing = list.find((e) => e.id === id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const updated: OfflineHardwareAuditRecord = {
      ...existing,
      status,
      attempts: existing.attempts + 1,
      lastError,
      updatedAt: now,
    };
    await this.executor.execute(
      `UPDATE hardware_audit_events SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?`,
      [updated.status, JSON.stringify(updated), now, id]
    );
    return updated;
  }

  async getCachedHardwareSnapshot(): Promise<CachedHardwareSnapshotRecord | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM hardware_snapshot WHERE key = ?`,
      ['latest']
    );
    return row ? safeParseJson<CachedHardwareSnapshotRecord>(row.payload_json) : null;
  }

  async saveCachedHardwareSnapshot(
    snapshot: HardwareSystemSnapshot
  ): Promise<CachedHardwareSnapshotRecord> {
    await this.ensureReady();
    const record: CachedHardwareSnapshotRecord = sanitizeForLocalStorage({
      key: 'latest',
      snapshot,
      cachedAt: new Date().toISOString(),
      source: 'cached',
    });
    await this.executor.execute(
      `INSERT INTO hardware_snapshot (key, payload_json, cached_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET payload_json = excluded.payload_json, cached_at = excluded.cached_at`,
      ['latest', JSON.stringify(record), record.cachedAt]
    );
    return record;
  }

  async getCachedTerminals(): Promise<TerminalRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM terminals ORDER BY id ASC`
    );
    return rows.map((r) => safeParseJson<TerminalRecord>(r.payload_json));
  }

  async saveCachedTerminals(terminals: TerminalRecord[]): Promise<void> {
    await this.ensureReady();
    const sanitized = terminals.map((t) => sanitizeForLocalStorage(t));
    await this.executor.transaction(async () => {
      await this.executor.execute(`DELETE FROM terminals`);
      for (const term of sanitized) {
        await this.executor.execute(
          `INSERT INTO terminals (id, code, payload_json, updated_at) VALUES (?, ?, ?, ?)`,
          [term.id, term.code, JSON.stringify(term), term.updatedAt || new Date().toISOString()]
        );
      }
    });
  }

  async getDeviceRegistration(
    terminalCode: string
  ): Promise<LocalDeviceRegistrationRecord | null> {
    await this.ensureReady();
    const key = terminalCode.trim().toUpperCase();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM device_registrations WHERE terminal_code = ?`,
      [key]
    );
    return row ? safeParseJson<LocalDeviceRegistrationRecord>(row.payload_json) : null;
  }

  async saveDeviceRegistration(
    record: LocalDeviceRegistrationRecord
  ): Promise<LocalDeviceRegistrationRecord> {
    await this.ensureReady();
    const normalized: LocalDeviceRegistrationRecord = sanitizeForLocalStorage({
      ...record,
      terminalCode: record.terminalCode.trim().toUpperCase(),
      updatedAt: record.updatedAt || new Date().toISOString(),
    });
    await this.executor.execute(
      `INSERT INTO device_registrations (terminal_code, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(terminal_code) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [normalized.terminalCode, JSON.stringify(normalized), normalized.updatedAt]
    );
    return normalized;
  }

  async listDeviceRegistrations(): Promise<LocalDeviceRegistrationRecord[]> {
    await this.ensureReady();
    const rows = await this.executor.queryAll<{ payload_json: string }>(
      `SELECT payload_json FROM device_registrations ORDER BY terminal_code ASC`
    );
    return rows.map((r) => safeParseJson<LocalDeviceRegistrationRecord>(r.payload_json));
  }

  async getCardPaymentAttempt(
    clientSaleUuid: string
  ): Promise<PersistedCardPaymentAttempt | null> {
    await this.ensureReady();
    const row = await this.executor.queryOne<{ payload_json: string }>(
      `SELECT payload_json FROM payment_attempts WHERE client_sale_uuid = ?`,
      [clientSaleUuid]
    );
    return row ? safeParseJson<PersistedCardPaymentAttempt>(row.payload_json) : null;
  }

  async saveCardPaymentAttempt(
    attempt: PersistedCardPaymentAttempt
  ): Promise<PersistedCardPaymentAttempt> {
    await this.ensureReady();
    const safe: PersistedCardPaymentAttempt = sanitizeForLocalStorage({
      ...attempt,
      updatedAt: new Date().toISOString(),
    });
    await this.executor.execute(
      `INSERT INTO payment_attempts (client_sale_uuid, idempotency_key, status, payload_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(client_sale_uuid) DO UPDATE SET
         status = excluded.status,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [safe.clientSaleUuid, safe.idempotencyKey, safe.status, JSON.stringify(safe), safe.updatedAt]
    );
    return safe;
  }

  async clearCardPaymentAttempt(clientSaleUuid: string): Promise<void> {
    await this.ensureReady();
    await this.executor.execute(`DELETE FROM payment_attempts WHERE client_sale_uuid = ?`, [
      clientSaleUuid,
    ]);
  }

  async clearAll(): Promise<void> {
    await this.ensureReady();
    await this.executor.transaction(async () => {
      await this.executor.execute(`DELETE FROM products`);
      await this.executor.execute(`DELETE FROM shop_cache`);
      await this.executor.execute(`DELETE FROM sync_queue`);
      await this.executor.execute(`DELETE FROM offline_cash_sales`);
      await this.executor.execute(`DELETE FROM sync_conflicts`);
      await this.executor.execute(`DELETE FROM checkout_checkpoints`);
      await this.executor.execute(`DELETE FROM print_jobs`);
      await this.executor.execute(`DELETE FROM hardware_audit_events`);
      await this.executor.execute(`DELETE FROM hardware_snapshot`);
      await this.executor.execute(`DELETE FROM terminals`);
      await this.executor.execute(`DELETE FROM device_registrations`);
      await this.executor.execute(`DELETE FROM payment_attempts`);
    });
  }
}

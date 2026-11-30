import { openDB, type IDBPDatabase } from 'idb';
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
import { sanitizeForLocalStorage } from './local-security.ts';

const DB_NAME = 'retailflow_pos_offline_v1';
const DB_VERSION = 3;
const DEFAULT_MAX_ATTEMPTS = 5;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        // v1 stores
        if (!db.objectStoreNames.contains('products')) {
          db.createObjectStore('products', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('shop')) {
          db.createObjectStore('shop', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('sync_queue')) {
          db.createObjectStore('sync_queue', { keyPath: 'id' });
        }

        // v2 stores (non-destructive upgrade preserving existing v1 data)
        if (!db.objectStoreNames.contains('print_jobs')) {
          db.createObjectStore('print_jobs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('hardware_audit_events')) {
          db.createObjectStore('hardware_audit_events', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('hardware_snapshot')) {
          db.createObjectStore('hardware_snapshot', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('terminals')) {
          db.createObjectStore('terminals', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('device_registrations')) {
          db.createObjectStore('device_registrations', { keyPath: 'terminalCode' });
        }
        if (!db.objectStoreNames.contains('payment_attempts')) {
          db.createObjectStore('payment_attempts', { keyPath: 'clientSaleUuid' });
        }

        // v3 stores (offline-first cash sales, conflicts, secure device identity, crash checkpoints)
        if (!db.objectStoreNames.contains('offline_cash_sales')) {
          db.createObjectStore('offline_cash_sales', { keyPath: 'clientSaleUuid' });
        }
        if (!db.objectStoreNames.contains('sync_conflicts')) {
          db.createObjectStore('sync_conflicts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('device_identity')) {
          db.createObjectStore('device_identity', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('checkout_checkpoints')) {
          db.createObjectStore('checkout_checkpoints', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeQueueItem(item: OfflineQueueItem): OfflineQueueItem {
  return {
    ...item,
    operationId: item.operationId ?? item.id,
    status: item.status ?? (item.attempts > 0 && item.lastError ? 'failed' : 'pending'),
    lastAttemptAt: item.lastAttemptAt ?? null,
    nextRetryAt: item.nextRetryAt ?? null,
    leaseId: item.leaseId ?? null,
    deviceId: item.deviceId ?? null,
    maxAttempts: item.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
  };
}

export const indexedDbStorageAdapter: OfflineStorageAdapter = {
  driverName: 'indexeddb',

  async getCachedProducts(): Promise<ProductRecord[]> {
    const db = await getDb();
    return db.getAll('products');
  },

  async saveCachedProducts(products: ProductRecord[]): Promise<void> {
    const db = await getDb();
    const tx = db.transaction('products', 'readwrite');
    await tx.store.clear();
    for (const product of products) {
      await tx.store.put(sanitizeForLocalStorage(product));
    }
    await tx.done;
  },

  async upsertCachedProduct(product: ProductRecord): Promise<void> {
    const db = await getDb();
    await db.put('products', sanitizeForLocalStorage(product));
  },

  async deleteCachedProduct(productId: number): Promise<void> {
    const db = await getDb();
    await db.delete('products', productId);
  },

  async lookupCachedProductByCode(code: string): Promise<ProductRecord | null> {
    const cleaned = code.trim().toLowerCase();
    if (!cleaned) return null;
    const all = await this.getCachedProducts();
    return (
      all.find(
        (p) =>
          (p.barcode && p.barcode.toLowerCase() === cleaned) ||
          p.sku.toLowerCase() === cleaned
      ) ?? null
    );
  },

  async getCachedShop(): Promise<ShopProfile | null> {
    const db = await getDb();
    const record = await db.get('shop', 'active');
    return record?.value ?? null;
  },

  async saveCachedShop(shop: ShopProfile): Promise<void> {
    const db = await getDb();
    await db.put('shop', { key: 'active', value: sanitizeForLocalStorage(shop) });
  },

  async listQueue(): Promise<OfflineQueueItem[]> {
    const db = await getDb();
    const items = (await db.getAll('sync_queue')) as OfflineQueueItem[];
    return items
      .map(normalizeQueueItem)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async enqueue(item): Promise<OfflineQueueItem> {
    const db = await getDb();
    const id = item.id ?? item.operationId ?? generateId('op');
    const record: OfflineQueueItem = {
      ...item,
      id,
      operationId: id,
      payload: sanitizeForLocalStorage(item.payload),
      createdAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
      status: 'pending',
      lastAttemptAt: null,
      nextRetryAt: item.nextRetryAt ?? null,
      leaseId: null,
      deviceId: item.deviceId ?? null,
      maxAttempts: item.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    };
    await db.put('sync_queue', record);
    return record;
  },

  async removeQueueItem(id: string): Promise<void> {
    const db = await getDb();
    await db.delete('sync_queue', id);
  },

  async markQueueItemInFlight(id: string, leaseId: string): Promise<OfflineQueueItem | null> {
    const db = await getDb();
    const existing = (await db.get('sync_queue', id)) as OfflineQueueItem | undefined;
    if (!existing) return null;
    const updated: OfflineQueueItem = {
      ...normalizeQueueItem(existing),
      status: 'in_flight',
      leaseId,
      lastAttemptAt: new Date().toISOString(),
    };
    await db.put('sync_queue', updated);
    return updated;
  },

  async recoverInterruptedInFlightItems(): Promise<OfflineQueueItem[]> {
    const db = await getDb();
    const all = await this.listQueue();
    const interrupted = all.filter((i) => i.status === 'in_flight');
    if (interrupted.length === 0) return [];
    const tx = db.transaction('sync_queue', 'readwrite');
    const recovered: OfflineQueueItem[] = [];
    for (const item of interrupted) {
      const next: OfflineQueueItem = {
        ...item,
        status: 'pending',
        leaseId: null,
        nextRetryAt: null,
      };
      await tx.store.put(next);
      recovered.push(next);
    }
    await tx.done;
    return recovered;
  },

  async markQueueItemError(
    id: string,
    errorMessage: string,
    options: MarkQueueErrorOptions = {}
  ): Promise<OfflineQueueItem | null> {
    const db = await getDb();
    const existing = (await db.get('sync_queue', id)) as OfflineQueueItem | undefined;
    if (!existing) return null;

    const normalized = normalizeQueueItem(existing);
    const maxAttempts = options.maxAttempts ?? normalized.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const nextAttempts = normalized.attempts + 1;
    const isDeadLetter = options.deadLetter === true || nextAttempts >= maxAttempts;
    const nextStatus = options.status ?? (isDeadLetter ? 'dead_letter' : 'failed');

    const updated: OfflineQueueItem = {
      ...normalized,
      attempts: nextAttempts,
      lastError: errorMessage,
      status: nextStatus,
      lastAttemptAt: new Date().toISOString(),
      nextRetryAt:
        nextStatus === 'dead_letter' || nextStatus === 'conflict'
          ? null
          : options.nextRetryAt ?? null,
      leaseId: null,
      maxAttempts,
    };
    await db.put('sync_queue', updated);
    return updated;
  },

  async resetQueueItemForRetry(id: string): Promise<OfflineQueueItem | null> {
    const db = await getDb();
    const existing = (await db.get('sync_queue', id)) as OfflineQueueItem | undefined;
    if (!existing) return null;

    const updated: OfflineQueueItem = {
      ...normalizeQueueItem(existing),
      attempts: 0,
      lastError: null,
      status: 'pending',
      lastAttemptAt: null,
      nextRetryAt: null,
      leaseId: null,
    };
    await db.put('sync_queue', updated);
    return updated;
  },

  // ---------------------------------------------------------------------------
  // Offline Cash Sales Ledger (v3)
  // ---------------------------------------------------------------------------
  async listOfflineCashSales(): Promise<OfflineCashSaleRecord[]> {
    const db = await getDb();
    const rows = (await db.getAll('offline_cash_sales')) as OfflineCashSaleRecord[];
    return rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  },

  async getOfflineCashSale(clientSaleUuid: string): Promise<OfflineCashSaleRecord | null> {
    const db = await getDb();
    const found = (await db.get('offline_cash_sales', clientSaleUuid)) as
      | OfflineCashSaleRecord
      | undefined;
    return found ?? null;
  },

  async saveOfflineCashSale(sale: OfflineCashSaleRecord): Promise<OfflineCashSaleRecord> {
    const db = await getDb();
    const safe = sanitizeForLocalStorage(sale);
    await db.put('offline_cash_sales', safe);
    return safe;
  },

  async updateOfflineCashSale(
    clientSaleUuid: string,
    patch: Partial<OfflineCashSaleRecord>
  ): Promise<OfflineCashSaleRecord | null> {
    const db = await getDb();
    const existing = (await db.get('offline_cash_sales', clientSaleUuid)) as
      | OfflineCashSaleRecord
      | undefined;
    if (!existing) return null;
    const updated: OfflineCashSaleRecord = {
      ...existing,
      ...sanitizeForLocalStorage(patch),
      updatedAt: new Date().toISOString(),
    };
    await db.put('offline_cash_sales', updated);
    return updated;
  },

  // ---------------------------------------------------------------------------
  // Sync Conflicts Log (v3)
  // ---------------------------------------------------------------------------
  async listConflicts(): Promise<OfflineConflictRecord[]> {
    const db = await getDb();
    const rows = (await db.getAll('sync_conflicts')) as OfflineConflictRecord[];
    return rows.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  },

  async saveConflict(conflict: OfflineConflictRecord): Promise<OfflineConflictRecord> {
    const db = await getDb();
    const safe = sanitizeForLocalStorage(conflict);
    await db.put('sync_conflicts', safe);
    return safe;
  },

  async resolveConflict(
    id: string,
    status: OfflineConflictRecord['status'],
    resolutionNote: string | null = null
  ): Promise<OfflineConflictRecord | null> {
    const db = await getDb();
    const existing = (await db.get('sync_conflicts', id)) as OfflineConflictRecord | undefined;
    if (!existing) return null;
    const updated: OfflineConflictRecord = {
      ...existing,
      status,
      resolutionNote,
      resolvedAt: new Date().toISOString(),
    };
    await db.put('sync_conflicts', updated);
    return updated;
  },

  // ---------------------------------------------------------------------------
  // Persistent Device Identity & Checkout Crash Checkpoint (v3)
  // ---------------------------------------------------------------------------
  async getDeviceIdentity(): Promise<DeviceIdentityRecord | null> {
    const db = await getDb();
    const found = (await db.get('device_identity', 'active')) as
      | { key: string; value: DeviceIdentityRecord }
      | undefined;
    return found?.value ?? null;
  },

  async saveDeviceIdentity(identity: DeviceIdentityRecord): Promise<DeviceIdentityRecord> {
    const db = await getDb();
    const safe = sanitizeForLocalStorage(identity);
    await db.put('device_identity', { key: 'active', value: safe });
    return safe;
  },

  async getCheckoutCheckpoint(): Promise<CheckoutDraftCheckpoint | null> {
    const db = await getDb();
    const found = (await db.get('checkout_checkpoints', 'active_pos_cart')) as
      | CheckoutDraftCheckpoint
      | undefined;
    return found ?? null;
  },

  async saveCheckoutCheckpoint(
    checkpoint: CheckoutDraftCheckpoint
  ): Promise<CheckoutDraftCheckpoint> {
    const db = await getDb();
    const safe = sanitizeForLocalStorage(checkpoint);
    await db.put('checkout_checkpoints', safe);
    return safe;
  },

  async clearCheckoutCheckpoint(): Promise<void> {
    const db = await getDb();
    await db.delete('checkout_checkpoints', 'active_pos_cart');
  },

  // ---------------------------------------------------------------------------
  // Durable Local Print Job Queue
  // ---------------------------------------------------------------------------
  async listPrintJobs(): Promise<OfflinePrintJobRecord[]> {
    const db = await getDb();
    const jobs = (await db.getAll('print_jobs')) as OfflinePrintJobRecord[];
    return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async enqueuePrintJob(job): Promise<OfflinePrintJobRecord> {
    const db = await getDb();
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
    await db.put('print_jobs', record);
    return record;
  },

  async updatePrintJobStatus(id, update): Promise<OfflinePrintJobRecord | null> {
    const db = await getDb();
    const existing = (await db.get('print_jobs', id)) as OfflinePrintJobRecord | undefined;
    if (!existing) return null;
    const updated: OfflinePrintJobRecord = {
      ...existing,
      status: update.status,
      attempts: update.incrementAttempts ? existing.attempts + 1 : existing.attempts,
      lastError: update.lastError !== undefined ? update.lastError : existing.lastError,
      updatedAt: new Date().toISOString(),
    };
    await db.put('print_jobs', updated);
    return updated;
  },

  async removePrintJob(id: string): Promise<void> {
    const db = await getDb();
    await db.delete('print_jobs', id);
  },

  // ---------------------------------------------------------------------------
  // Durable Local Hardware Audit Events
  // ---------------------------------------------------------------------------
  async listHardwareAuditEvents(): Promise<OfflineHardwareAuditRecord[]> {
    const db = await getDb();
    const events = (await db.getAll('hardware_audit_events')) as OfflineHardwareAuditRecord[];
    return events.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async enqueueHardwareAuditEvent(event): Promise<OfflineHardwareAuditRecord> {
    const db = await getDb();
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
    await db.put('hardware_audit_events', record);
    return record;
  },

  async markHardwareAuditEventStatus(
    id: string,
    status: OfflineHardwareAuditRecord['status'],
    lastError: string | null = null
  ): Promise<OfflineHardwareAuditRecord | null> {
    const db = await getDb();
    const existing = (await db.get('hardware_audit_events', id)) as
      | OfflineHardwareAuditRecord
      | undefined;
    if (!existing) return null;
    const updated: OfflineHardwareAuditRecord = {
      ...existing,
      status,
      attempts: existing.attempts + 1,
      lastError,
      updatedAt: new Date().toISOString(),
    };
    await db.put('hardware_audit_events', updated);
    return updated;
  },

  // ---------------------------------------------------------------------------
  // Cached Hardware Diagnostics Snapshot
  // ---------------------------------------------------------------------------
  async getCachedHardwareSnapshot(): Promise<CachedHardwareSnapshotRecord | null> {
    const db = await getDb();
    const found = (await db.get('hardware_snapshot', 'latest')) as
      | CachedHardwareSnapshotRecord
      | undefined;
    return found ?? null;
  },

  async saveCachedHardwareSnapshot(
    snapshot: HardwareSystemSnapshot
  ): Promise<CachedHardwareSnapshotRecord> {
    const db = await getDb();
    const record: CachedHardwareSnapshotRecord = sanitizeForLocalStorage({
      key: 'latest',
      snapshot,
      cachedAt: new Date().toISOString(),
      source: 'cached',
    });
    await db.put('hardware_snapshot', record);
    return record;
  },

  // ---------------------------------------------------------------------------
  // Mirrored Terminal & Non-Sensitive Device Registrations
  // ---------------------------------------------------------------------------
  async getCachedTerminals(): Promise<TerminalRecord[]> {
    const db = await getDb();
    return db.getAll('terminals');
  },

  async saveCachedTerminals(terminals: TerminalRecord[]): Promise<void> {
    const db = await getDb();
    const tx = db.transaction('terminals', 'readwrite');
    await tx.store.clear();
    for (const term of terminals) {
      await tx.store.put(sanitizeForLocalStorage(term));
    }
    await tx.done;
  },

  async getDeviceRegistration(
    terminalCode: string
  ): Promise<LocalDeviceRegistrationRecord | null> {
    const db = await getDb();
    const found = (await db.get('device_registrations', terminalCode.trim().toUpperCase())) as
      | LocalDeviceRegistrationRecord
      | undefined;
    return found ?? null;
  },

  async saveDeviceRegistration(
    record: LocalDeviceRegistrationRecord
  ): Promise<LocalDeviceRegistrationRecord> {
    const db = await getDb();
    const normalized: LocalDeviceRegistrationRecord = sanitizeForLocalStorage({
      ...record,
      terminalCode: record.terminalCode.trim().toUpperCase(),
      updatedAt: record.updatedAt || new Date().toISOString(),
    });
    await db.put('device_registrations', normalized);
    return normalized;
  },

  async listDeviceRegistrations(): Promise<LocalDeviceRegistrationRecord[]> {
    const db = await getDb();
    return db.getAll('device_registrations');
  },

  // ---------------------------------------------------------------------------
  // Pre-Dispatch Persisted Card Payment Attempts
  // ---------------------------------------------------------------------------
  async getCardPaymentAttempt(
    clientSaleUuid: string
  ): Promise<PersistedCardPaymentAttempt | null> {
    const db = await getDb();
    const found = (await db.get('payment_attempts', clientSaleUuid)) as
      | PersistedCardPaymentAttempt
      | undefined;
    return found ?? null;
  },

  async saveCardPaymentAttempt(
    attempt: PersistedCardPaymentAttempt
  ): Promise<PersistedCardPaymentAttempt> {
    const db = await getDb();
    const updated: PersistedCardPaymentAttempt = sanitizeForLocalStorage({
      ...attempt,
      updatedAt: new Date().toISOString(),
    });
    await db.put('payment_attempts', updated);
    return updated;
  },

  async clearCardPaymentAttempt(clientSaleUuid: string): Promise<void> {
    const db = await getDb();
    await db.delete('payment_attempts', clientSaleUuid);
  },

  async clearAll(): Promise<void> {
    const db = await getDb();
    const storeNames = [
      'products',
      'shop',
      'sync_queue',
      'offline_cash_sales',
      'sync_conflicts',
      'checkout_checkpoints',
      'print_jobs',
      'hardware_audit_events',
      'hardware_snapshot',
      'terminals',
      'device_registrations',
      'payment_attempts',
    ] as const;
    const tx = db.transaction([...storeNames], 'readwrite');
    for (const store of storeNames) {
      await tx.objectStore(store).clear();
    }
    await tx.done;
  },
};

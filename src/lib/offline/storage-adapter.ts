import type {
  CheckoutDraftCheckpoint,
  DeviceIdentityRecord,
  LocalDeviceRegistrationRecord,
  OfflineCashSaleRecord,
  OfflineConflictRecord,
  OfflineHardwareAuditRecord,
  OfflinePrintJobRecord,
  OfflineQueueItem,
  OfflineQueueItemStatus,
  PersistedCardPaymentAttempt,
  ProductRecord,
  ShopProfile,
  TerminalRecord,
} from '../../shared/types.ts';
import type {
  CachedHardwareSnapshotRecord,
  HardwareSystemSnapshot,
} from '../../shared/hardware/types.ts';

export interface MarkQueueErrorOptions {
  deadLetter?: boolean;
  maxAttempts?: number;
  nextRetryAt?: string | null;
  status?: OfflineQueueItemStatus;
}

/**
 * Platform-agnostic offline storage boundary.
 * - Web / Browser runtime: IndexedDB implementation (`indexeddb-adapter.ts`).
 * - Desktop runtime (Windows Tauri 2 / Node SQLite): SQLite implementation (`sqlite-adapter.ts`)
 *   behind the exact same contract.
 *
 * Security invariant: NEVER stores sensitive payment terminal API keys, merchant secrets,
 * user passwords, Bearer tokens, or raw card numbers, and NEVER overrides authoritative server RBAC.
 */
export interface OfflineStorageAdapter {
  readonly driverName: 'indexeddb' | 'sqlite';

  // Catalog & shop cache + offline lookup
  getCachedProducts(): Promise<ProductRecord[]>;
  saveCachedProducts(products: ProductRecord[]): Promise<void>;
  upsertCachedProduct(product: ProductRecord): Promise<void>;
  deleteCachedProduct(productId: number): Promise<void>;
  lookupCachedProductByCode?(code: string): Promise<ProductRecord | null>;
  getCachedShop(): Promise<ShopProfile | null>;
  saveCachedShop(shop: ShopProfile): Promise<void>;

  // Durable sync queue (no silent drops; explicit lease/backoff/conflict/dead-letter recovery)
  listQueue(): Promise<OfflineQueueItem[]>;
  enqueue(
    item: Omit<
      OfflineQueueItem,
      'id' | 'createdAt' | 'attempts' | 'lastError' | 'status' | 'lastAttemptAt'
    > & { id?: string }
  ): Promise<OfflineQueueItem>;
  removeQueueItem(id: string): Promise<void>;
  markQueueItemInFlight?(id: string, leaseId: string): Promise<OfflineQueueItem | null>;
  recoverInterruptedInFlightItems?(): Promise<OfflineQueueItem[]>;
  markQueueItemError(
    id: string,
    errorMessage: string,
    options?: MarkQueueErrorOptions
  ): Promise<OfflineQueueItem | null>;
  resetQueueItemForRetry(id: string): Promise<OfflineQueueItem | null>;

  // Durable offline cash sales ledger (cash-only; preserves local UUID & receipt ref)
  listOfflineCashSales?(): Promise<OfflineCashSaleRecord[]>;
  getOfflineCashSale?(clientSaleUuid: string): Promise<OfflineCashSaleRecord | null>;
  saveOfflineCashSale?(sale: OfflineCashSaleRecord): Promise<OfflineCashSaleRecord>;
  updateOfflineCashSale?(
    clientSaleUuid: string,
    patch: Partial<OfflineCashSaleRecord>
  ): Promise<OfflineCashSaleRecord | null>;

  // Explicit sync conflict log (never silently overwrites completed financial records or concurrent edits)
  listConflicts?(): Promise<OfflineConflictRecord[]>;
  saveConflict?(conflict: OfflineConflictRecord): Promise<OfflineConflictRecord>;
  resolveConflict?(
    id: string,
    status: OfflineConflictRecord['status'],
    resolutionNote?: string | null
  ): Promise<OfflineConflictRecord | null>;

  // Persistent non-secret cryptographic device identity
  getDeviceIdentity?(): Promise<DeviceIdentityRecord | null>;
  saveDeviceIdentity?(identity: DeviceIdentityRecord): Promise<DeviceIdentityRecord>;

  // Crash-recovery checkout cart checkpoint
  getCheckoutCheckpoint?(): Promise<CheckoutDraftCheckpoint | null>;
  saveCheckoutCheckpoint?(checkpoint: CheckoutDraftCheckpoint): Promise<CheckoutDraftCheckpoint>;
  clearCheckoutCheckpoint?(): Promise<void>;

  // Durable local print-job queue (receipt printing recovery isolated from sale creation)
  listPrintJobs(): Promise<OfflinePrintJobRecord[]>;
  enqueuePrintJob(
    job: Omit<
      OfflinePrintJobRecord,
      'id' | 'status' | 'attempts' | 'lastError' | 'createdAt' | 'updatedAt'
    >
  ): Promise<OfflinePrintJobRecord>;
  updatePrintJobStatus(
    id: string,
    update: {
      status: OfflinePrintJobRecord['status'];
      lastError?: string | null;
      incrementAttempts?: boolean;
    }
  ): Promise<OfflinePrintJobRecord | null>;
  removePrintJob(id: string): Promise<void>;

  // Durable local hardware audit events (audit logs only — never deferred drawer open pulses)
  listHardwareAuditEvents(): Promise<OfflineHardwareAuditRecord[]>;
  enqueueHardwareAuditEvent(
    event: Omit<
      OfflineHardwareAuditRecord,
      'id' | 'status' | 'attempts' | 'lastError' | 'createdAt' | 'updatedAt'
    >
  ): Promise<OfflineHardwareAuditRecord>;
  markHardwareAuditEventStatus(
    id: string,
    status: OfflineHardwareAuditRecord['status'],
    lastError?: string | null
  ): Promise<OfflineHardwareAuditRecord | null>;

  // Cached hardware diagnostics snapshot (for offline diagnostics usability)
  getCachedHardwareSnapshot(): Promise<CachedHardwareSnapshotRecord | null>;
  saveCachedHardwareSnapshot(
    snapshot: HardwareSystemSnapshot
  ): Promise<CachedHardwareSnapshotRecord>;

  // Mirrored terminal & non-sensitive device registrations
  getCachedTerminals(): Promise<TerminalRecord[]>;
  saveCachedTerminals(terminals: TerminalRecord[]): Promise<void>;
  getDeviceRegistration(terminalCode: string): Promise<LocalDeviceRegistrationRecord | null>;
  saveDeviceRegistration(
    record: LocalDeviceRegistrationRecord
  ): Promise<LocalDeviceRegistrationRecord>;
  listDeviceRegistrations(): Promise<LocalDeviceRegistrationRecord[]>;

  // Pre-dispatch persisted card-payment attempts (stable idempotency keys across retries)
  getCardPaymentAttempt(clientSaleUuid: string): Promise<PersistedCardPaymentAttempt | null>;
  saveCardPaymentAttempt(
    attempt: PersistedCardPaymentAttempt
  ): Promise<PersistedCardPaymentAttempt>;
  clearCardPaymentAttempt(clientSaleUuid: string): Promise<void>;

  clearAll(): Promise<void>;
}

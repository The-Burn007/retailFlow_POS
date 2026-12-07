import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  CheckoutDraftCheckpoint,
  DeviceIdentityRecord,
  OfflineCashSaleItemSnapshot,
  OfflineCashSaleRecord,
  OfflineConflictRecord,
  OfflineQueueItem,
  OfflineSyncEngineStatus,
  ProductRecord,
} from '../../shared/types.ts';
import { calculateCartTotals } from '../../shared/money.ts';
import { indexedDbStorageAdapter } from './indexeddb-adapter.ts';
import type { OfflineStorageAdapter } from './storage-adapter.ts';
import {
  processOfflineQueue,
  recoverInterruptedSyncOperations,
  type QueueFlushSummary,
} from './queue-dispatcher.ts';
import {
  computeOfflineSaleIntegritySeal,
  createDeviceIdentity,
} from './local-security.ts';
import { apiClient } from '../api.ts';

export interface RecordOfflineCashSaleInput {
  clientSaleUuid: string;
  terminalId: number | null;
  terminalCode: string;
  cashierStaffId: number | null;
  cashierName: string;
  cashTenderedCents: number;
  items: Array<{
    product: ProductRecord;
    quantity: number;
  }>;
  taxConfigVersion?: number | null;
  taxSnapshot?: import('../../shared/tax-types.ts').SaleTaxSnapshot | null;
}

interface OfflineContextValue {
  isOnline: boolean;
  driverName: OfflineStorageAdapter['driverName'];
  syncStatus: OfflineSyncEngineStatus;
  lastSyncedAt: string | null;
  deviceIdentity: DeviceIdentityRecord | null;
  queue: OfflineQueueItem[];
  offlineCashSales: OfflineCashSaleRecord[];
  conflicts: OfflineConflictRecord[];
  pendingCount: number;
  failedCount: number;
  deadLetterCount: number;
  conflictCount: number;
  recoveredInFlightCount: number;
  isSyncing: boolean;
  /** Alias for `isSyncing`. */
  syncing: boolean;
  refreshQueue: () => Promise<void>;
  enqueueOperation: (
    entity: OfflineQueueItem['entity'],
    operation: OfflineQueueItem['operation'],
    payload: Record<string, unknown>,
    explicitOperationId?: string
  ) => Promise<OfflineQueueItem>;
  /** Backward-compatible helper used by catalog/settings offline forms. */
  enqueueMutation: (
    item: Omit<
      OfflineQueueItem,
      'id' | 'createdAt' | 'attempts' | 'lastError' | 'status' | 'lastAttemptAt'
    >
  ) => Promise<OfflineQueueItem>;
  recordOfflineCashSale: (
    input: RecordOfflineCashSaleInput
  ) => Promise<{ sale: OfflineCashSaleRecord; updatedProducts: ProductRecord[] }>;
  flushQueue: (
    token: string,
    options?: { forceRetryDue?: boolean }
  ) => Promise<QueueFlushSummary>;
  retryQueueItem: (id: string) => Promise<void>;
  discardDeadLetterItem: (id: string) => Promise<void>;
  resolveConflict: (
    conflictId: string,
    resolution: OfflineConflictRecord['status'],
    note?: string
  ) => Promise<void>;
  getCheckoutCheckpoint: () => Promise<CheckoutDraftCheckpoint | null>;
  saveCheckoutCheckpoint: (checkpoint: CheckoutDraftCheckpoint) => Promise<void>;
  clearCheckoutCheckpoint: () => Promise<void>;
  lookupOfflineProductByCode: (code: string) => Promise<ProductRecord | null>;
  clearCache: () => Promise<void>;
  /** Alias for `clearCache`. */
  clearLocalStorage: () => Promise<void>;
}

const OfflineContext = createContext<OfflineContextValue | null>(null);

function generateOperationId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function buildLocalReceiptRef(terminalCode: string): string {
  const cleanCode = (terminalCode || 'TERM01').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(2, 14);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `OFF-${cleanCode}-${stamp}-${rand}`;
}

export function OfflineProvider({
  children,
  storage = indexedDbStorageAdapter,
}: {
  children: ReactNode;
  storage?: OfflineStorageAdapter;
}) {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [queue, setQueue] = useState<OfflineQueueItem[]>([]);
  const [offlineCashSales, setOfflineCashSales] = useState<OfflineCashSaleRecord[]>([]);
  const [conflicts, setConflicts] = useState<OfflineConflictRecord[]>([]);
  const [deviceIdentity, setDeviceIdentity] = useState<DeviceIdentityRecord | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [recoveredInFlightCount, setRecoveredInFlightCount] = useState(0);
  const syncLockRef = useRef(false);

  const ensureDeviceIdentity = useCallback(async (): Promise<DeviceIdentityRecord> => {
    if (storage.getDeviceIdentity && storage.saveDeviceIdentity) {
      const existing = await storage.getDeviceIdentity();
      if (existing) {
        setDeviceIdentity(existing);
        return existing;
      }
      const created = await createDeviceIdentity(
        storage.driverName === 'sqlite' ? 'desktop_sqlite' : 'web'
      );
      await storage.saveDeviceIdentity(created);
      setDeviceIdentity(created);
      return created;
    }
    const fallback = await createDeviceIdentity('web');
    setDeviceIdentity(fallback);
    return fallback;
  }, [storage]);

  const refreshQueue = useCallback(async () => {
    try {
      const [items, salesList, conflictList] = await Promise.all([
        storage.listQueue(),
        storage.listOfflineCashSales ? storage.listOfflineCashSales() : Promise.resolve([]),
        storage.listConflicts ? storage.listConflicts() : Promise.resolve([]),
      ]);
      setQueue(items);
      setOfflineCashSales(salesList);
      setConflicts(conflictList);
    } catch {
      // Ignore storage initialization issues in restricted environments
    }
  }, [storage]);

  // Boot sequence: ensure persistent device identity + recover any crash-interrupted `in_flight` ops
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await ensureDeviceIdentity();
        const recovery = await recoverInterruptedSyncOperations(storage);
        if (active && recovery.recoveredCount > 0) {
          setRecoveredInFlightCount(recovery.recoveredCount);
        }
        if (active) {
          await refreshQueue();
        }
      } catch {
        // Ignore restricted environment storage errors
      }
    })();
    return () => {
      active = false;
    };
  }, [ensureDeviceIdentity, refreshQueue, storage]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const enqueueOperation = useCallback(
    async (
      entity: OfflineQueueItem['entity'],
      operation: OfflineQueueItem['operation'],
      payload: Record<string, unknown>,
      explicitOperationId?: string
    ) => {
      const identity = deviceIdentity ?? (await ensureDeviceIdentity());
      const item = await storage.enqueue({
        id: explicitOperationId ?? generateOperationId('op'),
        entity,
        operation,
        payload,
        deviceId: identity.deviceId,
      });
      await refreshQueue();
      return item;
    },
    [deviceIdentity, ensureDeviceIdentity, refreshQueue, storage]
  );

  const enqueueMutation = useCallback(
    async (
      item: Omit<
        OfflineQueueItem,
        'id' | 'createdAt' | 'attempts' | 'lastError' | 'status' | 'lastAttemptAt'
      >
    ) => {
      return enqueueOperation(item.entity, item.operation, item.payload, item.operationId);
    },
    [enqueueOperation]
  );

  const recordOfflineCashSale = useCallback(
    async (
      input: RecordOfflineCashSaleInput
    ): Promise<{ sale: OfflineCashSaleRecord; updatedProducts: ProductRecord[] }> => {
      if (input.items.length === 0) {
        throw new Error('Cannot record an empty offline cash sale.');
      }

      const identity = deviceIdentity ?? (await ensureDeviceIdentity());
      const totals = calculateCartTotals(
        input.items.map((line) => ({
          unitPriceCents: line.product.unitPriceCents,
          quantity: line.quantity,
        }))
      );

      if (input.cashTenderedCents < totals.totalCents) {
        throw new Error('Cash tendered must be at least the total sale amount.');
      }
      const changeDueCents = input.cashTenderedCents - totals.totalCents;
      const now = new Date().toISOString();
      const operationId = generateOperationId('op_cash');
      const localReceiptRef = buildLocalReceiptRef(input.terminalCode);

      const snapshots: OfflineCashSaleItemSnapshot[] = input.items.map((line, idx) => ({
        productId: line.product.id,
        variationId: null,
        sku: line.product.sku,
        barcode: line.product.barcode ?? null,
        name: line.product.name,
        unitPriceCents: line.product.unitPriceCents,
        quantity: line.quantity,
        lineTotalCents: totals.lines[idx].lineTotalCents,
      }));

      const baseRecord: OfflineCashSaleRecord = {
        clientSaleUuid: input.clientSaleUuid,
        operationId,
        localReceiptRef,
        deviceId: identity.deviceId,
        terminalId: input.terminalId,
        terminalCode: input.terminalCode || 'TERM-01',
        cashierStaffId: input.cashierStaffId,
        cashierName: input.cashierName || 'Cashier',
        currencyCode: 'EUR',
        paymentMethod: 'cash',
        subtotalCents: totals.subtotalCents,
        totalCents: totals.totalCents,
        cashTenderedCents: input.cashTenderedCents,
        changeDueCents,
        items: snapshots,
        occurredAt: now,
        syncStatus: 'pending_sync',
        serverSaleId: null,
        serverSaleNumber: null,
        serverAckId: null,
        conflictWarning: null,
        lastError: null,
        integritySeal: null,
        taxConfigVersion: input.taxConfigVersion ?? null,
        taxSnapshot: input.taxSnapshot ?? null,
        syncedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      const integritySeal = await computeOfflineSaleIntegritySeal(
        baseRecord,
        identity.fingerprint
      );
      const sealedSale: OfflineCashSaleRecord = {
        ...baseRecord,
        integritySeal,
      };

      // 1. Persist durable offline cash sale record
      if (storage.saveOfflineCashSale) {
        await storage.saveOfflineCashSale(sealedSale);
      }

      // 2. Optimistically deduct cached local stock so subsequent offline sales stay accurate
      const cachedProducts = await storage.getCachedProducts();
      const qtyById = new Map<number, number>();
      for (const line of input.items) {
        qtyById.set(line.product.id, (qtyById.get(line.product.id) ?? 0) + line.quantity);
      }
      const updatedProducts = cachedProducts.map((p) => {
        const deducted = qtyById.get(p.id);
        if (!deducted) return p;
        return {
          ...p,
          stockQuantity: Math.max(0, p.stockQuantity - deducted),
        };
      });
      if (updatedProducts.length > 0) {
        await storage.saveCachedProducts(updatedProducts);
      }

      // 3. Enqueue durable idempotent sync operation with the exact same operationId & clientSaleUuid
      await storage.enqueue({
        id: operationId,
        operationId,
        entity: 'cash_sale',
        operation: 'create',
        deviceId: identity.deviceId,
        payload: {
          clientSaleUuid: sealedSale.clientSaleUuid,
          localReceiptRef: sealedSale.localReceiptRef,
          terminalId: sealedSale.terminalId,
          terminalCode: sealedSale.terminalCode,
          paymentMethod: 'cash',
          cashTenderedCents: sealedSale.cashTenderedCents,
          occurredAt: sealedSale.occurredAt,
          taxConfigVersion: sealedSale.taxConfigVersion ?? null,
          taxSnapshot: sealedSale.taxSnapshot ?? null,
          items: snapshots.map((i) => ({
            productId: i.productId,
            variationId: i.variationId ?? null,
            sku: i.sku,
            barcode: i.barcode,
            name: i.name,
            unitPriceCents: i.unitPriceCents,
            quantity: i.quantity,
          })),
        },
      });

      // 4. Clear any crash-recovery checkout cart checkpoint once sale is safely persisted
      if (storage.clearCheckoutCheckpoint) {
        await storage.clearCheckoutCheckpoint();
      }

      await refreshQueue();
      return { sale: sealedSale, updatedProducts };
    },
    [deviceIdentity, ensureDeviceIdentity, refreshQueue, storage]
  );

  const flushQueue = useCallback(
    async (
      token: string,
      options: { forceRetryDue?: boolean } = {}
    ): Promise<QueueFlushSummary> => {
      if (!isOnline || syncLockRef.current) {
        return {
          synced: 0,
          duplicates: 0,
          conflicts: 0,
          failed: 0,
          deadLettered: 0,
          skippedBackoff: 0,
          skippedDeadLetter: 0,
          skippedConflict: 0,
          recoveredInFlight: 0,
          acks: [],
        };
      }

      syncLockRef.current = true;
      setIsSyncing(true);
      try {
        const identity = deviceIdentity ?? (await ensureDeviceIdentity());
        const summary = await processOfflineQueue(
          storage,
          {
            submitOperation: (params) => apiClient.submitSyncOperation(token, params),
            checkOperationAck: (opId) =>
              apiClient.getSyncOperationAck(token, opId, identity.deviceId),
          },
          {
            deviceId: identity.deviceId,
            forceRetryDue: options.forceRetryDue,
          }
        );

        if (summary.synced > 0 || (summary.failed === 0 && summary.conflicts === 0)) {
          setLastSyncedAt(new Date().toISOString());
        }
        if (summary.recoveredInFlight > 0) {
          setRecoveredInFlightCount(0);
        }
        await refreshQueue();
        return summary;
      } finally {
        syncLockRef.current = false;
        setIsSyncing(false);
      }
    },
    [deviceIdentity, ensureDeviceIdentity, isOnline, refreshQueue, storage]
  );

  const retryQueueItem = useCallback(
    async (id: string) => {
      await storage.resetQueueItemForRetry(id);
      await refreshQueue();
    },
    [refreshQueue, storage]
  );

  const discardDeadLetterItem = useCallback(
    async (id: string) => {
      await storage.removeQueueItem(id);
      await refreshQueue();
    },
    [refreshQueue, storage]
  );

  const resolveConflict = useCallback(
    async (
      conflictId: string,
      resolution: OfflineConflictRecord['status'],
      note?: string
    ) => {
      const target = conflicts.find((c) => c.id === conflictId);
      if (storage.resolveConflict) {
        await storage.resolveConflict(conflictId, resolution, note ?? null);
      }
      if (target) {
        if (resolution === 'resolved_keep_server' || resolution === 'resolved_acknowledged') {
          await storage.removeQueueItem(target.operationId);
        } else if (resolution === 'resolved_retried') {
          await storage.resetQueueItemForRetry(target.operationId);
        }
      }
      await refreshQueue();
    },
    [conflicts, refreshQueue, storage]
  );

  const getCheckoutCheckpoint = useCallback(async () => {
    if (!storage.getCheckoutCheckpoint) return null;
    return storage.getCheckoutCheckpoint();
  }, [storage]);

  const saveCheckoutCheckpoint = useCallback(
    async (checkpoint: CheckoutDraftCheckpoint) => {
      if (!storage.saveCheckoutCheckpoint) return;
      await storage.saveCheckoutCheckpoint(checkpoint);
    },
    [storage]
  );

  const clearCheckoutCheckpoint = useCallback(async () => {
    if (!storage.clearCheckoutCheckpoint) return;
    await storage.clearCheckoutCheckpoint();
  }, [storage]);

  const lookupOfflineProductByCode = useCallback(
    async (code: string) => {
      if (storage.lookupCachedProductByCode) {
        return storage.lookupCachedProductByCode(code);
      }
      const cleaned = code.trim().toLowerCase();
      const all = await storage.getCachedProducts();
      return (
        all.find(
          (p) =>
            (p.barcode && p.barcode.toLowerCase() === cleaned) ||
            p.sku.toLowerCase() === cleaned
        ) ?? null
      );
    },
    [storage]
  );

  const clearCache = useCallback(async () => {
    await storage.clearAll();
    setQueue([]);
    setOfflineCashSales([]);
    setConflicts([]);
  }, [storage]);

  const counts = useMemo(() => {
    let pendingCount = 0;
    let failedCount = 0;
    let deadLetterCount = 0;
    for (const item of queue) {
      if (item.status === 'dead_letter') {
        deadLetterCount += 1;
      } else if (item.status === 'failed') {
        failedCount += 1;
      } else if (item.status !== 'conflict') {
        pendingCount += 1;
      }
    }
    const conflictCount = conflicts.filter((c) => c.status === 'open').length;
    return { pendingCount, failedCount, deadLetterCount, conflictCount };
  }, [conflicts, queue]);

  const syncStatus: OfflineSyncEngineStatus = useMemo(() => {
    if (!isOnline) return 'offline';
    if (isSyncing) return 'syncing';
    if (counts.conflictCount > 0) return 'conflict';
    if (counts.failedCount > 0 || counts.deadLetterCount > 0) return 'degraded';
    if (counts.pendingCount === 0 && lastSyncedAt) return 'synced';
    return 'idle';
  }, [counts.conflictCount, counts.deadLetterCount, counts.failedCount, counts.pendingCount, isOnline, isSyncing, lastSyncedAt]);

  return (
    <OfflineContext.Provider
      value={{
        isOnline,
        driverName: storage.driverName,
        syncStatus,
        lastSyncedAt,
        deviceIdentity,
        queue,
        offlineCashSales,
        conflicts,
        pendingCount: counts.pendingCount,
        failedCount: counts.failedCount,
        deadLetterCount: counts.deadLetterCount,
        conflictCount: counts.conflictCount,
        recoveredInFlightCount,
        isSyncing,
        syncing: isSyncing,
        refreshQueue,
        enqueueOperation,
        enqueueMutation,
        recordOfflineCashSale,
        flushQueue,
        retryQueueItem,
        discardDeadLetterItem,
        resolveConflict,
        getCheckoutCheckpoint,
        saveCheckoutCheckpoint,
        clearCheckoutCheckpoint,
        lookupOfflineProductByCode,
        clearCache,
        clearLocalStorage: clearCache,
      }}
    >
      {children}
    </OfflineContext.Provider>
  );
}

export function useOffline(): OfflineContextValue {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error('useOffline must be used within OfflineProvider');
  }
  return ctx;
}

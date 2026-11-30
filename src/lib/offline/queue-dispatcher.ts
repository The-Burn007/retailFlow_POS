import type {
  OfflineConflictRecord,
  OfflineQueueItem,
  SyncOperationAck,
} from '../../shared/types.ts';
import type { OfflineStorageAdapter } from './storage-adapter.ts';

export interface OfflineQueueHandlers {
  /**
   * Unified idempotent sync endpoint handler returning an explicit `SyncOperationAck`.
   * Preferred path for `cash_sale:create`, `product:create`, `product:update`, `shop:update`,
   * and `terminal:update`.
   */
  submitOperation?: (params: {
    operationId: string;
    deviceId: string;
    entity: string;
    operation: string;
    payload: Record<string, unknown>;
  }) => Promise<SyncOperationAck>;
  /**
   * Optional server acknowledgement lookup used when recovering `in_flight` operations
   * interrupted by an application crash or network drop mid-response.
   */
  checkOperationAck?: (operationId: string) => Promise<SyncOperationAck | null>;
  /** Legacy / direct per-entity handlers preserved for backward compatibility. */
  createProduct?: (payload: Record<string, unknown>) => Promise<unknown>;
  updateProduct?: (payload: Record<string, unknown>) => Promise<unknown>;
  updateShop?: (payload: Record<string, unknown>) => Promise<unknown>;
  updateTerminalDevices?: (payload: Record<string, unknown>) => Promise<unknown>;
}

export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  randomFn?: () => number;
}

export interface QueueFlushOptions extends BackoffOptions {
  maxAttempts?: number;
  deviceId?: string;
  nowMs?: () => number;
  /** When true (e.g., manual Sync Now button), bypasses `nextRetryAt` backoff timers. */
  forceRetryDue?: boolean;
}

export interface QueueFlushSummary {
  synced: number;
  duplicates: number;
  conflicts: number;
  failed: number;
  deadLettered: number;
  skippedBackoff: number;
  skippedDeadLetter: number;
  skippedConflict: number;
  recoveredInFlight: number;
  acks: SyncOperationAck[];
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_DELAY_MS = 2_000;
const DEFAULT_MAX_DELAY_MS = 60_000;
const DEFAULT_JITTER_RATIO = 0.25;

/**
 * Computes exponential backoff with bounded jitter:
 *   delay = min(maxDelayMs, baseDelayMs * 2^(attempt - 1))
 *   jittered = delay * (1 - jitterRatio + 2 * jitterRatio * rand)
 *
 * Deterministic in unit tests by injecting `randomFn`.
 */
export function computeBackoffDelayMs(
  attemptNumber: number,
  options: BackoffOptions = {}
): number {
  const baseMs = Math.max(100, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
  const maxMs = Math.max(baseMs, options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
  const jitterRatio = Math.min(0.5, Math.max(0, options.jitterRatio ?? DEFAULT_JITTER_RATIO));
  const randomFn = options.randomFn ?? Math.random;

  const exp = Math.max(0, attemptNumber - 1);
  const rawDelay = Math.min(maxMs, baseMs * Math.pow(2, exp));
  const jitterFactor = 1 - jitterRatio + 2 * jitterRatio * randomFn();
  return Math.max(100, Math.round(rawDelay * jitterFactor));
}

function generateLeaseId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `lease_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `lease_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function generateConflictId(operationId: string): string {
  return `conf_${operationId}`;
}

function isForbiddenCardPaymentReplay(item: OfflineQueueItem): boolean {
  if (item.entity === 'card_payment') return true;
  if (item.operation === 'initiate_card_payment') return true;
  if (
    (item.entity === 'sale_payment' || item.entity === 'payment') &&
    item.payload?.method === 'card'
  ) {
    return true;
  }
  if (
    (item.entity === 'cash_sale' || item.entity === 'sale') &&
    item.payload?.paymentMethod &&
    item.payload.paymentMethod !== 'cash'
  ) {
    return true;
  }
  return false;
}

function isForbiddenDeferredCashDrawerPulse(item: OfflineQueueItem): boolean {
  if (item.entity === 'cash_drawer_pulse') return true;
  if (item.operation === 'open_pulse' || item.operation === 'trigger_cash_drawer') {
    return true;
  }
  return false;
}

const SUPPORTED_DISPATCH_KEYS = new Set([
  'cash_sale:create',
  'product:create',
  'product:update',
  'shop:update',
  'terminal:update',
]);

async function applyAcknowledgementToLocalState(
  storage: Pick<
    OfflineStorageAdapter,
    | 'removeQueueItem'
    | 'markQueueItemError'
    | 'updateOfflineCashSale'
    | 'saveConflict'
    | 'upsertCachedProduct'
  >,
  item: OfflineQueueItem,
  ack: SyncOperationAck,
  maxAttempts: number
): Promise<'synced' | 'duplicate' | 'conflict' | 'dead_letter'> {
  const operationId = item.operationId ?? item.id;
  const clientSaleUuid =
    typeof item.payload?.clientSaleUuid === 'string' ? item.payload.clientSaleUuid : null;

  if (ack.status === 'applied' || ack.status === 'duplicate') {
    // Update local offline cash sale mirror with authoritative server reference
    if (item.entity === 'cash_sale' && clientSaleUuid && storage.updateOfflineCashSale) {
      await storage.updateOfflineCashSale(clientSaleUuid, {
        syncStatus: 'synced',
        serverSaleId: ack.sale?.id ?? (ack.resourceId ? Number(ack.resourceId) || null : null),
        serverSaleNumber: ack.serverReference ?? ack.sale?.saleNumber ?? null,
        serverAckId: ack.ackId,
        conflictWarning: ack.warnings && ack.warnings.length > 0 ? ack.warnings.join(' ') : null,
        lastError: null,
        syncedAt: ack.serverTime,
      });
    }

    // Surface non-fatal stock shortage / price drift warnings explicitly for manager review
    // without blocking or replaying the completed cash sale.
    if (ack.warnings && ack.warnings.length > 0 && storage.saveConflict) {
      const warningRecord: OfflineConflictRecord = {
        id: generateConflictId(`${operationId}_warn`),
        operationId,
        entity: item.entity,
        operation: item.operation,
        resourceRef: ack.serverReference ?? clientSaleUuid ?? operationId,
        conflictCode: 'OFFLINE_SALE_RECONCILIATION_WARNING',
        reason: ack.warnings.join(' '),
        localPayload: item.payload,
        serverSnapshot: ack.sale ? (ack.sale as unknown as Record<string, unknown>) : null,
        status: 'open',
        resolutionNote: null,
        detectedAt: ack.serverTime,
        resolvedAt: null,
      };
      await storage.saveConflict(warningRecord);
    }

    // Refresh local cached product snapshot when server returns an authoritative product
    if (ack.product && storage.upsertCachedProduct) {
      await storage.upsertCachedProduct(ack.product);
    }

    await storage.removeQueueItem(item.id);
    return ack.status === 'duplicate' ? 'duplicate' : 'synced';
  }

  if (ack.status === 'conflict') {
    const reason =
      ack.conflictReason ||
      `Conflict detected while synchronizing ${item.entity}:${item.operation}. Local changes were preserved for explicit resolution.`;

    if (storage.saveConflict) {
      const conflictRecord: OfflineConflictRecord = {
        id: generateConflictId(operationId),
        operationId,
        entity: item.entity,
        operation: item.operation,
        resourceRef:
          ack.serverReference ??
          clientSaleUuid ??
          (typeof item.payload?.sku === 'string' ? item.payload.sku : operationId),
        conflictCode: ack.conflictCode || 'SYNC_CONFLICT',
        reason,
        localPayload: item.payload,
        serverSnapshot: ack.serverSnapshot ?? null,
        status: 'open',
        resolutionNote: null,
        detectedAt: ack.serverTime,
        resolvedAt: null,
      };
      await storage.saveConflict(conflictRecord);
    }

    if (item.entity === 'cash_sale' && clientSaleUuid && storage.updateOfflineCashSale) {
      await storage.updateOfflineCashSale(clientSaleUuid, {
        syncStatus: 'conflict',
        serverAckId: ack.ackId,
        conflictWarning: reason,
        lastError: reason,
      });
    }

    await storage.markQueueItemError(item.id, reason, {
      status: 'conflict',
      maxAttempts,
    });
    return 'conflict';
  }

  // Rejected permanently
  const rejectReason = ack.conflictReason || 'Sync operation was rejected by server.';
  await storage.markQueueItemError(item.id, rejectReason, {
    deadLetter: true,
    maxAttempts,
  });
  return 'dead_letter';
}

/**
 * Recovers any `in_flight` queue operations that were interrupted by an abrupt crash,
 * tab close, or power loss. If `checkOperationAck` is provided and the server already
 * processed the operation before the crash, reconciles locally without re-sending!
 */
export async function recoverInterruptedSyncOperations(
  storage: Pick<
    OfflineStorageAdapter,
    | 'listQueue'
    | 'removeQueueItem'
    | 'markQueueItemError'
    | 'recoverInterruptedInFlightItems'
    | 'updateOfflineCashSale'
    | 'saveConflict'
    | 'upsertCachedProduct'
  >,
  checkOperationAck?: (operationId: string) => Promise<SyncOperationAck | null>
): Promise<{ recoveredCount: number; reconciledFromServerAck: number }> {
  const items = await storage.listQueue();
  const inFlight = items.filter((item) => item.status === 'in_flight');
  if (inFlight.length === 0) {
    return { recoveredCount: 0, reconciledFromServerAck: 0 };
  }

  let reconciledFromServerAck = 0;

  if (checkOperationAck) {
    for (const item of inFlight) {
      const opId = item.operationId ?? item.id;
      try {
        const existingAck = await checkOperationAck(opId);
        if (existingAck) {
          await applyAcknowledgementToLocalState(
            storage,
            item,
            existingAck,
            item.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
          );
          reconciledFromServerAck += 1;
        }
      } catch {
        // Network still unavailable during boot recovery — fall through to reset in_flight -> pending
      }
    }
  }

  if (storage.recoverInterruptedInFlightItems) {
    await storage.recoverInterruptedInFlightItems();
  }

  return {
    recoveredCount: inFlight.length,
    reconciledFromServerAck,
  };
}

/**
 * Explicit, fail-closed, idempotent offline queue processor with exponential backoff + jitter,
 * crash-recovery lease checkpointing, conflict detection, and financial safety guards.
 */
export async function processOfflineQueue(
  storage: Pick<
    OfflineStorageAdapter,
    | 'listQueue'
    | 'removeQueueItem'
    | 'markQueueItemError'
    | 'markQueueItemInFlight'
    | 'recoverInterruptedInFlightItems'
    | 'updateOfflineCashSale'
    | 'saveConflict'
    | 'upsertCachedProduct'
  >,
  handlers: OfflineQueueHandlers,
  options: QueueFlushOptions = {}
): Promise<QueueFlushSummary> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const nowMs = options.nowMs ?? (() => Date.now());
  const deviceId = options.deviceId ?? 'rf_device_local';

  const summary: QueueFlushSummary = {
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

  // Step 1: Recover any interrupted `in_flight` operations from prior crash before dispatching
  const recovery = await recoverInterruptedSyncOperations(storage, handlers.checkOperationAck);
  summary.recoveredInFlight = recovery.recoveredCount;
  summary.synced += recovery.reconciledFromServerAck;

  const items = await storage.listQueue();

  for (const item of items) {
    if (item.status === 'dead_letter') {
      summary.skippedDeadLetter += 1;
      continue;
    }

    if (item.status === 'conflict') {
      summary.skippedConflict += 1;
      continue;
    }

    // Respect exponential backoff + jitter schedule unless manually forced
    if (!options.forceRetryDue && item.nextRetryAt) {
      const retryAtMs = Date.parse(item.nextRetryAt);
      if (!Number.isNaN(retryAtMs) && retryAtMs > nowMs()) {
        summary.skippedBackoff += 1;
        continue;
      }
    }

    // Hard safety rule: Never auto-replay card payment initiations or non-cash offline sales
    if (isForbiddenCardPaymentReplay(item)) {
      await storage.markQueueItemError(
        item.id,
        'CARD_PAYMENT_AUTO_REPLAY_FORBIDDEN: Card payment initiations cannot be automatically resubmitted during background synchronization. Use explicit status reconciliation (query_status) instead.',
        { deadLetter: true, maxAttempts }
      );
      summary.failed += 1;
      summary.deadLettered += 1;
      continue;
    }

    // Hard safety rule: Never auto-replay delayed cash drawer open pulses
    if (isForbiddenDeferredCashDrawerPulse(item)) {
      await storage.markQueueItemError(
        item.id,
        'CASH_DRAWER_DEFERRED_PULSE_FORBIDDEN: Cash drawer open pulses cannot be queued for delayed synchronization. Only audit events may be synchronized.',
        { deadLetter: true, maxAttempts }
      );
      summary.failed += 1;
      summary.deadLettered += 1;
      continue;
    }

    const dispatchKey = `${item.entity}:${item.operation}`;
    if (!SUPPORTED_DISPATCH_KEYS.has(dispatchKey)) {
      // NEVER silently delete unsupported or future entity operations!
      await storage.markQueueItemError(
        item.id,
        `UNSUPPORTED_QUEUE_OPERATION: Queue item "${dispatchKey}" is not supported by this sync dispatcher and has been preserved in dead-letter state.`,
        { deadLetter: true, maxAttempts }
      );
      summary.failed += 1;
      summary.deadLettered += 1;
      continue;
    }

    const operationId = item.operationId ?? item.id;
    const itemDeviceId = item.deviceId || deviceId;

    // Persist durable `in_flight` lease BEFORE network dispatch (crash-recovery checkpoint)
    if (storage.markQueueItemInFlight) {
      await storage.markQueueItemInFlight(item.id, generateLeaseId());
    }

    if (
      item.entity === 'cash_sale' &&
      typeof item.payload?.clientSaleUuid === 'string' &&
      storage.updateOfflineCashSale
    ) {
      await storage.updateOfflineCashSale(item.payload.clientSaleUuid, {
        syncStatus: 'syncing',
      });
    }

    try {
      // Preferred path: unified server acknowledgement endpoint (`POST /api/sync/operations`)
      if (handlers.submitOperation) {
        const ack = await handlers.submitOperation({
          operationId,
          deviceId: itemDeviceId,
          entity: item.entity,
          operation: item.operation,
          payload: item.payload,
        });
        summary.acks.push(ack);
        const outcome = await applyAcknowledgementToLocalState(
          storage,
          item,
          ack,
          item.maxAttempts ?? maxAttempts
        );
        if (outcome === 'synced') summary.synced += 1;
        else if (outcome === 'duplicate') {
          summary.synced += 1;
          summary.duplicates += 1;
        } else if (outcome === 'conflict') {
          summary.conflicts += 1;
        } else if (outcome === 'dead_letter') {
          summary.failed += 1;
          summary.deadLettered += 1;
        }
        continue;
      }

      // Backward-compatible direct per-entity handlers (used by existing unit tests)
      switch (dispatchKey) {
        case 'product:create': {
          if (!handlers.createProduct) {
            await storage.markQueueItemError(
              item.id,
              `UNSUPPORTED_QUEUE_OPERATION: No sync handler registered for "${dispatchKey}". Preserved for recovery.`,
              { deadLetter: true, maxAttempts }
            );
            summary.failed += 1;
            summary.deadLettered += 1;
            break;
          }
          await handlers.createProduct(item.payload);
          await storage.removeQueueItem(item.id);
          summary.synced += 1;
          break;
        }
        case 'product:update': {
          if (!handlers.updateProduct) {
            await storage.markQueueItemError(
              item.id,
              `UNSUPPORTED_QUEUE_OPERATION: No sync handler registered for "${dispatchKey}". Preserved for recovery.`,
              { deadLetter: true, maxAttempts }
            );
            summary.failed += 1;
            summary.deadLettered += 1;
            break;
          }
          await handlers.updateProduct(item.payload);
          await storage.removeQueueItem(item.id);
          summary.synced += 1;
          break;
        }
        case 'shop:update': {
          if (!handlers.updateShop) {
            await storage.markQueueItemError(
              item.id,
              `UNSUPPORTED_QUEUE_OPERATION: No sync handler registered for "${dispatchKey}". Preserved for recovery.`,
              { deadLetter: true, maxAttempts }
            );
            summary.failed += 1;
            summary.deadLettered += 1;
            break;
          }
          await handlers.updateShop(item.payload);
          await storage.removeQueueItem(item.id);
          summary.synced += 1;
          break;
        }
        case 'terminal:update': {
          if (!handlers.updateTerminalDevices) {
            await storage.markQueueItemError(
              item.id,
              `UNSUPPORTED_QUEUE_OPERATION: No sync handler registered for "${dispatchKey}". Preserved for recovery.`,
              { deadLetter: true, maxAttempts }
            );
            summary.failed += 1;
            summary.deadLettered += 1;
            break;
          }
          await handlers.updateTerminalDevices(item.payload);
          await storage.removeQueueItem(item.id);
          summary.synced += 1;
          break;
        }
        default: {
          await storage.markQueueItemError(
            item.id,
            `UNSUPPORTED_QUEUE_OPERATION: No sync handler registered for "${dispatchKey}". Preserved for recovery.`,
            { deadLetter: true, maxAttempts }
          );
          summary.failed += 1;
          summary.deadLettered += 1;
          break;
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Synchronization failed';
      const nextAttemptNumber = item.attempts + 1;
      const itemMaxAttempts = options.maxAttempts ?? item.maxAttempts ?? maxAttempts;
      const delayMs = computeBackoffDelayMs(nextAttemptNumber, options);
      const nextRetryAt =
        nextAttemptNumber >= itemMaxAttempts
          ? null
          : new Date(nowMs() + delayMs).toISOString();

      const updated = await storage.markQueueItemError(item.id, message, {
        maxAttempts: itemMaxAttempts,
        nextRetryAt,
      });

      if (
        item.entity === 'cash_sale' &&
        typeof item.payload?.clientSaleUuid === 'string' &&
        storage.updateOfflineCashSale
      ) {
        await storage.updateOfflineCashSale(item.payload.clientSaleUuid, {
          syncStatus: 'failed',
          lastError: message,
        });
      }

      summary.failed += 1;
      if (updated?.status === 'dead_letter') {
        summary.deadLettered += 1;
      }
    }
  }

  return summary;
}

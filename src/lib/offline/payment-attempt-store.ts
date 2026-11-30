import type { CardAdapterId, PersistedCardPaymentAttempt } from '../../shared/types.ts';
import type { OfflineStorageAdapter } from './storage-adapter.ts';
import { indexedDbStorageAdapter } from './indexeddb-adapter.ts';

type CardAttemptPersistence = Pick<
  OfflineStorageAdapter,
  'getCardPaymentAttempt' | 'saveCardPaymentAttempt' | 'clearCardPaymentAttempt'
>;

function generateAttemptKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Manages durable pre-dispatch card-payment attempts so that:
 * 1. A stable `idempotencyKey` is generated and persisted BEFORE any network request is dispatched.
 * 2. Retrying the same payment attempt reuses the exact same `idempotencyKey`.
 * 3. If a network error interrupts an attempt, the attempt is marked `unknown` and preserved,
 *    preventing a second charge from being accidentally initiated with a fresh key.
 * 4. Starting a brand-new payment attempt after an unresolved outcome requires an explicit
 *    operator reset (`clearCardPaymentAttempt`).
 *
 * Security: Stores ONLY non-sensitive sale/attempt metadata (no credentials, no card PANs).
 */
export class CardPaymentAttemptStore {
  private readonly storage: CardAttemptPersistence;

  constructor(storage: CardAttemptPersistence = indexedDbStorageAdapter) {
    this.storage = storage;
  }

  async getAttempt(clientSaleUuid: string): Promise<PersistedCardPaymentAttempt | null> {
    try {
      return await this.storage.getCardPaymentAttempt(clientSaleUuid);
    } catch {
      return null;
    }
  }

  /**
   * Returns an existing unresolved attempt (reusing its exact `idempotencyKey`) if one is
   * already persisted for this sale, OR persists a brand-new `pending_dispatch` attempt
   * before the caller contacts the server.
   */
  async prepareCardAttempt(input: {
    clientSaleUuid: string;
    saleId: number | null;
    adapterId: Exclude<CardAdapterId, 'cash_drawer'>;
    amountCents: number;
    providerReference?: string;
  }): Promise<{ attempt: PersistedCardPaymentAttempt; reusedExistingKey: boolean }> {
    const existing = await this.getAttempt(input.clientSaleUuid);
    if (
      existing &&
      (existing.status === 'pending_dispatch' ||
        existing.status === 'pending' ||
        existing.status === 'unknown')
    ) {
      const updated: PersistedCardPaymentAttempt = {
        ...existing,
        saleId: input.saleId ?? existing.saleId,
        updatedAt: new Date().toISOString(),
      };
      await this.safeSave(updated);
      return { attempt: updated, reusedExistingKey: true };
    }

    const now = new Date().toISOString();
    const fresh: PersistedCardPaymentAttempt = {
      clientSaleUuid: input.clientSaleUuid,
      saleId: input.saleId,
      idempotencyKey: generateAttemptKey('pay_card'),
      method: 'card',
      adapterId: input.adapterId,
      amountCents: input.amountCents,
      providerReference: input.providerReference?.trim() ?? '',
      status: 'pending_dispatch',
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.safeSave(fresh);
    return { attempt: fresh, reusedExistingKey: false };
  }

  async recordAttemptOutcome(
    clientSaleUuid: string,
    update: {
      saleId?: number | null;
      status: PersistedCardPaymentAttempt['status'];
      providerReference?: string;
      lastError?: string | null;
    }
  ): Promise<PersistedCardPaymentAttempt | null> {
    const existing = await this.getAttempt(clientSaleUuid);
    if (!existing) return null;

    if (
      update.status === 'approved' ||
      update.status === 'declined' ||
      update.status === 'cancelled'
    ) {
      await this.clearAttempt(clientSaleUuid);
      return {
        ...existing,
        saleId: update.saleId ?? existing.saleId,
        status: update.status,
        providerReference: update.providerReference ?? existing.providerReference,
        lastError: update.lastError ?? null,
        updatedAt: new Date().toISOString(),
      };
    }

    const next: PersistedCardPaymentAttempt = {
      ...existing,
      saleId: update.saleId ?? existing.saleId,
      status: update.status,
      providerReference: update.providerReference ?? existing.providerReference,
      lastError: update.lastError !== undefined ? update.lastError : existing.lastError,
      updatedAt: new Date().toISOString(),
    };
    await this.safeSave(next);
    return next;
  }

  async markTransportInterrupted(
    clientSaleUuid: string,
    errorMessage: string
  ): Promise<PersistedCardPaymentAttempt | null> {
    return this.recordAttemptOutcome(clientSaleUuid, {
      status: 'unknown',
      lastError: errorMessage,
    });
  }

  /**
   * Explicit operator acknowledgement to clear an unresolved attempt after verifying
   * the physical bank terminal or completing reconciliation.
   */
  async clearAttempt(clientSaleUuid: string): Promise<void> {
    try {
      await this.storage.clearCardPaymentAttempt(clientSaleUuid);
    } catch {
      // ignore storage errors on cleanup
    }
  }

  private async safeSave(attempt: PersistedCardPaymentAttempt): Promise<void> {
    try {
      await this.storage.saveCardPaymentAttempt(attempt);
    } catch {
      // fallback safely if IndexedDB is unavailable in restricted contexts
    }
  }
}

export const defaultCardPaymentAttemptStore = new CardPaymentAttemptStore();

import crypto from 'crypto';
import { DomainConflictError } from '../db/inventory-repositories.ts';
import type { CardAdapterId, PaymentAttemptStatus } from '../shared/types.ts';

export type CardTerminalAdapterId = Exclude<CardAdapterId, 'cash_drawer'>;

export interface CardPaymentRequest {
  idempotencyKey: string;
  saleNumber: string;
  amountCents: number;
  currencyCode: 'EUR';
  terminalCode: string;
  providerReference?: string;
  /** Development simulator hook only; ignored by production/external bank terminal adapters. */
  simulatedOutcome?: PaymentAttemptStatus;
  /** Friendly scenario alias for simulator diagnostics ('timeout' maps deterministically to 'unknown'). */
  simulatedScenario?: 'approved' | 'declined' | 'cancelled' | 'timeout' | 'pending';
}

export interface CardPaymentStatusQuery {
  idempotencyKey: string;
  providerReference: string;
  /** Development simulator hook only; resolves a pending/unknown payment without re-charging. */
  simulatedResolvedStatus?: PaymentAttemptStatus;
}

export interface CardPaymentCancelRequest {
  idempotencyKey: string;
  providerReference: string;
}

export interface CardPaymentAdapterResult {
  adapterId: CardTerminalAdapterId;
  status: PaymentAttemptStatus;
  providerReference: string;
  failureReason: string;
  isSimulated: boolean;
  /** True when the adapter returned an already-recorded result for this idempotencyKey. */
  replayed: boolean;
}

export interface CardTerminalAdapter {
  readonly adapterId: CardTerminalAdapterId;
  readonly label: string;
  readonly manufacturer: string | null;
  readonly model: string | null;
  readonly isSimulated: boolean;
  readonly testedOnPhysicalHardware: boolean;
  readonly requiresProviderSdk: boolean;
  initiatePayment(request: CardPaymentRequest): Promise<CardPaymentAdapterResult>;
  queryPaymentStatus(request: CardPaymentStatusQuery): Promise<CardPaymentAdapterResult>;
  cancelPendingPayment(request: CardPaymentCancelRequest): Promise<CardPaymentAdapterResult>;
}

export interface PaymentAdapterInfo {
  adapterId: CardTerminalAdapterId;
  label: string;
  manufacturer: string | null;
  model: string | null;
  isSimulated: boolean;
  testedOnPhysicalHardware: boolean;
  requiresProviderSdk: boolean;
  supportsOutcomeSimulation: boolean;
}

/**
 * External bank-provided card terminal adapter (Spain retail standalone datáfono).
 *
 * Payment safety contract:
 * - Initiating a payment NEVER assumes the charge succeeded. It creates a `pending`
 *   attempt referencing the physical bank terminal so the cashier must verify the
 *   terminal slip before confirming approval.
 * - Querying status never creates a duplicate charge.
 */
export class ExternalBankTerminalAdapter implements CardTerminalAdapter {
  readonly adapterId: CardTerminalAdapterId = 'external_bank_terminal';
  readonly label = 'External Bank Terminal (Manual Verification — Bank SDK Pending)';
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated = false;
  readonly testedOnPhysicalHardware = false;
  readonly requiresProviderSdk = true;

  async initiatePayment(request: CardPaymentRequest): Promise<CardPaymentAdapterResult> {
    const cleanRef =
      request.providerReference && request.providerReference.trim().length > 0
        ? request.providerReference.trim()
        : `EXT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    return {
      adapterId: this.adapterId,
      status: 'pending',
      providerReference: cleanRef,
      failureReason: '',
      isSimulated: false,
      replayed: false,
    };
  }

  async queryPaymentStatus(request: CardPaymentStatusQuery): Promise<CardPaymentAdapterResult> {
    return {
      adapterId: this.adapterId,
      status: 'pending',
      providerReference: request.providerReference,
      failureReason:
        'Standalone bank terminal requires cashier verification against the printed or on-screen terminal slip.',
      isSimulated: false,
      replayed: true,
    };
  }

  async cancelPendingPayment(request: CardPaymentCancelRequest): Promise<CardPaymentAdapterResult> {
    return {
      adapterId: this.adapterId,
      status: 'cancelled',
      providerReference: request.providerReference,
      failureReason: 'Cancelled before bank terminal confirmation.',
      isSimulated: false,
      replayed: false,
    };
  }
}

/**
 * Development & testing ONLY simulated card adapter.
 *
 * - Strictly blocked when NODE_ENV === 'production' unless explicitly opted-in by unit tests.
 * - Enforces idempotency by `idempotencyKey` so duplicate retries NEVER create a second charge.
 * - Supports deterministic simulation of all 5 payment states:
 *   `pending`, `approved`, `declined`, `cancelled`, and `unknown`.
 */
export class SimulatedDevCardTerminalAdapter implements CardTerminalAdapter {
  readonly adapterId: CardTerminalAdapterId = 'dev_simulated_card';
  readonly label = 'Simulated Card Terminal (Development Only)';
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated = true;
  readonly testedOnPhysicalHardware = false;
  readonly requiresProviderSdk = false;

  private readonly allowInProduction: boolean;
  private readonly ledger = new Map<string, CardPaymentAdapterResult>();

  constructor(options: { allowInProduction?: boolean } = {}) {
    this.allowInProduction = Boolean(options.allowInProduction);
  }

  private assertAllowed(): void {
    if (process.env.NODE_ENV === 'production' && !this.allowInProduction) {
      throw new DomainConflictError(
        'Simulated card terminal adapter is disabled in production.',
        'SIMULATOR_DISABLED_IN_PRODUCTION',
        403
      );
    }
  }

  async initiatePayment(request: CardPaymentRequest): Promise<CardPaymentAdapterResult> {
    this.assertAllowed();

    const existing = this.ledger.get(request.idempotencyKey);
    if (existing) {
      return { ...existing, replayed: true };
    }

    const outcome: PaymentAttemptStatus =
      request.simulatedScenario === 'timeout'
        ? 'unknown'
        : request.simulatedScenario ?? request.simulatedOutcome ?? 'approved';
    const refPrefix = outcome === 'unknown' ? 'SIM-TMO' : 'SIM-CARD';
    const ref =
      request.providerReference && request.providerReference.trim().length > 0
        ? request.providerReference.trim()
        : `${refPrefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    let failureReason = '';
    if (outcome === 'declined') {
      failureReason = 'Simulated issuer decline (insufficient funds or card restricted).';
    } else if (outcome === 'cancelled') {
      failureReason = 'Customer cancelled on simulated card terminal.';
    } else if (outcome === 'unknown') {
      failureReason =
        'Simulated bank terminal timeout after dispatch. Payment state is uncertain; reconcile status before retrying.';
    }

    const result: CardPaymentAdapterResult = {
      adapterId: this.adapterId,
      status: outcome,
      providerReference: ref,
      failureReason,
      isSimulated: true,
      replayed: false,
    };

    this.ledger.set(request.idempotencyKey, result);
    return result;
  }

  async queryPaymentStatus(request: CardPaymentStatusQuery): Promise<CardPaymentAdapterResult> {
    this.assertAllowed();

    const existing = this.ledger.get(request.idempotencyKey);
    if (!existing) {
      return {
        adapterId: this.adapterId,
        status: 'unknown',
        providerReference: request.providerReference,
        failureReason: 'Transaction reference not found on simulated terminal.',
        isSimulated: true,
        replayed: false,
      };
    }

    if (
      request.simulatedResolvedStatus &&
      (existing.status === 'pending' || existing.status === 'unknown')
    ) {
      const next: CardPaymentAdapterResult = {
        ...existing,
        status: request.simulatedResolvedStatus,
        failureReason:
          request.simulatedResolvedStatus === 'approved'
            ? ''
            : request.simulatedResolvedStatus === 'declined'
              ? 'Reconciled status: declined by issuer.'
              : request.simulatedResolvedStatus === 'cancelled'
                ? 'Reconciled status: cancelled at terminal.'
                : existing.failureReason,
        replayed: true,
      };
      this.ledger.set(request.idempotencyKey, next);
      return next;
    }

    return { ...existing, replayed: true };
  }

  async cancelPendingPayment(request: CardPaymentCancelRequest): Promise<CardPaymentAdapterResult> {
    this.assertAllowed();

    const existing = this.ledger.get(request.idempotencyKey);
    const next: CardPaymentAdapterResult = {
      adapterId: this.adapterId,
      status: 'cancelled',
      providerReference: existing?.providerReference ?? request.providerReference,
      failureReason: 'Cancelled at simulated card terminal.',
      isSimulated: true,
      replayed: false,
    };
    this.ledger.set(request.idempotencyKey, next);
    return next;
  }

  getRecordedAttemptsCount(): number {
    return this.ledger.size;
  }
}

export class PaymentAdapterRegistry {
  private readonly adapters = new Map<CardTerminalAdapterId, CardTerminalAdapter>();

  constructor(options: { includeDevSimulator?: boolean; allowSimulatorInProd?: boolean } = {}) {
    const includeDevSimulator =
      options.includeDevSimulator ?? process.env.NODE_ENV !== 'production';

    this.register(new ExternalBankTerminalAdapter());
    if (includeDevSimulator) {
      this.register(
        new SimulatedDevCardTerminalAdapter({
          allowInProduction: options.allowSimulatorInProd,
        })
      );
    }
  }

  register(adapter: CardTerminalAdapter): void {
    this.adapters.set(adapter.adapterId, adapter);
  }

  getCardAdapter(adapterId: CardTerminalAdapterId): CardTerminalAdapter {
    const adapter = this.adapters.get(adapterId);
    if (!adapter) {
      if (adapterId === 'dev_simulated_card') {
        throw new DomainConflictError(
          'Simulated card terminal adapter is only available in development environments.',
          'SIMULATOR_DISABLED_IN_PRODUCTION',
          403
        );
      }
      throw new DomainConflictError(
        `Card payment adapter "${adapterId}" is not configured.`,
        'UNSUPPORTED_PAYMENT_ADAPTER',
        400
      );
    }
    return adapter;
  }

  listAdapterInfo(): PaymentAdapterInfo[] {
    return Array.from(this.adapters.values()).map((adapter) => ({
      adapterId: adapter.adapterId,
      label: adapter.label,
      manufacturer: adapter.manufacturer,
      model: adapter.model,
      isSimulated: adapter.isSimulated,
      testedOnPhysicalHardware: adapter.testedOnPhysicalHardware,
      requiresProviderSdk: adapter.requiresProviderSdk,
      supportsOutcomeSimulation: adapter.adapterId === 'dev_simulated_card',
    }));
  }
}

export function createDefaultPaymentAdapterRegistry(): PaymentAdapterRegistry {
  return new PaymentAdapterRegistry({
    includeDevSimulator: process.env.NODE_ENV !== 'production',
  });
}

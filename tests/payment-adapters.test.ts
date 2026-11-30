import { describe, expect, it } from 'vitest';
import {
  ExternalBankTerminalAdapter,
  PaymentAdapterRegistry,
  SimulatedDevCardTerminalAdapter,
} from '../src/server/payment-adapters.ts';

describe('Card Terminal Payment Adapters & Safety Contracts', () => {
  it('ExternalBankTerminalAdapter never assumes approval on send (always returns pending)', async () => {
    const adapter = new ExternalBankTerminalAdapter();
    expect(adapter.isSimulated).toBe(false);

    const initiated = await adapter.initiatePayment({
      idempotencyKey: 'ext-key-0001',
      saleNumber: 'RF-2026-000001',
      amountCents: 1995,
      currencyCode: 'EUR',
      terminalCode: 'TERM-01',
    });

    expect(initiated.status).toBe('pending');
    expect(initiated.isSimulated).toBe(false);
    expect(initiated.providerReference).toMatch(/^EXT-/);

    const status = await adapter.queryPaymentStatus({
      idempotencyKey: 'ext-key-0001',
      providerReference: initiated.providerReference,
    });
    expect(status.status).toBe('pending');

    const cancelled = await adapter.cancelPendingPayment({
      idempotencyKey: 'ext-key-0001',
      providerReference: initiated.providerReference,
    });
    expect(cancelled.status).toBe('cancelled');
  });

  it('SimulatedDevCardTerminalAdapter handles all 5 outcomes, enforces idempotency, and reconciles uncertain results without duplicating charges', async () => {
    const adapter = new SimulatedDevCardTerminalAdapter({ allowInProduction: true });
    expect(adapter.isSimulated).toBe(true);

    const outcomes = ['pending', 'approved', 'declined', 'cancelled', 'unknown'] as const;
    for (const outcome of outcomes) {
      const res = await adapter.initiatePayment({
        idempotencyKey: `sim-key-${outcome}`,
        saleNumber: 'RF-2026-000002',
        amountCents: 1200,
        currencyCode: 'EUR',
        terminalCode: 'TERM-01',
        simulatedOutcome: outcome,
      });
      expect(res.status).toBe(outcome);
      expect(res.isSimulated).toBe(true);
      expect(res.replayed).toBe(false);
    }

    expect(adapter.getRecordedAttemptsCount()).toBe(5);

    // Replaying an existing idempotencyKey MUST return the original outcome without creating a new attempt
    const replayed = await adapter.initiatePayment({
      idempotencyKey: 'sim-key-unknown',
      saleNumber: 'RF-2026-000002',
      amountCents: 1200,
      currencyCode: 'EUR',
      terminalCode: 'TERM-01',
      simulatedOutcome: 'approved', // ignored on idempotent replay
    });
    expect(replayed.status).toBe('unknown');
    expect(replayed.replayed).toBe(true);
    expect(adapter.getRecordedAttemptsCount()).toBe(5);

    // Reconciling via queryPaymentStatus resolves the uncertain entry without incrementing attempt count
    const reconciled = await adapter.queryPaymentStatus({
      idempotencyKey: 'sim-key-unknown',
      providerReference: replayed.providerReference,
      simulatedResolvedStatus: 'approved',
    });
    expect(reconciled.status).toBe('approved');
    expect(adapter.getRecordedAttemptsCount()).toBe(5);
  });

  it('blocks simulated card adapter in production environments', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const registry = new PaymentAdapterRegistry({ includeDevSimulator: false });
      expect(registry.listAdapterInfo().map((a) => a.adapterId)).toEqual([
        'external_bank_terminal',
      ]);
      expect(() => registry.getCardAdapter('dev_simulated_card')).toThrow(
        /only available in development/i
      );

      const directSim = new SimulatedDevCardTerminalAdapter();
      await expect(
        directSim.initiatePayment({
          idempotencyKey: 'prod-blocked-key',
          saleNumber: 'RF-2026-000099',
          amountCents: 500,
          currencyCode: 'EUR',
          terminalCode: 'TERM-01',
        })
      ).rejects.toThrow(/disabled in production/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});

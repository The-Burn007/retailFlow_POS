import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import {
  PaymentAdapterRegistry,
  type CardTerminalAdapter,
} from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import { processOfflineQueue } from '../src/lib/offline/queue-dispatcher.ts';
import { CardPaymentAttemptStore } from '../src/lib/offline/payment-attempt-store.ts';
import { buildOfflineHardwareSnapshot } from '../src/lib/hardware/offline-diagnostics.ts';
import { ClientHardwareRegistry } from '../src/lib/hardware/device-registry.ts';
import {
  KeyboardWedgeScannerEngine,
  SimulatedBarcodeScannerAdapter,
} from '../src/lib/hardware/scanner.ts';
import { TauriWindowsPrinterAdapter } from '../src/lib/hardware/printer.ts';
import type { OfflineStorageAdapter } from '../src/lib/offline/storage-adapter.ts';
import type {
  LocalDeviceRegistrationRecord,
  OfflineHardwareAuditRecord,
  OfflinePrintJobRecord,
  OfflineQueueItem,
  PersistedCardPaymentAttempt,
  ProductRecord,
  ShopProfile,
  TerminalRecord,
} from '../src/shared/types.ts';
import type {
  CachedHardwareSnapshotRecord,
  HardwareSystemSnapshot,
} from '../src/shared/hardware/types.ts';

function createMemoryOfflineStorage(): OfflineStorageAdapter {
  const products = new Map<number, ProductRecord>();
  let shop: ShopProfile | null = null;
  const queue = new Map<string, OfflineQueueItem>();
  const printJobs = new Map<string, OfflinePrintJobRecord>();
  const auditEvents = new Map<string, OfflineHardwareAuditRecord>();
  let snapshot: CachedHardwareSnapshotRecord | null = null;
  let terminals: TerminalRecord[] = [];
  const deviceRegs = new Map<string, LocalDeviceRegistrationRecord>();
  const attempts = new Map<string, PersistedCardPaymentAttempt>();

  return {
    driverName: 'indexeddb',
    async getCachedProducts() {
      return Array.from(products.values());
    },
    async saveCachedProducts(items) {
      products.clear();
      for (const item of items) products.set(item.id, item);
    },
    async upsertCachedProduct(item) {
      products.set(item.id, item);
    },
    async deleteCachedProduct(productId) {
      products.delete(productId);
    },
    async getCachedShop() {
      return shop;
    },
    async saveCachedShop(profile) {
      shop = profile;
    },
    async listQueue() {
      return Array.from(queue.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    async enqueue(item) {
      const full: OfflineQueueItem = {
        ...item,
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        createdAt: new Date().toISOString(),
        attempts: 0,
        lastError: null,
        lastAttemptAt: null,
        status: 'pending',
        maxAttempts: item.maxAttempts ?? 3,
      };
      queue.set(full.id, full);
      return full;
    },
    async removeQueueItem(id) {
      queue.delete(id);
    },
    async markQueueItemError(id, errorMessage, options) {
      const existing = queue.get(id);
      if (!existing) return null;
      const attemptsCount = existing.attempts + 1;
      const maxAttempts = options?.maxAttempts ?? existing.maxAttempts ?? 3;
      const deadLetter = options?.deadLetter === true || attemptsCount >= maxAttempts;
      const updated: OfflineQueueItem = {
        ...existing,
        attempts: attemptsCount,
        lastError: errorMessage,
        lastAttemptAt: new Date().toISOString(),
        status: deadLetter ? 'dead_letter' : 'failed',
        maxAttempts,
      };
      queue.set(id, updated);
      return updated;
    },
    async resetQueueItemForRetry(id) {
      const existing = queue.get(id);
      if (!existing) return null;
      const updated: OfflineQueueItem = {
        ...existing,
        attempts: 0,
        status: 'pending',
        lastError: null,
      };
      queue.set(id, updated);
      return updated;
    },
    async listPrintJobs() {
      return Array.from(printJobs.values());
    },
    async enqueuePrintJob(job) {
      const now = new Date().toISOString();
      const full: OfflinePrintJobRecord = {
        ...job,
        id: `pj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      printJobs.set(full.id, full);
      return full;
    },
    async updatePrintJobStatus(id, update) {
      const existing = printJobs.get(id);
      if (!existing) return null;
      const updated: OfflinePrintJobRecord = {
        ...existing,
        status: update.status,
        attempts: update.incrementAttempts ? existing.attempts + 1 : existing.attempts,
        lastError: update.lastError !== undefined ? update.lastError : existing.lastError,
        updatedAt: new Date().toISOString(),
      };
      printJobs.set(id, updated);
      return updated;
    },
    async removePrintJob(id) {
      printJobs.delete(id);
    },
    async listHardwareAuditEvents() {
      return Array.from(auditEvents.values());
    },
    async enqueueHardwareAuditEvent(event) {
      const now = new Date().toISOString();
      const full: OfflineHardwareAuditRecord = {
        ...event,
        id: `ha_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      auditEvents.set(full.id, full);
      return full;
    },
    async markHardwareAuditEventStatus(id, status, lastError) {
      const existing = auditEvents.get(id);
      if (!existing) return null;
      const updated: OfflineHardwareAuditRecord = {
        ...existing,
        status,
        attempts: existing.attempts + 1,
        lastError: lastError !== undefined ? lastError : existing.lastError,
        updatedAt: new Date().toISOString(),
      };
      auditEvents.set(id, updated);
      return updated;
    },
    async getCachedHardwareSnapshot() {
      return snapshot;
    },
    async saveCachedHardwareSnapshot(snap) {
      snapshot = {
        cachedAt: new Date().toISOString(),
        snapshot: snap,
      };
      return snapshot;
    },
    async getCachedTerminals() {
      return terminals;
    },
    async saveCachedTerminals(items) {
      terminals = [...items];
    },
    async getDeviceRegistration(terminalCode) {
      return deviceRegs.get(terminalCode.toUpperCase()) ?? null;
    },
    async saveDeviceRegistration(record) {
      const key = record.terminalCode.toUpperCase();
      deviceRegs.set(key, { ...record, terminalCode: key });
      return deviceRegs.get(key)!;
    },
    async listDeviceRegistrations() {
      return Array.from(deviceRegs.values());
    },
    async getCardPaymentAttempt(clientSaleUuid) {
      return attempts.get(clientSaleUuid) ?? null;
    },
    async saveCardPaymentAttempt(attempt) {
      attempts.set(attempt.clientSaleUuid, attempt);
      return attempt;
    },
    async clearCardPaymentAttempt(clientSaleUuid) {
      attempts.delete(clientSaleUuid);
    },
    async clearAll() {
      products.clear();
      shop = null;
      queue.clear();
      printJobs.clear();
      auditEvents.clear();
      snapshot = null;
      terminals = [];
      deviceRegs.clear();
      attempts.clear();
    },
  };
}

describe('Pre-Offline-First Compatibility Corrections — Complete Verification Suite', () => {
  let activeApp: FastifyInstance | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('1 & 2: preserves unsupported/unknown offline queue items without deletion and keeps failed items recoverable via dead-letter & retry', async () => {
    const storage = createMemoryOfflineStorage();

    // Unsupported future entity (e.g. print_job without handler)
    const unsupported = await storage.enqueue({
      entity: 'print_job',
      operation: 'print_receipt',
      payload: { saleNumber: 'RF-2026-000001' },
    });

    // Supported entity that fails transiently twice then succeeds on retry
    let failCount = 0;
    const flakyItem = await storage.enqueue({
      entity: 'product',
      operation: 'create',
      payload: { sku: 'RETRY-SKU-1' },
      maxAttempts: 2,
    });

    // Run 1: unsupported is dead-lettered (NOT deleted); flaky fails with attempts=1 (status='failed')
    const run1 = await processOfflineQueue(storage, {
      createProduct: async () => {
        failCount += 1;
        if (failCount <= 2) {
          throw new Error('Temporary network timeout');
        }
      },
    });
    expect(run1.synced).toBe(0);
    expect(run1.deadLettered).toBe(1);
    expect(run1.failed).toBe(2);

    const afterRun1 = await storage.listQueue();
    expect(afterRun1).toHaveLength(2);
    const savedUnsupported = afterRun1.find((i) => i.id === unsupported.id)!;
    expect(savedUnsupported.status).toBe('dead_letter');
    expect(savedUnsupported.lastError).toMatch(/unsupported/i);

    const savedFlaky1 = afterRun1.find((i) => i.id === flakyItem.id)!;
    expect(savedFlaky1.status).toBe('failed');
    expect(savedFlaky1.attempts).toBe(1);
    expect(savedFlaky1.lastError).toBe('Temporary network timeout');

    // Run 2: flaky hits maxAttempts=2 -> transitions to dead_letter (preserved, NOT deleted)
    const run2 = await processOfflineQueue(storage, {
      createProduct: async () => {
        failCount += 1;
        if (failCount <= 2) {
          throw new Error('Still unreachable');
        }
      },
    });
    expect(run2.skippedDeadLetter).toBe(1);
    expect(run2.deadLettered).toBe(1);
    const afterRun2 = await storage.listQueue();
    expect(afterRun2).toHaveLength(2);
    expect(afterRun2.find((i) => i.id === flakyItem.id)!.status).toBe('dead_letter');

    // Operator resets flaky item for retry -> succeeds and ONLY the succeeded item is removed
    await storage.resetQueueItemForRetry(flakyItem.id);
    const run3 = await processOfflineQueue(storage, {
      createProduct: async () => {
        // succeeds on attempt 3
      },
    });
    expect(run3.synced).toBe(1);

    const afterRun3 = await storage.listQueue();
    // Unsupported item is STILL safely preserved until explicit resolution or handler support!
    expect(afterRun3).toHaveLength(1);
    expect(afterRun3[0].id).toBe(unsupported.id);
    expect(afterRun3[0].status).toBe('dead_letter');
  });

  it('3 & 4: card-payment retries reuse the exact same persisted idempotencyKey, background sync never auto-replays card initiations, and transport exceptions persist unknown intent', async () => {
    const storage = createMemoryOfflineStorage();
    const attemptStore = new CardPaymentAttemptStore(storage);

    // Pre-dispatch persistence generates a stable idempotencyKey
    const firstPrep = await attemptStore.prepareCardAttempt({
      clientSaleUuid: 'sale_card_persist_01',
      saleId: 42,
      adapterId: 'external_bank_terminal',
      amountCents: 2590,
      providerReference: 'REF-100',
    });
    expect(firstPrep.reusedExistingKey).toBe(false);
    expect(firstPrep.attempt.status).toBe('pending_dispatch');

    // Simulate network drop -> marked 'unknown' and persisted
    const interrupted = await attemptStore.markTransportInterrupted(
      'sale_card_persist_01',
      'Failed to fetch'
    );
    expect(interrupted?.status).toBe('unknown');

    // Retry MUST reuse the exact same idempotencyKey (even across a fresh store instance backed by persisted storage)
    const reloadedStore = new CardPaymentAttemptStore(storage);
    const retryPrep = await reloadedStore.prepareCardAttempt({
      clientSaleUuid: 'sale_card_persist_01',
      saleId: 42,
      adapterId: 'external_bank_terminal',
      amountCents: 2590,
    });
    expect(retryPrep.reusedExistingKey).toBe(true);
    expect(retryPrep.attempt.idempotencyKey).toBe(firstPrep.attempt.idempotencyKey);

    // Explicit operator clear allows a fresh attempt with a new key
    await reloadedStore.clearAttempt('sale_card_persist_01');
    const afterClear = await reloadedStore.prepareCardAttempt({
      clientSaleUuid: 'sale_card_persist_01',
      saleId: 42,
      adapterId: 'external_bank_terminal',
      amountCents: 2590,
    });
    expect(afterClear.reusedExistingKey).toBe(false);
    expect(afterClear.attempt.idempotencyKey).not.toBe(firstPrep.attempt.idempotencyKey);

    // Background offline queue MUST NEVER auto-replay card payment initiations or deferred drawer pulses
    const forbiddenCard = await storage.enqueue({
      entity: 'card_payment',
      operation: 'initiate_card_payment',
      payload: { saleId: 42, amountCents: 2590 },
    });
    const forbiddenCardLeg = await storage.enqueue({
      entity: 'sale_payment',
      operation: 'create',
      payload: { method: 'card', amountCents: 2590 },
    });
    const forbiddenDrawer = await storage.enqueue({
      entity: 'cash_drawer_pulse',
      operation: 'open_pulse',
      payload: { reason: 'Delayed drawer open' },
    });

    let productHandlerInvoked = false;
    const dispatchRes = await processOfflineQueue(storage, {
      createProduct: async () => {
        productHandlerInvoked = true;
      },
    });
    expect(productHandlerInvoked).toBe(false);
    expect(dispatchRes.deadLettered).toBe(3);

    const remaining = await storage.listQueue();
    expect(remaining.map((i) => i.id)).toEqual(
      expect.arrayContaining([forbiddenCard.id, forbiddenCardLeg.id, forbiddenDrawer.id])
    );
    expect(remaining.every((i) => i.status === 'dead_letter')).toBe(true);

    // Server-side two-phase intent-first persistence: if external card adapter throws mid-call,
    // the payment intent is preserved as 'unknown' and sale transitions to 'payment_uncertain'
    const { repos } = createInMemoryRepos();
    const failingCardAdapter: CardTerminalAdapter = {
      adapterId: 'external_bank_terminal',
      label: 'Throwing Bank Terminal Test Adapter',
      manufacturer: null,
      model: null,
      isSimulated: false,
      testedOnPhysicalHardware: false,
      requiresProviderSdk: true,
      async initiatePayment() {
        throw new Error('TCP reset mid-authorization');
      },
      async queryPaymentStatus(req) {
        return {
          adapterId: 'external_bank_terminal',
          status: 'approved',
          providerReference: req.providerReference || 'RECON-OK',
          failureReason: '',
          isSimulated: false,
          replayed: true,
        };
      },
      async cancelPendingPayment(req) {
        return {
          adapterId: 'external_bank_terminal',
          status: 'cancelled',
          providerReference: req.providerReference,
          failureReason: '',
          isSimulated: false,
          replayed: false,
        };
      },
    };
    const customAdapters = new PaymentAdapterRegistry({ includeDevSimulator: false });
    customAdapters.register(failingCardAdapter);
    const app = await createApiApp({ repos, paymentAdapters: customAdapters });
    activeApp = app;

    const ownerSetup = await app.inject({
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
    const ownerToken = ownerSetup.json().token as string;
    const prod = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sku: 'CARD-INTENT-01',
        barcode: '8410000100020',
        name: 'Ceramic Vase',
        category: 'Home',
        purchasePriceCents: 500,
        unitPriceCents: 1800,
        stockQuantity: 5,
        lowStockThreshold: 1,
        isActive: true,
      },
    });
    const draft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'sale_intent_first_01',
        items: [{ productId: prod.json().id, quantity: 1 }],
      },
    });
    const saleId = draft.json().sale.id as number;

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'intent_first_key_01',
        method: 'card',
        adapterId: 'external_bank_terminal',
        amountCents: 1800,
      },
    });
    // Intent persisted safely as 'unknown' rather than losing state on adapter exception
    expect(payRes.statusCode).toBe(201);
    expect(payRes.json().payment.status).toBe('unknown');
    expect(payRes.json().sale.status).toBe('payment_uncertain');

    // Replaying the same key returns idempotent unknown without calling adapter again
    const replayRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'intent_first_key_01',
        method: 'card',
        adapterId: 'external_bank_terminal',
        amountCents: 1800,
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().idempotentReplay).toBe(true);
    expect(replayRes.json().payment.status).toBe('unknown');
  });

  it('5: hardware diagnostics remain usable offline using cached snapshot, Browser Print Preview, lastSyncedAt, and production simulator filtering', () => {
    const cachedSnapshot: HardwareSystemSnapshot = {
      runtime: {
        runtime: 'web_browser',
        hostPlatform: 'linux',
        tauriSupported: false,
        windowsSpoolerSupported: false,
        physicalHardwareTested: false,
        missingDesktopDependencies: ['Tauri 2 desktop shell not present'],
      },
      summary: {
        totalRegisteredAdapters: 3,
        simulatedCount: 1,
        browserFallbackCount: 1,
        physicallyConnectedCount: 0,
        physicallyTestedCount: 0,
        awaitingPhysicalHardwareCount: 4,
      },
      devices: [
        {
          deviceId: 'dev_simulated_escpos_printer',
          kind: 'receipt_printer',
          label: 'ESC/POS Thermal Printer (Simulated)',
          manufacturer: null,
          model: null,
          mode: 'simulated',
          status: 'ready',
          isSimulated: true,
          physicallyConnected: false,
          testedOnPhysicalHardware: false,
          supportsCashDrawerKick: true,
          reason: 'Dev simulator',
          capabilities: ['escpos_80mm'],
        },
        {
          deviceId: 'windows_thermal_printer',
          kind: 'receipt_printer',
          label: 'Windows Installed Thermal Printer',
          manufacturer: null,
          model: null,
          mode: 'unavailable',
          status: 'unavailable',
          isSimulated: false,
          physicallyConnected: false,
          testedOnPhysicalHardware: false,
          supportsCashDrawerKick: false,
          reason: 'Awaiting Windows Tauri',
          capabilities: ['windows_spooler'],
        },
      ],
      printers: [
        {
          adapterId: 'dev_simulated_escpos_printer',
          label: 'ESC/POS Thermal Printer (Simulated)',
          manufacturer: null,
          model: null,
          mode: 'simulated',
          isSimulated: true,
          physicallyConnected: false,
          available: true,
          status: 'ready',
          testedOnPhysicalHardware: false,
          supportsEscPos: true,
          supportsCashDrawerKick: true,
          windowsDriverName: null,
          faultCode: null,
          message: 'Simulated ready',
          checkedAt: '2026-04-01T10:00:00.000Z',
        },
      ],
      cashDrawers: [],
      paymentTerminal: {
        providerId: 'generic_bank_terminal',
        providerName: 'External Bank Terminal',
        manufacturer: null,
        model: null,
        mode: 'unavailable',
        status: 'unavailable',
        isSimulated: false,
        physicallyConnected: false,
        testedOnPhysicalHardware: false,
        requiresProviderSdk: true,
        credentialsConfigured: false,
        serverSideCredentialsOnly: true,
        bankDependencyNotice: 'Pending bank SDK',
        supportedOperations: ['request', 'status', 'cancel', 'reconcile'],
      },
      securityPolicy: {
        authenticatedClientsOnly: true,
        trustedClientHeaderRequired: 'X-RetailFlow-Client',
        unrestrictedLanEndpointsExposed: false,
        credentialsStoredServerSideOnly: true,
      },
      inspectedAt: '2026-04-01T10:00:00.000Z',
    };

    const cachedRecord: CachedHardwareSnapshotRecord = {
      snapshot: cachedSnapshot,
      cachedAt: '2026-04-01T10:00:00.000Z',
    };

    // Offline in development: local USB scanner + Browser Print Preview stay ready; server printer marked unavailable
    const devOffline = buildOfflineHardwareSnapshot({
      cached: cachedRecord,
      clientRuntime: cachedSnapshot.runtime,
      isProduction: false,
    });
    expect(devOffline.isOfflineFallback).toBe(true);
    expect(devOffline.lastSyncedAt).toBe('2026-04-01T10:00:00.000Z');
    const browserPrinter = devOffline.snapshot.printers.find(
      (p) => p.adapterId === 'browser_print_preview'
    );
    expect(browserPrinter?.available).toBe(true);
    expect(browserPrinter?.status).toBe('ready');
    const cachedSimPrinter = devOffline.snapshot.printers.find(
      (p) => p.adapterId === 'dev_simulated_escpos_printer'
    );
    expect(cachedSimPrinter?.available).toBe(false);
    expect(cachedSimPrinter?.status).toBe('unavailable');

    // Offline in production: simulated devices are completely excluded
    const prodOffline = buildOfflineHardwareSnapshot({
      cached: cachedRecord,
      clientRuntime: cachedSnapshot.runtime,
      isProduction: true,
    });
    expect(prodOffline.snapshot.summary.simulatedCount).toBe(0);
    expect(prodOffline.snapshot.devices.some((d) => d.isSimulated)).toBe(false);
    expect(prodOffline.snapshot.printers.some((p) => p.isSimulated)).toBe(false);
  });

  it('6: terminal device registrations persist in PostgreSQL (RBAC protected) and survive client restarts via IndexedDB registry mirror', async () => {
    const { repos } = createInMemoryRepos();
    const app = await createApiApp({ repos });
    activeApp = app;

    const ownerSetup = await app.inject({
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
    const ownerToken = ownerSetup.json().token as string;

    await app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        displayName: 'Carlos Cajero',
        email: 'carlos@retailflow.es',
        role: 'cashier',
        preferredLocale: 'es',
        temporaryPassword: 'CashierTempPass123',
      },
    });
    const cashierLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'carlos@retailflow.es', password: 'CashierTempPass123' },
    });
    const cashierToken = cashierLogin.json().token as string;
    await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: {
        currentPassword: 'CashierTempPass123',
        newPassword: 'CashierPassword123',
      },
    });

    const terminalsRes = await app.inject({
      method: 'GET',
      url: '/api/terminals',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const term01 = terminalsRes.json()[0] as TerminalRecord;

    // Cashier cannot modify authoritative terminal device registration (403)
    const cashierPatch = await app.inject({
      method: 'PATCH',
      url: `/api/terminals/${term01.id}/devices`,
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { assignedPrinterAdapterId: 'browser_print_preview' },
    });
    expect(cashierPatch.statusCode).toBe(403);

    // Owner updates terminal device assignments (keeping manufacturer/model nullable)
    const ownerPatch = await app.inject({
      method: 'PATCH',
      url: `/api/terminals/${term01.id}/devices`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        assignedPrinterAdapterId: 'windows_thermal_printer',
        assignedPrinterName: 'POS-80-Counter',
        printerManufacturer: null,
        printerModel: null,
        cashDrawerEnabled: true,
        cardAdapterId: 'external_bank_terminal',
      },
    });
    expect(ownerPatch.statusCode).toBe(200);
    const updatedTerm = ownerPatch.json() as TerminalRecord;
    expect(updatedTerm.deviceRegistration?.assignedPrinterAdapterId).toBe('windows_thermal_printer');
    expect(updatedTerm.deviceRegistration?.assignedPrinterName).toBe('POS-80-Counter');
    expect(updatedTerm.deviceRegistration?.printerManufacturer).toBeNull();
    expect(updatedTerm.deviceRegistration?.printerModel).toBeNull();

    // Mirror into offline storage and reload from a brand-new ClientHardwareRegistry instance
    const storage = createMemoryOfflineStorage();
    const registrySession1 = new ClientHardwareRegistry({ storage });
    await registrySession1.mirrorServerTerminals([updatedTerm]);

    const registrySession2 = new ClientHardwareRegistry({ storage });
    const reloaded = await registrySession2.loadPersistedRegistration(term01.code);
    expect(reloaded?.selectedPrinterAdapterId).toBe('windows_thermal_printer');
    expect(reloaded?.assignedPrinterName).toBe('POS-80-Counter');
    expect(reloaded?.printerManufacturer).toBeNull();
    expect(reloaded?.selectedCardAdapterId).toBe('external_bank_terminal');
    // Confirm zero credential fields are persisted locally
    expect(JSON.stringify(reloaded)).not.toMatch(/apiKey|secret|password|token/i);
  });

  it('7: local Tauri cash drawer bridge enforces authenticated session & cash:manage vs verified cash sale BEFORE IPC', async () => {
    const adapter = new TauriWindowsPrinterAdapter('POS-80-Counter');

    // Unauthenticated call rejected with CASH_DRAWER_UNAUTHORIZED
    const noAuth = await adapter.triggerCashDrawer('Unauth local kick');
    expect(noAuth.ok).toBe(false);
    expect(noAuth.errorCode).toBe('CASH_DRAWER_UNAUTHORIZED');

    // Cashier manual no-sale rejected locally
    const cashierManual = await adapter.triggerCashDrawer('Cashier no-sale attempt', {
      isAuthenticated: true,
      role: 'cashier',
      verifiedCashSaleNumber: null,
    });
    expect(cashierManual.ok).toBe(false);
    expect(cashierManual.errorCode).toBe('CASH_DRAWER_UNAUTHORIZED');

    // Manager manual open passes local auth check (then hits PRINTER_UNAVAILABLE in non-Tauri browser)
    const managerManual = await adapter.triggerCashDrawer('Manager float adjustment', {
      isAuthenticated: true,
      role: 'manager',
      verifiedCashSaleNumber: null,
    });
    expect(managerManual.errorCode).toBe('PRINTER_UNAVAILABLE');

    // Cashier with verified completed cash sale passes local auth check
    const cashierSale = await adapter.triggerCashDrawer('Completed cash sale', {
      isAuthenticated: true,
      role: 'cashier',
      verifiedCashSaleNumber: 'RF-2026-000100',
    });
    expect(cashierSale.errorCode).toBe('PRINTER_UNAVAILABLE');
  });

  it('8: client-side SimulatedBarcodeScannerAdapter is blocked in production runtime', () => {
    const captured: string[] = [];
    const prodSim = new SimulatedBarcodeScannerAdapter({
      isProduction: true,
      onScan: (ev) => captured.push(ev.normalizedValue),
    });

    expect(() => prodSim.start()).toThrow(/disabled in production/i);
    let thrownCode: string | undefined;
    try {
      prodSim.simulateScan('8412345678905');
    } catch (err) {
      thrownCode = (err as Error & { code?: string }).code;
    }
    expect(thrownCode).toBe('SIMULATOR_DISABLED_IN_PRODUCTION');
    expect(prodSim.getDescriptor().status).toBe('unavailable');
    expect(captured).toHaveLength(0);
  });

  it('9: scanner listener pauses cleanly behind checkout modals and debounces <180ms identical bounce without blocking deliberate rescans', () => {
    const captured: string[] = [];
    const engine = new KeyboardWedgeScannerEngine({
      maxInterKeyDelayMs: 50,
      minLength: 8,
      duplicateCooldownMs: 180,
      onScan: (ev) => captured.push(ev.normalizedValue),
    });

    const scanBarcode = (code: string, startMs: number, stepMs = 5) => {
      let t = startMs;
      for (const ch of code) {
        engine.handleKey({
          key: ch,
          timestampMs: t,
          isEditableTarget: false,
          isDedicatedScannerInput: false,
          isScannerIgnoredTarget: false,
        });
        t += stepMs;
      }
      engine.handleKey({
        key: 'Enter',
        timestampMs: t,
        isEditableTarget: false,
        isDedicatedScannerInput: false,
        isScannerIgnoredTarget: false,
      });
      return t;
    };

    // First scan succeeds
    const t1 = scanBarcode('8410000100020', 1000);
    expect(captured).toEqual(['8410000100020']);

    // Accidental identical bounce arriving 85ms after previous Enter is suppressed by 180ms cooldown
    scanBarcode('8410000100020', t1 + 20);
    expect(captured).toEqual(['8410000100020']);

    // Different barcode immediately after is NOT suppressed
    const t2 = scanBarcode('8412345678905', t1 + 100);
    expect(captured).toEqual(['8410000100020', '8412345678905']);

    // Deliberate rescan of the same barcode >=180ms later succeeds
    scanBarcode('8412345678905', t2 + 250);
    expect(captured).toEqual(['8410000100020', '8412345678905', '8412345678905']);

    // Resetting (as done when a checkout modal opens and scanner stops) drops partial buffered keys
    engine.handleKey({
      key: '8',
      timestampMs: 5000,
      isEditableTarget: false,
      isDedicatedScannerInput: false,
      isScannerIgnoredTarget: false,
    });
    engine.reset();
    const enterRes = engine.handleKey({
      key: 'Enter',
      timestampMs: 5010,
      isEditableTarget: false,
      isDedicatedScannerInput: false,
      isScannerIgnoredTarget: false,
    });
    expect(enterRes.handled).toBe(false);
    expect(captured).toHaveLength(3);
  });
});

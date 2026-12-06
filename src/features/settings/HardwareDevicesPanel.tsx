import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cpu,
  CreditCard,
  Eye,
  Printer,
  RefreshCw,
  ScanBarcode,
  ShieldCheck,
  Terminal,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import { indexedDbStorageAdapter } from '../../lib/offline/indexeddb-adapter.ts';
import { apiClient, ApiError } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { hasPermission } from '../../shared/permissions.ts';
import type { TerminalRecord } from '../../shared/types.ts';
import type {
  BarcodeScanEvent,
  CashDrawerCommandRecord,
  CashDrawerCommandType,
  CashDrawerState,
  HardwareDeviceKind,
  HardwareExecutionMode,
  HardwareSystemSnapshot,
  PaymentSimulationScenario,
  PaymentTerminalSimulationResult,
  PrintJobResult,
  ReceiptDocument,
} from '../../shared/hardware/types.ts';
import { detectClientRuntimeDiagnostics } from '../../lib/hardware/desktop-bridge.ts';
import {
  attachKeyboardWedgeScanner,
  isProductionClientRuntime,
  SimulatedBarcodeScannerAdapter,
} from '../../lib/hardware/scanner.ts';
import { BrowserPrintPreviewAdapter } from '../../lib/hardware/printer.ts';
import { buildOfflineHardwareSnapshot } from '../../lib/hardware/offline-diagnostics.ts';
import { defaultClientHardwareRegistry } from '../../lib/hardware/device-registry.ts';
import { formatDateTime, formatEurCents, parseEurToCents } from '../../shared/format.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

type SimulatedFaultOption = 'ready' | 'paper_out' | 'offline' | 'driver_error';

function generateDiagKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function HardwareDevicesPanel() {
  const { locale, t } = useI18n();
  const { isAuthenticated, staff, shop, sessionInfo, getToken, handleApiAuthError } = useAuth();
  const { isOnline } = useOffline();

  const clientRuntime = detectClientRuntimeDiagnostics();
  const isProdClient = isProductionClientRuntime();
  const canManageManualDrawer = hasPermission(staff?.role, 'cash:manage');
  const canManageTerminalDevices = hasPermission(staff?.role, 'terminals:manage');

  const [snapshot, setSnapshot] = useState<HardwareSystemSnapshot | null>(null);
  const [serverReachable, setServerReachable] = useState<boolean>(isOnline);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [activeTerminalRecord, setActiveTerminalRecord] = useState<TerminalRecord | null>(null);
  const [loading, setLoading] = useState(false);

  // Scanner diagnostics
  const [normalFieldValue, setNormalFieldValue] = useState('');
  const [customBarcodeInput, setCustomBarcodeInput] = useState('');
  const [lastScanEvent, setLastScanEvent] = useState<BarcodeScanEvent | null>(null);

  // Printer diagnostics
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>('');
  const [simulateFault, setSimulateFault] = useState<SimulatedFaultOption>('ready');
  const [lastPrintResult, setLastPrintResult] = useState<PrintJobResult | null>(null);

  // Cash drawer diagnostics
  const [drawerHistory, setDrawerHistory] = useState<CashDrawerCommandRecord[]>([]);
  const [drawerState, setDrawerState] = useState<CashDrawerState>('closed');

  // Payment terminal simulator diagnostics
  const [simAmountRaw, setSimAmountRaw] = useState('18.50');
  const [lastPaymentSim, setLastPaymentSim] = useState<PaymentTerminalSimulationResult | null>(
    null
  );

  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const applyOfflineFallback = useCallback(async () => {
    const cached = await indexedDbStorageAdapter.getCachedHardwareSnapshot().catch(() => null);
    const cachedTerminals = await defaultClientHardwareRegistry.getMirroredTerminals();
    const matchedTerminal =
      (sessionInfo?.terminalId
        ? cachedTerminals.find((term) => term.id === sessionInfo.terminalId)
        : null) ??
      cachedTerminals.find((term) => term.status === 'active') ??
      cachedTerminals[0] ??
      null;
    if (matchedTerminal) {
      setActiveTerminalRecord(matchedTerminal);
    }
    const terminalCode = matchedTerminal?.code ?? 'TERM-01';
    const localReg = await defaultClientHardwareRegistry.loadPersistedRegistration(terminalCode);
    const offlineDiag = buildOfflineHardwareSnapshot({
      cached,
      clientRuntime,
      isProduction: isProdClient,
      deviceRegistration: localReg,
    });
    setSnapshot(offlineDiag.snapshot);
    setLastSyncedAt(offlineDiag.lastSyncedAt);
    setServerReachable(false);
    setSelectedPrinterId((prev) => {
      if (prev && offlineDiag.snapshot.printers.some((p) => p.adapterId === prev)) return prev;
      if (
        localReg?.selectedPrinterAdapterId &&
        offlineDiag.snapshot.printers.some((p) => p.adapterId === localReg.selectedPrinterAdapterId)
      ) {
        return localReg.selectedPrinterAdapterId;
      }
      return offlineDiag.snapshot.printers[0]?.adapterId ?? 'browser_print_preview';
    });
  }, [clientRuntime, isProdClient, sessionInfo?.terminalId]);

  const loadSnapshot = useCallback(async () => {
    if (!isAuthenticated) {
      await applyOfflineFallback();
      return;
    }
    if (!isOnline) {
      await applyOfflineFallback();
      return;
    }

    setLoading(true);
    try {
      const token = await getToken();
      if (!token) {
        await applyOfflineFallback();
        return;
      }
      const [data, drawerData, terminalsList] = await Promise.all([
        apiClient.getHardwareStatus(token),
        apiClient.getCashDrawerStatus(token),
        apiClient.listTerminals(token).catch(() => [] as TerminalRecord[]),
      ]);

      setSnapshot(data);
      setServerReachable(true);
      const syncedNow = new Date().toISOString();
      setLastSyncedAt(syncedNow);

      await indexedDbStorageAdapter
        .saveCachedHardwareSnapshot(data)
        .catch(() => undefined);

      if (terminalsList.length > 0) {
        await defaultClientHardwareRegistry.mirrorServerTerminals(terminalsList);
      }

      const matchedTerminal =
        (sessionInfo?.terminalId
          ? terminalsList.find((term) => term.id === sessionInfo.terminalId)
          : null) ??
        terminalsList.find((term) => term.status === 'active') ??
        terminalsList[0] ??
        null;
      setActiveTerminalRecord(matchedTerminal);

      const terminalCode = matchedTerminal?.code ?? 'TERM-01';
      const persistedReg = await defaultClientHardwareRegistry.loadPersistedRegistration(terminalCode);
      const preferredPrinterId =
        matchedTerminal?.deviceRegistration?.assignedPrinterAdapterId ??
        persistedReg?.selectedPrinterAdapterId ??
        null;

      setDrawerHistory(drawerData.history);
      const simDrawer = drawerData.drawers.find((d) => d.isSimulated) ?? drawerData.drawers[0];
      if (simDrawer) {
        setDrawerState(simDrawer.drawerState);
      }
      setSelectedPrinterId((prev) => {
        if (prev && data.printers.some((p) => p.adapterId === prev)) return prev;
        if (preferredPrinterId && data.printers.some((p) => p.adapterId === preferredPrinterId)) {
          return preferredPrinterId;
        }
        const firstReady = data.printers.find((p) => p.available);
        return firstReady?.adapterId ?? data.printers[0]?.adapterId ?? '';
      });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        handleApiAuthError(error);
      } else {
        // Backend unreachable / network failure: show offline diagnostics rather than auth failure
        await applyOfflineFallback();
      }
    } finally {
      setLoading(false);
    }
  }, [
    applyOfflineFallback,
    getToken,
    handleApiAuthError,
    isAuthenticated,
    isOnline,
    sessionInfo?.terminalId,
  ]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // Live USB keyboard-wedge diagnostic listener (strictly isolated from normal text inputs)
  useEffect(() => {
    const scanner = attachKeyboardWedgeScanner({
      onScan: (ev) => {
        setLastScanEvent(ev);
        setNotice({
          tone: 'success',
          message: `${t.pos.scannerRapidCaptured}: ${ev.normalizedValue}`,
        });
      },
      onInvalidScan: (ev) => {
        setLastScanEvent(ev);
        setNotice({
          tone: 'error',
          message: t.pos.scannerInvalidFormat,
        });
      },
    });
    scanner.start();
    return () => scanner.stop();
  }, [t.pos.scannerInvalidFormat, t.pos.scannerRapidCaptured]);

  const handleSelectPrinterAdapter = async (nextAdapterId: string) => {
    setSelectedPrinterId(nextAdapterId);
    const terminalCode = activeTerminalRecord?.code ?? 'TERM-01';
    const existing = await defaultClientHardwareRegistry.loadPersistedRegistration(terminalCode);
    await defaultClientHardwareRegistry.savePersistedRegistration({
      terminalCode,
      terminalId: activeTerminalRecord?.id ?? existing?.terminalId ?? null,
      selectedPrinterAdapterId: nextAdapterId || null,
      assignedPrinterName: existing?.assignedPrinterName ?? null,
      printerManufacturer: existing?.printerManufacturer ?? null,
      printerModel: existing?.printerModel ?? null,
      barcodeInputMode: existing?.barcodeInputMode ?? 'keyboard_wedge',
      scannerManufacturer: existing?.scannerManufacturer ?? null,
      scannerModel: existing?.scannerModel ?? null,
      cashDrawerAdapterId: existing?.cashDrawerAdapterId ?? null,
      cashDrawerEnabled: existing?.cashDrawerEnabled ?? false,
      selectedCardAdapterId: existing?.selectedCardAdapterId ?? 'external_bank_terminal',
      cardTerminalManufacturer: existing?.cardTerminalManufacturer ?? null,
      cardTerminalModel: existing?.cardTerminalModel ?? null,
      updatedAt: new Date().toISOString(),
    });

    // If online and permitted, also persist to authoritative PostgreSQL terminal record
    if (isAuthenticated && serverReachable && canManageTerminalDevices && activeTerminalRecord) {
      try {
        const token = await getToken();
        if (token) {
          const updated = await apiClient.updateTerminalDevices(token, activeTerminalRecord.id, {
            assignedPrinterAdapterId: nextAdapterId || null,
            receiptPrinterProfile:
              nextAdapterId === 'browser_print_preview'
                ? 'browser_print_preview'
                : 'escpos_80mm_unconfigured',
          });
          setActiveTerminalRecord(updated);
          setNotice({ tone: 'success', message: t.hardware.deviceAssignmentSaved });
        }
      } catch (error) {
        if (!handleApiAuthError(error)) {
          // Local IndexedDB assignment is already saved; do not block operator
        }
      }
    }
  };

  const runSimulatedScan = (code: string) => {
    if (isProdClient) return;
    const trimmed = code.trim();
    if (!trimmed) return;
    const sim = new SimulatedBarcodeScannerAdapter({
      onScan: (ev) => {
        setLastScanEvent(ev);
        setNotice({
          tone: 'success',
          message: `[${t.hardware.badgeSimulated}] ${ev.normalizedValue}`,
        });
      },
      onInvalidScan: (ev) => {
        setLastScanEvent(ev);
        setNotice({
          tone: 'error',
          message: `[${t.hardware.badgeSimulated}] ${t.pos.scannerInvalidFormat}`,
        });
      },
    });
    sim.start();
    sim.simulateScan(trimmed);
    sim.stop();
  };

  const handleCustomScanSubmit = (event: FormEvent) => {
    event.preventDefault();
    runSimulatedScan(customBarcodeInput);
  };

  const selectedPrinter = snapshot?.printers.find((p) => p.adapterId === selectedPrinterId) ?? null;
  const isSimulatedPrinterSelected = !isProdClient && selectedPrinter?.mode === 'simulated';
  const serverControlsAvailable = isAuthenticated && serverReachable && isOnline;

  const handleTestPrint = async () => {
    if (!serverControlsAvailable || busyAction) return;
    setBusyAction(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.testHardwarePrinter(token, {
        adapterId: selectedPrinterId || undefined,
        locale,
        openCashDrawer: false,
        simulateFault: isSimulatedPrinterSelected ? simulateFault : undefined,
      });
      setLastPrintResult(result);
      setNotice({
        tone: 'success',
        message: t.sales.printSuccessEscPos,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: t.sales.printErrorTitle,
            en: t.sales.printErrorTitle,
          }),
        });
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleBrowserPrintPreview = async () => {
    const browserAdapter = new BrowserPrintPreviewAdapter();
    const doc: ReceiptDocument = {
      saleNumber: `PREVIEW-${Date.now().toString().slice(-4)}`,
      occurredAt: new Date().toISOString(),
      shopName: shop?.name ?? 'RetailFlow Shop',
      shopAddressLine: shop?.addressLine || undefined,
      shopCityPostal: [shop?.postalCode, shop?.city].filter(Boolean).join(' ') || undefined,
      terminalCode: 'TERM-01',
      cashierName: staff?.displayName ?? 'Diagnostics',
      locale,
      paperWidthCols: 48,
      subtotalCents: 100,
      totalCents: 100,
      paidCents: 100,
      changeDueCents: 0,
      items: [
        {
          name:
            locale === 'es'
              ? 'Prueba de vista previa térmica 80mm'
              : '80mm Thermal Print Preview Test',
          sku: 'HW-PREVIEW-01',
          quantity: 1,
          unitPriceCents: 100,
          lineTotalCents: 100,
        },
      ],
      payments: [
        {
          method: 'cash',
          status: 'approved',
          amountCents: 100,
          tenderedCents: 100,
          changeDueCents: 0,
          providerReference: 'HW-PREVIEW',
          isSimulated: true,
        },
      ],
      footerNote:
        locale === 'es'
          ? 'Vista previa de diagnóstico (sin valor contable).'
          : 'Diagnostic print preview (non-transactional).',
    };

    const res = await browserAdapter.printReceipt(doc);
    setLastPrintResult(res);
    if (!res.ok) {
      setNotice({ tone: 'error', message: t.sales.printErrorTitle });
    }
  };

  const handleCashDrawerCommand = async (command: CashDrawerCommandType) => {
    if (!serverControlsAvailable || busyAction) return;
    if (command !== 'status_query' && !canManageManualDrawer) return;
    setBusyAction(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.executeCashDrawerCommand(token, {
        command,
        reason: `Diagnostics panel: ${command}`,
      });
      if (result.drawerState) {
        setDrawerState(result.drawerState);
      }
      const refreshed = await apiClient.getCashDrawerStatus(token);
      setDrawerHistory(refreshed.history);
      const nextStateText =
        result.drawerState === 'open_simulated'
          ? t.hardware.drawerStateOpenSim
          : result.drawerState === 'closed'
            ? t.hardware.drawerStateClosed
            : t.hardware.drawerStateUnknown;
      setNotice({
        tone: 'success',
        message:
          command === 'open_pulse'
            ? t.pos.cashDrawerOpenedOk
            : `${t.hardware.drawerStateLabel}: ${nextStateText}`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: t.pos.cashDrawerUnsupported,
            en: t.pos.cashDrawerUnsupported,
          }),
        });
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleSimulatePayment = async (scenario: PaymentSimulationScenario) => {
    if (!serverControlsAvailable || isProdClient || busyAction) return;
    const amountCents = parseEurToCents(simAmountRaw) ?? 1500;
    if (amountCents <= 0) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Introduce un importe válido mayor que 0,00 €.'
            : 'Enter a valid amount greater than €0.00.',
      });
      return;
    }
    setBusyAction(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.simulatePaymentTerminal(token, {
        action: 'initiate',
        idempotencyKey: generateDiagKey('sim_pay'),
        amountCents,
        scenario,
        terminalCode: 'TERM-01',
      });
      setLastPaymentSim(result);
      setNotice({
        tone:
          result.status === 'approved'
            ? 'success'
            : result.status === 'declined' || result.status === 'cancelled'
              ? 'error'
              : 'info',
        message: `[${t.hardware.badgeSimulated}] ${t.pos[`paymentStatus_${result.status}`]} · ${result.providerReference}`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo completar la prueba de cobro.',
            en: 'Could not run the test payment.',
          }),
        });
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleFollowUpPaymentSim = async (
    action: 'query_status' | 'cancel',
    resolvedStatus?: 'approved' | 'declined' | 'cancelled'
  ) => {
    if (!serverControlsAvailable || isProdClient || !lastPaymentSim || busyAction) return;
    setBusyAction(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.simulatePaymentTerminal(token, {
        action,
        idempotencyKey: lastPaymentSim.idempotencyKey,
        amountCents: lastPaymentSim.amountCents,
        scenario: lastPaymentSim.scenario,
        providerReference: lastPaymentSim.providerReference,
        resolvedStatus,
      });
      setLastPaymentSim(result);
      setNotice({
        tone: result.status === 'approved' ? 'success' : 'info',
        message: `${t.pos[`paymentStatus_${result.status}`]} (${result.providerReference})`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo comprobar el pago de prueba.',
            en: 'Could not check the test payment.',
          }),
        });
      }
    } finally {
      setBusyAction(false);
    }
  };

  const modeLabel = (mode: HardwareExecutionMode): string => {
    if (mode === 'simulated') return t.hardware.badgeSimulated;
    if (mode === 'physical') return t.hardware.badgePhysical;
    if (mode === 'browser_fallback') return t.hardware.badgeBrowser;
    return t.hardware.badgeUnavailable;
  };

  const kindLabel = (kind: HardwareDeviceKind): string => {
    if (kind === 'barcode_scanner') return t.hardware.kindScanner;
    if (kind === 'receipt_printer') return t.hardware.kindPrinter;
    if (kind === 'cash_drawer') return t.hardware.kindDrawer;
    return t.hardware.kindPayment;
  };

  const drawerStateText =
    drawerState === 'open_simulated'
      ? t.hardware.drawerStateOpenSim
      : drawerState === 'closed'
        ? t.hardware.drawerStateClosed
        : t.hardware.drawerStateUnknown;

  const missingDeps =
    snapshot?.runtime.missingDesktopDependencies ?? clientRuntime.missingDesktopDependencies;

  const summary = snapshot?.summary ?? {
    totalRegisteredAdapters: 0,
    simulatedCount: 0,
    browserFallbackCount: 0,
    physicallyConnectedCount: 0,
    physicallyTestedCount: 0,
    awaitingPhysicalHardwareCount: 4,
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t.hardware.title}</h2>
          <p className="text-sm text-ink-muted">{t.hardware.subtitle}</p>
          <p className="mt-1 text-xs font-mono text-ink-muted">
            {t.hardware.lastSyncedLabel}:{' '}
            <strong className="text-ink">
              {lastSyncedAt ? formatDateTime(lastSyncedAt, locale) : t.hardware.lastSyncedNever}
            </strong>
          </p>
        </div>
        {isAuthenticated ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadSnapshot()}
          >
            {t.hardware.refreshButton}
          </Button>
        ) : null}
      </div>

      {!isAuthenticated ? <ToastNotice tone="info" message={t.hardware.signInNotice} /> : null}

      {isAuthenticated && (!isOnline || !serverReachable) ? (
        <div
          role="status"
          className="rounded-[12px] border border-status-warn/35 bg-status-warn-bg px-4 py-3 text-xs text-status-warn flex items-start gap-2.5"
        >
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold">{t.hardware.offlineBanner}</p>
            <p className="text-ink-muted">
              {t.hardware.lastSyncedLabel}:{' '}
              {lastSyncedAt ? formatDateTime(lastSyncedAt, locale) : t.hardware.lastSyncedNever}
            </p>
          </div>
        </div>
      ) : null}

      {notice ? (
        <ToastNotice tone={notice.tone} message={notice.message} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Strict Simulated vs. Physical Separation Banner */}
      <div className="rounded-[12px] border border-highlight-border bg-highlight-soft px-4 py-3 text-xs text-highlight-ink flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-brand" aria-hidden="true" />
        <span>
          {isProdClient ? t.hardware.productionSimDisabledNotice : t.hardware.separationBanner}
        </span>
      </div>

      {/* Summary Status KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-[12px] border border-brand bg-brand text-highlight rf-brand-shadow p-4">
          <p className="text-xs text-highlight/85 font-semibold">{t.hardware.summarySimulated}</p>
          <p className="mt-1.5 font-heading text-2xl font-bold rf-tabular text-highlight">
            {summary.simulatedCount}
          </p>
        </div>
        <div className="rounded-[12px] border border-line bg-surface rf-card-shadow p-4">
          <p className="text-xs text-ink-muted font-semibold">
            {t.hardware.summaryPhysicalConnected}
          </p>
          <p className="mt-1.5 font-heading text-2xl font-bold rf-tabular text-ink">
            {summary.physicallyConnectedCount}
          </p>
        </div>
        <div className="rounded-[12px] border border-highlight-border bg-highlight text-brand rf-card-shadow p-4">
          <p className="text-xs text-brand/85 font-semibold">{t.hardware.summaryPhysicalTested}</p>
          <p className="mt-1.5 font-heading text-2xl font-bold rf-tabular text-brand">
            {summary.physicallyTestedCount}
          </p>
        </div>
        <div className="rounded-[12px] border border-line bg-surface rf-card-shadow p-4">
          <p className="text-xs text-ink-muted font-semibold">{t.hardware.summaryAwaitingHardware}</p>
          <p className="mt-1.5 font-heading text-2xl font-bold rf-tabular text-status-warn">
            {summary.awaitingPhysicalHardwareCount}
          </p>
        </div>
      </div>

      {/* Adapter Inventory Status Table */}
      {snapshot && snapshot.devices.length > 0 ? (
        <Card
          title={t.hardware.deviceTableTitle}
          subtitle={t.hardware.deviceTableSubtitle}
          padded={false}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-line bg-surface-subtle text-ink-muted">
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colDevice}</th>
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colType}</th>
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colModel}</th>
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colMode}</th>
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colPhysical}</th>
                  <th className="py-2.5 px-4 font-semibold">{t.hardware.colStatus}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {snapshot.devices.map((device) => (
                  <tr key={device.deviceId} className="hover:bg-surface-subtle/60">
                    <td className="py-3 px-4">
                      <p className="font-semibold text-ink">{device.label}</p>
                    </td>
                    <td className="py-3 px-4 text-ink-muted whitespace-nowrap">
                      {kindLabel(device.kind)}
                    </td>
                    <td className="py-3 px-4 text-ink-muted">
                      {device.manufacturer || device.model
                        ? [device.manufacturer, device.model].filter(Boolean).join(' ')
                        : t.hardware.modelPending}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          device.isSimulated
                            ? 'text-brand'
                            : device.mode === 'browser_fallback'
                              ? 'text-ink'
                              : 'text-ink-muted'
                        }`}
                      >
                        {modeLabel(device.mode)}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={
                          device.physicallyConnected && device.testedOnPhysicalHardware
                            ? 'font-semibold text-status-ok'
                            : 'text-status-warn font-medium'
                        }
                      >
                        {device.physicallyConnected && device.testedOnPhysicalHardware
                          ? t.hardware.physicalYes
                          : t.hardware.physicalNo}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={
                          device.status === 'ready'
                            ? 'text-status-ok font-semibold'
                            : 'text-status-warn font-semibold'
                        }
                      >
                        {device.status === 'ready'
                          ? locale === 'es'
                            ? 'Listo'
                            : 'Ready'
                          : locale === 'es'
                            ? 'No conectado'
                            : 'Not connected'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {/* Two-Column Interactive Simulators & Runtime Diagnostics */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 space-y-6">
          {/* 1. USB HID Barcode Scanner */}
          <Card title={t.hardware.scannerTitle} subtitle={t.hardware.scannerSubtitle}>
            <div className="space-y-4">
              <TextField
                id="rf-hw-normal-field"
                label={t.hardware.scannerNormalFieldLabel}
                placeholder={t.hardware.scannerNormalFieldPlaceholder}
                value={normalFieldValue}
                onChange={(e) => setNormalFieldValue(e.target.value)}
              />

              {!isProdClient ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<ScanBarcode className="w-4 h-4" />}
                      onClick={() => runSimulatedScan('8412345678905')}
                    >
                      {t.hardware.scannerSimButton}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => runSimulatedScan('96385074')}
                    >
                      {t.hardware.scannerSimEan8Button}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => runSimulatedScan('8412345678900')}
                    >
                      {t.hardware.scannerSimInvalidButton}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => runSimulatedScan('8499999999992')}
                    >
                      {t.hardware.scannerSimUnknownButton}
                    </Button>
                  </div>

                  <form onSubmit={handleCustomScanSubmit} className="flex items-end gap-2">
                    <div className="flex-1 min-w-0">
                      <TextField
                        id="rf-hw-custom-scan"
                        label={t.hardware.scannerCustomLabel}
                        placeholder={t.hardware.scannerCustomPlaceholder}
                        value={customBarcodeInput}
                        onChange={(e) => setCustomBarcodeInput(e.target.value)}
                      />
                    </div>
                    <Button type="submit" size="sm" variant="primary" disabled={!customBarcodeInput.trim()}>
                      {t.hardware.scannerCustomButton}
                    </Button>
                  </form>
                </>
              ) : (
                <p className="text-xs text-ink-muted">{t.hardware.productionSimDisabledNotice}</p>
              )}

              <div className="rounded-[10px] border border-line bg-surface-subtle p-3 text-xs space-y-1">
                <p className="font-semibold text-ink">{t.hardware.scannerLastEventLabel}</p>
                {lastScanEvent ? (
                  <div className="text-[11px] text-ink-muted space-y-0.5">
                    <p>
                      {locale === 'es' ? 'Código: ' : 'Code: '}
                      <strong className="font-mono text-ink">
                        {lastScanEvent.normalizedValue || lastScanEvent.rawValue}
                      </strong>{' '}
                      ·{' '}
                      {lastScanEvent.validation.valid
                        ? locale === 'es'
                          ? 'Válido'
                          : 'Valid'
                        : locale === 'es'
                          ? 'No válido'
                          : 'Invalid'}
                    </p>
                  </div>
                ) : (
                  <p className="text-ink-muted">{t.hardware.scannerNoEvents}</p>
                )}
              </div>
            </div>
          </Card>

          {/* 3. Standalone Cash Drawer Simulator */}
          <Card title={t.hardware.drawerTitle} subtitle={t.hardware.drawerSubtitle}>
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-[10px] border border-line bg-surface-subtle px-3.5 py-2.5 text-xs">
                <span className="text-ink-muted font-medium">{t.hardware.drawerStateLabel}</span>
                <span
                  className={`font-semibold font-mono ${
                    drawerState === 'open_simulated'
                      ? 'text-brand'
                      : drawerState === 'closed'
                        ? 'text-status-ok'
                        : 'text-status-warn'
                  }`}
                >
                  {drawerStateText}
                </span>
              </div>

              {!canManageManualDrawer && isAuthenticated ? (
                <p className="text-xs text-ink-muted">{t.hardware.drawerRequiresManagerNote}</p>
              ) : null}

              {!serverControlsAvailable && isAuthenticated ? (
                <p className="text-xs text-status-warn">{t.hardware.serverOfflineControlsHint}</p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {canManageManualDrawer ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!serverControlsAvailable || busyAction}
                    icon={<Archive className="w-4 h-4" />}
                    onClick={() => void handleCashDrawerCommand('open_pulse')}
                  >
                    {t.hardware.drawerCmdOpen}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!serverControlsAvailable || busyAction}
                  onClick={() => void handleCashDrawerCommand('status_query')}
                >
                  {t.hardware.drawerCmdQuery}
                </Button>
                {canManageManualDrawer && !isProdClient ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!serverControlsAvailable || busyAction}
                    onClick={() => void handleCashDrawerCommand('close_simulated')}
                  >
                    {t.hardware.drawerCmdClose}
                  </Button>
                ) : null}
              </div>

              <div className="rounded-[10px] border border-line bg-surface-subtle p-3 text-xs space-y-2">
                <p className="font-semibold text-ink">{t.hardware.drawerHistoryLabel}</p>
                {drawerHistory.length > 0 ? (
                  <ul className="divide-y divide-line text-[11px] text-ink-muted">
                    {drawerHistory.slice(0, 5).map((cmd) => (
                      <li key={cmd.commandId} className="py-1.5 flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-ink">
                          {cmd.command === 'open_pulse'
                            ? locale === 'es'
                              ? 'Apertura del cajón'
                              : 'Drawer opened'
                            : cmd.command === 'close_simulated'
                              ? locale === 'es'
                                ? 'Cierre (prueba)'
                                : 'Drawer closed (test)'
                              : locale === 'es'
                                ? 'Consulta de estado'
                                : 'Status check'}
                        </span>
                        <span className="shrink-0">{modeLabel(cmd.mode)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-ink-muted">{t.hardware.drawerNoCommands}</p>
                )}
              </div>
            </div>
          </Card>

          {/* Runtime & Security Policy */}
          <Card title={t.hardware.runtimeTitle}>
            <dl className="divide-y divide-line text-sm">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-ink-muted flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                  <span>{t.hardware.runtimeModeLabel}</span>
                </dt>
                <dd className="font-semibold text-ink text-right">
                  {clientRuntime.tauriSupported
                    ? t.hardware.runtimeTauriValue
                    : t.hardware.runtimeWebValue}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-ink-muted">{t.hardware.hostPlatformLabel}</dt>
                <dd className="font-mono text-xs text-ink">
                  {snapshot?.runtime.hostPlatform ?? clientRuntime.hostPlatform}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-ink-muted">{t.hardware.physicalTestedLabel}</dt>
                <dd className="font-semibold text-status-warn text-right">
                  {snapshot?.runtime.physicalHardwareTested
                    ? t.hardware.physicalTestedYes
                    : t.hardware.physicalTestedNo}
                </dd>
              </div>
            </dl>

            {missingDeps.length > 0 ? (
              <div className="mt-4 pt-3 border-t border-line space-y-1.5">
                <p className="text-xs font-semibold text-ink">{t.hardware.missingDepsTitle}</p>
                <p className="text-xs text-ink-muted leading-relaxed">
                  {locale === 'es'
                    ? 'Para conectar una impresora térmica o un cajón portamonedas físico, usa la aplicación de escritorio en un ordenador con el dispositivo conectado.'
                    : 'To connect a physical receipt printer or cash drawer, run the desktop app on a computer with the device connected.'}
                </p>
              </div>
            ) : null}

            <div className="mt-4 pt-3 border-t border-line flex items-start gap-2.5 text-xs text-ink-muted leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-status-ok shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold text-ink mb-0.5">{t.hardware.securityTitle}</p>
                <p>{t.hardware.securityBody}</p>
              </div>
            </div>
          </Card>
        </div>

        <div className="lg:col-span-6 space-y-6">
          {/* 2. Thermal Receipt Printer & ESC/POS Print Preview */}
          <Card title={t.hardware.printerTitle} subtitle={t.hardware.printerSubtitle}>
            <div className="space-y-4">
              {snapshot && snapshot.printers.length > 0 ? (
                <>
                  <div>
                    <label
                      htmlFor="rf-hw-printer-select"
                      className="block text-xs font-semibold text-ink mb-1.5"
                    >
                      {t.hardware.printerAdapterLabel}
                    </label>
                    <select
                      id="rf-hw-printer-select"
                      value={selectedPrinterId}
                      onChange={(e) => void handleSelectPrinterAdapter(e.target.value)}
                      className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      {snapshot.printers.map((printer) => (
                        <option key={printer.adapterId} value={printer.adapterId}>
                          {printer.label} [{modeLabel(printer.mode)}]
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedPrinter ? (
                    <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">{selectedPrinter.label}</span>
                        <span
                          className={`font-semibold ${
                            selectedPrinter.available ? 'text-status-ok' : 'text-status-warn'
                          }`}
                        >
                          {modeLabel(selectedPrinter.mode)}
                        </span>
                      </div>
                      <p className="text-[11px] text-ink-muted">
                        {locale === 'es'
                          ? `Impresión de tickets: ${selectedPrinter.supportsEscPos ? 'Sí' : 'No'} · Cajón portamonedas: ${selectedPrinter.supportsCashDrawerKick ? 'Compatible' : 'No disponible'} · Conexión física: ${selectedPrinter.physicallyConnected ? 'Conectada' : 'Sin conectar'}`
                          : `Receipt printing: ${selectedPrinter.supportsEscPos ? 'Yes' : 'No'} · Cash drawer: ${selectedPrinter.supportsCashDrawerKick ? 'Supported' : 'Unavailable'} · Physical device: ${selectedPrinter.physicallyConnected ? 'Connected' : 'Not connected'}`}
                      </p>
                    </div>
                  ) : null}

                  {isSimulatedPrinterSelected && serverControlsAvailable ? (
                    <div>
                      <label
                        htmlFor="rf-hw-printer-fault"
                        className="block text-xs font-semibold text-ink mb-1.5"
                      >
                        {t.hardware.printerFaultTestLabel}
                      </label>
                      <select
                        id="rf-hw-printer-fault"
                        value={simulateFault}
                        onChange={(e) => setSimulateFault(e.target.value as SimulatedFaultOption)}
                        className="w-full min-h-10 rounded-[10px] border border-line bg-surface px-3 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        <option value="ready">{t.hardware.printerFaultReady}</option>
                        <option value="paper_out">{t.hardware.printerFaultPaperOut}</option>
                        <option value="offline">{t.hardware.printerFaultOffline}</option>
                        <option value="driver_error">{t.hardware.printerFaultDriver}</option>
                      </select>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    {serverControlsAvailable ? (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busyAction}
                        icon={<Printer className="w-4 h-4" />}
                        onClick={() => void handleTestPrint()}
                      >
                        {t.hardware.printerTestButton}
                      </Button>
                    ) : null}
                    <Button
                      variant={serverControlsAvailable ? 'secondary' : 'primary'}
                      size="sm"
                      disabled={busyAction}
                      icon={<Eye className="w-4 h-4" />}
                      onClick={() => void handleBrowserPrintPreview()}
                    >
                      {t.hardware.printerBrowserPreviewButton}
                    </Button>
                  </div>

                  {!serverControlsAvailable && isAuthenticated ? (
                    <p className="text-xs text-ink-muted">{t.hardware.serverOfflineControlsHint}</p>
                  ) : null}

                  {lastPrintResult?.escPosPreviewText ? (
                    <div className="space-y-1.5">
                      <p className="text-xs font-semibold text-ink">
                        {t.hardware.printerPreviewLabel}
                      </p>
                      <pre className="rounded-[10px] border border-line bg-brand-deep text-highlight p-3.5 text-[11px] font-mono overflow-x-auto leading-snug">
                        {lastPrintResult.escPosPreviewText}
                      </pre>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-ink-muted">{t.hardware.signInNotice}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyAction}
                    icon={<Eye className="w-4 h-4" />}
                    onClick={() => void handleBrowserPrintPreview()}
                  >
                    {t.hardware.printerBrowserPreviewButton}
                  </Button>
                </div>
              )}
            </div>
          </Card>

          {/* 4. Generic Bank Payment Terminal & Outcome Simulator */}
          <Card title={t.hardware.paymentTitle} subtitle={t.hardware.paymentSubtitle}>
            <div className="space-y-4 text-xs">
              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-line bg-surface-subtle p-3">
                <div className="flex items-center gap-2 min-w-0">
                  <CreditCard className="w-4 h-4 text-brand shrink-0" aria-hidden="true" />
                  <span className="font-semibold text-ink truncate">
                    {snapshot?.paymentTerminal.providerName ??
                      (locale === 'es' ? 'Datáfono externo' : 'External card terminal')}
                  </span>
                </div>
                <span className="font-semibold text-status-warn shrink-0">
                  {t.hardware.badgeBankSdkPending}
                </span>
              </div>

              <div className="flex items-center justify-between px-1">
                <span className="text-ink-muted">{t.hardware.paymentCredentialsLabel}</span>
                <span className="font-semibold text-ink flex items-center gap-1">
                  {snapshot?.paymentTerminal.credentialsConfigured ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-status-ok" />
                      {t.hardware.paymentConfiguredYes}
                    </>
                  ) : (
                    t.hardware.paymentConfiguredNo
                  )}
                </span>
              </div>

              <div className="rounded-[10px] border border-status-warn/35 bg-status-warn-bg p-3 text-status-warn space-y-1">
                <p className="font-semibold">{t.hardware.paymentDisclaimerTitle}</p>
                <p className="leading-relaxed">
                  {locale === 'es'
                    ? 'Todavía no hay un datáfono físico conectado a esta caja. Las pruebas de abajo se ejecutan en modo de prueba.'
                    : 'No physical card terminal is connected to this register yet. The tests below run in test mode.'}
                </p>
              </div>

              {/* Interactive Outcome Simulator (Development Only, Online Only) */}
              {!isProdClient ? (
                <div className="pt-3 border-t border-line space-y-3">
                  <div className="flex items-center gap-2">
                    <Terminal className="w-4 h-4 text-brand" aria-hidden="true" />
                    <p className="font-semibold text-ink">{t.hardware.paymentSimSectionTitle}</p>
                  </div>

                  {!serverControlsAvailable && isAuthenticated ? (
                    <p className="text-xs text-status-warn">
                      {t.hardware.serverOfflineControlsHint}
                    </p>
                  ) : null}

                  <TextField
                    id="rf-hw-sim-amount"
                    label={t.hardware.paymentSimAmountLabel}
                    value={simAmountRaw}
                    onChange={(e) => setSimAmountRaw(e.target.value)}
                    inputMode="decimal"
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!serverControlsAvailable || busyAction}
                      icon={<CheckCircle2 className="w-4 h-4" />}
                      onClick={() => void handleSimulatePayment('approved')}
                    >
                      {t.hardware.paymentSimApproved}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!serverControlsAvailable || busyAction}
                      icon={<XCircle className="w-4 h-4" />}
                      onClick={() => void handleSimulatePayment('declined')}
                    >
                      {t.hardware.paymentSimDeclined}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!serverControlsAvailable || busyAction}
                      onClick={() => void handleSimulatePayment('cancelled')}
                    >
                      {t.hardware.paymentSimCancelled}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!serverControlsAvailable || busyAction}
                      icon={<AlertTriangle className="w-4 h-4" />}
                      onClick={() => void handleSimulatePayment('timeout')}
                    >
                      {t.hardware.paymentSimTimeout}
                    </Button>
                  </div>

                  <div className="rounded-[10px] border border-line bg-surface-subtle p-3 space-y-2">
                    <p className="font-semibold text-ink">{t.hardware.paymentSimLastResult}</p>
                    {lastPaymentSim ? (
                      <div className="space-y-2">
                        <div className="text-[11px] text-ink-muted space-y-0.5">
                          <p>
                            {locale === 'es' ? 'Estado: ' : 'Status: '}
                            <strong
                              className={
                                lastPaymentSim.status === 'approved'
                                  ? 'text-status-ok'
                                  : lastPaymentSim.status === 'unknown' ||
                                      lastPaymentSim.status === 'pending'
                                    ? 'text-status-warn'
                                    : 'text-status-danger'
                              }
                            >
                              {t.pos[`paymentStatus_${lastPaymentSim.status}`]}
                            </strong>{' '}
                            · <span className="font-mono rf-tabular">{formatEurCents(lastPaymentSim.amountCents, locale)}</span> ·{' '}
                            {t.hardware.badgeSimulated}
                          </p>
                          <p>
                            {t.sales.receiptRefLabel}:{' '}
                            <strong className="font-mono text-ink">
                              {lastPaymentSim.providerReference}
                            </strong>
                          </p>
                          {lastPaymentSim.failureReason ? (
                            <p className="text-ink">
                              {formatUserError(new Error(lastPaymentSim.failureReason), locale)}
                            </p>
                          ) : null}
                        </div>

                        {lastPaymentSim.status === 'unknown' ||
                        lastPaymentSim.status === 'pending' ? (
                          <div className="flex flex-wrap gap-2 pt-1">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={!serverControlsAvailable || busyAction}
                              onClick={() => void handleFollowUpPaymentSim('query_status')}
                            >
                              {t.hardware.paymentSimQuery}
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={!serverControlsAvailable || busyAction}
                              onClick={() =>
                                void handleFollowUpPaymentSim('query_status', 'approved')
                              }
                            >
                              {t.hardware.paymentSimReconcileApproved}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!serverControlsAvailable || busyAction}
                              onClick={() => void handleFollowUpPaymentSim('cancel')}
                            >
                              {t.hardware.paymentSimCancel}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-ink-muted">{t.hardware.paymentSimNoResult}</p>
                    )}
                  </div>
                </div>
              ) : (
                <p className="pt-2 border-t border-line text-xs text-ink-muted">
                  {t.hardware.productionSimDisabledNotice}
                </p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

import type { LocalDeviceRegistrationRecord } from '../../shared/types.ts';
import type {
  CachedHardwareSnapshotRecord,
  DesktopRuntimeDiagnostics,
  HardwareDeviceDescriptor,
  HardwareSystemSnapshot,
  PrinterAvailabilityCheck,
} from '../../shared/hardware/types.ts';

export interface OfflineHardwareDiagnosticsResult {
  snapshot: HardwareSystemSnapshot;
  isOfflineFallback: boolean;
  lastSyncedAt: string | null;
}

/**
 * Builds a truthful, usable hardware diagnostics snapshot when the backend server is
 * unreachable or the workstation is offline.
 *
 * - Keeps locally available devices visible (USB HID scanner, Browser Print Preview, Tauri bridge).
 * - Marks server-dependent adapters as offline/unavailable rather than hiding the UI or
 *   claiming an authentication error.
 * - Excludes simulated hardware descriptors in production builds.
 */
export function buildOfflineHardwareSnapshot(options: {
  cached: CachedHardwareSnapshotRecord | null;
  clientRuntime: DesktopRuntimeDiagnostics;
  isProduction: boolean;
  deviceRegistration?: LocalDeviceRegistrationRecord | null;
}): OfflineHardwareDiagnosticsResult {
  const { cached, clientRuntime, isProduction, deviceRegistration } = options;
  const now = new Date().toISOString();
  const base = cached?.snapshot ?? null;

  const browserPrinterCheck: PrinterAvailabilityCheck = {
    adapterId: 'browser_print_preview',
    label: 'Browser Receipt Preview / System Print Dialog',
    manufacturer: null,
    model: null,
    mode: 'browser_fallback',
    isSimulated: false,
    physicallyConnected: false,
    available: true,
    status: 'ready',
    testedOnPhysicalHardware: false,
    supportsEscPos: false,
    supportsCashDrawerKick: false,
    windowsDriverName: null,
    faultCode: null,
    message:
      'Available locally while offline via the browser print dialog (no direct RJ11 cash drawer pulse).',
    checkedAt: now,
  };

  // Preserve cached server printers for visibility, clearly flagged as offline/unavailable
  const cachedServerPrinters: PrinterAvailabilityCheck[] = (base?.printers ?? [])
    .filter((p) => !(isProduction && p.isSimulated))
    .map((p) => ({
      ...p,
      available: false,
      status: 'unavailable',
      faultCode: 'DRIVER_UNAVAILABLE',
      message: 'Backend server unreachable (Offline mode). Cached status shown; server ESC/POS printing disabled until reconnected.',
      checkedAt: now,
    }));

  const printers: PrinterAvailabilityCheck[] = [
    browserPrinterCheck,
    ...cachedServerPrinters.filter((p) => p.adapterId !== 'browser_print_preview'),
  ];

  const cachedServerDrawers = (base?.cashDrawers ?? [])
    .filter((d) => !(isProduction && d.isSimulated))
    .map((d) => ({
      ...d,
      status: 'unavailable' as const,
      message: 'Backend server unreachable (Offline mode). Remote cash drawer commands unavailable.',
      checkedAt: now,
    }));

  const localDevices: HardwareDeviceDescriptor[] = [
    {
      deviceId: 'usb_keyboard_wedge_scanner',
      kind: 'barcode_scanner',
      label: 'USB HID Keyboard-Wedge Barcode Scanner (Local)',
      manufacturer: deviceRegistration?.scannerManufacturer ?? null,
      model: deviceRegistration?.scannerModel ?? null,
      mode: 'browser_fallback',
      status: 'ready',
      isSimulated: false,
      physicallyConnected: false,
      testedOnPhysicalHardware: false,
      supportsCashDrawerKick: false,
      reason:
        'Active locally in browser while offline via rapid keystroke burst capture with GS1 validation.',
      capabilities: [
        'rapid_burst_detection',
        'editable_field_isolation',
        'ean13_ean8_upca_validation',
      ],
    },
    {
      deviceId: 'browser_print_preview',
      kind: 'receipt_printer',
      label: browserPrinterCheck.label,
      manufacturer: null,
      model: null,
      mode: 'browser_fallback',
      status: 'ready',
      isSimulated: false,
      physicallyConnected: false,
      testedOnPhysicalHardware: false,
      supportsCashDrawerKick: false,
      reason: browserPrinterCheck.message,
      capabilities: ['browser_print_dialog'],
    },
  ];

  // Merge cached server-side devices (excluding duplicates and excluding dev simulators in prod)
  const localIds = new Set(localDevices.map((d) => d.deviceId));
  const mergedServerDevices: HardwareDeviceDescriptor[] = (base?.devices ?? [])
    .filter((d) => !localIds.has(d.deviceId))
    .filter((d) => !(isProduction && d.isSimulated))
    .map((d) => ({
      ...d,
      status: 'unavailable',
      reason: `Offline (server unreachable). Last cached state: ${d.status}.`,
    }));

  const devices = [...localDevices, ...mergedServerDevices];

  const paymentTerminal = base?.paymentTerminal
    ? {
        ...base.paymentTerminal,
        status: 'unavailable' as const,
        bankDependencyNotice:
          'Offline mode: backend payment services are unreachable. Card terminal actions require server connectivity.',
      }
    : {
        providerId: 'generic_bank_terminal',
        providerName: 'External Bank Terminal (Generic Provider Interface)',
        manufacturer: deviceRegistration?.cardTerminalManufacturer ?? null,
        model: deviceRegistration?.cardTerminalModel ?? null,
        mode: 'unavailable' as const,
        status: 'unavailable' as const,
        isSimulated: false,
        physicallyConnected: false,
        testedOnPhysicalHardware: false,
        requiresProviderSdk: true,
        credentialsConfigured: false,
        serverSideCredentialsOnly: true as const,
        bankDependencyNotice:
          'Offline mode: backend server unreachable. Payment terminal credentials remain server-side only.',
        supportedOperations: ['request', 'status', 'cancel', 'reconcile'] as Array<
          'request' | 'status' | 'cancel' | 'reconcile'
        >,
      };

  const snapshot: HardwareSystemSnapshot = {
    runtime: base?.runtime ?? clientRuntime,
    summary: {
      totalRegisteredAdapters: devices.length,
      simulatedCount: devices.filter((d) => d.isSimulated).length,
      browserFallbackCount: devices.filter((d) => d.mode === 'browser_fallback').length,
      physicallyConnectedCount: devices.filter((d) => d.physicallyConnected).length,
      physicallyTestedCount: devices.filter((d) => d.testedOnPhysicalHardware).length,
      awaitingPhysicalHardwareCount: 4,
    },
    devices,
    printers,
    cashDrawers: cachedServerDrawers,
    paymentTerminal,
    securityPolicy: {
      authenticatedClientsOnly: true,
      trustedClientHeaderRequired: 'X-RetailFlow-Client',
      unrestrictedLanEndpointsExposed: false,
      credentialsStoredServerSideOnly: true,
    },
    inspectedAt: cached?.cachedAt ?? now,
  };

  return {
    snapshot,
    isOfflineFallback: true,
    lastSyncedAt: cached?.cachedAt ?? null,
  };
}

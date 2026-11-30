import crypto from 'crypto';
import { DomainConflictError } from '../../db/inventory-repositories.ts';
import type {
  CashDrawerCommandType,
  CashDrawerKickResult,
  CashDrawerStatusCheck,
  DesktopRuntimeDiagnostics,
  HardwareDeviceDescriptor,
  HardwareStatusSummary,
  HardwareSystemSnapshot,
  PrinterAvailabilityCheck,
  PrinterFaultCode,
  PrintJobResult,
  ReceiptDocument,
} from '../../shared/hardware/types.ts';
import {
  bytesToHex,
  encodeCashDrawerPulse,
  encodeEscPosReceipt,
  formatEscPosPreviewText,
} from '../../shared/hardware/escpos.ts';
import { buildPaymentTerminalDiagnostics } from './payment-provider.ts';
import {
  PrinterBackedCashDrawerAdapter,
  SimulatedCashDrawerAdapter,
  type CashDrawerAdapter,
} from './cash-drawer-service.ts';

export interface ServerReceiptPrinterAdapter {
  readonly adapterId: string;
  readonly label: string;
  readonly manufacturer: string | null;
  readonly model: string | null;
  readonly isSimulated: boolean;
  readonly physicallyConnected: boolean;
  readonly testedOnPhysicalHardware: boolean;
  readonly supportsEscPos: boolean;
  readonly supportsCashDrawerKick: boolean;
  checkAvailability(): Promise<PrinterAvailabilityCheck>;
  printReceipt(receipt: ReceiptDocument): Promise<PrintJobResult>;
  triggerCashDrawer(reason: string): Promise<CashDrawerKickResult>;
}

export type SimulatedPrinterState = 'ready' | 'paper_out' | 'offline' | 'driver_error';

const SAFE_WINDOWS_PRINTER_NAME_RE = /^[A-Za-z0-9 _().\-/:]{1,120}$/;

/**
 * Windows Installed Thermal Printer / Raw ESC/POS Spooler Adapter.
 *
 * Environment discipline:
 * - Only reports Windows printer driver support when actually executing on `win32` with
 *   a validated server-configured printer name (`HARDWARE_WINDOWS_PRINTER_NAME`) and native
 *   spooler bridge enabled.
 * - On Linux containers (such as the current cloud build environment), explicitly reports
 *   `status: 'unavailable'` with `DRIVER_UNAVAILABLE` rather than simulating success.
 * - Manufacturer and model remain `null` until actual hardware is purchased and assigned.
 */
export class WindowsDriverPrinterAdapter implements ServerReceiptPrinterAdapter {
  readonly adapterId = 'windows_thermal_printer';
  readonly label = 'Windows Thermal Receipt Printer (Win32 Driver / ESC/POS)';
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated = false;
  readonly physicallyConnected = false;
  readonly testedOnPhysicalHardware = false;
  readonly supportsEscPos = true;
  readonly supportsCashDrawerKick: boolean;

  private readonly hostPlatform: string;
  private readonly configuredPrinterName: string | null;
  private readonly rawSpoolerBridgeAvailable: boolean;

  constructor(options: {
    hostPlatform?: string;
    configuredPrinterName?: string | null;
    rawSpoolerBridgeAvailable?: boolean;
    supportsCashDrawerKick?: boolean;
  } = {}) {
    this.hostPlatform = options.hostPlatform ?? process.platform;
    const rawName =
      options.configuredPrinterName !== undefined
        ? options.configuredPrinterName
        : (process.env.HARDWARE_WINDOWS_PRINTER_NAME?.trim() || null);
    this.configuredPrinterName =
      rawName && SAFE_WINDOWS_PRINTER_NAME_RE.test(rawName) ? rawName : null;
    this.rawSpoolerBridgeAvailable = Boolean(options.rawSpoolerBridgeAvailable);
    this.supportsCashDrawerKick =
      options.supportsCashDrawerKick ??
      (this.hostPlatform === 'win32' &&
        Boolean(this.configuredPrinterName) &&
        this.rawSpoolerBridgeAvailable);
  }

  async checkAvailability(): Promise<PrinterAvailabilityCheck> {
    const checkedAt = new Date().toISOString();

    if (this.hostPlatform !== 'win32') {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: this.manufacturer,
        model: this.model,
        mode: 'unavailable',
        isSimulated: false,
        physicallyConnected: false,
        available: false,
        status: 'unavailable',
        testedOnPhysicalHardware: false,
        supportsEscPos: true,
        supportsCashDrawerKick: false,
        windowsDriverName: this.configuredPrinterName,
        faultCode: 'DRIVER_UNAVAILABLE',
        message: `Host OS is "${this.hostPlatform}". Windows installed printer drivers require a Windows workstation (or Tauri 2 Windows desktop build).`,
        checkedAt,
      };
    }

    if (!this.configuredPrinterName) {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: this.manufacturer,
        model: this.model,
        mode: 'physical',
        isSimulated: false,
        physicallyConnected: false,
        available: false,
        status: 'unconfigured',
        testedOnPhysicalHardware: false,
        supportsEscPos: true,
        supportsCashDrawerKick: false,
        windowsDriverName: null,
        faultCode: 'DRIVER_UNAVAILABLE',
        message:
          'No Windows printer name configured on server (set HARDWARE_WINDOWS_PRINTER_NAME).',
        checkedAt,
      };
    }

    if (!this.rawSpoolerBridgeAvailable) {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: this.manufacturer,
        model: this.model,
        mode: 'physical',
        isSimulated: false,
        physicallyConnected: false,
        available: false,
        status: 'unavailable',
        testedOnPhysicalHardware: false,
        supportsEscPos: true,
        supportsCashDrawerKick: false,
        windowsDriverName: this.configuredPrinterName,
        faultCode: 'DRIVER_UNAVAILABLE',
        message:
          'Native Windows Print Spooler (`winspool.drv` via Tauri Rust bridge) is not initialized in this runtime.',
        checkedAt,
      };
    }

    return {
      adapterId: this.adapterId,
      label: this.label,
      manufacturer: this.manufacturer,
      model: this.model,
      mode: 'physical',
      isSimulated: false,
      physicallyConnected: true,
      available: true,
      status: 'ready',
      testedOnPhysicalHardware: this.testedOnPhysicalHardware,
      supportsEscPos: true,
      supportsCashDrawerKick: this.supportsCashDrawerKick,
      windowsDriverName: this.configuredPrinterName,
      faultCode: null,
      message: `Windows printer "${this.configuredPrinterName}" ready via native spooler bridge.`,
      checkedAt,
    };
  }

  async printReceipt(receipt: ReceiptDocument): Promise<PrintJobResult> {
    const check = await this.checkAvailability();
    const jobId = `WIN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    return {
      ok: false,
      jobId,
      adapterId: this.adapterId,
      mode: check.mode,
      isSimulated: false,
      testedOnPhysicalHardware: false,
      bytesWritten: 0,
      escPosPreviewText: formatEscPosPreviewText(receipt),
      drawerTriggered: false,
      errorCode: check.faultCode ?? 'DRIVER_UNAVAILABLE',
      errorMessage: check.message,
      printedAt: new Date().toISOString(),
    };
  }

  async triggerCashDrawer(_reason: string): Promise<CashDrawerKickResult> {
    return {
      ok: false,
      adapterId: this.adapterId,
      mode: this.hostPlatform === 'win32' ? 'physical' : 'unavailable',
      isSimulated: false,
      testedOnPhysicalHardware: false,
      supported: false,
      errorCode: this.supportsCashDrawerKick ? 'PRINTER_UNAVAILABLE' : 'CASH_DRAWER_UNSUPPORTED',
      errorMessage:
        'Physical Windows ESC/POS cash drawer pulse requires a connected Windows thermal printer driver with RJ11/RJ12 kick support.',
      triggeredAt: new Date().toISOString(),
    };
  }
}

export interface RecordedSimulatedPrintJob {
  jobId: string;
  saleNumber: string;
  escPosBytes: Uint8Array;
  previewText: string;
  drawerTriggered: boolean;
  printedAt: string;
}

/**
 * Development & automated testing ONLY ESC/POS thermal receipt printer simulator.
 *
 * - Strictly blocked in `NODE_ENV === 'production'` unless explicitly opted-in by unit tests.
 * - Encodes genuine ESC/POS binary frames (`encodeEscPosReceipt`) so byte output can be inspected
 *   and verified without physical printer hardware.
 * - Supports deterministic fault injection (`ready | paper_out | offline | driver_error`).
 */
export class SimulatedEscPosPrinterAdapter implements ServerReceiptPrinterAdapter {
  readonly adapterId = 'dev_simulated_escpos_printer';
  readonly label = 'Simulated 80mm ESC/POS Thermal Printer (Development Only)';
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated = true;
  readonly physicallyConnected = false;
  readonly testedOnPhysicalHardware = false;
  readonly supportsEscPos = true;
  readonly supportsCashDrawerKick: boolean;

  private readonly allowInProduction: boolean;
  private simulatedState: SimulatedPrinterState = 'ready';
  private readonly jobHistory: RecordedSimulatedPrintJob[] = [];
  private drawerKickCount = 0;

  constructor(options: {
    allowInProduction?: boolean;
    supportsCashDrawerKick?: boolean;
    initialState?: SimulatedPrinterState;
  } = {}) {
    this.allowInProduction = Boolean(options.allowInProduction);
    this.supportsCashDrawerKick = options.supportsCashDrawerKick ?? true;
    this.simulatedState = options.initialState ?? 'ready';
  }

  private assertAllowed(): void {
    if (process.env.NODE_ENV === 'production' && !this.allowInProduction) {
      throw new DomainConflictError(
        'Simulated ESC/POS printer adapter is disabled in production.',
        'SIMULATOR_DISABLED_IN_PRODUCTION',
        403
      );
    }
  }

  setSimulatedState(next: SimulatedPrinterState): void {
    this.simulatedState = next;
  }

  getSimulatedState(): SimulatedPrinterState {
    return this.simulatedState;
  }

  getRecordedJobs(): readonly RecordedSimulatedPrintJob[] {
    return this.jobHistory;
  }

  getDrawerKickCount(): number {
    return this.drawerKickCount;
  }

  private faultForState(state: SimulatedPrinterState): {
    code: PrinterFaultCode | null;
    message: string;
  } {
    switch (state) {
      case 'ready':
        return {
          code: null,
          message:
            'Simulated 80mm ESC/POS printer ready (development simulator — not physical hardware).',
        };
      case 'paper_out':
        return {
          code: 'PAPER_OUT',
          message: 'Simulated printer fault: 80mm thermal paper roll is empty.',
        };
      case 'offline':
        return {
          code: 'PRINTER_OFFLINE',
          message: 'Simulated printer fault: thermal printer is offline or powered off.',
        };
      case 'driver_error':
        return {
          code: 'DRIVER_UNAVAILABLE',
          message: 'Simulated printer fault: spooler driver rejected ESC/POS payload.',
        };
    }
  }

  async checkAvailability(): Promise<PrinterAvailabilityCheck> {
    this.assertAllowed();
    const fault = this.faultForState(this.simulatedState);
    const available = this.simulatedState === 'ready';
    return {
      adapterId: this.adapterId,
      label: this.label,
      manufacturer: null,
      model: null,
      mode: 'simulated',
      isSimulated: true,
      physicallyConnected: false,
      available,
      status: available ? 'ready' : 'degraded',
      testedOnPhysicalHardware: false,
      supportsEscPos: true,
      supportsCashDrawerKick: this.supportsCashDrawerKick && available,
      windowsDriverName: null,
      faultCode: fault.code,
      message: fault.message,
      checkedAt: new Date().toISOString(),
    };
  }

  async printReceipt(
    receipt: ReceiptDocument,
    overrideFault?: SimulatedPrinterState
  ): Promise<PrintJobResult> {
    this.assertAllowed();
    const effectiveState = overrideFault ?? this.simulatedState;
    const now = new Date().toISOString();
    const jobId = `SIM-PRT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const previewText = formatEscPosPreviewText(receipt);

    if (effectiveState !== 'ready') {
      const fault = this.faultForState(effectiveState);
      return {
        ok: false,
        jobId,
        adapterId: this.adapterId,
        mode: 'simulated',
        isSimulated: true,
        testedOnPhysicalHardware: false,
        bytesWritten: 0,
        escPosPreviewText: previewText,
        drawerTriggered: false,
        errorCode: fault.code ?? 'PRINT_FAILED',
        errorMessage: fault.message,
        printedAt: now,
      };
    }

    const triggerDrawer = Boolean(receipt.openCashDrawer && this.supportsCashDrawerKick);
    const escPosBytes = encodeEscPosReceipt(receipt, {
      allowCashDrawerPulse: this.supportsCashDrawerKick,
    });

    if (triggerDrawer) {
      this.drawerKickCount += 1;
    }

    this.jobHistory.unshift({
      jobId,
      saleNumber: receipt.saleNumber,
      escPosBytes,
      previewText,
      drawerTriggered: triggerDrawer,
      printedAt: now,
    });
    if (this.jobHistory.length > 50) {
      this.jobHistory.pop();
    }

    return {
      ok: true,
      jobId,
      adapterId: this.adapterId,
      mode: 'simulated',
      isSimulated: true,
      testedOnPhysicalHardware: false,
      bytesWritten: escPosBytes.length,
      escPosPreviewText: previewText,
      escPosBytesHex: bytesToHex(escPosBytes.slice(0, 96)),
      drawerTriggered: triggerDrawer,
      errorCode: null,
      errorMessage: null,
      printedAt: now,
    };
  }

  async triggerCashDrawer(_reason: string): Promise<CashDrawerKickResult> {
    this.assertAllowed();
    const now = new Date().toISOString();

    if (!this.supportsCashDrawerKick) {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'simulated',
        isSimulated: true,
        testedOnPhysicalHardware: false,
        supported: false,
        command: 'open_pulse',
        errorCode: 'CASH_DRAWER_UNSUPPORTED',
        errorMessage: 'Active printer adapter does not support RJ11/RJ12 cash drawer kick.',
        triggeredAt: now,
      };
    }

    if (this.simulatedState !== 'ready') {
      const fault = this.faultForState(this.simulatedState);
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'simulated',
        isSimulated: true,
        testedOnPhysicalHardware: false,
        supported: true,
        command: 'open_pulse',
        errorCode: 'PRINTER_UNAVAILABLE',
        errorMessage: fault.message,
        triggeredAt: now,
      };
    }

    const pulse = encodeCashDrawerPulse(0, 25, 250);
    this.drawerKickCount += 1;
    return {
      ok: true,
      adapterId: this.adapterId,
      mode: 'simulated',
      isSimulated: true,
      testedOnPhysicalHardware: false,
      supported: true,
      command: 'open_pulse',
      drawerState: 'open_simulated',
      pulseBytesHex: bytesToHex(pulse),
      errorCode: null,
      errorMessage: null,
      triggeredAt: now,
    };
  }
}

export class HardwareDeviceRegistry {
  private readonly printers = new Map<string, ServerReceiptPrinterAdapter>();
  private readonly cashDrawers = new Map<string, CashDrawerAdapter>();
  private readonly simulatedPrinter: SimulatedEscPosPrinterAdapter | null;
  private readonly simulatedCashDrawer: SimulatedCashDrawerAdapter | null;
  private readonly hostPlatform: string;
  private readonly includeDevSimulators: boolean;

  constructor(options: {
    includeDevSimulators?: boolean;
    allowSimulatorsInProd?: boolean;
    hostPlatform?: string;
    simulatedDrawerSupported?: boolean;
  } = {}) {
    this.hostPlatform = options.hostPlatform ?? process.platform;
    const includeDev =
      options.includeDevSimulators ?? process.env.NODE_ENV !== 'production';
    this.includeDevSimulators = includeDev;

    const winPrinter = new WindowsDriverPrinterAdapter({ hostPlatform: this.hostPlatform });
    this.registerPrinter(winPrinter);
    this.registerCashDrawer(new PrinterBackedCashDrawerAdapter(winPrinter));

    if (includeDev) {
      this.simulatedPrinter = new SimulatedEscPosPrinterAdapter({
        allowInProduction: options.allowSimulatorsInProd,
        supportsCashDrawerKick: options.simulatedDrawerSupported ?? true,
      });
      this.registerPrinter(this.simulatedPrinter);

      this.simulatedCashDrawer = new SimulatedCashDrawerAdapter({
        allowInProduction: options.allowSimulatorsInProd,
        supported: options.simulatedDrawerSupported ?? true,
      });
      this.registerCashDrawer(this.simulatedCashDrawer);
    } else {
      this.simulatedPrinter = null;
      this.simulatedCashDrawer = null;
    }
  }

  registerPrinter(adapter: ServerReceiptPrinterAdapter): void {
    this.printers.set(adapter.adapterId, adapter);
  }

  registerCashDrawer(adapter: CashDrawerAdapter): void {
    this.cashDrawers.set(adapter.adapterId, adapter);
  }

  getSimulatedPrinter(): SimulatedEscPosPrinterAdapter | null {
    return this.simulatedPrinter;
  }

  getSimulatedCashDrawer(): SimulatedCashDrawerAdapter | null {
    return this.simulatedCashDrawer;
  }

  getPrinterAdapter(adapterId?: string): ServerReceiptPrinterAdapter {
    if (!adapterId) {
      const winAdapter = this.printers.get('windows_thermal_printer');
      if (this.hostPlatform === 'win32' && winAdapter) {
        return winAdapter;
      }
      if (this.simulatedPrinter) {
        return this.simulatedPrinter;
      }
      if (winAdapter) {
        return winAdapter;
      }
      throw new DomainConflictError(
        'No receipt printer adapter is configured.',
        'PRINTER_ADAPTER_NOT_FOUND',
        404
      );
    }

    const adapter = this.printers.get(adapterId);
    if (!adapter) {
      if (adapterId === 'dev_simulated_escpos_printer') {
        throw new DomainConflictError(
          'Simulated ESC/POS printer adapter is disabled in production.',
          'SIMULATOR_DISABLED_IN_PRODUCTION',
          403
        );
      }
      throw new DomainConflictError(
        `Receipt printer adapter "${adapterId}" is not configured.`,
        'PRINTER_ADAPTER_NOT_FOUND',
        400
      );
    }
    return adapter;
  }

  getCashDrawerAdapter(adapterId?: string): CashDrawerAdapter {
    if (!adapterId) {
      if (this.simulatedCashDrawer) return this.simulatedCashDrawer;
      const winDrawer = this.cashDrawers.get('drawer_via_windows_thermal_printer');
      if (winDrawer) return winDrawer;
      throw new DomainConflictError(
        'No cash drawer adapter is configured.',
        'CASH_DRAWER_ADAPTER_NOT_FOUND',
        404
      );
    }

    const direct = this.cashDrawers.get(adapterId);
    if (direct) return direct;

    // Allow callers passing a backing printer adapterId (e.g. 'windows_thermal_printer' or 'dev_simulated_escpos_printer')
    if (adapterId === 'dev_simulated_escpos_printer' && this.simulatedCashDrawer) {
      return this.simulatedCashDrawer;
    }
    const viaPrinter = this.cashDrawers.get(`drawer_via_${adapterId}`);
    if (viaPrinter) return viaPrinter;

    if (
      adapterId === 'dev_simulated_cash_drawer' ||
      adapterId === 'dev_simulated_escpos_printer'
    ) {
      throw new DomainConflictError(
        'Simulated cash drawer adapter is disabled in production.',
        'SIMULATOR_DISABLED_IN_PRODUCTION',
        403
      );
    }

    throw new DomainConflictError(
      `Cash drawer adapter "${adapterId}" is not configured.`,
      'CASH_DRAWER_ADAPTER_NOT_FOUND',
      400
    );
  }

  async executeCashDrawerCommand(
    command: CashDrawerCommandType,
    options: { adapterId?: string; reason?: string; saleNumber?: string | null } = {}
  ): Promise<CashDrawerKickResult> {
    const adapter = this.getCashDrawerAdapter(options.adapterId);
    return adapter.executeCommand(command, {
      reason: options.reason,
      saleNumber: options.saleNumber ?? null,
    });
  }

  async listPrinterAvailability(): Promise<PrinterAvailabilityCheck[]> {
    const results: PrinterAvailabilityCheck[] = [];
    for (const adapter of this.printers.values()) {
      results.push(await adapter.checkAvailability());
    }
    return results;
  }

  async listCashDrawerStatuses(): Promise<CashDrawerStatusCheck[]> {
    const results: CashDrawerStatusCheck[] = [];
    for (const adapter of this.cashDrawers.values()) {
      results.push(await adapter.checkStatus());
    }
    return results;
  }

  buildRuntimeDiagnostics(): DesktopRuntimeDiagnostics {
    const isWindows = this.hostPlatform === 'win32';
    const missing: string[] = [];
    if (!isWindows) {
      missing.push(
        `Server host is "${this.hostPlatform}" (Windows workstation required for native Win32 Print Spooler drivers)`
      );
    }
    missing.push(
      'Rust toolchain (`rustc`, `cargo`) & Tauri 2 desktop target (`src-tauri/`, `@tauri-apps/api`) not present in this environment',
      'Physical USB HID barcode scanner, thermal receipt printer, cash drawer, and bank payment terminal not yet purchased or connected'
    );

    return {
      runtime: 'web_browser',
      hostPlatform: this.hostPlatform,
      tauriSupported: false,
      windowsSpoolerSupported: false,
      missingDesktopDependencies: missing,
      physicalHardwareTested: false,
    };
  }

  async getSystemSnapshot(): Promise<HardwareSystemSnapshot> {
    const [printers, cashDrawers] = await Promise.all([
      this.listPrinterAvailability(),
      this.listCashDrawerStatuses(),
    ]);
    const paymentTerminal = buildPaymentTerminalDiagnostics();
    const runtime = this.buildRuntimeDiagnostics();

    const devices: HardwareDeviceDescriptor[] = [
      {
        deviceId: 'usb_keyboard_wedge_scanner',
        kind: 'barcode_scanner',
        label: 'USB HID Keyboard-Wedge Barcode Scanner (Generic)',
        manufacturer: null,
        model: null,
        mode: 'browser_fallback',
        status: 'ready',
        isSimulated: false,
        physicallyConnected: false,
        testedOnPhysicalHardware: false,
        supportsCashDrawerKick: false,
        reason:
          'Active on client POS workstation via rapid keystroke burst capture with editable field isolation and GS1 checksum validation. Physical scanner not yet connected.',
        capabilities: [
          'rapid_burst_detection',
          'editable_field_isolation',
          'ean13_ean8_upca_validation',
        ],
      },
      ...(this.includeDevSimulators
        ? [
            {
              deviceId: 'dev_simulated_barcode_scanner',
              kind: 'barcode_scanner' as const,
              label: 'Simulated USB HID Barcode Scanner (Development Only)',
              manufacturer: null,
              model: null,
              mode: 'simulated' as const,
              status: 'ready' as const,
              isSimulated: true,
              physicallyConnected: false,
              testedOnPhysicalHardware: false,
              supportsCashDrawerKick: false,
              reason:
                'Deterministic development scanner simulator for testing checkout and diagnostics without physical hardware.',
              capabilities: ['simulated_scan_injection', 'gs1_checksum_validation'],
            },
          ]
        : []),
      ...printers.map<HardwareDeviceDescriptor>((p) => ({
        deviceId: p.adapterId,
        kind: 'receipt_printer',
        label: p.label,
        manufacturer: p.manufacturer,
        model: p.model,
        mode: p.mode,
        status: p.status,
        isSimulated: p.isSimulated,
        physicallyConnected: p.physicallyConnected,
        testedOnPhysicalHardware: p.testedOnPhysicalHardware,
        supportsCashDrawerKick: p.supportsCashDrawerKick,
        reason: p.message,
        capabilities: [
          ...(p.supportsEscPos ? ['escpos_binary'] : []),
          ...(p.supportsCashDrawerKick ? ['rj11_cash_drawer_kick'] : []),
          ...(p.windowsDriverName ? ['windows_driver_spooler'] : []),
        ],
      })),
      ...cashDrawers.map<HardwareDeviceDescriptor>((d) => ({
        deviceId: d.adapterId,
        kind: 'cash_drawer',
        label: d.label,
        manufacturer: d.manufacturer,
        model: d.model,
        mode: d.mode,
        status: d.status,
        isSimulated: d.isSimulated,
        physicallyConnected: d.physicallyConnected,
        testedOnPhysicalHardware: d.testedOnPhysicalHardware,
        supportsCashDrawerKick: d.supported,
        reason: d.message,
        capabilities: d.supported
          ? d.isSimulated
            ? ['open_pulse', 'status_query', 'close_simulated']
            : ['open_pulse']
          : [],
      })),
      {
        deviceId: paymentTerminal.providerId,
        kind: 'payment_terminal',
        label: paymentTerminal.providerName,
        manufacturer: paymentTerminal.manufacturer,
        model: paymentTerminal.model,
        mode: paymentTerminal.mode,
        status: paymentTerminal.status,
        isSimulated: paymentTerminal.isSimulated,
        physicallyConnected: paymentTerminal.physicallyConnected,
        testedOnPhysicalHardware: paymentTerminal.testedOnPhysicalHardware,
        supportsCashDrawerKick: false,
        requiresProviderSdk: paymentTerminal.requiresProviderSdk,
        reason: paymentTerminal.bankDependencyNotice,
        capabilities: [...paymentTerminal.supportedOperations],
      },
    ];

    const summary: HardwareStatusSummary = {
      totalRegisteredAdapters: devices.length,
      simulatedCount: devices.filter((d) => d.isSimulated).length,
      browserFallbackCount: devices.filter((d) => d.mode === 'browser_fallback').length,
      physicallyConnectedCount: devices.filter((d) => d.physicallyConnected).length,
      physicallyTestedCount: devices.filter((d) => d.testedOnPhysicalHardware).length,
      awaitingPhysicalHardwareCount: 4, // Scanner, Receipt Printer, Cash Drawer, Bank Card Terminal
    };

    return {
      runtime,
      summary,
      devices,
      printers,
      cashDrawers,
      paymentTerminal,
      securityPolicy: {
        authenticatedClientsOnly: true,
        trustedClientHeaderRequired: 'X-RetailFlow-Client',
        unrestrictedLanEndpointsExposed: false,
        credentialsStoredServerSideOnly: true,
      },
      inspectedAt: new Date().toISOString(),
    };
  }
}

export function createDefaultHardwareDeviceRegistry(): HardwareDeviceRegistry {
  return new HardwareDeviceRegistry({
    includeDevSimulators: process.env.NODE_ENV !== 'production',
  });
}

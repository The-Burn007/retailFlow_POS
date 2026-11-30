import type {
  DesktopRuntimeDiagnostics,
  PrinterAvailabilityCheck,
  PrintJobResult,
  CashDrawerKickResult,
  ReceiptDocument,
} from '../../shared/hardware/types.ts';

interface TauriInternalsLike {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface WindowWithTauri extends Window {
  __TAURI_INTERNALS__?: TauriInternalsLike;
}

export const MISSING_TAURI_DEPENDENCIES: readonly string[] = [
  'Rust toolchain (`rustc` & `cargo`) not installed in current Linux container',
  'Tauri 2 CLI & runtime packages (`@tauri-apps/cli`, `@tauri-apps/api`, `src-tauri/`) not initialized',
  'Windows target host & WebView2 runtime required for native Win32 Print Spooler (`winspool.drv`) integration',
  'Physical Windows thermal printer driver & USB HID/Serial hardware not attached in cloud build environment',
];

/**
 * Checks whether the application is genuinely executing inside a Tauri 2 desktop WebView.
 * Never fabricates native desktop capabilities when running in a standard web browser.
 */
export function isTauriDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as WindowWithTauri;
  return Boolean(win.__TAURI_INTERNALS__ && typeof win.__TAURI_INTERNALS__.invoke === 'function');
}

export function getTrustedClientIdentifier(): 'retailflow-tauri-desktop' | 'retailflow-web' {
  return isTauriDesktopRuntime() ? 'retailflow-tauri-desktop' : 'retailflow-web';
}

export function detectClientRuntimeDiagnostics(): DesktopRuntimeDiagnostics {
  const tauriSupported = isTauriDesktopRuntime();
  const platform =
    typeof navigator !== 'undefined' && typeof navigator.platform === 'string'
      ? navigator.platform
      : 'unknown';

  return {
    runtime: tauriSupported ? 'tauri_windows_desktop' : 'web_browser',
    hostPlatform: platform,
    tauriSupported,
    windowsSpoolerSupported: tauriSupported && /win/i.test(platform),
    missingDesktopDependencies: tauriSupported ? [] : [...MISSING_TAURI_DEPENDENCIES],
    physicalHardwareTested: false,
  };
}

/**
 * Typed Tauri IPC bridge contract for future Windows desktop builds.
 * All native calls execute strictly over Tauri IPC (`invoke`) — never over an open LAN HTTP port.
 */
export interface TauriNativeHardwareBridge {
  isAvailable(): boolean;
  listWindowsPrinters(): Promise<string[]>;
  checkWindowsPrinter(printerName: string): Promise<PrinterAvailabilityCheck>;
  printEscPosBytes(
    printerName: string,
    bytes: Uint8Array,
    receipt: ReceiptDocument
  ): Promise<PrintJobResult>;
  openCashDrawer(printerName: string, pulseBytes: Uint8Array): Promise<CashDrawerKickResult>;
}

export function createTauriNativeHardwareBridge(): TauriNativeHardwareBridge {
  const invokeNative = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    if (!isTauriDesktopRuntime()) {
      throw new Error(
        'Tauri native desktop capabilities are not available in this browser runtime.'
      );
    }
    const win = window as WindowWithTauri;
    return win.__TAURI_INTERNALS__!.invoke!<T>(cmd, args);
  };

  return {
    isAvailable: () => isTauriDesktopRuntime(),
    listWindowsPrinters: () => invokeNative<string[]>('pos_list_windows_printers'),
    checkWindowsPrinter: (printerName: string) =>
      invokeNative<PrinterAvailabilityCheck>('pos_check_windows_printer', { printerName }),
    printEscPosBytes: (printerName: string, bytes: Uint8Array, receipt: ReceiptDocument) =>
      invokeNative<PrintJobResult>('pos_print_raw_escpos', {
        printerName,
        bytes: Array.from(bytes),
        saleNumber: receipt.saleNumber,
      }),
    openCashDrawer: (printerName: string, pulseBytes: Uint8Array) =>
      invokeNative<CashDrawerKickResult>('pos_open_cash_drawer', {
        printerName,
        pulseBytes: Array.from(pulseBytes),
      }),
  };
}

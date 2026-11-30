import type {
  CashDrawerKickResult,
  PrinterAvailabilityCheck,
  PrintJobResult,
  ReceiptDocument,
} from '../../shared/hardware/types.ts';
import {
  bytesToHex,
  encodeCashDrawerPulse,
  encodeEscPosReceipt,
  formatEscPosPreviewText,
} from '../../shared/hardware/escpos.ts';
import {
  createTauriNativeHardwareBridge,
  isTauriDesktopRuntime,
  type TauriNativeHardwareBridge,
} from './desktop-bridge.ts';

import { hasPermission } from '../../shared/permissions.ts';
import type { StaffRole } from '../../shared/types.ts';

export interface LocalCashDrawerAuthContext {
  isAuthenticated: boolean;
  role: StaffRole | null;
  /** Must be supplied for verified cash-sale drawer openings when role lacks cash:manage. */
  verifiedCashSaleNumber?: string | null;
}

export interface ReceiptPrinterClientAdapter {
  readonly adapterId: string;
  readonly label: string;
  readonly supportsCashDrawerKick: boolean;
  checkAvailability(): Promise<PrinterAvailabilityCheck>;
  printReceipt(receipt: ReceiptDocument): Promise<PrintJobResult>;
  triggerCashDrawer(
    reason: string,
    authContext?: LocalCashDrawerAuthContext
  ): Promise<CashDrawerKickResult>;
}

/**
 * Browser print fallback adapter (`window.print()`).
 * Explicitly declares `supportsCashDrawerKick: false` so cash drawer actions never fake success.
 */
export class BrowserPrintPreviewAdapter implements ReceiptPrinterClientAdapter {
  readonly adapterId = 'browser_print_preview';
  readonly label = 'Browser Receipt Preview / System Print Dialog';
  readonly supportsCashDrawerKick = false;

  async checkAvailability(): Promise<PrinterAvailabilityCheck> {
    const canPrint = typeof window !== 'undefined' && typeof window.print === 'function';
    return {
      adapterId: this.adapterId,
      label: this.label,
      manufacturer: null,
      model: null,
      mode: canPrint ? 'browser_fallback' : 'unavailable',
      isSimulated: false,
      physicallyConnected: false,
      available: canPrint,
      status: canPrint ? 'ready' : 'unavailable',
      testedOnPhysicalHardware: false,
      supportsEscPos: false,
      supportsCashDrawerKick: false,
      windowsDriverName: null,
      faultCode: canPrint ? null : 'DRIVER_UNAVAILABLE',
      message: canPrint
        ? 'Uses browser print dialog (supports Windows installed printer drivers via OS print dialog; no direct RJ11 cash drawer pulse).'
        : 'Browser print dialog is unavailable in this environment.',
      checkedAt: new Date().toISOString(),
    };
  }

  async printReceipt(receipt: ReceiptDocument): Promise<PrintJobResult> {
    const now = new Date().toISOString();
    const jobId = `BRW-${Date.now()}`;
    const previewText = formatEscPosPreviewText(receipt);

    if (typeof window === 'undefined' || typeof window.print !== 'function') {
      return {
        ok: false,
        jobId,
        adapterId: this.adapterId,
        mode: 'unavailable',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        bytesWritten: 0,
        escPosPreviewText: previewText,
        drawerTriggered: false,
        errorCode: 'DRIVER_UNAVAILABLE',
        errorMessage: 'Browser print API is unavailable.',
        printedAt: now,
      };
    }

    try {
      window.print();
      return {
        ok: true,
        jobId,
        adapterId: this.adapterId,
        mode: 'browser_fallback',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        bytesWritten: previewText.length,
        escPosPreviewText: previewText,
        drawerTriggered: false,
        errorCode: null,
        errorMessage: null,
        printedAt: now,
      };
    } catch (error) {
      return {
        ok: false,
        jobId,
        adapterId: this.adapterId,
        mode: 'browser_fallback',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        bytesWritten: 0,
        escPosPreviewText: previewText,
        drawerTriggered: false,
        errorCode: 'PRINT_FAILED',
        errorMessage:
          error instanceof Error ? error.message : 'Browser print dialog failed to open.',
        printedAt: now,
      };
    }
  }

  async triggerCashDrawer(_reason: string): Promise<CashDrawerKickResult> {
    return {
      ok: false,
      adapterId: this.adapterId,
      mode: 'browser_fallback',
      isSimulated: false,
      testedOnPhysicalHardware: false,
      supported: false,
      errorCode: 'CASH_DRAWER_UNSUPPORTED',
      errorMessage:
        'Browser print dialog cannot send RJ11/RJ12 cash drawer pulses. Use a compatible ESC/POS printer adapter.',
      triggeredAt: new Date().toISOString(),
    };
  }
}

/**
 * Native Windows Thermal Printer adapter via Tauri 2 IPC.
 * Only activates when genuinely running inside a Tauri Windows desktop build.
 */
export class TauriWindowsPrinterAdapter implements ReceiptPrinterClientAdapter {
  readonly adapterId = 'tauri_windows_escpos_printer';
  readonly label = 'Windows Installed Printer Driver / ESC/POS (Tauri Native)';
  readonly supportsCashDrawerKick = true;

  private readonly printerName: string | null;
  private readonly bridge: TauriNativeHardwareBridge;

  constructor(printerName: string | null = null, bridge?: TauriNativeHardwareBridge) {
    this.printerName = printerName && printerName.trim().length > 0 ? printerName.trim() : null;
    this.bridge = bridge ?? createTauriNativeHardwareBridge();
  }

  async checkAvailability(): Promise<PrinterAvailabilityCheck> {
    const checkedAt = new Date().toISOString();
    if (!this.bridge.isAvailable() || !isTauriDesktopRuntime()) {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: null,
        model: null,
        mode: 'unavailable',
        isSimulated: false,
        physicallyConnected: false,
        available: false,
        status: 'unavailable',
        testedOnPhysicalHardware: false,
        supportsEscPos: true,
        supportsCashDrawerKick: false,
        windowsDriverName: this.printerName,
        faultCode: 'DRIVER_UNAVAILABLE',
        message:
          'Tauri 2 Windows desktop runtime is not active in this browser session. Install Rust/Tauri on a Windows workstation to access Win32 printer drivers directly.',
        checkedAt,
      };
    }

    if (!this.printerName) {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: null,
        model: null,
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
        message: 'No Windows printer driver name has been assigned yet.',
        checkedAt,
      };
    }

    try {
      return await this.bridge.checkWindowsPrinter(this.printerName);
    } catch (error) {
      return {
        adapterId: this.adapterId,
        label: this.label,
        manufacturer: null,
        model: null,
        mode: 'physical',
        isSimulated: false,
        physicallyConnected: false,
        available: false,
        status: 'unavailable',
        testedOnPhysicalHardware: false,
        supportsEscPos: true,
        supportsCashDrawerKick: false,
        windowsDriverName: this.printerName,
        faultCode: 'DRIVER_UNAVAILABLE',
        message:
          error instanceof Error
            ? error.message
            : 'Unable to query Windows printer driver via Tauri.',
        checkedAt,
      };
    }
  }

  async printReceipt(receipt: ReceiptDocument): Promise<PrintJobResult> {
    const now = new Date().toISOString();
    if (!this.bridge.isAvailable() || !this.printerName) {
      return {
        ok: false,
        jobId: `TAURI-UNAVAIL-${Date.now()}`,
        adapterId: this.adapterId,
        mode: 'unavailable',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        bytesWritten: 0,
        drawerTriggered: false,
        errorCode: 'DRIVER_UNAVAILABLE',
        errorMessage: !this.printerName
          ? 'No Windows printer driver name assigned.'
          : 'Tauri native Windows printer bridge is not available in browser mode.',
        printedAt: now,
      };
    }

    const bytes = encodeEscPosReceipt(receipt, {
      allowCashDrawerPulse: this.supportsCashDrawerKick,
    });
    return this.bridge.printEscPosBytes(this.printerName, bytes, receipt);
  }

  async triggerCashDrawer(
    _reason: string,
    authContext?: LocalCashDrawerAuthContext
  ): Promise<CashDrawerKickResult> {
    const now = new Date().toISOString();

    // Enforce local authentication and RBAC check BEFORE any native Tauri IPC drawer pulse
    if (!authContext?.isAuthenticated || !authContext.role) {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'unavailable',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        supported: false,
        errorCode: 'CASH_DRAWER_UNAUTHORIZED',
        errorMessage: 'An active authenticated staff session is required before triggering a local cash drawer pulse.',
        triggeredAt: now,
      };
    }

    const hasVerifiedCashSale = Boolean(authContext.verifiedCashSaleNumber?.trim());
    const allowed = hasVerifiedCashSale
      ? hasPermission(authContext.role, 'pos:operate')
      : hasPermission(authContext.role, 'cash:manage');

    if (!allowed) {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'unavailable',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        supported: false,
        errorCode: 'CASH_DRAWER_UNAUTHORIZED',
        errorMessage:
          'Manual no-sale cash drawer opening via native desktop bridge requires Manager or Owner permission (cash:manage).',
        triggeredAt: now,
      };
    }

    if (!this.bridge.isAvailable() || !this.printerName) {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'unavailable',
        isSimulated: false,
        testedOnPhysicalHardware: false,
        supported: false,
        errorCode: 'PRINTER_UNAVAILABLE',
        errorMessage: !this.printerName
          ? 'No Windows printer driver name assigned.'
          : 'Tauri native Windows printer bridge is not available in browser mode.',
        triggeredAt: now,
      };
    }

    const pulse = encodeCashDrawerPulse(0, 25, 250);
    const result = await this.bridge.openCashDrawer(this.printerName, pulse);
    return {
      ...result,
      pulseBytesHex: result.pulseBytesHex ?? bytesToHex(pulse),
    };
  }
}

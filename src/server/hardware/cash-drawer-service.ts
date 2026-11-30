import crypto from 'crypto';
import { DomainConflictError } from '../../db/inventory-repositories.ts';
import type {
  CashDrawerCommandRecord,
  CashDrawerCommandType,
  CashDrawerKickResult,
  CashDrawerState,
  CashDrawerStatusCheck,
} from '../../shared/hardware/types.ts';
import { bytesToHex, encodeCashDrawerPulse } from '../../shared/hardware/escpos.ts';
import type { ServerReceiptPrinterAdapter } from './printer-service.ts';

/**
 * Modular cash drawer abstraction.
 *
 * Supports both RJ11/RJ12 printer-kicked drawers (`PrinterBackedCashDrawerAdapter`) and
 * standalone/simulated drawers (`SimulatedCashDrawerAdapter`), allowing future manufacturer
 * USB or serial cash drawer drivers to register cleanly without restructuring POS routes.
 */
export interface CashDrawerAdapter {
  readonly adapterId: string;
  readonly label: string;
  readonly manufacturer: string | null;
  readonly model: string | null;
  readonly isSimulated: boolean;
  readonly physicallyConnected: boolean;
  readonly testedOnPhysicalHardware: boolean;
  checkStatus(): Promise<CashDrawerStatusCheck>;
  executeCommand(
    command: CashDrawerCommandType,
    options?: { reason?: string; saleNumber?: string | null }
  ): Promise<CashDrawerKickResult>;
  getCommandHistory(): readonly CashDrawerCommandRecord[];
}

/**
 * Cash drawer adapter wired to a physical printer's RJ11/RJ12 kick port.
 * Refuses drawer commands cleanly when the backing printer is unavailable or lacks kick support.
 */
export class PrinterBackedCashDrawerAdapter implements CashDrawerAdapter {
  readonly adapterId: string;
  readonly label: string;
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated: boolean;
  readonly physicallyConnected = false;
  readonly testedOnPhysicalHardware = false;

  private readonly printer: ServerReceiptPrinterAdapter;
  private readonly history: CashDrawerCommandRecord[] = [];

  constructor(printer: ServerReceiptPrinterAdapter) {
    this.printer = printer;
    this.adapterId = `drawer_via_${printer.adapterId}`;
    this.label = `Cash Drawer (RJ11/RJ12 via ${printer.label})`;
    this.isSimulated = printer.isSimulated;
  }

  async checkStatus(): Promise<CashDrawerStatusCheck> {
    const check = await this.printer.checkAvailability();
    const supported = check.supportsCashDrawerKick;
    return {
      adapterId: this.adapterId,
      label: this.label,
      manufacturer: check.manufacturer,
      model: check.model,
      mode: check.mode,
      isSimulated: check.isSimulated,
      physicallyConnected: check.physicallyConnected,
      testedOnPhysicalHardware: check.testedOnPhysicalHardware,
      supported,
      status: check.available && supported ? 'ready' : 'unavailable',
      drawerState: 'unknown',
      lastCommand: this.history[0] ?? null,
      message: supported
        ? `Cash drawer kick available via ${check.label}.`
        : 'Backing printer is unavailable or does not support RJ11/RJ12 cash drawer kick.',
      checkedAt: new Date().toISOString(),
    };
  }

  async executeCommand(
    command: CashDrawerCommandType,
    options: { reason?: string; saleNumber?: string | null } = {}
  ): Promise<CashDrawerKickResult> {
    const now = new Date().toISOString();
    const reason = options.reason?.trim() || 'Cash drawer command';

    if (command === 'status_query') {
      const st = await this.checkStatus();
      const rec: CashDrawerCommandRecord = {
        commandId: `DRW-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        command,
        reason,
        saleNumber: options.saleNumber ?? null,
        pulseBytesHex: null,
        mode: st.mode,
        ok: st.supported,
        executedAt: now,
      };
      this.recordHistory(rec);
      return {
        ok: st.supported && st.status === 'ready',
        adapterId: this.adapterId,
        mode: st.mode,
        isSimulated: st.isSimulated,
        testedOnPhysicalHardware: false,
        supported: st.supported,
        command,
        drawerState: st.drawerState,
        errorCode: st.supported ? null : 'CASH_DRAWER_UNSUPPORTED',
        errorMessage: st.supported ? null : st.message,
        triggeredAt: now,
      };
    }

    if (command === 'close_simulated') {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: this.isSimulated ? 'simulated' : 'unavailable',
        isSimulated: this.isSimulated,
        testedOnPhysicalHardware: false,
        supported: false,
        command,
        drawerState: 'unknown',
        errorCode: 'CASH_DRAWER_UNSUPPORTED',
        errorMessage: 'Physical/printer-backed cash drawers cannot be closed remotely.',
        triggeredAt: now,
      };
    }

    const res = await this.printer.triggerCashDrawer(reason);
    const rec: CashDrawerCommandRecord = {
      commandId: `DRW-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      command: 'open_pulse',
      reason,
      saleNumber: options.saleNumber ?? null,
      pulseBytesHex: res.pulseBytesHex ?? null,
      mode: res.mode,
      ok: res.ok,
      executedAt: now,
    };
    this.recordHistory(rec);
    return {
      ...res,
      adapterId: this.adapterId,
      command: 'open_pulse',
      drawerState: res.ok ? 'open_simulated' : 'unknown',
    };
  }

  getCommandHistory(): readonly CashDrawerCommandRecord[] {
    return this.history;
  }

  private recordHistory(entry: CashDrawerCommandRecord): void {
    this.history.unshift(entry);
    if (this.history.length > 30) {
      this.history.pop();
    }
  }
}

/**
 * Development & testing ONLY simulated cash drawer adapter.
 *
 * - Strictly disabled in `NODE_ENV === 'production'`.
 * - Supports simulated `open_pulse` (standard ESC/POS `1B 70 00 19 FA`), `status_query`,
 *   and `close_simulated` commands so checkout and shift workflows can be built without
 *   waiting for physical drawer hardware.
 */
export class SimulatedCashDrawerAdapter implements CashDrawerAdapter {
  readonly adapterId = 'dev_simulated_cash_drawer';
  readonly label = 'Simulated Cash Drawer (Development Only — Generic RJ11/ESC-POS)';
  readonly manufacturer: string | null = null;
  readonly model: string | null = null;
  readonly isSimulated = true;
  readonly physicallyConnected = false;
  readonly testedOnPhysicalHardware = false;

  private readonly allowInProduction: boolean;
  private readonly supported: boolean;
  private drawerState: CashDrawerState = 'closed';
  private readonly history: CashDrawerCommandRecord[] = [];

  constructor(options: { allowInProduction?: boolean; supported?: boolean } = {}) {
    this.allowInProduction = Boolean(options.allowInProduction);
    this.supported = options.supported ?? true;
  }

  private assertAllowed(): void {
    if (process.env.NODE_ENV === 'production' && !this.allowInProduction) {
      throw new DomainConflictError(
        'Simulated cash drawer adapter is disabled in production.',
        'SIMULATOR_DISABLED_IN_PRODUCTION',
        403
      );
    }
  }

  async checkStatus(): Promise<CashDrawerStatusCheck> {
    this.assertAllowed();
    return {
      adapterId: this.adapterId,
      label: this.label,
      manufacturer: null,
      model: null,
      mode: 'simulated',
      isSimulated: true,
      physicallyConnected: false,
      testedOnPhysicalHardware: false,
      supported: this.supported,
      status: this.supported ? 'ready' : 'unavailable',
      drawerState: this.supported ? this.drawerState : 'unknown',
      lastCommand: this.history[0] ?? null,
      message: this.supported
        ? 'Simulated cash drawer ready (development simulator — no physical drawer connected).'
        : 'Simulated cash drawer kick is disabled by test configuration.',
      checkedAt: new Date().toISOString(),
    };
  }

  async executeCommand(
    command: CashDrawerCommandType,
    options: { reason?: string; saleNumber?: string | null } = {}
  ): Promise<CashDrawerKickResult> {
    this.assertAllowed();
    const now = new Date().toISOString();
    const reason = options.reason?.trim() || 'Simulated cash drawer command';

    if (!this.supported) {
      return {
        ok: false,
        adapterId: this.adapterId,
        mode: 'simulated',
        isSimulated: true,
        testedOnPhysicalHardware: false,
        supported: false,
        command,
        drawerState: 'unknown',
        errorCode: 'CASH_DRAWER_UNSUPPORTED',
        errorMessage: 'Cash drawer command rejected: active adapter does not support drawer kick.',
        triggeredAt: now,
      };
    }

    let pulseHex: string | undefined;

    if (command === 'open_pulse') {
      pulseHex = bytesToHex(encodeCashDrawerPulse(0, 25, 250));
      this.drawerState = 'open_simulated';
    } else if (command === 'close_simulated') {
      this.drawerState = 'closed';
    }

    const rec: CashDrawerCommandRecord = {
      commandId: `SIM-DRW-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      command,
      reason,
      saleNumber: options.saleNumber ?? null,
      pulseBytesHex: pulseHex ?? null,
      mode: 'simulated',
      ok: true,
      executedAt: now,
    };
    this.history.unshift(rec);
    if (this.history.length > 30) {
      this.history.pop();
    }

    return {
      ok: true,
      adapterId: this.adapterId,
      mode: 'simulated',
      isSimulated: true,
      testedOnPhysicalHardware: false,
      supported: true,
      command,
      drawerState: this.drawerState,
      pulseBytesHex: pulseHex,
      errorCode: null,
      errorMessage: null,
      triggeredAt: now,
    };
  }

  getCommandHistory(): readonly CashDrawerCommandRecord[] {
    return this.history;
  }
}

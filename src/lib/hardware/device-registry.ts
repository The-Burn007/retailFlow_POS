import type {
  LocalDeviceRegistrationRecord,
  TerminalRecord,
} from '../../shared/types.ts';
import type { HardwareDeviceDescriptor } from '../../shared/hardware/types.ts';
import type { BarcodeScannerAdapter } from './scanner.ts';
import {
  BrowserPrintPreviewAdapter,
  TauriWindowsPrinterAdapter,
  type ReceiptPrinterClientAdapter,
} from './printer.ts';
import type { OfflineStorageAdapter } from '../offline/storage-adapter.ts';
import { indexedDbStorageAdapter } from '../offline/indexeddb-adapter.ts';

type DeviceRegistrationPersistence = Pick<
  OfflineStorageAdapter,
  'getDeviceRegistration' | 'saveDeviceRegistration' | 'listDeviceRegistrations' | 'saveCachedTerminals' | 'getCachedTerminals'
>;

export function buildLocalRegistrationFromTerminal(
  terminal: TerminalRecord
): LocalDeviceRegistrationRecord {
  const reg = terminal.deviceRegistration;
  return {
    terminalCode: terminal.code.toUpperCase(),
    terminalId: terminal.id,
    selectedPrinterAdapterId: reg?.assignedPrinterAdapterId ?? null,
    assignedPrinterName: reg?.assignedPrinterName ?? null,
    printerManufacturer: reg?.printerManufacturer ?? null,
    printerModel: reg?.printerModel ?? null,
    barcodeInputMode: terminal.barcodeInputMode,
    scannerManufacturer: reg?.scannerManufacturer ?? null,
    scannerModel: reg?.scannerModel ?? null,
    cashDrawerAdapterId: reg?.cashDrawerAdapterId ?? null,
    cashDrawerEnabled: reg?.cashDrawerEnabled ?? false,
    selectedCardAdapterId: reg?.cardAdapterId ?? 'external_bank_terminal',
    cardTerminalManufacturer: reg?.cardTerminalManufacturer ?? null,
    cardTerminalModel: reg?.cardTerminalModel ?? null,
    updatedAt: terminal.updatedAt,
  };
}

/**
 * Modular client-side hardware adapter registry with durable IndexedDB mirroring.
 *
 * - Persists non-sensitive terminal-to-device assignments across reloads and offline starts.
 * - Keeps manufacturer/model nullable until physical hardware is selected.
 * - NEVER stores sensitive payment credentials or overrides authoritative server RBAC.
 */
export class ClientHardwareRegistry {
  private readonly scanners = new Map<string, BarcodeScannerAdapter>();
  private readonly printers = new Map<string, ReceiptPrinterClientAdapter>();
  private readonly storage: DeviceRegistrationPersistence;

  constructor(options: {
    includeDefaults?: boolean;
    storage?: DeviceRegistrationPersistence;
  } = {}) {
    this.storage = options.storage ?? indexedDbStorageAdapter;
    if (options.includeDefaults !== false) {
      this.registerPrinter(new BrowserPrintPreviewAdapter());
      this.registerPrinter(new TauriWindowsPrinterAdapter(null));
    }
  }

  registerScanner(adapter: BarcodeScannerAdapter): void {
    this.scanners.set(adapter.getDescriptor().deviceId, adapter);
  }

  getScanner(deviceId: string): BarcodeScannerAdapter | undefined {
    return this.scanners.get(deviceId);
  }

  listScannerDescriptors(): HardwareDeviceDescriptor[] {
    return Array.from(this.scanners.values()).map((adapter) => adapter.getDescriptor());
  }

  registerPrinter(adapter: ReceiptPrinterClientAdapter): void {
    this.printers.set(adapter.adapterId, adapter);
  }

  getPrinter(adapterId: string): ReceiptPrinterClientAdapter | undefined {
    return this.printers.get(adapterId);
  }

  listPrinters(): ReceiptPrinterClientAdapter[] {
    return Array.from(this.printers.values());
  }

  async loadPersistedRegistration(
    terminalCode: string
  ): Promise<LocalDeviceRegistrationRecord | null> {
    try {
      const record = await this.storage.getDeviceRegistration(terminalCode.toUpperCase());
      if (record?.assignedPrinterName) {
        this.registerPrinter(new TauriWindowsPrinterAdapter(record.assignedPrinterName));
      }
      return record;
    } catch {
      return null;
    }
  }

  async savePersistedRegistration(
    record: LocalDeviceRegistrationRecord
  ): Promise<LocalDeviceRegistrationRecord> {
    const sanitized: LocalDeviceRegistrationRecord = {
      terminalCode: record.terminalCode.toUpperCase(),
      terminalId: record.terminalId ?? null,
      selectedPrinterAdapterId: record.selectedPrinterAdapterId ?? null,
      assignedPrinterName: record.assignedPrinterName ?? null,
      printerManufacturer: record.printerManufacturer ?? null,
      printerModel: record.printerModel ?? null,
      barcodeInputMode: record.barcodeInputMode === 'manual' ? 'manual' : 'keyboard_wedge',
      scannerManufacturer: record.scannerManufacturer ?? null,
      scannerModel: record.scannerModel ?? null,
      cashDrawerAdapterId: record.cashDrawerAdapterId ?? null,
      cashDrawerEnabled: Boolean(record.cashDrawerEnabled),
      selectedCardAdapterId:
        record.selectedCardAdapterId === 'dev_simulated_card'
          ? 'dev_simulated_card'
          : 'external_bank_terminal',
      cardTerminalManufacturer: record.cardTerminalManufacturer ?? null,
      cardTerminalModel: record.cardTerminalModel ?? null,
      updatedAt: record.updatedAt || new Date().toISOString(),
    };

    if (sanitized.assignedPrinterName) {
      this.registerPrinter(new TauriWindowsPrinterAdapter(sanitized.assignedPrinterName));
    }

    try {
      return await this.storage.saveDeviceRegistration(sanitized);
    } catch {
      return sanitized;
    }
  }

  async mirrorServerTerminals(terminalsList: TerminalRecord[]): Promise<void> {
    try {
      await this.storage.saveCachedTerminals(terminalsList);
      for (const terminal of terminalsList) {
        const local = buildLocalRegistrationFromTerminal(terminal);
        const existing = await this.storage.getDeviceRegistration(local.terminalCode);
        // Server PostgreSQL terminal record is authoritative when newer or when local has none
        if (
          !existing ||
          (local.selectedPrinterAdapterId !== null &&
            local.updatedAt >= existing.updatedAt)
        ) {
          await this.storage.saveDeviceRegistration({
            ...local,
            // Preserve local printer preference if server hasn't assigned one yet
            selectedPrinterAdapterId:
              local.selectedPrinterAdapterId ?? existing?.selectedPrinterAdapterId ?? null,
            selectedCardAdapterId:
              terminal.deviceRegistration?.cardAdapterId ??
              existing?.selectedCardAdapterId ??
              'external_bank_terminal',
          });
        }
      }
    } catch {
      // ignore IndexedDB errors in restricted environments
    }
  }

  async getMirroredTerminals(): Promise<TerminalRecord[]> {
    try {
      return await this.storage.getCachedTerminals();
    } catch {
      return [];
    }
  }
}

export const defaultClientHardwareRegistry = new ClientHardwareRegistry();

import { describe, expect, it, vi } from 'vitest';
import {
  KeyboardWedgeScannerEngine,
  SimulatedBarcodeScannerAdapter,
  validateBarcodeFormat,
} from '../src/lib/hardware/scanner.ts';
import { ClientHardwareRegistry } from '../src/lib/hardware/device-registry.ts';
import { BrowserPrintPreviewAdapter } from '../src/lib/hardware/printer.ts';
import type { BarcodeScanEvent } from '../src/shared/hardware/types.ts';

function feedBurst(
  engine: KeyboardWedgeScannerEngine,
  text: string,
  options: {
    startMs?: number;
    intervalMs: number;
    terminator?: string;
    isEditableTarget?: boolean;
    isDedicatedScannerInput?: boolean;
    isScannerIgnoredTarget?: boolean;
  }
) {
  let ts = options.startMs ?? 1000;
  for (const ch of text) {
    engine.handleKey({
      key: ch,
      timestampMs: ts,
      isEditableTarget: options.isEditableTarget ?? false,
      isDedicatedScannerInput: options.isDedicatedScannerInput ?? false,
      isScannerIgnoredTarget: options.isScannerIgnoredTarget ?? false,
    });
    ts += options.intervalMs;
  }
  return engine.handleKey({
    key: options.terminator ?? 'Enter',
    timestampMs: ts,
    isEditableTarget: options.isEditableTarget ?? false,
    isDedicatedScannerInput: options.isDedicatedScannerInput ?? false,
    isScannerIgnoredTarget: options.isScannerIgnoredTarget ?? false,
  });
}

describe('USB Keyboard-Wedge Barcode Scanner [Simulated / Unit Mock — Not Physical Hardware]', () => {
  it('captures rapid keyboard-wedge EAN-13 bursts outside editable text fields', () => {
    const scans: BarcodeScanEvent[] = [];
    const invalid: BarcodeScanEvent[] = [];
    const engine = new KeyboardWedgeScannerEngine({
      onScan: (ev) => scans.push(ev),
      onInvalidScan: (ev) => invalid.push(ev),
    });

    // Valid EAN-13: 8412345678905 (check digit = 5) at 15ms per keystroke
    const result = feedBurst(engine, '8412345678905', {
      intervalMs: 15,
      isEditableTarget: false,
    });

    expect(result.handled).toBe(true);
    expect(result.shouldPreventDefault).toBe(true);
    expect(invalid).toHaveLength(0);
    expect(scans).toHaveLength(1);
    expect(scans[0].normalizedValue).toBe('8412345678905');
    expect(scans[0].validation.format).toBe('EAN-13');
    expect(scans[0].source).toBe('keyboard_wedge_rapid');
    expect(scans[0].avgKeystrokeIntervalMs).toBeLessThanOrEqual(20);
  });

  it('never interferes with normal text input fields (cash tendered, notes, card reference)', () => {
    const onScan = vi.fn();
    const onInvalidScan = vi.fn();
    const engine = new KeyboardWedgeScannerEngine({ onScan, onInvalidScan });

    // Even a very fast burst inside a regular text input must NOT be intercepted
    const result = feedBurst(engine, '8412345678905', {
      intervalMs: 10,
      isEditableTarget: true,
      isDedicatedScannerInput: false,
    });

    expect(result.handled).toBe(false);
    expect(result.shouldPreventDefault).toBe(false);
    expect(onScan).not.toHaveBeenCalled();
    expect(onInvalidScan).not.toHaveBeenCalled();
  });

  it('captures rapid wedge bursts inside a dedicated scanner input while ignoring slow human typing', () => {
    const scans: BarcodeScanEvent[] = [];
    const engine = new KeyboardWedgeScannerEngine({
      maxInterKeyDelayMs: 50,
      onScan: (ev) => scans.push(ev),
    });

    // Slow human typing (160ms between keystrokes) inside scanner input -> NOT treated as wedge burst
    const slowRes = feedBurst(engine, '8412345678905', {
      intervalMs: 160,
      isEditableTarget: true,
      isDedicatedScannerInput: true,
    });
    expect(slowRes.handled).toBe(false);
    expect(scans).toHaveLength(0);

    // Rapid USB HID burst (12ms between keystrokes) inside dedicated scanner input -> captured
    const fastRes = feedBurst(engine, '8412345678905', {
      startMs: 5000,
      intervalMs: 12,
      isEditableTarget: true,
      isDedicatedScannerInput: true,
    });
    expect(fastRes.handled).toBe(true);
    expect(fastRes.shouldPreventDefault).toBe(true);
    expect(scans).toHaveLength(1);
    expect(scans[0].normalizedValue).toBe('8412345678905');
  });

  it('validates EAN-13, EAN-8, UPC-A checksums and routes invalid barcodes to onInvalidScan', () => {
    expect(validateBarcodeFormat('8412345678905').valid).toBe(true);
    expect(validateBarcodeFormat('8412345678905').format).toBe('EAN-13');

    // Invalid EAN-13 check digit (0 instead of 5)
    const badEan13 = validateBarcodeFormat('8412345678900');
    expect(badEan13.valid).toBe(false);
    expect(badEan13.errorCode).toBe('INVALID_CHECKSUM');

    // Valid EAN-8: 96385074
    const goodEan8 = validateBarcodeFormat('96385074');
    expect(goodEan8.valid).toBe(true);
    expect(goodEan8.format).toBe('EAN-8');

    // Valid UPC-A: 036000291452
    const goodUpc = validateBarcodeFormat('036000291452');
    expect(goodUpc.valid).toBe(true);
    expect(goodUpc.format).toBe('UPC-A');

    // Too short & invalid characters
    expect(validateBarcodeFormat('12').errorCode).toBe('TOO_SHORT');
    expect(validateBarcodeFormat('ABC$%^!').errorCode).toBe('INVALID_CHARACTERS');

    // Internal SKU allowed
    const sku = validateBarcodeFormat('RF-MUG-001');
    expect(sku.valid).toBe(true);
    expect(sku.format).toBe('INTERNAL_SKU');

    // Engine routes bad checksum rapid burst to onInvalidScan (not onScan)
    const scans: BarcodeScanEvent[] = [];
    const invalid: BarcodeScanEvent[] = [];
    const engine = new KeyboardWedgeScannerEngine({
      onScan: (ev) => scans.push(ev),
      onInvalidScan: (ev) => invalid.push(ev),
    });
    feedBurst(engine, '8412345678900', { intervalMs: 12 });
    expect(scans).toHaveLength(0);
    expect(invalid).toHaveLength(1);
    expect(invalid[0].validation.errorCode).toBe('INVALID_CHECKSUM');
  });

  it('SimulatedBarcodeScannerAdapter clearly marks itself simulated and not physically tested', () => {
    const scans: BarcodeScanEvent[] = [];
    const sim = new SimulatedBarcodeScannerAdapter({
      onScan: (ev) => scans.push(ev),
    });

    const descriptor = sim.getDescriptor();
    expect(descriptor.mode).toBe('simulated');
    expect(descriptor.isSimulated).toBe(true);
    expect(descriptor.manufacturer).toBeNull();
    expect(descriptor.model).toBeNull();
    expect(descriptor.physicallyConnected).toBe(false);
    expect(descriptor.testedOnPhysicalHardware).toBe(false);

    sim.start();
    sim.simulateScan('8412345678905');
    expect(scans).toHaveLength(1);
    expect(scans[0].source).toBe('simulated_scanner');
    sim.stop();
  });

  it('ClientHardwareRegistry allows registering modular scanner and printer adapters without restructuring', () => {
    const registry = new ClientHardwareRegistry({ includeDefaults: false });
    const simScanner = new SimulatedBarcodeScannerAdapter({ onScan: () => {} });
    const browserPrinter = new BrowserPrintPreviewAdapter();

    registry.registerScanner(simScanner);
    registry.registerPrinter(browserPrinter);

    const scannerDescriptors = registry.listScannerDescriptors();
    expect(scannerDescriptors).toHaveLength(1);
    expect(registry.listPrinters()).toHaveLength(1);
    expect(registry.getScanner('dev_simulated_barcode_scanner')).toBe(simScanner);
    expect(registry.getPrinter('browser_print_preview')).toBe(browserPrinter);
    expect(scannerDescriptors[0].physicallyConnected).toBe(false);
    expect(scannerDescriptors[0].manufacturer).toBeNull();
    expect(scannerDescriptors[0].model).toBeNull();
  });
});


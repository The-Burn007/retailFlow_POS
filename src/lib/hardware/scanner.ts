import type {
  BarcodeFormat,
  BarcodeScanEvent,
  BarcodeValidationResult,
  HardwareDeviceDescriptor,
} from '../../shared/hardware/types.ts';

export interface ScannerKeyInput {
  key: string;
  timestampMs: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isEditableTarget: boolean;
  isDedicatedScannerInput: boolean;
  isScannerIgnoredTarget: boolean;
}

export interface KeyboardWedgeOptions {
  /** Maximum delay between consecutive keystrokes in a rapid hardware scanner burst (ms). */
  maxInterKeyDelayMs?: number;
  /** Minimum printable characters required to classify a rapid burst as a barcode scan. */
  minLength?: number;
  /** Maximum characters accepted for a barcode buffer. */
  maxLength?: number;
  /** Maximum total duration for a single rapid barcode burst (ms). */
  maxTotalDurationMs?: number;
  /** Optional terminator keys emitted by USB HID scanners (defaults to Enter and Tab). */
  terminators?: readonly string[];
  /**
   * Optional short cooldown (ms) to suppress identical accidental double-triggers from
   * physical scanners without interfering with deliberate consecutive scans (defaults to 0).
   */
  duplicateCooldownMs?: number;
  onScan: (event: BarcodeScanEvent) => void;
  onInvalidScan?: (event: BarcodeScanEvent) => void;
}

/**
 * Returns true when running in a production Vite bundle or NODE_ENV=production.
 */
export function isProductionClientRuntime(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  const viteProd =
    typeof import.meta !== 'undefined' &&
    Boolean((import.meta as unknown as { env?: { PROD?: boolean } }).env?.PROD);
  const nodeProd =
    typeof process !== 'undefined' &&
    typeof process.env !== 'undefined' &&
    process.env.NODE_ENV === 'production';
  return viteProd || nodeProd;
}

export interface BarcodeScannerAdapter {
  getDescriptor(): HardwareDeviceDescriptor;
  start(): void;
  stop(): void;
  isRunning(): boolean;
}

function computeGtinCheckDigit(digitsWithoutCheck: string): number {
  let sum = 0;
  // Standard GS1 Mod-10 weighting from right to left (3, 1, 3, 1...)
  for (let i = digitsWithoutCheck.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const d = Number(digitsWithoutCheck[i]);
    sum += pos % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Strips invisible scanner control prefixes/suffixes and validates EAN-13, EAN-8, UPC-A,
 * Code-128, or internal SKU barcode formats with GS1 check-digit verification.
 */
export function validateBarcodeFormat(raw: string): BarcodeValidationResult {
  // Strip leading/trailing whitespace and ASCII control chars (STX/ETX/CR/LF)
  const stripped = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();

  if (!stripped) {
    return {
      valid: false,
      raw,
      normalized: '',
      format: 'INVALID',
      errorCode: 'EMPTY',
      reason: 'Barcode input is empty.',
    };
  }

  if (stripped.length < 4) {
    return {
      valid: false,
      raw,
      normalized: stripped,
      format: 'INVALID',
      errorCode: 'TOO_SHORT',
      reason: 'Barcode must contain at least 4 characters.',
    };
  }

  if (stripped.length > 64) {
    return {
      valid: false,
      raw,
      normalized: stripped,
      format: 'INVALID',
      errorCode: 'TOO_LONG',
      reason: 'Barcode exceeds maximum supported length (64 characters).',
    };
  }

  if (!/^[A-Za-z0-9._\-/+]+$/.test(stripped)) {
    return {
      valid: false,
      raw,
      normalized: stripped,
      format: 'INVALID',
      errorCode: 'INVALID_CHARACTERS',
      reason: 'Barcode contains unsupported symbols or spaces.',
    };
  }

  // Pure numeric barcodes of standard GS1 lengths require check-digit verification
  if (/^\d+$/.test(stripped)) {
    let format: BarcodeFormat = 'CODE-128';
    if (stripped.length === 13) format = 'EAN-13';
    else if (stripped.length === 8) format = 'EAN-8';
    else if (stripped.length === 12) format = 'UPC-A';

    if (format === 'EAN-13' || format === 'EAN-8' || format === 'UPC-A') {
      const expected = computeGtinCheckDigit(stripped.slice(0, -1));
      const actual = Number(stripped[stripped.length - 1]);
      if (expected !== actual) {
        return {
          valid: false,
          raw,
          normalized: stripped,
          format: 'INVALID',
          errorCode: 'INVALID_CHECKSUM',
          reason: `Invalid ${format} check digit (expected ${expected}, received ${actual}).`,
        };
      }
      return {
        valid: true,
        raw,
        normalized: stripped,
        format,
        errorCode: null,
        reason: null,
      };
    }

    return {
      valid: true,
      raw,
      normalized: stripped,
      format: 'CODE-128',
      errorCode: null,
      reason: null,
    };
  }

  return {
    valid: true,
    raw,
    normalized: stripped.toUpperCase(),
    format: /^[A-Z0-9-]+$/i.test(stripped) ? 'INTERNAL_SKU' : 'CODE-128',
    errorCode: null,
    reason: null,
  };
}

/**
 * Deterministic keyboard-wedge USB barcode scanner state machine.
 *
 * Design guarantees:
 * 1. Never interferes with normal text inputs (`INPUT`, `TEXTAREA`, `SELECT`, `contentEditable`,
 *    or elements marked `data-rf-ignore-scanner="true"`).
 * 2. Reliably detects rapid keystroke bursts (< maxInterKeyDelayMs per character) when focus
 *    is outside editable text fields, or inside a dedicated scanner input (`data-rf-scanner-input="true"`).
 * 3. Rejects slow human typing bursts from triggering accidental global barcode scans.
 * 4. Validates barcode format & GS1 checksums and routes invalid barcodes to `onInvalidScan`.
 */
export class KeyboardWedgeScannerEngine {
  private readonly maxInterKeyDelayMs: number;
  private readonly minLength: number;
  private readonly maxLength: number;
  private readonly maxTotalDurationMs: number;
  private readonly terminators: Set<string>;
  private readonly duplicateCooldownMs: number;
  private readonly onScan: (event: BarcodeScanEvent) => void;
  private readonly onInvalidScan?: (event: BarcodeScanEvent) => void;

  private buffer = '';
  private firstKeyTimeMs = 0;
  private lastKeyTimeMs = 0;
  private intervals: number[] = [];
  private lastEmittedCode: string | null = null;
  private lastEmittedAtMs = 0;

  constructor(options: KeyboardWedgeOptions) {
    this.maxInterKeyDelayMs = options.maxInterKeyDelayMs ?? 55;
    this.minLength = options.minLength ?? 4;
    this.maxLength = options.maxLength ?? 64;
    this.maxTotalDurationMs = options.maxTotalDurationMs ?? 1200;
    this.terminators = new Set(options.terminators ?? ['Enter', 'Tab']);
    this.duplicateCooldownMs = Math.max(0, options.duplicateCooldownMs ?? 0);
    this.onScan = options.onScan;
    this.onInvalidScan = options.onInvalidScan;
  }

  reset(): void {
    this.buffer = '';
    this.firstKeyTimeMs = 0;
    this.lastKeyTimeMs = 0;
    this.intervals = [];
  }

  /**
   * Processes one keyboard event and returns `{ shouldPreventDefault }` so the DOM binder
   * only intercepts confirmed rapid scanner terminators without ever blocking normal typing.
   */
  handleKey(input: ScannerKeyInput): { handled: boolean; shouldPreventDefault: boolean } {
    if (input.ctrlKey || input.altKey || input.metaKey) {
      this.reset();
      return { handled: false, shouldPreventDefault: false };
    }

    if (input.isScannerIgnoredTarget) {
      this.reset();
      return { handled: false, shouldPreventDefault: false };
    }

    // Never interfere with regular editable fields (cash tendered, card ref, notes, search, etc.)
    if (input.isEditableTarget && !input.isDedicatedScannerInput) {
      this.reset();
      return { handled: false, shouldPreventDefault: false };
    }

    // Terminator key ends a rapid scan burst
    if (this.terminators.has(input.key)) {
      if (this.buffer.length === 0) {
        return { handled: false, shouldPreventDefault: false };
      }

      const totalDurationMs = Math.max(0, input.timestampMs - this.firstKeyTimeMs);
      const lastGapMs = input.timestampMs - this.lastKeyTimeMs;
      const avgIntervalMs =
        this.intervals.length > 0
          ? this.intervals.reduce((acc, n) => acc + n, 0) / this.intervals.length
          : 0;

      const isRapidBurst =
        this.buffer.length >= this.minLength &&
        lastGapMs <= this.maxInterKeyDelayMs * 2 &&
        totalDurationMs <= this.maxTotalDurationMs &&
        avgIntervalMs <= this.maxInterKeyDelayMs;

      const rawValue = this.buffer;
      this.reset();

      if (!isRapidBurst) {
        return { handled: false, shouldPreventDefault: false };
      }

      const validation = validateBarcodeFormat(rawValue);
      const event: BarcodeScanEvent = {
        rawValue,
        normalizedValue: validation.normalized,
        validation,
        source: 'keyboard_wedge_rapid',
        avgKeystrokeIntervalMs: Math.round(avgIntervalMs * 10) / 10,
        durationMs: Math.round(totalDurationMs),
        scannedAt: new Date().toISOString(),
      };

      if (validation.valid) {
        const isDuplicateBounce =
          this.duplicateCooldownMs > 0 &&
          this.lastEmittedCode === validation.normalized &&
          input.timestampMs - this.lastEmittedAtMs >= 0 &&
          input.timestampMs - this.lastEmittedAtMs < this.duplicateCooldownMs;
        if (!isDuplicateBounce) {
          this.lastEmittedCode = validation.normalized;
          this.lastEmittedAtMs = input.timestampMs;
          this.onScan(event);
        }
      } else {
        this.onInvalidScan?.(event);
      }

      // Prevent form double-submission or focus jump on Tab when a rapid hardware burst was captured
      return { handled: true, shouldPreventDefault: true };
    }

    // Ignore non-printable navigation/modifier keys (Shift, ArrowLeft, CapsLock, etc.)
    if (input.key.length !== 1) {
      return { handled: false, shouldPreventDefault: false };
    }

    const gapMs = this.buffer.length > 0 ? input.timestampMs - this.lastKeyTimeMs : 0;

    if (this.buffer.length > 0 && gapMs > this.maxInterKeyDelayMs) {
      // Previous keystrokes were slow (human typing) — start a fresh candidate buffer
      this.reset();
    }

    if (this.buffer.length === 0) {
      this.firstKeyTimeMs = input.timestampMs;
    } else {
      this.intervals.push(gapMs);
    }

    if (this.buffer.length < this.maxLength) {
      this.buffer += input.key;
      this.lastKeyTimeMs = input.timestampMs;
    }

    // Never block normal character entry while buffering
    return { handled: false, shouldPreventDefault: false };
  }
}

export function isEditableDomTarget(target: EventTarget | null): {
  isEditableTarget: boolean;
  isDedicatedScannerInput: boolean;
  isScannerIgnoredTarget: boolean;
} {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return {
      isEditableTarget: false,
      isDedicatedScannerInput: false,
      isScannerIgnoredTarget: false,
    };
  }

  const tag = target.tagName.toUpperCase();
  const isDedicatedScannerInput = target.dataset?.rfScannerInput === 'true';
  const isScannerIgnoredTarget =
    target.dataset?.rfIgnoreScanner === 'true' ||
    Boolean(target.closest?.('[data-rf-ignore-scanner="true"]'));

  const isEditableTarget =
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable;

  return {
    isEditableTarget,
    isDedicatedScannerInput,
    isScannerIgnoredTarget,
  };
}

/**
 * Attaches a global keyboard-wedge USB barcode scanner listener to `window` (browser/Tauri WebView).
 */
export function attachKeyboardWedgeScanner(
  options: KeyboardWedgeOptions
): BarcodeScannerAdapter {
  const engine = new KeyboardWedgeScannerEngine(options);
  let running = false;

  const listener = (event: KeyboardEvent) => {
    const targetFlags = isEditableDomTarget(event.target);
    const result = engine.handleKey({
      key: event.key,
      timestampMs: event.timeStamp || Date.now(),
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      ...targetFlags,
    });
    if (result.shouldPreventDefault) {
      event.preventDefault();
    }
  };

  return {
    getDescriptor(): HardwareDeviceDescriptor {
      return {
        deviceId: 'usb_keyboard_wedge_scanner',
        kind: 'barcode_scanner',
        label: 'USB HID Keyboard-Wedge Barcode Scanner',
        manufacturer: null,
        model: null,
        mode: typeof window !== 'undefined' ? 'browser_fallback' : 'unavailable',
        status: typeof window !== 'undefined' ? 'ready' : 'unavailable',
        isSimulated: false,
        physicallyConnected: false,
        testedOnPhysicalHardware: false,
        supportsCashDrawerKick: false,
        reason:
          'Captures rapid USB HID keyboard-wedge keystroke bursts globally without interfering with normal text inputs. Physical USB scanner not yet purchased or connected.',
        capabilities: [
          'rapid_burst_detection',
          'editable_field_isolation',
          'gs1_checksum_validation',
        ],
      };
    },
    start() {
      if (running || typeof window === 'undefined') return;
      window.addEventListener('keydown', listener, true);
      running = true;
    },
    stop() {
      if (!running || typeof window === 'undefined') return;
      window.removeEventListener('keydown', listener, true);
      engine.reset();
      running = false;
    },
    isRunning() {
      return running;
    },
  };
}

/**
 * Development & automated testing barcode scanner simulator.
 * Explicitly tagged `mode: 'simulated'` and `testedOnPhysicalHardware: false`.
 */
export class SimulatedBarcodeScannerAdapter implements BarcodeScannerAdapter {
  private readonly onScan: (event: BarcodeScanEvent) => void;
  private readonly onInvalidScan?: (event: BarcodeScanEvent) => void;
  private readonly allowInProduction: boolean;
  private readonly productionOverride?: boolean;
  private running = false;

  constructor(options: {
    onScan: (event: BarcodeScanEvent) => void;
    onInvalidScan?: (event: BarcodeScanEvent) => void;
    allowInProduction?: boolean;
    /** Optional explicit flag for deterministic unit tests simulating production builds. */
    isProduction?: boolean;
  }) {
    this.onScan = options.onScan;
    this.onInvalidScan = options.onInvalidScan;
    this.allowInProduction = options.allowInProduction === true;
    this.productionOverride = options.isProduction;
  }

  private assertAllowed(): void {
    if (isProductionClientRuntime(this.productionOverride) && !this.allowInProduction) {
      const err = new Error('Simulated barcode scanner adapter is disabled in production.');
      (err as Error & { code: string }).code = 'SIMULATOR_DISABLED_IN_PRODUCTION';
      throw err;
    }
  }

  getDescriptor(): HardwareDeviceDescriptor {
    const blockedInProd =
      isProductionClientRuntime(this.productionOverride) && !this.allowInProduction;
    return {
      deviceId: 'dev_simulated_barcode_scanner',
      kind: 'barcode_scanner',
      label: 'Simulated USB Barcode Scanner (Development Only)',
      manufacturer: null,
      model: null,
      mode: blockedInProd ? 'unavailable' : 'simulated',
      status: blockedInProd ? 'unavailable' : 'ready',
      isSimulated: true,
      physicallyConnected: false,
      testedOnPhysicalHardware: false,
      supportsCashDrawerKick: false,
      reason: blockedInProd
        ? 'Simulated barcode scanner is disabled in production builds.'
        : 'Deterministic test/development scanner simulator.',
      capabilities: blockedInProd ? [] : ['deterministic_scan_injection', 'gs1_checksum_validation'],
    };
  }

  start(): void {
    this.assertAllowed();
    this.running = true;
  }

  stop(): void {
    this.running = false;
  }

  isRunning(): boolean {
    return this.running;
  }

  simulateScan(rawBarcode: string): BarcodeScanEvent {
    this.assertAllowed();
    const validation = validateBarcodeFormat(rawBarcode);
    const event: BarcodeScanEvent = {
      rawValue: rawBarcode,
      normalizedValue: validation.normalized,
      validation,
      source: 'simulated_scanner',
      avgKeystrokeIntervalMs: 12,
      durationMs: Math.max(12, rawBarcode.length * 12),
      scannedAt: new Date().toISOString(),
    };
    if (this.running) {
      if (validation.valid) {
        this.onScan(event);
      } else {
        this.onInvalidScan?.(event);
      }
    }
    return event;
  }
}

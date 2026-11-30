export type HardwareDeviceKind =
  | 'barcode_scanner'
  | 'receipt_printer'
  | 'cash_drawer'
  | 'payment_terminal';

export type HardwareExecutionMode =
  | 'physical'
  | 'simulated'
  | 'browser_fallback'
  | 'unavailable';

export type HardwareAvailabilityStatus =
  | 'ready'
  | 'degraded'
  | 'unavailable'
  | 'unconfigured'
  | 'requires_provider_sdk';

export type PrinterFaultCode =
  | 'PRINTER_OFFLINE'
  | 'PAPER_OUT'
  | 'COVER_OPEN'
  | 'DRIVER_UNAVAILABLE'
  | 'SIMULATOR_DISABLED_IN_PRODUCTION'
  | 'PRINT_FAILED';

export interface HardwareDeviceDescriptor {
  deviceId: string;
  kind: HardwareDeviceKind;
  label: string;
  /** Null when generic / physical manufacturer has not been purchased or assigned yet. */
  manufacturer: string | null;
  /** Null when generic / physical model has not been purchased or assigned yet. */
  model: string | null;
  mode: HardwareExecutionMode;
  status: HardwareAvailabilityStatus;
  /** True when backed by a development simulator or mock adapter. */
  isSimulated: boolean;
  /** True ONLY when an actual physical peripheral is detected and connected. */
  physicallyConnected: boolean;
  /** Explicitly separates simulated/mock devices from verified physical hardware. */
  testedOnPhysicalHardware: boolean;
  supportsCashDrawerKick: boolean;
  requiresProviderSdk?: boolean;
  reason: string;
  capabilities: string[];
}

export interface DesktopRuntimeDiagnostics {
  runtime: 'web_browser' | 'tauri_windows_desktop';
  hostPlatform: string;
  tauriSupported: boolean;
  windowsSpoolerSupported: boolean;
  missingDesktopDependencies: string[];
  physicalHardwareTested: boolean;
}

export interface ReceiptDocumentLine {
  name: string;
  sku: string;
  variationName?: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface ReceiptDocumentPayment {
  method: 'cash' | 'card';
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'unknown';
  amountCents: number;
  tenderedCents: number | null;
  changeDueCents: number | null;
  providerReference: string;
  isSimulated: boolean;
}

export interface ReceiptDocument {
  saleNumber: string;
  occurredAt: string;
  shopName: string;
  shopAddressLine?: string;
  shopCityPostal?: string;
  terminalCode: string;
  cashierName: string;
  locale: 'es' | 'en';
  paperWidthCols?: 32 | 42 | 48;
  subtotalCents: number;
  totalCents: number;
  paidCents: number;
  changeDueCents: number | null;
  items: ReceiptDocumentLine[];
  payments: ReceiptDocumentPayment[];
  footerNote?: string;
  /** Requests RJ11/RJ12 cash drawer kick ONLY when the active printer adapter supports it. */
  openCashDrawer?: boolean;
}

export interface PrinterAvailabilityCheck {
  adapterId: string;
  label: string;
  manufacturer: string | null;
  model: string | null;
  mode: HardwareExecutionMode;
  isSimulated: boolean;
  physicallyConnected: boolean;
  available: boolean;
  status: HardwareAvailabilityStatus;
  testedOnPhysicalHardware: boolean;
  supportsEscPos: boolean;
  supportsCashDrawerKick: boolean;
  windowsDriverName: string | null;
  faultCode: PrinterFaultCode | null;
  message: string;
  checkedAt: string;
}

export interface PrintJobResult {
  ok: boolean;
  jobId: string;
  adapterId: string;
  mode: HardwareExecutionMode;
  isSimulated: boolean;
  testedOnPhysicalHardware: boolean;
  bytesWritten: number;
  escPosPreviewText?: string;
  /** First portion of generated ESC/POS bytes as hex for diagnostic inspection. */
  escPosBytesHex?: string;
  drawerTriggered: boolean;
  errorCode: PrinterFaultCode | null;
  errorMessage: string | null;
  printedAt: string;
}

export type CashDrawerCommandType = 'open_pulse' | 'status_query' | 'close_simulated';

export type CashDrawerState = 'closed' | 'open_simulated' | 'unknown';

export interface CashDrawerCommandRecord {
  commandId: string;
  command: CashDrawerCommandType;
  reason: string;
  saleNumber: string | null;
  pulseBytesHex: string | null;
  mode: HardwareExecutionMode;
  ok: boolean;
  executedAt: string;
}

export interface CashDrawerStatusCheck {
  adapterId: string;
  label: string;
  manufacturer: string | null;
  model: string | null;
  mode: HardwareExecutionMode;
  isSimulated: boolean;
  physicallyConnected: boolean;
  testedOnPhysicalHardware: boolean;
  supported: boolean;
  status: HardwareAvailabilityStatus;
  drawerState: CashDrawerState;
  lastCommand: CashDrawerCommandRecord | null;
  message: string;
  checkedAt: string;
}

export interface CashDrawerKickResult {
  ok: boolean;
  adapterId: string;
  mode: HardwareExecutionMode;
  isSimulated: boolean;
  testedOnPhysicalHardware: boolean;
  supported: boolean;
  command?: CashDrawerCommandType;
  drawerState?: CashDrawerState;
  pulseBytesHex?: string;
  errorCode:
    | 'CASH_DRAWER_UNSUPPORTED'
    | 'CASH_DRAWER_UNAUTHORIZED'
    | 'PRINTER_UNAVAILABLE'
    | 'SIMULATOR_DISABLED_IN_PRODUCTION'
    | null;
  errorMessage: string | null;
  triggeredAt: string;
}

export type BarcodeFormat =
  | 'EAN-13'
  | 'EAN-8'
  | 'UPC-A'
  | 'CODE-128'
  | 'INTERNAL_SKU'
  | 'INVALID';

export type BarcodeValidationErrorCode =
  | 'EMPTY'
  | 'TOO_SHORT'
  | 'TOO_LONG'
  | 'INVALID_CHARACTERS'
  | 'INVALID_CHECKSUM';

export interface BarcodeValidationResult {
  valid: boolean;
  raw: string;
  normalized: string;
  format: BarcodeFormat;
  errorCode: BarcodeValidationErrorCode | null;
  reason: string | null;
}

export interface BarcodeScanEvent {
  rawValue: string;
  normalizedValue: string;
  validation: BarcodeValidationResult;
  source: 'keyboard_wedge_rapid' | 'manual_submit' | 'simulated_scanner';
  avgKeystrokeIntervalMs: number;
  durationMs: number;
  scannedAt: string;
}

export type PaymentSimulationScenario =
  | 'approved'
  | 'declined'
  | 'cancelled'
  | 'timeout'
  | 'pending';

export interface PaymentTerminalSimulationResult {
  idempotencyKey: string;
  adapterId: string;
  scenario: PaymentSimulationScenario;
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'unknown';
  providerReference: string;
  failureReason: string;
  amountCents: number;
  currencyCode: 'EUR';
  isSimulated: true;
  physicallyConnected: false;
  testedOnPhysicalHardware: false;
  replayed: boolean;
  executedAt: string;
}

export interface PaymentTerminalProviderDiagnostics {
  providerId: string;
  providerName: string;
  manufacturer: string | null;
  model: string | null;
  mode: HardwareExecutionMode;
  status: HardwareAvailabilityStatus;
  isSimulated: boolean;
  physicallyConnected: boolean;
  testedOnPhysicalHardware: boolean;
  requiresProviderSdk: boolean;
  credentialsConfigured: boolean;
  serverSideCredentialsOnly: true;
  bankDependencyNotice: string;
  supportedOperations: Array<'request' | 'status' | 'cancel' | 'reconcile'>;
}

export interface HardwareStatusSummary {
  totalRegisteredAdapters: number;
  simulatedCount: number;
  browserFallbackCount: number;
  physicallyConnectedCount: number;
  physicallyTestedCount: number;
  awaitingPhysicalHardwareCount: number;
}

export interface HardwareSystemSnapshot {
  runtime: DesktopRuntimeDiagnostics;
  summary: HardwareStatusSummary;
  devices: HardwareDeviceDescriptor[];
  printers: PrinterAvailabilityCheck[];
  cashDrawers: CashDrawerStatusCheck[];
  paymentTerminal: PaymentTerminalProviderDiagnostics;
  securityPolicy: {
    authenticatedClientsOnly: true;
    trustedClientHeaderRequired: 'X-RetailFlow-Client';
    unrestrictedLanEndpointsExposed: false;
    credentialsStoredServerSideOnly: true;
  };
  inspectedAt: string;
}

export interface CachedHardwareSnapshotRecord {
  snapshot: HardwareSystemSnapshot;
  cachedAt: string;
}

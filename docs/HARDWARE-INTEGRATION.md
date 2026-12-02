# RetailFlow POS — Hardware Integration Architecture

## 1. Environment Inspection & Hardware Acquisition Status

Inspected runtime environment prior to implementation:

| Component | Inspection Result | Impact |
| --- | --- | --- |
| Operating System | `Linux 4.19.0-gvisor x86_64` (sandboxed container) | No Windows Print Spooler (`winspool.drv`), no PowerShell/WMIC, no CUPS (`lp`/`lpstat`), no USB host passthrough (`lsusb`). |
| Node.js Runtime | `v22.23.5` | Full support for TypeScript, Fastify 5, ESC/POS binary encoding (`Uint8Array`), and Vitest automated test suites. |
| Desktop / Tauri Toolchain | `rustc`, `cargo`, `tauri`, `@tauri-apps/api`, `src-tauri/` **NOT present** | Native Tauri 2 Windows capabilities cannot be compiled or invoked in this container. Runtime detection (`src/lib/hardware/desktop-bridge.ts`) activates Tauri IPC **only** when `window.__TAURI_INTERNALS__` is genuinely present. |
| Physical POS Peripherals | **Not yet purchased or received** | Hardware manufacturers, models, and bank acquirer SDKs are not yet available. All adapters currently use **generic device interfaces** and **explicitly labeled development simulators** (`manufacturer: null`, `model: null`, `physicallyConnected: false`, `testedOnPhysicalHardware: false`). |

---

## 2. Modular Device Abstraction Layer (DAL)

Every peripheral is isolated behind strict TypeScript interfaces and modular registries so simulated adapters, browser fallbacks, and future manufacturer-specific drivers can be added without restructuring POS checkout, receipts, or backend routes.

### 2.1 USB HID Barcode Scanner (`src/lib/hardware/scanner.ts`, `src/lib/hardware/device-registry.ts`)
- **Interface:** `BarcodeScannerAdapter` (`getDescriptor`, `start`, `stop`, `isRunning`).
- **Generic USB HID Keyboard-Wedge Adapter (`KeyboardWedgeScannerEngine` + `attachKeyboardWedgeScanner`):**
  - Detects rapid USB HID keystroke bursts (inter-keystroke interval `<= 55ms`, terminated by `Enter` or `Tab`) globally on the POS workstation.
  - **Normal Text Field Isolation:** Never intercepts typing inside standard `<input>`, `<textarea>`, `<select>`, `contentEditable`, or `[data-rf-ignore-scanner="true"]` elements. Dedicated POS barcode inputs use `data-rf-scanner-input="true"` so rapid wedge bursts and manual SKU searches coexist without double submission.
  - **Validation & Unknown Handling (`validateBarcodeFormat`):** Strips ASCII control prefixes/suffixes, validates length (4–64 chars), verifies GS1 Mod-10 check digits for `EAN-13`, `EAN-8`, and `UPC-A`, supports `CODE-128` / internal SKUs, and separates invalid format/checksum errors from valid barcodes missing from the catalog.
- **Simulated Scanner Adapter (`SimulatedBarcodeScannerAdapter`):** `mode: 'simulated'`, `isSimulated: true`, `physicallyConnected: false`, `testedOnPhysicalHardware: false`. Powers both automated tests and the interactive **Hardware Diagnostics** scanner simulator.

### 2.2 Thermal Receipt Printer (`src/shared/hardware/escpos.ts`, `src/lib/hardware/printer.ts`, `src/server/hardware/printer-service.ts`)
- **ESC/POS Binary Encoder (`src/shared/hardware/escpos.ts`):**
  - Generic, vendor-neutral `Uint8Array` ESC/POS generator (`ESC @`, `ESC t 16` WPC1252 Spanish/EUR code page, alignment, bold/double-height headers, `GS V 66 0` partial cut).
  - Strips all ASCII control bytes (`< 0x20`, `0x7F`) from dynamic text fields to prevent ESC/GS command injection via product names or shop footers.
  - Strictly excludes VAT/tax lines in Phase 1.
  - Appends the standard RJ11/RJ12 cash drawer kick pulse (`ESC p 0 25 250`) **only** when BOTH `receipt.openCashDrawer === true` AND the active printer adapter explicitly declares `supportsCashDrawerKick === true`.
- **Client Adapters (`src/lib/hardware/printer.ts`):**
  - `BrowserPrintPreviewAdapter`: Renders receipt print preview and invokes the browser/OS print dialog (`supportsCashDrawerKick: false`).
  - `TauriWindowsPrinterAdapter`: Typed IPC bridge (`pos_list_windows_printers`, `pos_check_windows_printer`, `pos_print_raw_escpos`, `pos_open_cash_drawer`). Reports `unavailable` when Tauri is absent and never invents a default manufacturer or model name.
- **Server Adapters (`src/server/hardware/printer-service.ts`):**
  - `WindowsDriverPrinterAdapter`: Validates server-configured printer name (`HARDWARE_WINDOWS_PRINTER_NAME`) without shell execution. Reports `DRIVER_UNAVAILABLE` on non-Windows hosts.
  - `SimulatedEscPosPrinterAdapter` (Development/Test Only): Generates genuine ESC/POS binary frames + hex byte inspection + formatted 80mm thermal preview text, supports availability checks and fault injection (`ready`, `paper_out`, `offline`, `driver_error`), and is **strictly blocked in `NODE_ENV=production`** (`403 SIMULATOR_DISABLED_IN_PRODUCTION`).

### 2.3 Standalone Cash Drawer Abstraction (`src/server/hardware/cash-drawer-service.ts`)
- **Interface:** `CashDrawerAdapter` (`checkStatus`, `executeCommand`, `getCommandHistory`).
- **Printer-Backed Adapter (`PrinterBackedCashDrawerAdapter`):** Delegates `open_pulse` to a backing thermal printer's RJ11/RJ12 kick port and returns `409 CASH_DRAWER_UNSUPPORTED` whenever the backing printer is unavailable or lacks kick support.
- **Simulated Cash Drawer Adapter (`SimulatedCashDrawerAdapter`, Development/Test Only):**
  - Supports `open_pulse` (standard `1B 70 00 19 FA` ESC/POS pulse), `status_query`, and `close_simulated`.
  - Tracks simulated drawer state (`closed` / `open_simulated`) and recent command history.
  - Strictly disabled in `NODE_ENV=production` (`403 SIMULATOR_DISABLED_IN_PRODUCTION`).

### 2.4 Generic Bank Payment Terminal (`src/server/payment-adapters.ts`, `src/server/hardware/payment-provider.ts`)
- **Generic Provider Interface (`CardTerminalAdapter`):** Supports `initiatePayment`, `queryPaymentStatus`, `cancelPendingPayment`, and reconciliation (`/api/sales/:id/payments/:paymentId/reconcile`).
- **Simulated Development Adapter (`SimulatedDevCardTerminalAdapter`):**
  - Enforces strict idempotency by `idempotencyKey` (replayed calls return the existing attempt without double-charging).
  - Deterministically simulates all required diagnostic and checkout responses: **`approved`**, **`declined`**, **`cancelled`**, **`timeout`** (mapped safely to uncertain status **`unknown`**, requiring status query / reconciliation before any retry), and **`pending`**.
  - Exposed in the Hardware Diagnostics page via `POST /api/hardware/payment-terminal/simulate` (dev/test only — blocked in `NODE_ENV=production`).
- **Server-Side Credentials Only:** Provider environment variables (`PAYMENT_TERMINAL_PROVIDER`, `PAYMENT_TERMINAL_MERCHANT_ID`, `PAYMENT_TERMINAL_TERMINAL_ID`, `PAYMENT_TERMINAL_API_KEY`, `PAYMENT_TERMINAL_ENDPOINT`) are read exclusively on the server and never exposed to the browser.
- **Bank Dependency Disclaimer:**
  > **No physical bank payment terminal, acquirer contract, or official provider SDK has been supplied yet.** RetailFlow POS does **not** invent proprietary bank protocols, SDK methods, or credentials, and does **not** claim real payment terminal integration is complete.

---

## 3. Hardware Diagnostics Page

Accessible via **Settings → Hardware Diagnostics** (and via the **HW Diagnostics** shortcut in the POS header):
- **Summary KPI Strip:** Explicitly counts `Simulated Adapters`, `Physically Connected` (`0`), `Tested on Physical HW` (`0`), and `Awaiting Physical Hardware` (`4`).
- **Adapter Inventory Table:** Lists every registered scanner, printer, cash drawer, and payment terminal adapter with its `Manufacturer / Model` (`Generic (Pending hardware)`), `Mode` (`Simulated (Dev)` / `Browser` / `Unavailable`), `Physical Hardware` (`Not connected · Untested`), and live `Status`.
- **Interactive Simulators:**
  1. USB HID Barcode Scanner (isolated normal text field + simulated EAN-13, EAN-8, invalid check digit, unknown code, and custom barcode injection).
  2. Thermal Receipt Printer (availability check, fault injection, ESC/POS test receipt generation, 80mm preview, hex byte inspection, and Browser Print Preview).
  3. Cash Drawer (`open_pulse`, `status_query`, `close_simulated`, state indicator, and command history log).
  4. Generic Bank Payment Terminal (`approved`, `declined`, `cancelled`, `timeout` simulation + `query_status`, reconcile, and `cancel` lifecycle actions).

---

## 4. Security Boundaries for Local Hardware APIs

- **No Unrestricted Local Network Ports:** RetailFlow POS does not expose an unauthenticated secondary HTTP daemon on `0.0.0.0` or localhost.
- **Authenticated & Role-Checked:** Every `/api/hardware/*` route enforces `requireAuth` (valid Bearer session token) and `requirePermission('pos:operate')`.
- **Trusted Application Client Guard (`src/server/hardware/security.ts`):** Every `/api/hardware/*` request must include `X-RetailFlow-Client: retailflow-web` (or `retailflow-tauri-desktop`) and pass same-origin / trusted `Origin` validation against the server host or `APP_URL`, rejecting cross-origin or raw LAN probes with `403`.
- **Production Simulator Lockout:** All development simulators (`SimulatedEscPosPrinterAdapter`, `SimulatedCashDrawerAdapter`, `SimulatedDevCardTerminalAdapter`) return `403 SIMULATOR_DISABLED_IN_PRODUCTION` when `NODE_ENV=production`.
- **Audit Logging:** Receipt prints, print failures, cash drawer commands, and diagnostic simulations are recorded in `activity_logs` with staff actor, adapter ID, execution mode, and outcome.

---

## 5. Separation of Simulated vs. Physical Testing

| Hardware Category | Automated / Simulated Verification Executed | Physical Hardware Tested |
| --- | --- | --- |
| USB HID Barcode Scanner | Rapid burst detection, editable text-field isolation, EAN-13/EAN-8/UPC-A checksum validation, invalid & unknown barcode handling, simulated scan injection, modular registry (`tests/hardware-scanner.test.ts`) | **No** (pending physical USB HID scanner) |
| Thermal Receipt Printer (ESC/POS + Preview) | ESC/POS binary frames & hex bytes, WPC1252 Spanish/EUR encoding, control-byte injection stripping, availability checks, fault handling (`paper_out`, `offline`, `driver_error`), Windows driver unavailability on Linux, browser print preview, prod simulator lockout (`tests/hardware-printer-escpos.test.ts`, `tests/hardware-api.integration.test.ts`) | **No** (pending Windows host + physical thermal printer) |
| Cash Drawer (RJ11/RJ12) | Standalone `CashDrawerAdapter`, simulated `open_pulse` (`1B 70 00 19 FA`), `status_query`, `close_simulated`, command history, `409 CASH_DRAWER_UNSUPPORTED` on unsupported adapters, prod lockout (`tests/hardware-printer-escpos.test.ts`, `tests/hardware-api.integration.test.ts`) | **No** (pending physical cash drawer wired to thermal printer) |
| Bank Card Payment Terminal | Generic provider contract, idempotent `approved`, `declined`, `cancelled`, and `timeout` (`unknown`) outcomes, `query_status` reconciliation, `cancel`, server-side env credential boundary without leakage, prod simulator lockout (`tests/payment-adapters.test.ts`, `tests/hardware-api.integration.test.ts`) | **No** (pending actual bank acquirer, official SDK & physical terminal) |

---

## 6. Outstanding Physical Hardware & Vendor Requirements

Development is **not blocked** by hardware procurement. Once the shop purchases/receives physical peripherals, supply the following items to finalize physical integration and on-site testing:

1. **USB Barcode Scanner:**
   - Confirm manufacturer and model.
   - Verify keyboard-wedge USB HID mode (Spanish ISO keyboard layout check for `-` / alphanumeric characters) and confirm suffix terminator (`Enter` / `CR`).
   - Run physical scan verification across EAN-13, EAN-8, UPC-A, and internal SKU labels.
2. **Thermal Receipt Printer (Windows):**
   - Confirm manufacturer, model, paper width (`80mm` / 48 cols vs `58mm` / 32 cols), and connection interface (USB vs Ethernet).
   - Confirm official Windows driver installation and exact Windows Print Spooler queue name (`HARDWARE_WINDOWS_PRINTER_NAME`).
   - Verify ESC/POS command compatibility (WPC1252 `€` / `ñ` / accented characters, partial cut, and RJ11/RJ12 kick pin `m=0` vs `m=1`).
3. **Cash Drawer:**
   - Confirm manufacturer, model, and trigger interface (printer-kicked RJ11/RJ12 24V solenoid vs standalone USB/Serial).
   - Confirm whether hardware drawer-open sensor feedback is supported by the chosen printer/drawer combination.
4. **Bank-Provided Card Payment Terminal:**
   - Confirm Spanish bank / payment acquirer and physical terminal manufacturer/model.
   - Confirm integration mode: **standalone manual verification** (already supported by `ExternalBankTerminalAdapter`) vs **semi-integrated local/cloud SDK**.
   - Provide official vendor API/SDK documentation, sandbox credentials, and certification test plan (stored strictly in server-side environment variables).
5. **Windows Desktop Packaging (Tauri 2 — Separate Implementation Phase):**
   - `src-tauri/`, Rust/Tauri configuration, and Windows native packaging are **not present** in this repository. Do **not** assume desktop packaging exists until completed on a Windows build host.
   - **Required Toolchain & Package Dependencies:**
     - Windows 10/11 build host (`x86_64-pc-windows-msvc` target), Rust toolchain (`rustc` + `cargo`), Visual Studio C++ Build Tools (MSVC linker + Windows SDK), and Microsoft Edge WebView2 Runtime.
     - `@tauri-apps/cli` (dev dependency), `@tauri-apps/api`, and Tauri SQLite plugin (`tauri-plugin-sql` or native `rusqlite` bridge) initialized inside `src-tauri/`.
     - Optional Windows Authenticode code-signing certificate for MSI/NSIS installer distribution.
   - **Required Native Capabilities (`src-tauri/`):**
     - Implement the four typed Tauri IPC commands matching `src/lib/hardware/desktop-bridge.ts`: `pos_list_windows_printers`, `pos_check_windows_printer`, `pos_print_raw_escpos`, and `pos_open_cash_drawer`, calling Win32 Print Spooler (`winspool.drv` — `OpenPrinterW`, `StartDocPrinterW`, `WritePrinter`, `EndDocPrinter`, `ClosePrinter`) with `RAW` datatype for ESC/POS byte frames and zero shell execution.
     - Wire the desktop SQLite persistence bridge so `SqliteDesktopOfflineAdapter` (`src/lib/offline/sqlite-desktop-adapter.ts`) runs against an encrypted/OS-protected local SQLite file under `%LOCALAPPDATA%\RetailFlowPOS` (outside the web bundle) with WAL mode and crash-recovery verification.
     - Restrict Tauri IPC capability manifests (`src-tauri/capabilities/`) strictly to the packaged POS window origin; never open an unauthenticated localhost/LAN hardware port.
   - **Required Verification Steps on a Windows Workstation (All Currently UNVERIFIED):**
     - Build signed/unsigned Windows installer (`tauri build`), install cleanly on Windows 10/11, and confirm `window.__TAURI_INTERNALS__` activates `TauriWindowsPrinterAdapter`.
     - Verify local SQLite offline product lookup, sealed cash checkout, forced process termination (`taskkill /F`), restart crash recovery, and idempotent reconciliation against Cloud SQL once connectivity returns.
     - Verify physical USB HID barcode scanner burst capture (Spanish ISO layout), physical 80mm thermal printer ESC/POS output (`€`, `ñ`, accented characters, partial cut, paper-out/offline fault handling), physical RJ11/RJ12 cash drawer kick pulse, and physical bank payment terminal approval/decline/cancel/timeout recovery.

---

## 7. Adding Manufacturer/Model Adapters Without Restructuring

When physical hardware is purchased, new vendor-specific adapters plug into the existing registries in a single file per device without modifying POS checkout, receipt modals, or API routes:

- **Client Scanner / Printer:** Implement `BarcodeScannerAdapter` or `ClientReceiptPrinterAdapter` and register via `clientHardwareRegistry.registerScanner(adapter)` / `clientHardwareRegistry.registerPrinter(adapter)` in `src/lib/hardware/device-registry.ts`.
- **Server Printer:** Implement `ServerReceiptPrinterAdapter` (setting real `manufacturer`, `model`, `physicallyConnected`, and `testedOnPhysicalHardware`) and register via `hardwareRegistry.registerPrinter(adapter)`.
- **Server Cash Drawer:** Implement `CashDrawerAdapter` and register via `hardwareRegistry.registerCashDrawer(adapter)`.
- **Server Bank Payment Terminal:** Implement `CardTerminalAdapter` using authentic vendor SDK calls + server-side `process.env` credentials and register via `paymentAdapters.register(adapter)`.

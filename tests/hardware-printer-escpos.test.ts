import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  encodeCashDrawerPulse,
  encodeEscPosReceipt,
  encodeWpc1252,
  ESCPOS_CODEPAGE_WPC1252,
  ESCPOS_INIT,
  ESCPOS_PARTIAL_CUT,
  formatEscPosPreviewText,
} from '../src/shared/hardware/escpos.ts';
import type { ReceiptDocument } from '../src/shared/hardware/types.ts';
import {
  HardwareDeviceRegistry,
  SimulatedEscPosPrinterAdapter,
  WindowsDriverPrinterAdapter,
} from '../src/server/hardware/printer-service.ts';
import { BrowserPrintPreviewAdapter } from '../src/lib/hardware/printer.ts';

function makeSampleReceipt(overrides: Partial<ReceiptDocument> = {}): ReceiptDocument {
  return {
    saleNumber: 'RF-2026-000042',
    occurredAt: '2026-11-30T10:15:00.000Z',
    shopName: 'Tienda Española RetailFlow',
    shopAddressLine: 'Calle Mayor 12',
    shopCityPostal: '28013 Madrid',
    terminalCode: 'TERM-01',
    cashierName: 'María López',
    locale: 'es',
    paperWidthCols: 48,
    subtotalCents: 1850,
    totalCents: 1850,
    paidCents: 2000,
    changeDueCents: 150,
    items: [
      {
        name: 'Café Molido 250g',
        sku: 'RF-CAF-250',
        quantity: 2,
        unitPriceCents: 925,
        lineTotalCents: 1850,
      },
    ],
    payments: [
      {
        method: 'cash',
        status: 'approved',
        amountCents: 1850,
        tenderedCents: 2000,
        changeDueCents: 150,
        providerReference: '',
        isSimulated: false,
      },
    ],
    footerNote: 'Gracias por su compra.',
    openCashDrawer: false,
    ...overrides,
  };
}

function containsSubsequence(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let match = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

describe('ESC/POS Thermal Printer & Cash Drawer Abstraction [Simulated / Mock — Not Physical Hardware]', () => {
  it('encodes valid ESC/POS binary frames with WPC1252 Spanish chars, zero VAT lines, and strips control-byte injection', () => {
    // Inject raw ESC drawer kick inside a malicious product name — encoder MUST strip control bytes
    const receipt = makeSampleReceipt({
      items: [
        {
          name: 'Café \x1b\x70\x00\x19\xfa Especial',
          sku: 'RF-CAF-01',
          quantity: 1,
          unitPriceCents: 1850,
          lineTotalCents: 1850,
        },
      ],
      openCashDrawer: false,
    });

    const bytes = encodeEscPosReceipt(receipt, { allowCashDrawerPulse: true });
    expect(containsSubsequence(bytes, ESCPOS_INIT)).toBe(true);
    expect(containsSubsequence(bytes, ESCPOS_CODEPAGE_WPC1252)).toBe(true);
    expect(containsSubsequence(bytes, ESCPOS_PARTIAL_CUT)).toBe(true);

    // Drawer pulse MUST NOT appear because openCashDrawer is false and control bytes in item name were stripped
    const drawerPulse = encodeCashDrawerPulse(0, 25, 250);
    expect(containsSubsequence(bytes, drawerPulse)).toBe(false);

    // Verify Spanish ñ / € WPC1252 encoding
    const encodedSpanish = encodeWpc1252('España €');
    expect(Array.from(encodedSpanish)).toContain(0xf1); // ñ
    expect(Array.from(encodedSpanish)).toContain(0x80); // €

    // Verify preview text contains EUR totals and ZERO VAT / IVA lines
    const preview = formatEscPosPreviewText(receipt);
    expect(preview).toContain('TOTAL (EUR)');
    expect(preview).toContain('18,50 EUR');
    expect(preview).not.toMatch(/\bIVA\b|\bVAT\b/i);
  });

  it('appends RJ11 cash drawer kick pulse ONLY when both requested AND supported by the adapter', () => {
    const receipt = makeSampleReceipt({ openCashDrawer: true });
    const pulse = encodeCashDrawerPulse(0, 25, 250);

    const unsupportedBytes = encodeEscPosReceipt(receipt, { allowCashDrawerPulse: false });
    expect(containsSubsequence(unsupportedBytes, pulse)).toBe(false);

    const supportedBytes = encodeEscPosReceipt(receipt, { allowCashDrawerPulse: true });
    expect(containsSubsequence(supportedBytes, pulse)).toBe(true);
    expect(bytesToHex(pulse)).toBe('1B 70 00 19 FA');
  });

  it('WindowsDriverPrinterAdapter reports unavailable honestly on non-Windows Linux hosts and never fakes physical success', async () => {
    const winAdapter = new WindowsDriverPrinterAdapter({
      hostPlatform: 'linux',
      configuredPrinterName: 'Configured Windows Thermal Printer',
    });
    expect(winAdapter.isSimulated).toBe(false);
    expect(winAdapter.manufacturer).toBeNull();
    expect(winAdapter.model).toBeNull();
    expect(winAdapter.physicallyConnected).toBe(false);
    expect(winAdapter.testedOnPhysicalHardware).toBe(false);

    const check = await winAdapter.checkAvailability();
    expect(check.available).toBe(false);
    expect(check.status).toBe('unavailable');
    expect(check.faultCode).toBe('DRIVER_UNAVAILABLE');
    expect(check.supportsCashDrawerKick).toBe(false);

    const printRes = await winAdapter.printReceipt(makeSampleReceipt());
    expect(printRes.ok).toBe(false);
    expect(printRes.errorCode).toBe('DRIVER_UNAVAILABLE');

    const drawerRes = await winAdapter.triggerCashDrawer('Cash sale');
    expect(drawerRes.ok).toBe(false);
    expect(drawerRes.supported).toBe(false);
    expect(drawerRes.errorCode).toBe('CASH_DRAWER_UNSUPPORTED');
  });

  it('SimulatedEscPosPrinterAdapter handles print availability, ESC/POS hex preview, fault states, and drawer support gating', async () => {
    const sim = new SimulatedEscPosPrinterAdapter({
      allowInProduction: true,
      supportsCashDrawerKick: true,
    });
    expect(sim.isSimulated).toBe(true);
    expect(sim.manufacturer).toBeNull();
    expect(sim.model).toBeNull();
    expect(sim.physicallyConnected).toBe(false);
    expect(sim.testedOnPhysicalHardware).toBe(false);

    const readyCheck = await sim.checkAvailability();
    expect(readyCheck.available).toBe(true);
    expect(readyCheck.mode).toBe('simulated');

    const okPrint = await sim.printReceipt(makeSampleReceipt({ openCashDrawer: true }));
    expect(okPrint.ok).toBe(true);
    expect(okPrint.bytesWritten).toBeGreaterThan(50);
    expect(okPrint.escPosBytesHex).toMatch(/^1B 40/);
    expect(okPrint.drawerTriggered).toBe(true);
    expect(sim.getDrawerKickCount()).toBe(1);

    // Fault simulation: paper_out
    sim.setSimulatedState('paper_out');
    const paperOutCheck = await sim.checkAvailability();
    expect(paperOutCheck.available).toBe(false);
    expect(paperOutCheck.faultCode).toBe('PAPER_OUT');

    const failedPrint = await sim.printReceipt(makeSampleReceipt());
    expect(failedPrint.ok).toBe(false);
    expect(failedPrint.errorCode).toBe('PAPER_OUT');
    expect(failedPrint.drawerTriggered).toBe(false);

    // Fault simulation: offline
    const offlinePrint = await sim.printReceipt(makeSampleReceipt(), 'offline');
    expect(offlinePrint.ok).toBe(false);
    expect(offlinePrint.errorCode).toBe('PRINTER_OFFLINE');

    // Adapter without cash drawer support refuses drawer kick safely
    const noDrawerSim = new SimulatedEscPosPrinterAdapter({
      allowInProduction: true,
      supportsCashDrawerKick: false,
    });
    const drawerRefused = await noDrawerSim.triggerCashDrawer('Test');
    expect(drawerRefused.ok).toBe(false);
    expect(drawerRefused.supported).toBe(false);
    expect(drawerRefused.errorCode).toBe('CASH_DRAWER_UNSUPPORTED');

    // Browser print preview fallback also declares cash drawer unsupported
    const browserAdapter = new BrowserPrintPreviewAdapter();
    expect(browserAdapter.supportsCashDrawerKick).toBe(false);
    const browserDrawer = await browserAdapter.triggerCashDrawer('Test');
    expect(browserDrawer.ok).toBe(false);
    expect(browserDrawer.errorCode).toBe('CASH_DRAWER_UNSUPPORTED');
  });

  it('SimulatedCashDrawerAdapter executes open_pulse, status_query, and close_simulated commands and tracks state', async () => {
    const registry = new HardwareDeviceRegistry({
      includeDevSimulators: true,
      allowSimulatorsInProd: true,
      hostPlatform: 'linux',
    });
    const drawer = registry.getCashDrawerAdapter('dev_simulated_cash_drawer');
    expect(drawer.isSimulated).toBe(true);
    expect(drawer.physicallyConnected).toBe(false);
    expect(drawer.testedOnPhysicalHardware).toBe(false);

    const initial = await drawer.checkStatus();
    expect(initial.drawerState).toBe('closed');
    expect(initial.supported).toBe(true);

    const opened = await drawer.executeCommand('open_pulse', {
      reason: 'Cash change',
      saleNumber: 'RF-2026-000100',
    });
    expect(opened.ok).toBe(true);
    expect(opened.pulseBytesHex).toBe('1B 70 00 19 FA');
    expect(opened.drawerState).toBe('open_simulated');

    const queried = await drawer.executeCommand('status_query');
    expect(queried.ok).toBe(true);
    expect(queried.drawerState).toBe('open_simulated');

    const closed = await drawer.executeCommand('close_simulated');
    expect(closed.ok).toBe(true);
    expect(closed.drawerState).toBe('closed');
    expect(drawer.getCommandHistory()).toHaveLength(3);
  });

  it('blocks simulated ESC/POS printer and simulated cash drawer in production environments', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const registry = new HardwareDeviceRegistry({ includeDevSimulators: false });
      expect(() => registry.getPrinterAdapter('dev_simulated_escpos_printer')).toThrow(
        /disabled in production/i
      );
      expect(() => registry.getCashDrawerAdapter('dev_simulated_cash_drawer')).toThrow(
        /disabled in production/i
      );

      const directSim = new SimulatedEscPosPrinterAdapter();
      await expect(directSim.checkAvailability()).rejects.toThrow(/disabled in production/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});


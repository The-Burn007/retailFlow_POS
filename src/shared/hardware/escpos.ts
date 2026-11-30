import type { ReceiptDocument } from './types.ts';

// Generic standard ESC/POS command constants (compatible with standard thermal receipt printers and Windows raw spoolers)
export const ESC = 0x1b;
export const GS = 0x1d;
export const LF = 0x0a;

export const ESCPOS_INIT = new Uint8Array([ESC, 0x40]); // ESC @ — Initialize printer
export const ESCPOS_CODEPAGE_WPC1252 = new Uint8Array([ESC, 0x74, 0x10]); // ESC t 16 — WPC1252 (EUR + Spanish accents)
export const ESCPOS_ALIGN_LEFT = new Uint8Array([ESC, 0x61, 0x00]);
export const ESCPOS_ALIGN_CENTER = new Uint8Array([ESC, 0x61, 0x01]);
export const ESCPOS_ALIGN_RIGHT = new Uint8Array([ESC, 0x61, 0x02]);
export const ESCPOS_BOLD_ON = new Uint8Array([ESC, 0x45, 0x01]);
export const ESCPOS_BOLD_OFF = new Uint8Array([ESC, 0x45, 0x00]);
export const ESCPOS_DOUBLE_SIZE_ON = new Uint8Array([GS, 0x21, 0x11]);
export const ESCPOS_NORMAL_SIZE = new Uint8Array([GS, 0x21, 0x00]);
export const ESCPOS_PARTIAL_CUT = new Uint8Array([GS, 0x56, 0x42, 0x00]); // GS V 66 0 — Feed and partial cut

const WPC1252_EXTRA_MAP: Record<string, number> = {
  '€': 0x80,
  '¡': 0xa1,
  '£': 0xa3,
  '§': 0xa7,
  'ª': 0xaa,
  'º': 0xba,
  '¿': 0xbf,
  'Á': 0xc1,
  'É': 0xc9,
  'Í': 0xcd,
  'Ñ': 0xd1,
  'Ó': 0xd3,
  'Ú': 0xda,
  'Ü': 0xdc,
  'á': 0xe1,
  'é': 0xe9,
  'í': 0xed,
  'ñ': 0xf1,
  'ó': 0xf3,
  'ú': 0xfa,
  'ü': 0xfc,
  '×': 0xd7,
  '–': 0x2d,
  '—': 0x2d,
  '·': 0xb7,
};

/**
 * Encodes printable UTF-16 text into single-byte WPC1252 bytes suitable for ESC/POS printers.
 * Strips control characters to prevent command injection via untrusted product names or notes.
 */
export function encodeWpc1252(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    // Strip ASCII control characters (0x00..0x1F, 0x7F) to block ESC/GS injection
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    if (code <= 0x7e) {
      bytes.push(code);
    } else if (WPC1252_EXTRA_MAP[ch] !== undefined) {
      bytes.push(WPC1252_EXTRA_MAP[ch]);
    } else {
      // Fallback: strip diacritic or replace with '?'
      const asciiFallback = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const fallbackCode = asciiFallback.charCodeAt(0);
      if (asciiFallback.length === 1 && fallbackCode >= 0x20 && fallbackCode <= 0x7e) {
        bytes.push(fallbackCode);
      } else {
        bytes.push(0x3f); // '?'
      }
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Generates standard ESC/POS RJ11/RJ12 cash drawer kick pulse (`ESC p m t1 t2`).
 * - pin: 0 (connector pin 2, most common) or 1 (connector pin 5)
 * - onTimeUnits: t1 * 2ms (default 25 -> 50ms)
 * - offTimeUnits: t2 * 2ms (default 250 -> 500ms)
 */
export function encodeCashDrawerPulse(
  pin: 0 | 1 = 0,
  onTimeUnits = 25,
  offTimeUnits = 250
): Uint8Array {
  const safePin = pin === 1 ? 1 : 0;
  const t1 = Math.max(1, Math.min(255, Math.trunc(onTimeUnits)));
  const t2 = Math.max(1, Math.min(255, Math.trunc(offTimeUnits)));
  return new Uint8Array([ESC, 0x70, safePin, t1, t2]);
}

function formatCentsPlain(cents: number, locale: 'es' | 'en'): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const euros = Math.floor(abs / 100);
  const remainder = String(abs % 100).padStart(2, '0');
  const sep = locale === 'es' ? ',' : '.';
  return `${negative ? '-' : ''}${euros}${sep}${remainder} EUR`;
}

function padColumns(left: string, right: string, width: number): string {
  const cleanLeft = left.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').trim();
  const cleanRight = right.replace(/[\r\n\x00-\x1f\x7f]/g, ' ').trim();
  const maxLeft = Math.max(4, width - cleanRight.length - 1);
  const clippedLeft =
    cleanLeft.length > maxLeft ? `${cleanLeft.slice(0, Math.max(1, maxLeft - 1))}.` : cleanLeft;
  const spaces = Math.max(1, width - clippedLeft.length - cleanRight.length);
  return `${clippedLeft}${' '.repeat(spaces)}${cleanRight}`;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.length;
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function lineBytes(text: string): Uint8Array {
  const content = encodeWpc1252(text);
  const out = new Uint8Array(content.length + 1);
  out.set(content, 0);
  out[content.length] = LF;
  return out;
}

/**
 * Generates a human-readable monospace thermal preview matching the exact ESC/POS layout.
 * Strictly excludes VAT/tax breakdowns in Phase 1.
 */
export function formatEscPosPreviewText(receipt: ReceiptDocument): string {
  const width = receipt.paperWidthCols ?? 48;
  const divider = '-'.repeat(width);
  const es = receipt.locale === 'es';
  const lines: string[] = [];

  lines.push(receipt.shopName.trim() || 'RetailFlow Shop');
  if (receipt.shopAddressLine?.trim()) lines.push(receipt.shopAddressLine.trim());
  if (receipt.shopCityPostal?.trim()) lines.push(receipt.shopCityPostal.trim());
  lines.push(divider);

  lines.push(padColumns(es ? 'Ticket:' : 'Ticket:', receipt.saleNumber, width));
  lines.push(padColumns(es ? 'Fecha:' : 'Date:', receipt.occurredAt.slice(0, 19).replace('T', ' '), width));
  lines.push(padColumns(es ? 'Terminal:' : 'Terminal:', receipt.terminalCode || 'TERM-01', width));
  lines.push(padColumns(es ? 'Cajero:' : 'Cashier:', receipt.cashierName || '-', width));
  lines.push(divider);

  for (const item of receipt.items) {
    const title = item.variationName ? `${item.name} (${item.variationName})` : item.name;
    lines.push(title.slice(0, width));
    lines.push(
      padColumns(
        `  ${item.quantity} x ${formatCentsPlain(item.unitPriceCents, receipt.locale)}`,
        formatCentsPlain(item.lineTotalCents, receipt.locale),
        width
      )
    );
  }

  lines.push(divider);
  lines.push(
    padColumns(
      es ? 'SUBTOTAL' : 'SUBTOTAL',
      formatCentsPlain(receipt.subtotalCents, receipt.locale),
      width
    )
  );
  lines.push(
    padColumns(
      es ? 'TOTAL (EUR)' : 'TOTAL (EUR)',
      formatCentsPlain(receipt.totalCents, receipt.locale),
      width
    )
  );

  if (receipt.payments.length > 0) {
    lines.push(divider);
    for (const pay of receipt.payments) {
      const label =
        pay.method === 'cash'
          ? es
            ? 'EFECTIVO'
            : 'CASH'
          : es
            ? 'TARJETA'
            : 'CARD';
      const simTag = pay.isSimulated ? ' [SIM]' : '';
      lines.push(
        padColumns(
          `${label}${simTag} (${pay.status.toUpperCase()})`,
          formatCentsPlain(pay.amountCents, receipt.locale),
          width
        )
      );
      if (pay.providerReference) {
        lines.push(`  REF: ${pay.providerReference.slice(0, width - 7)}`);
      }
      if (pay.method === 'cash' && pay.tenderedCents !== null) {
        lines.push(
          padColumns(
            es ? '  Entregado' : '  Tendered',
            formatCentsPlain(pay.tenderedCents, receipt.locale),
            width
          )
        );
      }
      if (pay.method === 'cash' && pay.changeDueCents !== null && pay.changeDueCents > 0) {
        lines.push(
          padColumns(
            es ? '  Cambio' : '  Change',
            formatCentsPlain(pay.changeDueCents, receipt.locale),
            width
          )
        );
      }
    }
  }

  lines.push(divider);
  lines.push(
    receipt.footerNote?.trim() ||
      (es ? 'Gracias por su compra.' : 'Thank you for your purchase.')
  );
  return lines.join('\n');
}

/**
 * Encodes a complete ESC/POS binary byte buffer for an 80mm / 58mm thermal receipt printer.
 *
 * Security: Every text string passes through `encodeWpc1252()` which strips all raw ASCII
 * control bytes (`< 0x20` and `0x7F`), preventing injected ESC/GS printer commands.
 *
 * Cash drawer pulse is ONLY appended when BOTH `receipt.openCashDrawer` AND `allowCashDrawerPulse`
 * are explicitly true.
 */
export function encodeEscPosReceipt(
  receipt: ReceiptDocument,
  options: { allowCashDrawerPulse?: boolean } = {}
): Uint8Array {
  const width = receipt.paperWidthCols ?? 48;
  const divider = '-'.repeat(width);
  const es = receipt.locale === 'es';
  const chunks: Uint8Array[] = [];

  chunks.push(ESCPOS_INIT);
  chunks.push(ESCPOS_CODEPAGE_WPC1252);

  // Header (centered, bold)
  chunks.push(ESCPOS_ALIGN_CENTER);
  chunks.push(ESCPOS_BOLD_ON);
  chunks.push(ESCPOS_DOUBLE_SIZE_ON);
  chunks.push(lineBytes(receipt.shopName.trim() || 'RetailFlow Shop'));
  chunks.push(ESCPOS_NORMAL_SIZE);
  chunks.push(ESCPOS_BOLD_OFF);

  if (receipt.shopAddressLine?.trim()) {
    chunks.push(lineBytes(receipt.shopAddressLine.trim()));
  }
  if (receipt.shopCityPostal?.trim()) {
    chunks.push(lineBytes(receipt.shopCityPostal.trim()));
  }

  // Metadata (left aligned)
  chunks.push(ESCPOS_ALIGN_LEFT);
  chunks.push(lineBytes(divider));
  chunks.push(lineBytes(padColumns('Ticket:', receipt.saleNumber, width)));
  chunks.push(
    lineBytes(
      padColumns(
        es ? 'Fecha:' : 'Date:',
        receipt.occurredAt.slice(0, 19).replace('T', ' '),
        width
      )
    )
  );
  chunks.push(lineBytes(padColumns('Terminal:', receipt.terminalCode || 'TERM-01', width)));
  chunks.push(lineBytes(padColumns(es ? 'Cajero:' : 'Cashier:', receipt.cashierName || '-', width)));
  chunks.push(lineBytes(divider));

  // Line items
  for (const item of receipt.items) {
    const title = item.variationName ? `${item.name} (${item.variationName})` : item.name;
    chunks.push(lineBytes(title.slice(0, width)));
    chunks.push(
      lineBytes(
        padColumns(
          `  ${item.quantity} x ${formatCentsPlain(item.unitPriceCents, receipt.locale)}`,
          formatCentsPlain(item.lineTotalCents, receipt.locale),
          width
        )
      )
    );
  }

  // Totals (zero VAT/tax lines)
  chunks.push(lineBytes(divider));
  chunks.push(
    lineBytes(
      padColumns('SUBTOTAL', formatCentsPlain(receipt.subtotalCents, receipt.locale), width)
    )
  );
  chunks.push(ESCPOS_BOLD_ON);
  chunks.push(
    lineBytes(
      padColumns('TOTAL (EUR)', formatCentsPlain(receipt.totalCents, receipt.locale), width)
    )
  );
  chunks.push(ESCPOS_BOLD_OFF);

  // Payments
  if (receipt.payments.length > 0) {
    chunks.push(lineBytes(divider));
    for (const pay of receipt.payments) {
      const label =
        pay.method === 'cash'
          ? es
            ? 'EFECTIVO'
            : 'CASH'
          : es
            ? 'TARJETA'
            : 'CARD';
      const simTag = pay.isSimulated ? ' [SIM]' : '';
      chunks.push(
        lineBytes(
          padColumns(
            `${label}${simTag} (${pay.status.toUpperCase()})`,
            formatCentsPlain(pay.amountCents, receipt.locale),
            width
          )
        )
      );
      if (pay.providerReference) {
        chunks.push(lineBytes(`  REF: ${pay.providerReference.slice(0, width - 7)}`));
      }
      if (pay.method === 'cash' && pay.tenderedCents !== null) {
        chunks.push(
          lineBytes(
            padColumns(
              es ? '  Entregado' : '  Tendered',
              formatCentsPlain(pay.tenderedCents, receipt.locale),
              width
            )
          )
        );
      }
      if (pay.method === 'cash' && pay.changeDueCents !== null && pay.changeDueCents > 0) {
        chunks.push(
          lineBytes(
            padColumns(
              es ? '  Cambio' : '  Change',
              formatCentsPlain(pay.changeDueCents, receipt.locale),
              width
            )
          )
        );
      }
    }
  }

  // Footer
  chunks.push(lineBytes(divider));
  chunks.push(ESCPOS_ALIGN_CENTER);
  chunks.push(
    lineBytes(
      receipt.footerNote?.trim() ||
        (es ? 'Gracias por su compra.' : 'Thank you for your purchase.')
    )
  );
  chunks.push(new Uint8Array([LF, LF, LF]));
  chunks.push(ESCPOS_PARTIAL_CUT);

  // Cash drawer kick ONLY when explicitly requested AND permitted by the printer adapter
  if (receipt.openCashDrawer && options.allowCashDrawerPulse) {
    chunks.push(encodeCashDrawerPulse(0, 25, 250));
  }

  return concatUint8Arrays(chunks);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

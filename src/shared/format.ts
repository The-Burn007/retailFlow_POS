import type { SupportedLocale } from './types.ts';

/**
 * Formats an integer amount in EUR cents using Spanish or English EUR conventions.
 * Never uses floating-point arithmetic for storage.
 */
export function formatEurCents(cents: number, locale: SupportedLocale = 'es'): string {
  const safeCents = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const euros = safeCents / 100;
  const intlLocale = locale === 'es' ? 'es-ES' : 'en-IE';
  return new Intl.NumberFormat(intlLocale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(euros);
}

/**
 * Parses a decimal EUR string (accepting either Spanish comma or dot separator)
 * into integer cents. Returns null when invalid or negative.
 */
export function parseEurToCents(rawInput: string): number | null {
  const trimmed = rawInput.trim().replace(/\s+/g, '');
  if (!trimmed) return null;

  // Allow up to 2 decimal places with '.' or ','
  const normalized = trimmed.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const [wholePart, fractionalPart = ''] = normalized.split('.');
  const paddedFraction = fractionalPart.padEnd(2, '0');
  const cents = Number.parseInt(wholePart, 10) * 100 + Number.parseInt(paddedFraction, 10);

  if (!Number.isSafeInteger(cents) || cents < 0) {
    return null;
  }
  return cents;
}

/**
 * Normalizes a scanned or manually entered barcode (EAN-8, EAN-13, Code 128).
 */
export function normalizeBarcode(raw: string): string {
  return raw.trim().replace(/[\r\n\t]+/g, '');
}

/**
 * Normalizes a retail SKU into uppercase trimmed format.
 */
export function normalizeSku(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '-');
}

/**
 * Computes cash change due in integer cents. Returns null if cash tendered is insufficient.
 */
export function calculateCashChangeCents(
  totalCents: number,
  tenderedCents: number
): number | null {
  if (!Number.isInteger(totalCents) || !Number.isInteger(tenderedCents)) {
    return null;
  }
  if (totalCents < 0 || tenderedCents < totalCents) {
    return null;
  }
  return tenderedCents - totalCents;
}

/**
 * Formats an ISO timestamp into a compact Spanish or English date & time string.
 */
export function formatDateTime(iso: string, locale: SupportedLocale = 'es'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const intlLocale = locale === 'es' ? 'es-ES' : 'en-GB';
  return new Intl.DateTimeFormat(intlLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}


import { describe, expect, it } from 'vitest';
import {
  calculateCashChangeCents,
  formatEurCents,
  normalizeBarcode,
  normalizeSku,
  parseEurToCents,
} from '../src/shared/format.ts';

describe('EUR currency and POS formatting helpers', () => {
  it('formats integer EUR cents cleanly for Spanish and English locales', () => {
    const es = formatEurCents(1250, 'es');
    const en = formatEurCents(1250, 'en');
    expect(es).toContain('12,50');
    expect(es).toContain('€');
    expect(en).toContain('12.50');
    expect(en).toContain('€');
  });

  it('parses EUR decimal strings with comma or dot into exact integer cents', () => {
    expect(parseEurToCents('12,50')).toBe(1250);
    expect(parseEurToCents('12.50')).toBe(1250);
    expect(parseEurToCents('0')).toBe(0);
    expect(parseEurToCents('19.9')).toBe(1990);
    expect(parseEurToCents('12.345')).toBeNull();
    expect(parseEurToCents('-5.00')).toBeNull();
    expect(parseEurToCents('abc')).toBeNull();
  });

  it('normalizes SKU and barcode scanner input', () => {
    expect(normalizeSku('  camiseta azul 01 ')).toBe('CAMISETA-AZUL-01');
    expect(normalizeBarcode(' 8412345678905\r\n')).toBe('8412345678905');
  });

  it('calculates exact cash change due without floating point drift', () => {
    expect(calculateCashChangeCents(1275, 2000)).toBe(725);
    expect(calculateCashChangeCents(500, 500)).toBe(0);
    expect(calculateCashChangeCents(1000, 500)).toBeNull();
  });
});

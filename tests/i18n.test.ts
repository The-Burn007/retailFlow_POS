import { describe, expect, it } from 'vitest';
import { translations } from '../src/lib/i18n/translations.ts';

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return collectKeys(value as Record<string, unknown>, fullKey);
    }
    return [fullKey];
  });
}

describe('Bilingual Spanish / English translation parity', () => {
  it('ensures every Spanish key has a matching English key and vice versa', () => {
    const esKeys = collectKeys(translations.es as unknown as Record<string, unknown>).sort();
    const enKeys = collectKeys(translations.en as unknown as Record<string, unknown>).sort();
    expect(esKeys).toEqual(enKeys);
  });

  it('ensures no translation string is empty', () => {
    const allValues = [
      ...Object.values(translations.es),
      ...Object.values(translations.en),
    ].flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v)));

    for (const value of allValues) {
      expect(typeof value).toBe('string');
      expect((value as string).trim().length).toBeGreaterThan(0);
    }
  });
});

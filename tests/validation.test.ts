import { describe, expect, it } from 'vitest';
import {
  productInputSchema,
  shopUpdateSchema,
  terminalCreateSchema,
} from '../src/server/validation.ts';

describe('API Zod request validation schemas', () => {
  it('validates and normalizes product creation payloads', () => {
    const parsed = productInputSchema.parse({
      sku: '  mug 001 ',
      barcode: ' 8410000123456\n',
      name: 'Ceramic Coffee Mug',
      category: 'Homeware',
      unitPriceCents: 1490,
      stockQuantity: 12,
      lowStockThreshold: 3,
      isActive: true,
    });

    expect(parsed.sku).toBe('MUG-001');
    expect(parsed.barcode).toBe('8410000123456');
    expect(parsed.unitPriceCents).toBe(1490);
  });

  it('rejects negative prices or fractional cents in product payloads', () => {
    const negative = productInputSchema.safeParse({
      sku: 'SKU-1',
      name: 'Item',
      category: 'General',
      unitPriceCents: -100,
      stockQuantity: 1,
    });
    expect(negative.success).toBe(false);

    const floatCents = productInputSchema.safeParse({
      sku: 'SKU-1',
      name: 'Item',
      category: 'General',
      unitPriceCents: 10.5,
      stockQuantity: 1,
    });
    expect(floatCents.success).toBe(false);
  });

  it('validates shop profile updates with ES/EN locale constraint', () => {
    const ok = shopUpdateSchema.safeParse({
      name: 'Tienda Centro',
      addressLine: 'Calle Mayor 10',
      city: 'Madrid',
      postalCode: '28013',
      defaultLocale: 'es',
      receiptFooter: 'Gracias por su visita',
    });
    expect(ok.success).toBe(true);

    const badLocale = shopUpdateSchema.safeParse({
      name: 'Tienda Centro',
      defaultLocale: 'fr',
    });
    expect(badLocale.success).toBe(false);
  });

  it('normalizes terminal codes to uppercase', () => {
    const parsed = terminalCreateSchema.parse({
      code: 'term 02',
      name: 'Secondary Counter',
    });
    expect(parsed.code).toBe('TERM-02');
    expect(parsed.barcodeInputMode).toBe('keyboard_wedge');
  });
});

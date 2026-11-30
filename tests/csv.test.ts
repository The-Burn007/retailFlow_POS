import { describe, expect, it } from 'vitest';
import {
  parseAndValidateProductsCsv,
  parseCsvTable,
  serializeProductsToCsv,
} from '../src/shared/csv.ts';
import type { ProductRecord } from '../src/shared/types.ts';

describe('Product CSV parser, validator, and exporter', () => {
  it('parses RFC-4180 quoted fields, escaped quotes, and embedded commas', () => {
    const csv = [
      'sku,barcode,name,description,category,subcategory,supplier,unit_of_measure,purchase_price_eur,selling_price_eur,stock_quantity,low_stock_threshold,is_active',
      'RF-100,8410000001001,"Café ""Especial"", 250g","Tostado natural, grano",Alimentación,Café,Tostadores Madrid,pack,4.50,8.90,20,5,true',
    ].join('\n');

    const table = parseCsvTable(csv);
    expect(table).toHaveLength(2);
    expect(table[1][2]).toBe('Café "Especial", 250g');
    expect(table[1][3]).toBe('Tostado natural, grano');

    const result = parseAndValidateProductsCsv(csv);
    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      sku: 'RF-100',
      barcode: '8410000001001',
      name: 'Café "Especial", 250g',
      purchasePriceCents: 450,
      unitPriceCents: 890,
      unitOfMeasure: 'pack',
      stockQuantity: 20,
      lowStockThreshold: 5,
      isActive: true,
    });
  });

  it('rejects missing required headers', () => {
    const csv = 'sku,name\nRF-1,Missing Category & Price';
    const result = parseAndValidateProductsCsv(csv);
    expect(result.rows).toHaveLength(0);
    expect(result.errors[0]?.message).toContain('Missing required CSV headers');
  });

  it('detects duplicate SKUs, duplicate barcodes, invalid prices, negative stock, and invalid units', () => {
    const csv = [
      'sku,barcode,name,category,unit_of_measure,purchase_price_eur,selling_price_eur,stock_quantity,low_stock_threshold',
      'SKU-A,8410000000001,Item One,Hogar,unit,2.00,5.00,10,2',
      'sku-a,8410000000002,Duplicate SKU,Hogar,unit,2.00,5.00,10,2',
      'SKU-B,8410000000001,Duplicate Barcode,Hogar,unit,2.00,5.00,10,2',
      'SKU-C,,Bad Price,Hogar,unit,2.00,abc,10,2',
      'SKU-D,,Negative Stock,Hogar,unit,2.00,5.00,-3,2',
      'SKU-E,,Bad Unit,Hogar,bushel,2.00,5.00,4,2',
      'SKU-F,,Valid No Barcode,Hogar,kg,1.50,3.25,6,1',
    ].join('\n');

    const result = parseAndValidateProductsCsv(csv);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((r) => r.sku)).toEqual(['SKU-A', 'SKU-F']);
    expect(result.errors).toHaveLength(5);
    expect(result.errors.some((e) => e.message.includes('Duplicate SKU'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('Duplicate barcode'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('selling_price_eur'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('stock_quantity'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('Unsupported unit'))).toBe(true);
  });

  it('neutralizes CSV formula injection on export and excludes any VAT/tax columns', () => {
    const products: ProductRecord[] = [
      {
        id: 1,
        stableUid: 'uid-1',
        shopId: 1,
        sku: 'RF-SAFE-1',
        barcode: '8412345678901',
        name: '=HYPERLINK("http://evil.test","Click")',
        description: '+SUM(A1:A5)',
        category: 'Hogar',
        categoryId: null,
        subcategory: '@cmd',
        subcategoryId: null,
        supplierId: null,
        supplierName: '-1+1',
        purchasePriceCents: 350,
        unitPriceCents: 790,
        unitOfMeasure: 'unit',
        imageUrl: null,
        stockQuantity: 12,
        damagedQuantity: 0,
        lowStockThreshold: 3,
        isActive: true,
        taxProfileRef: null,
        variations: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const exported = serializeProductsToCsv(products);
    const headerLine = exported.split('\r\n')[0].toLowerCase();
    expect(headerLine).not.toContain('vat');
    expect(headerLine).not.toContain('tax');
    expect(headerLine).not.toContain('iva');

    const rows = parseCsvTable(exported);
    expect(rows[1][2].startsWith("'=HYPERLINK")).toBe(true);
    expect(rows[1][3].startsWith("'+SUM")).toBe(true);
    expect(rows[1][5].startsWith("'@cmd")).toBe(true);
    expect(rows[1][6].startsWith("'-1+1")).toBe(true);
  });
});

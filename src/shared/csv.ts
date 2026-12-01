import { normalizeBarcode, normalizeSku, parseEurToCents } from './format.ts';
import type { ProductRecord, UnitOfMeasure } from './types.ts';

export const PRODUCT_CSV_HEADERS = [
  'sku',
  'barcode',
  'name',
  'description',
  'category',
  'subcategory',
  'supplier',
  'unit_of_measure',
  'purchase_price_eur',
  'selling_price_eur',
  'stock_quantity',
  'low_stock_threshold',
  'is_active',
] as const;

const VALID_UNITS = new Set<UnitOfMeasure>([
  'unit',
  'kg',
  'g',
  'l',
  'ml',
  'm',
  'pack',
  'box',
]);

/**
 * Prevents spreadsheet formula injection (CSV injection) when exported files
 * are opened in Excel / LibreOffice Calc.
 */
export function sanitizeCsvCell(raw: string | number | boolean | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  let str = String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeRowsToCsv(
  headers: readonly string[],
  rows: Array<Array<string | number | boolean | null | undefined>>
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

function exactCentsToDecimal(cents: number): string {
  const safe = Math.trunc(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const euros = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${euros}.${String(rem).padStart(2, '0')}`;
}

export function serializeProductsToCsv(products: ProductRecord[]): string {
  const headerLine = PRODUCT_CSV_HEADERS.join(',');
  const lines = products.map((p) => {
    const purchaseEur = exactCentsToDecimal(p.purchasePriceCents ?? 0);
    const sellingEur = exactCentsToDecimal(p.unitPriceCents);
    return [
      sanitizeCsvCell(p.sku),
      sanitizeCsvCell(p.barcode ?? ''),
      sanitizeCsvCell(p.name),
      sanitizeCsvCell(p.description ?? ''),
      sanitizeCsvCell(p.category),
      sanitizeCsvCell(p.subcategory ?? ''),
      sanitizeCsvCell(p.supplierName ?? ''),
      sanitizeCsvCell(p.unitOfMeasure ?? 'unit'),
      sanitizeCsvCell(purchaseEur),
      sanitizeCsvCell(sellingEur),
      sanitizeCsvCell(p.stockQuantity),
      sanitizeCsvCell(p.lowStockThreshold),
      sanitizeCsvCell(p.isActive ? 'true' : 'false'),
    ].join(',');
  });
  return [headerLine, ...lines].join('\r\n');
}

/**
 * RFC-4180 compliant CSV parser supporting quoted fields, escaped quotes,
 * CRLF/LF newlines, and UTF-8 BOM stripping.
 */
export function parseCsvTable(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

export interface ParsedCsvProductRow {
  rowNumber: number;
  sku: string;
  barcode: string | null;
  name: string;
  description: string;
  category: string;
  subcategory: string;
  supplierName: string;
  unitOfMeasure: UnitOfMeasure;
  purchasePriceCents: number;
  unitPriceCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}

export interface CsvParseValidationResult {
  rows: ParsedCsvProductRow[];
  errors: Array<{ rowNumber: number; sku: string; message: string }>;
}

const MAX_CSV_IMPORT_ROWS = 1000;

export function parseAndValidateProductsCsv(csvText: string): CsvParseValidationResult {
  const table = parseCsvTable(csvText);
  if (table.length < 2) {
    return {
      rows: [],
      errors: [{ rowNumber: 1, sku: '', message: 'CSV must include a header row and at least one product row.' }],
    };
  }

  const rawHeaders = table[0].map((h) => h.trim().toLowerCase());
  const colIndex = (names: string[]): number => {
    for (const n of names) {
      const idx = rawHeaders.indexOf(n);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const skuIdx = colIndex(['sku']);
  const nameIdx = colIndex(['name', 'product_name']);
  const categoryIdx = colIndex(['category']);
  const sellingIdx = colIndex(['selling_price_eur', 'unit_price_eur', 'price_eur', 'price']);

  if (skuIdx === -1 || nameIdx === -1 || categoryIdx === -1 || sellingIdx === -1) {
    return {
      rows: [],
      errors: [
        {
          rowNumber: 1,
          sku: '',
          message:
            'Missing required CSV headers: sku, name, category, and selling_price_eur are required.',
        },
      ],
    };
  }

  if (table.length - 1 > MAX_CSV_IMPORT_ROWS) {
    return {
      rows: [],
      errors: [
        {
          rowNumber: 1,
          sku: '',
          message: `CSV exceeds maximum limit of ${MAX_CSV_IMPORT_ROWS} rows per import.`,
        },
      ],
    };
  }

  const barcodeIdx = colIndex(['barcode', 'ean']);
  const descIdx = colIndex(['description']);
  const subcatIdx = colIndex(['subcategory']);
  const supplierIdx = colIndex(['supplier', 'supplier_name']);
  const uomIdx = colIndex(['unit_of_measure', 'uom', 'unit']);
  const purchaseIdx = colIndex(['purchase_price_eur', 'cost_eur']);
  const stockIdx = colIndex(['stock_quantity', 'stock']);
  const thresholdIdx = colIndex(['low_stock_threshold', 'threshold']);
  const activeIdx = colIndex(['is_active', 'active']);

  const readCell = (cells: string[], idx: number): string =>
    idx >= 0 && idx < cells.length ? cells[idx].trim() : '';

  const rows: ParsedCsvProductRow[] = [];
  const errors: Array<{ rowNumber: number; sku: string; message: string }> = [];
  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();

  for (let i = 1; i < table.length; i += 1) {
    const rowNumber = i + 1;
    const cells = table[i];
    const sku = normalizeSku(readCell(cells, skuIdx));
    const name = readCell(cells, nameIdx);
    const category = readCell(cells, categoryIdx);
    const rawBarcode = readCell(cells, barcodeIdx);
    const barcode = rawBarcode ? normalizeBarcode(rawBarcode) : null;

    if (!sku || sku.length > 48) {
      errors.push({ rowNumber, sku, message: 'SKU is required and must be at most 48 characters.' });
      continue;
    }
    if (seenSkus.has(sku)) {
      errors.push({ rowNumber, sku, message: `Duplicate SKU "${sku}" within CSV file.` });
      continue;
    }
    if (!name || name.length > 140) {
      errors.push({ rowNumber, sku, message: 'Product name is required (max 140 chars).' });
      continue;
    }
    if (!category || category.length > 80) {
      errors.push({ rowNumber, sku, message: 'Category is required (max 80 chars).' });
      continue;
    }
    if (barcode && barcode.length > 64) {
      errors.push({ rowNumber, sku, message: 'Barcode exceeds maximum length of 64 characters.' });
      continue;
    }
    if (barcode && seenBarcodes.has(barcode)) {
      errors.push({
        rowNumber,
        sku,
        message: `Duplicate barcode "${barcode}" within CSV file.`,
      });
      continue;
    }

    const sellingCents = parseEurToCents(readCell(cells, sellingIdx));
    if (sellingCents === null || sellingCents < 0) {
      errors.push({ rowNumber, sku, message: 'Invalid selling_price_eur value.' });
      continue;
    }

    const rawPurchase = readCell(cells, purchaseIdx);
    const purchaseCents = rawPurchase ? parseEurToCents(rawPurchase) : 0;
    if (purchaseCents === null || purchaseCents < 0) {
      errors.push({ rowNumber, sku, message: 'Invalid purchase_price_eur value.' });
      continue;
    }

    const rawStock = readCell(cells, stockIdx);
    const stockQuantity = rawStock === '' ? 0 : Number.parseInt(rawStock, 10);
    if (!Number.isInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > 1_000_000) {
      errors.push({ rowNumber, sku, message: 'stock_quantity must be a non-negative integer.' });
      continue;
    }

    const rawThreshold = readCell(cells, thresholdIdx);
    const lowStockThreshold = rawThreshold === '' ? 5 : Number.parseInt(rawThreshold, 10);
    if (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0 || lowStockThreshold > 100_000) {
      errors.push({ rowNumber, sku, message: 'low_stock_threshold must be a non-negative integer.' });
      continue;
    }

    const rawUnit = readCell(cells, uomIdx).toLowerCase() as UnitOfMeasure;
    const unitOfMeasure: UnitOfMeasure = rawUnit ? rawUnit : 'unit';
    if (!VALID_UNITS.has(unitOfMeasure)) {
      errors.push({
        rowNumber,
        sku,
        message: `Unsupported unit_of_measure "${rawUnit}". Allowed: unit, kg, g, l, ml, m, pack, box.`,
      });
      continue;
    }

    const rawActive = readCell(cells, activeIdx).toLowerCase();
    const isActive =
      rawActive === '' || rawActive === 'true' || rawActive === '1' || rawActive === 'yes' || rawActive === 'si';

    seenSkus.add(sku);
    if (barcode) seenBarcodes.add(barcode);

    rows.push({
      rowNumber,
      sku,
      barcode,
      name,
      description: readCell(cells, descIdx).slice(0, 600),
      category,
      subcategory: readCell(cells, subcatIdx).slice(0, 80),
      supplierName: readCell(cells, supplierIdx).slice(0, 120),
      unitOfMeasure,
      purchasePriceCents: purchaseCents,
      unitPriceCents: sellingCents,
      stockQuantity,
      lowStockThreshold,
      isActive,
    });
  }

  return { rows, errors };
}

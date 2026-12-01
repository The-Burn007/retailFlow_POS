import type { DashboardSummary, ProductRecord } from '../../shared/types.ts';

/**
 * Clearly marked development fixtures used ONLY when live PostgreSQL data is unavailable.
 * All monetary amounts are gross EUR integer cents.
 * ZERO VAT / tax fields or fiscal calculations exist in these fixtures.
 */
export interface InventoryFixtureRow {
  id: number;
  sku: string;
  name: string;
  category: string;
  locationCode: string;
  stockQuantity: number;
  lowStockThreshold: number;
  status: 'optimal' | 'low' | 'out';
  lastCounted: string;
}

export interface SalesFixtureRow {
  id: number;
  ticketCode: string;
  occurredAt: string;
  terminalCode: string;
  cashierName: string;
  itemsCount: number;
  paymentMethod: 'cash' | 'external_card_terminal';
  totalCents: number;
  status: 'completed' | 'voided';
}

export interface CustomerFixtureRow {
  id: number;
  code: string;
  name: string;
  contact: string;
  visitsCount: number;
  lastVisit: string;
}

export interface SupplierFixtureRow {
  id: number;
  code: string;
  name: string;
  categoryFocus: string;
  city: string;
  leadTimeDays: number;
}

export interface CashSessionFixtureRow {
  id: number;
  sessionCode: string;
  terminalCode: string;
  openedAt: string;
  openingFloatCents: number;
  expectedDrawerCents: number;
  status: 'open' | 'closed';
}

export interface OperationalReportFixtureRow {
  id: number;
  reportCode: string;
  titleEs: string;
  titleEn: string;
  scopeEs: string;
  scopeEn: string;
  metricValue: string;
}

const BASE_TIMESTAMP = '2026-11-28T10:00:00.000Z';

export const DEV_FIXTURE_PRODUCTS: ProductRecord[] = [
  {
    id: 9001,
    stableUid: 'prod_fixture_9001',
    shopId: 1,
    sku: 'HOM-BOT-500',
    barcode: '8410001000012',
    name: 'Botella Térmica Inox 500 ml',
    description: 'Acero inoxidable doble pared, boca estándar.',
    category: 'Hogar',
    subcategory: 'Hidratación',
    supplierName: 'Distribuciones Ibéricas Hogar S.L.',
    purchasePriceCents: 920,
    unitPriceCents: 1850,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 18,
    damagedQuantity: 0,
    lowStockThreshold: 5,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9002,
    stableUid: 'prod_fixture_9002',
    shopId: 1,
    sku: 'PAP-CUA-A5',
    barcode: '8410001000029',
    name: 'Cuaderno A5 Tapa Dura',
    description: 'Papel 100 g/m² punteado, 160 páginas.',
    category: 'Papelería',
    subcategory: 'Cuadernos',
    supplierName: 'Papelería Técnica del Norte',
    purchasePriceCents: 460,
    unitPriceCents: 990,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 24,
    damagedQuantity: 1,
    lowStockThreshold: 6,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9003,
    stableUid: 'prod_fixture_9003',
    shopId: 1,
    sku: 'DEC-VEL-CER',
    barcode: '8410001000036',
    name: 'Vela Aromática Cerámica',
    description: 'Cera vegetal en vaso reutilizable.',
    category: 'Decoración',
    subcategory: 'Aromas',
    supplierName: 'Distribuciones Ibéricas Hogar S.L.',
    purchasePriceCents: 650,
    unitPriceCents: 1400,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 4,
    damagedQuantity: 0,
    lowStockThreshold: 5,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9004,
    stableUid: 'prod_fixture_9004',
    shopId: 1,
    sku: 'ACC-TOT-ALG',
    barcode: '8410001000043',
    name: 'Bolsa Tote Algodón Orgánico',
    description: 'Algodón 280 g/m² con asas reforzadas.',
    category: 'Accesorios',
    subcategory: 'Bolsas',
    supplierName: 'Luminaria Urbana Mayorista',
    purchasePriceCents: 540,
    unitPriceCents: 1250,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 15,
    damagedQuantity: 0,
    lowStockThreshold: 5,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9005,
    stableUid: 'prod_fixture_9005',
    shopId: 1,
    sku: 'HOM-TAZ-GRE',
    barcode: '8410001000050',
    name: 'Taza Gres Artesanal 320 ml',
    description: 'Acabado mate apto para lavavajillas.',
    category: 'Hogar',
    subcategory: 'Menaje',
    supplierName: 'Distribuciones Ibéricas Hogar S.L.',
    purchasePriceCents: 510,
    unitPriceCents: 1100,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 3,
    damagedQuantity: 2,
    lowStockThreshold: 5,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9006,
    stableUid: 'prod_fixture_9006',
    shopId: 1,
    sku: 'ACC-PAR-CMP',
    barcode: '8410001000067',
    name: 'Paraguas Plegable Compacto',
    description: 'Estructura antiviento con funda textil.',
    category: 'Accesorios',
    subcategory: 'Lluvia',
    supplierName: 'Luminaria Urbana Mayorista',
    purchasePriceCents: 820,
    unitPriceCents: 1690,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 0,
    damagedQuantity: 0,
    lowStockThreshold: 4,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9007,
    stableUid: 'prod_fixture_9007',
    shopId: 1,
    sku: 'ILU-LAM-USB',
    barcode: '8410001000074',
    name: 'Lámpara Escritorio LED USB',
    description: 'Tres niveles de intensidad, aluminio anodizado.',
    category: 'Iluminación',
    subcategory: 'Escritorio',
    supplierName: 'Luminaria Urbana Mayorista',
    purchasePriceCents: 1520,
    unitPriceCents: 2950,
    unitOfMeasure: 'unit',
    imageUrl: null,
    stockQuantity: 9,
    damagedQuantity: 0,
    lowStockThreshold: 3,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
  {
    id: 9008,
    stableUid: 'prod_fixture_9008',
    shopId: 1,
    sku: 'PAP-BOL-GEL4',
    barcode: '8410001000081',
    name: 'Set Bolígrafos Gel (4 ud.)',
    description: 'Punta 0,5 mm tinta negra de secado rápido.',
    category: 'Papelería',
    subcategory: 'Escritura',
    supplierName: 'Papelería Técnica del Norte',
    purchasePriceCents: 270,
    unitPriceCents: 650,
    unitOfMeasure: 'pack',
    imageUrl: null,
    stockQuantity: 31,
    damagedQuantity: 0,
    lowStockThreshold: 8,
    isActive: true,
    variations: [],
    taxProfileRef: null,
    createdAt: BASE_TIMESTAMP,
    updatedAt: BASE_TIMESTAMP,
  },
];

export const DEV_FIXTURE_DASHBOARD: DashboardSummary = {
  totalSalesCents: 184650,
  totalRefundsCents: 4250,
  netSalesCents: 180400,
  salesCount: 64,
  refundsCount: 2,
  averageTicketCents: 2885,
  cashSalesCents: 68400,
  cardSalesCents: 116250,
  activeProductsCount: DEV_FIXTURE_PRODUCTS.length,
  lowStockCount: DEV_FIXTURE_PRODUCTS.filter((p) => p.stockQuantity <= p.lowStockThreshold).length,
  outOfStockCount: DEV_FIXTURE_PRODUCTS.filter((p) => p.stockQuantity === 0).length,
  inventoryCostValueCents: DEV_FIXTURE_PRODUCTS.reduce(
    (sum, p) => sum + (p.purchasePriceCents ?? 0) * p.stockQuantity,
    0
  ),
  inventoryRetailValueCents: DEV_FIXTURE_PRODUCTS.reduce(
    (sum, p) => sum + p.unitPriceCents * p.stockQuantity,
    0
  ),
  activeTerminalsCount: 1,
  activeStaffCount: 2,
  openShiftsCount: 1,
  openShiftExpectedCashCents: 18490,
  monthlySeries: [
    { monthKey: '2026-06', totalCents: 112400, refundsCents: 1400, netCents: 111000, salesCount: 38 },
    { monthKey: '2026-07', totalCents: 138900, refundsCents: 1850, netCents: 137050, salesCount: 47 },
    { monthKey: '2026-08', totalCents: 129500, refundsCents: 990, netCents: 128510, salesCount: 44 },
    { monthKey: '2026-09', totalCents: 156200, refundsCents: 2100, netCents: 154100, salesCount: 53 },
    { monthKey: '2026-10', totalCents: 171800, refundsCents: 1250, netCents: 170550, salesCount: 59 },
    { monthKey: '2026-11', totalCents: 184650, refundsCents: 4250, netCents: 180400, salesCount: 64 },
  ],
  topProducts: [
    {
      productId: 9001,
      name: 'Botella Térmica Inox 500 ml',
      sku: 'HOM-BOT-500',
      unitsSold: 29,
      revenueCents: 53650,
    },
    {
      productId: 9007,
      name: 'Lámpara Escritorio LED USB',
      sku: 'ILU-LAM-USB',
      unitsSold: 14,
      revenueCents: 41300,
    },
    {
      productId: 9002,
      name: 'Cuaderno A5 Tapa Dura',
      sku: 'PAP-CUA-A5',
      unitsSold: 34,
      revenueCents: 33660,
    },
    {
      productId: 9004,
      name: 'Bolsa Tote Algodón Orgánico',
      sku: 'ACC-TOT-ALG',
      unitsSold: 22,
      revenueCents: 27500,
    },
  ],
  categoryBreakdown: [
    { category: 'Hogar', unitsSold: 42, revenueCents: 67950, sharePct: 37 },
    { category: 'Iluminación', unitsSold: 14, revenueCents: 41300, sharePct: 22 },
    { category: 'Papelería', unitsSold: 49, revenueCents: 43410, sharePct: 24 },
    { category: 'Accesorios', unitsSold: 24, revenueCents: 31990, sharePct: 17 },
  ],
  recentSales: [
    {
      id: 9101,
      saleNumber: 'RF-2026-1042',
      cashierName: 'Lucía M.',
      terminalCode: 'TERM-01',
      paymentMethod: 'external_card_terminal',
      totalCents: 4240,
      refundedCents: 0,
      status: 'completed',
      occurredAt: '2026-11-30T11:42:00.000Z',
    },
    {
      id: 9102,
      saleNumber: 'RF-2026-1041',
      cashierName: 'Lucía M.',
      terminalCode: 'TERM-01',
      paymentMethod: 'cash',
      totalCents: 1850,
      refundedCents: 0,
      status: 'completed',
      occurredAt: '2026-11-30T11:18:00.000Z',
    },
    {
      id: 9103,
      saleNumber: 'RF-2026-1040',
      cashierName: 'Carlos R.',
      terminalCode: 'TERM-01',
      paymentMethod: 'split',
      totalCents: 4050,
      refundedCents: 1100,
      status: 'completed',
      occurredAt: '2026-11-30T10:55:00.000Z',
    },
    {
      id: 9104,
      saleNumber: 'RF-2026-1039',
      cashierName: 'Carlos R.',
      terminalCode: 'TERM-01',
      paymentMethod: 'cash',
      totalCents: 1640,
      refundedCents: 0,
      status: 'completed',
      occurredAt: '2026-11-30T10:12:00.000Z',
    },
  ],
};

export const DEV_FIXTURE_INVENTORY: InventoryFixtureRow[] = DEV_FIXTURE_PRODUCTS.map(
  (product, index) => ({
    id: product.id,
    sku: product.sku,
    name: product.name,
    category: product.category,
    locationCode: `A-${String(index + 1).padStart(2, '0')}`,
    stockQuantity: product.stockQuantity,
    lowStockThreshold: product.lowStockThreshold,
    status:
      product.stockQuantity === 0
        ? 'out'
        : product.stockQuantity <= product.lowStockThreshold
          ? 'low'
          : 'optimal',
    lastCounted: '2026-11-28',
  })
);

export const DEV_FIXTURE_SALES: SalesFixtureRow[] = [
  {
    id: 1,
    ticketCode: 'RF-2026-1042',
    occurredAt: '2026-11-30 11:42',
    terminalCode: 'TERM-01',
    cashierName: 'Lucía M.',
    itemsCount: 3,
    paymentMethod: 'external_card_terminal',
    totalCents: 4240,
    status: 'completed',
  },
  {
    id: 2,
    ticketCode: 'RF-2026-1041',
    occurredAt: '2026-11-30 11:18',
    terminalCode: 'TERM-01',
    cashierName: 'Lucía M.',
    itemsCount: 1,
    paymentMethod: 'cash',
    totalCents: 1850,
    status: 'completed',
  },
  {
    id: 3,
    ticketCode: 'RF-2026-1040',
    occurredAt: '2026-11-30 10:55',
    terminalCode: 'TERM-01',
    cashierName: 'Carlos R.',
    itemsCount: 2,
    paymentMethod: 'external_card_terminal',
    totalCents: 4050,
    status: 'completed',
  },
  {
    id: 4,
    ticketCode: 'RF-2026-1039',
    occurredAt: '2026-11-30 10:12',
    terminalCode: 'TERM-01',
    cashierName: 'Carlos R.',
    itemsCount: 2,
    paymentMethod: 'cash',
    totalCents: 1640,
    status: 'completed',
  },
  {
    id: 5,
    ticketCode: 'RF-2026-1038',
    occurredAt: '2026-11-29 19:34',
    terminalCode: 'TERM-01',
    cashierName: 'Lucía M.',
    itemsCount: 1,
    paymentMethod: 'cash',
    totalCents: 1400,
    status: 'voided',
  },
  {
    id: 6,
    ticketCode: 'RF-2026-1037',
    occurredAt: '2026-11-29 18:50',
    terminalCode: 'TERM-01',
    cashierName: 'Lucía M.',
    itemsCount: 4,
    paymentMethod: 'external_card_terminal',
    totalCents: 5490,
    status: 'completed',
  },
];

export const DEV_FIXTURE_CUSTOMERS: CustomerFixtureRow[] = [
  {
    id: 1,
    code: 'CLI-001',
    name: 'Elena Navarro',
    contact: 'elena.navarro@example.es',
    visitsCount: 7,
    lastVisit: '2026-11-29',
  },
  {
    id: 2,
    code: 'CLI-002',
    name: 'Javier Serrano',
    contact: 'j.serrano@example.es',
    visitsCount: 4,
    lastVisit: '2026-11-26',
  },
  {
    id: 3,
    code: 'CLI-003',
    name: 'Marta Domínguez',
    contact: 'marta.dominguez@example.es',
    visitsCount: 11,
    lastVisit: '2026-11-30',
  },
];

export const DEV_FIXTURE_SUPPLIERS: SupplierFixtureRow[] = [
  {
    id: 1,
    code: 'PRV-01',
    name: 'Distribuciones Ibéricas Hogar S.L.',
    categoryFocus: 'Hogar · Decoración',
    city: 'Valencia',
    leadTimeDays: 3,
  },
  {
    id: 2,
    code: 'PRV-02',
    name: 'Papelería Técnica del Norte',
    categoryFocus: 'Papelería',
    city: 'Bilbao',
    leadTimeDays: 4,
  },
  {
    id: 3,
    code: 'PRV-03',
    name: 'Luminaria Urbana Mayorista',
    categoryFocus: 'Iluminación · Accesorios',
    city: 'Madrid',
    leadTimeDays: 2,
  },
];

export const DEV_FIXTURE_CASH_SESSIONS: CashSessionFixtureRow[] = [
  {
    id: 1,
    sessionCode: 'CAJA-20261130-01',
    terminalCode: 'TERM-01',
    openedAt: '2026-11-30 09:00',
    openingFloatCents: 15000,
    expectedDrawerCents: 18490,
    status: 'open',
  },
  {
    id: 2,
    sessionCode: 'CAJA-20261129-01',
    terminalCode: 'TERM-01',
    openedAt: '2026-11-29 09:00',
    openingFloatCents: 15000,
    expectedDrawerCents: 31240,
    status: 'closed',
  },
];

export const DEV_FIXTURE_REPORTS: OperationalReportFixtureRow[] = [
  {
    id: 1,
    reportCode: 'OPS-SALES-DAY',
    titleEs: 'Resumen diario de tickets (bruto EUR)',
    titleEn: 'Daily ticket summary (gross EUR)',
    scopeEs: 'Volumen por turno y método de pago (sin desglose fiscal)',
    scopeEn: 'Volume by shift and payment method (no tax breakdown)',
    metricValue: '64 tickets',
  },
  {
    id: 2,
    reportCode: 'OPS-STOCK-LOW',
    titleEs: 'Rotación y alertas de reposición',
    titleEn: 'Turnover and restock alerts',
    scopeEs: 'Artículos por debajo del umbral configurado en inventario',
    scopeEn: 'Items below configured low-stock threshold',
    metricValue: '3 SKU',
  },
  {
    id: 3,
    reportCode: 'OPS-TERM-ACT',
    titleEs: 'Actividad por terminal de caja',
    titleEn: 'Activity by checkout terminal',
    scopeEs: 'Distribución operativa de cobros por puesto',
    scopeEn: 'Operational checkout distribution by workstation',
    metricValue: 'TERM-01',
  },
];

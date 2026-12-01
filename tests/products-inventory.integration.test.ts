import { describe, expect, it } from 'vitest';
import { createApiApp } from '../src/server/app.ts';
import type {
  CategoryRecord,
  CsvImportResult,
  PaginatedResult,
  ProductRecord,
  StockCountRecord,
  StockMovementRecord,
  StockValuationSummary,
  SupplierRecord,
} from '../src/shared/types.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';

async function bootstrapShopWithRoles() {
  const { repos, logs } = createInMemoryRepos();
  const app = await createApiApp({ repos });

  const ownerRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Elena Propietaria',
      email: 'owner@retailflow.es',
      password: 'OwnerPassword2026',
      shopName: 'RetailFlow Madrid',
      preferredLocale: 'es',
    },
  });
  const ownerToken = ownerRes.json().token as string;

  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Marcos Encargado',
      email: 'manager@retailflow.es',
      role: 'manager',
      preferredLocale: 'es',
      temporaryPassword: 'ManagerTempPass2026',
    },
  });
  const managerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'manager@retailflow.es', password: 'ManagerTempPass2026' },
  });
  const managerToken = managerLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${managerToken}` },
    payload: {
      currentPassword: 'ManagerTempPass2026',
      newPassword: 'ManagerPassword2026',
    },
  });

  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Lucia Cajera',
      email: 'cashier@retailflow.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'CashierTempPass2026',
    },
  });
  const cashierLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'cashier@retailflow.es', password: 'CashierTempPass2026' },
  });
  const cashierToken = cashierLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashierToken}` },
    payload: {
      currentPassword: 'CashierTempPass2026',
      newPassword: 'CashierPassword2026',
    },
  });

  return { app, logs, ownerToken, managerToken, cashierToken };
}

describe('RetailFlow Product & Inventory Management Integration', () => {
  it('supports full Product CRUD, variations, categories/subcategories, suppliers, pagination, and SKU/barcode uniqueness', async () => {
    const { app, ownerToken, managerToken, cashierToken } = await bootstrapShopWithRoles();

    // 1. Create parent category, subcategory, and supplier
    const catRes = await app.inject({
      method: 'POST',
      url: '/api/categories',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { name: 'Alimentación', description: 'Productos gourmet' },
    });
    expect(catRes.statusCode).toBe(201);
    const parentCat = catRes.json() as CategoryRecord;

    const subCatRes = await app.inject({
      method: 'POST',
      url: '/api/categories',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { name: 'Aceites', parentId: parentCat.id },
    });
    expect(subCatRes.statusCode).toBe(201);
    const subCat = subCatRes.json() as CategoryRecord;

    const supRes = await app.inject({
      method: 'POST',
      url: '/api/suppliers',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { code: 'SUP-JAEN', name: 'Cooperativa Jaén', city: 'Jaén', leadTimeDays: 2 },
    });
    expect(supRes.statusCode).toBe(201);
    const supplier = supRes.json() as SupplierRecord;

    // 2. Create product with full metadata + variations
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-AOVE-500',
        barcode: '8412345678901',
        name: 'Aceite de Oliva Virgen Extra 500ml',
        description: 'Cosecha temprana picual',
        category: parentCat.name,
        categoryId: parentCat.id,
        subcategory: subCat.name,
        subcategoryId: subCat.id,
        supplierId: supplier.id,
        supplierName: supplier.name,
        purchasePriceCents: 620,
        unitPriceCents: 1190,
        unitOfMeasure: 'l',
        stockQuantity: 25,
        lowStockThreshold: 5,
        isActive: true,
        variations: [
          {
            name: 'Botella 250ml',
            sku: 'RF-AOVE-250',
            barcode: '8412345678902',
            attributes: { size: '250ml' },
            purchasePriceCents: 350,
            sellingPriceCents: 690,
            stockQuantity: 10,
            lowStockThreshold: 3,
            isActive: true,
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as ProductRecord;
    expect(created.stableUid).toBeTruthy();
    expect(created.taxProfileRef).toBeNull();
    expect(created.purchasePriceCents).toBe(620);
    expect(created.unitPriceCents).toBe(1190);
    expect(created.variations).toHaveLength(1);
    expect(created.variations?.[0]?.sku).toBe('RF-AOVE-250');

    // 3. Enforce SKU uniqueness (409 SKU_CONFLICT)
    const dupSkuRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'rf-aove-500',
        barcode: null,
        name: 'Duplicate SKU Item',
        category: 'Alimentación',
        unitPriceCents: 500,
        stockQuantity: 1,
        lowStockThreshold: 1,
        isActive: true,
      },
    });
    expect(dupSkuRes.statusCode).toBe(409);
    expect(dupSkuRes.json().code).toBe('SKU_CONFLICT');

    // 4. Enforce Barcode uniqueness (409 BARCODE_CONFLICT)
    const dupBarcodeRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-OTHER-01',
        barcode: '8412345678901',
        name: 'Duplicate Barcode Item',
        category: 'Alimentación',
        unitPriceCents: 500,
        stockQuantity: 1,
        lowStockThreshold: 1,
        isActive: true,
      },
    });
    expect(dupBarcodeRes.statusCode).toBe(409);
    expect(dupBarcodeRes.json().code).toBe('BARCODE_CONFLICT');

    // 5. Multiple products with null barcode are allowed
    const noBarcode1 = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-BULK-01',
        barcode: null,
        name: 'Almendras a granel',
        category: 'Alimentación',
        unitOfMeasure: 'kg',
        purchasePriceCents: 800,
        unitPriceCents: 1450,
        stockQuantity: 4,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    const noBarcode2 = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-BULK-02',
        barcode: null,
        name: 'Nueces a granel',
        category: 'Alimentación',
        unitOfMeasure: 'kg',
        purchasePriceCents: 700,
        unitPriceCents: 1300,
        stockQuantity: 0,
        lowStockThreshold: 5,
        isActive: false,
      },
    });
    expect(noBarcode1.statusCode).toBe(201);
    expect(noBarcode2.statusCode).toBe(201);

    // 6. Pagination & filtering
    const page1 = await app.inject({
      method: 'GET',
      url: '/api/products/paginated?page=1&pageSize=2&category=Alimentaci%C3%B3n',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(page1.statusCode).toBe(200);
    const pagedBody = page1.json() as PaginatedResult<ProductRecord>;
    expect(pagedBody.total).toBe(3);
    expect(pagedBody.items).toHaveLength(2);
    expect(pagedBody.totalPages).toBe(2);

    const lowFilter = await app.inject({
      method: 'GET',
      url: '/api/products/paginated?stockFilter=low',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect((lowFilter.json() as PaginatedResult<ProductRecord>).items.map((p) => p.sku)).toEqual([
      'RF-BULK-01',
    ]);

    // 7. Update & delete product
    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/products/${created.id}`,
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-AOVE-500',
        barcode: '8412345678901',
        name: 'Aceite de Oliva Virgen Extra 500ml (Reserva)',
        description: 'Edición numerada',
        category: parentCat.name,
        categoryId: parentCat.id,
        subcategory: subCat.name,
        subcategoryId: subCat.id,
        supplierId: supplier.id,
        supplierName: supplier.name,
        purchasePriceCents: 650,
        unitPriceCents: 1290,
        unitOfMeasure: 'l',
        stockQuantity: 25,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect((updateRes.json() as ProductRecord).unitPriceCents).toBe(1290);

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/products/${(noBarcode2.json() as ProductRecord).id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(deleteRes.statusCode).toBe(204);

    // 8. Cashier cannot mutate categories, suppliers, or inventory
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/categories',
          headers: { authorization: `Bearer ${cashierToken}` },
          payload: { name: 'Forbidden' },
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/inventory/valuation',
          headers: { authorization: `Bearer ${cashierToken}` },
        })
      ).statusCode
    ).toBe(403);

    await app.close();
  });

  it('handles atomic stock additions, reductions, adjustments, damage, stock counts, valuation, and 12 concurrent stock changes without lost updates', async () => {
    const { app, managerToken } = await bootstrapShopWithRoles();

    const prodRes = await app.inject({
      method: 'POST',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        sku: 'RF-CONC-01',
        barcode: '8499999999001',
        name: 'Botella Térmica 750ml',
        category: 'Hogar',
        purchasePriceCents: 1000,
        unitPriceCents: 2200,
        stockQuantity: 10,
        lowStockThreshold: 5,
        isActive: true,
      },
    });
    const product = prodRes.json() as ProductRecord;

    // 1. Sequential movement types: addition (+10 -> 20), reduction (-4 -> 16), damage (-2 -> 14, damaged=2), underflow rejected
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        productId: product.id,
        movementType: 'addition',
        quantity: 10,
        reason: 'Supplier delivery #104',
        reference: 'ALB-104',
      },
    });
    expect(addRes.statusCode).toBe(201);
    expect(addRes.json().product.stockQuantity).toBe(20);

    const redRes = await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        productId: product.id,
        movementType: 'reduction',
        quantity: 4,
        reason: 'Internal sample use',
      },
    });
    expect(redRes.statusCode).toBe(201);
    expect(redRes.json().product.stockQuantity).toBe(16);

    const dmgRes = await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        productId: product.id,
        movementType: 'damage',
        quantity: 2,
        reason: 'Dented cap during unpacking',
      },
    });
    expect(dmgRes.statusCode).toBe(201);
    expect(dmgRes.json().product.stockQuantity).toBe(14);
    expect(dmgRes.json().product.damagedQuantity).toBe(2);

    const underflowRes = await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        productId: product.id,
        movementType: 'reduction',
        quantity: 99,
        reason: 'Invalid over-reduction',
      },
    });
    expect(underflowRes.statusCode).toBe(409);
    expect(underflowRes.json().code).toBe('INSUFFICIENT_STOCK');

    // 2. Concurrent stock changes: fire 12 simultaneous requests (8 x +5 = +40, 4 x -3 = -12 => net +28; 14 + 28 = 42)
    const concurrentOps = [
      ...Array.from({ length: 8 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: '/api/inventory/movements',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            productId: product.id,
            movementType: 'addition',
            quantity: 5,
            reason: `Concurrent add #${idx + 1}`,
          },
        })
      ),
      ...Array.from({ length: 4 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: '/api/inventory/movements',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            productId: product.id,
            movementType: 'reduction',
            quantity: 3,
            reason: `Concurrent reduce #${idx + 1}`,
          },
        })
      ),
    ];

    const results = await Promise.all(concurrentOps);
    expect(results.every((r) => r.statusCode === 201)).toBe(true);

    // Verify exact final balance with zero lost updates
    const listAfter = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    const refreshed = (listAfter.json() as ProductRecord[]).find((p) => p.id === product.id)!;
    expect(refreshed.stockQuantity).toBe(42);

    // 3. Concurrent underflow race: set stock to 5, fire 4 concurrent reductions of 2 units each -> only 2 succeed, 2 fail with 409, final stock = 1
    await app.inject({
      method: 'POST',
      url: '/api/inventory/movements',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        productId: product.id,
        movementType: 'adjustment',
        targetQuantity: 5,
        reason: 'Reset before race test',
      },
    });

    const raceResponses = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: '/api/inventory/movements',
          headers: { authorization: `Bearer ${managerToken}` },
          payload: {
            productId: product.id,
            movementType: 'reduction',
            quantity: 2,
            reason: `Race decrement #${idx + 1}`,
          },
        })
      )
    );
    expect(raceResponses.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect(raceResponses.filter((r) => r.statusCode === 409)).toHaveLength(2);

    // 4. Physical stock count reconciliation (expected 1 -> counted 12 => variance +11)
    const countRes = await app.inject({
      method: 'POST',
      url: '/api/inventory/counts',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: {
        notes: 'Cycle count aisle A',
        items: [{ productId: product.id, countedQuantity: 12 }],
      },
    });
    expect(countRes.statusCode).toBe(201);
    const countBody = countRes.json() as StockCountRecord;
    expect(countBody.totalItemsCounted).toBe(1);
    expect(countBody.totalVarianceUnits).toBe(11);

    // 5. Valuation reflects exact cost & retail EUR cents with taxIncluded === false
    const valRes = await app.inject({
      method: 'GET',
      url: '/api/inventory/valuation',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(valRes.statusCode).toBe(200);
    const val = valRes.json() as StockValuationSummary;
    expect(val.totalUnitsOnHand).toBe(12);
    expect(val.totalDamagedUnits).toBe(2);
    expect(val.totalCostValuationCents).toBe(12 * 1000);
    expect(val.totalRetailValuationCents).toBe(12 * 2200);
    expect(val.potentialGrossMarginCents).toBe(12 * 1200);

    // 6. Movement audit trail captures initial + all applied movements + stock count
    const movRes = await app.inject({
      method: 'GET',
      url: `/api/inventory/movements?productId=${product.id}&pageSize=50`,
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(movRes.statusCode).toBe(200);
    const movPage = movRes.json() as PaginatedResult<StockMovementRecord>;
    // 1 initial + 3 sequential + 12 concurrent + 1 adjustment + 2 race successes + 1 stock count = 20
    expect(movPage.total).toBe(20);

    await app.close();
  });

  it('validates CSV import (duplicate SKU/barcode errors + upsert mode) and exports clean CSV', async () => {
    const { app, managerToken, cashierToken } = await bootstrapShopWithRoles();

    const csvPayload = [
      'sku,barcode,name,description,category,subcategory,supplier,unit_of_measure,purchase_price_eur,selling_price_eur,stock_quantity,low_stock_threshold,is_active',
      'CSV-001,8411111111001,Libreta A5,Papel reciclado,Papelería,Cuadernos,Papelera Sur,unit,2.10,4.95,30,5,true',
      'CSV-002,8411111111002,Bolígrafo Gel,Tinta azul,Papelería,Escritura,Papelera Sur,pack,1.00,2.50,50,10,true',
      'CSV-003,8411111111001,Barcode Duplicado,,Papelería,,,unit,1.00,2.00,5,1,true',
    ].join('\n');

    // Cashier forbidden from importing
    const cashierImport = await app.inject({
      method: 'POST',
      url: '/api/products/import',
      headers: { authorization: `Bearer ${cashierToken}` },
      payload: { csvText: csvPayload, updateExistingBySku: false },
    });
    expect(cashierImport.statusCode).toBe(403);

    // Manager imports: 2 valid rows imported, 1 duplicate-barcode row flagged
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/products/import',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { csvText: csvPayload, updateExistingBySku: false },
    });
    expect(importRes.statusCode).toBe(200);
    const importBody = importRes.json() as CsvImportResult;
    expect(importBody.importedCount).toBe(2);
    expect(importBody.skippedCount).toBe(1);
    expect(importBody.errors).toHaveLength(1);

    // Re-importing same SKU with updateExistingBySku=true updates price
    const upsertCsv = [
      'sku,barcode,name,category,purchase_price_eur,selling_price_eur,stock_quantity,low_stock_threshold',
      'CSV-001,8411111111001,Libreta A5 Plus,Papelería,2.20,5.50,35,5',
    ].join('\n');
    const upsertRes = await app.inject({
      method: 'POST',
      url: '/api/products/import',
      headers: { authorization: `Bearer ${managerToken}` },
      payload: { csvText: upsertCsv, updateExistingBySku: true },
    });
    expect(upsertRes.statusCode).toBe(200);
    const upsertBody = upsertRes.json() as CsvImportResult;
    expect(upsertBody.updatedCount).toBe(1);

    // Export CSV
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/products/export',
      headers: { authorization: `Bearer ${managerToken}` },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('text/csv');
    expect(exportRes.body).toContain('CSV-001');
    expect(exportRes.body).toContain('Libreta A5 Plus');
    expect(exportRes.body).toContain('5.50');

    await app.close();
  });
});

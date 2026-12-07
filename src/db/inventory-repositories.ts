import crypto from 'crypto';
import { and, desc, eq, ilike, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  categories,
  products,
  productVariations,
  stockCountItems,
  stockCounts,
  stockMovements,
  suppliers,
} from './schema.ts';
import { ensureShopBootstrap } from './repositories.ts';
import type {
  CategoryRecord,
  CsvImportResult,
  PaginatedResult,
  ProductRecord,
  ProductVariationRecord,
  StockCountRecord,
  StockMovementRecord,
  StockMovementType,
  StockValuationSummary,
  SupplierRecord,
  UnitOfMeasure,
} from '../shared/types.ts';
import type { ParsedCsvProductRow } from '../shared/csv.ts';

export class DomainConflictError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status = 409) {
    super(message);
    this.name = 'DomainConflictError';
    this.code = code;
    this.status = status;
  }
}

export interface ProductActor {
  staffId: number | null;
  email: string;
}

export interface ProductVariationInput {
  id?: number;
  name: string;
  sku: string;
  barcode: string | null;
  attributes: Record<string, string>;
  purchasePriceCents: number;
  sellingPriceCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}

export interface FullProductInput {
  sku: string;
  barcode: string | null;
  name: string;
  description?: string;
  category: string;
  categoryId?: number | null;
  subcategory?: string;
  subcategoryId?: number | null;
  supplierId?: number | null;
  supplierName?: string;
  purchasePriceCents?: number;
  unitPriceCents: number;
  unitOfMeasure?: UnitOfMeasure;
  imageUrl?: string | null;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
  variations?: ProductVariationInput[];
}

export interface ProductQueryOptions {
  search?: string;
  category?: string;
  subcategory?: string;
  supplierId?: number;
  status?: 'all' | 'active' | 'inactive';
  stockFilter?: 'all' | 'low' | 'out' | 'damaged';
  page?: number;
  pageSize?: number;
}

function toIso(d: Date): string {
  return d.toISOString();
}

function slugifyCategory(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `cat-${Date.now()}`;
}

function isPgErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code === code || err.cause?.code === code;
}

function pgConstraintName(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const err = error as { constraint?: string; cause?: { constraint?: string } };
  return String(err.constraint ?? err.cause?.constraint ?? '');
}

function mapCategory(row: typeof categories.$inferSelect): CategoryRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    parentId: row.parentId ?? null,
    name: row.name,
    slug: row.slug,
    description: row.description,
    isActive: row.isActive,
    taxTreatment: (row.taxTreatment as CategoryRecord['taxTreatment']) ?? 'unclassified',
    vatRateBps: row.vatRateBps ?? null,
    recargoRateBps: row.recargoRateBps ?? null,
    taxEffectiveFrom: row.taxEffectiveFrom ? toIso(row.taxEffectiveFrom) : null,
    taxEffectiveTo: row.taxEffectiveTo ? toIso(row.taxEffectiveTo) : null,
    taxVerificationStatus:
      (row.taxVerificationStatus as CategoryRecord['taxVerificationStatus']) ?? 'unverified',
    taxUpdatedAt: row.taxUpdatedAt ? toIso(row.taxUpdatedAt) : null,
    taxUpdatedByStaffId: row.taxUpdatedByStaffId ?? null,
    taxUpdatedByEmail: row.taxUpdatedByEmail ?? '',
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapSupplier(row: typeof suppliers.$inferSelect): SupplierRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    code: row.code,
    name: row.name,
    taxId: row.taxId ?? '',
    addressLine: row.addressLine ?? '',
    postalCode: row.postalCode ?? '',
    contactName: row.contactName,
    email: row.email,
    phone: row.phone,
    city: row.city,
    notes: row.notes,
    leadTimeDays: row.leadTimeDays,
    isActive: row.isActive,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapVariation(row: typeof productVariations.$inferSelect): ProductVariationRecord {
  return {
    id: row.id,
    shopId: row.shopId,
    productId: row.productId,
    name: row.name,
    sku: row.sku,
    barcode: row.barcode ?? null,
    attributes: row.attributes ?? {},
    purchasePriceCents: row.purchasePriceCents,
    sellingPriceCents: row.sellingPriceCents,
    stockQuantity: row.stockQuantity,
    lowStockThreshold: row.lowStockThreshold,
    isActive: row.isActive,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export function mapFullProduct(
  row: typeof products.$inferSelect,
  variations: ProductVariationRecord[] = []
): ProductRecord {
  const validUnits: UnitOfMeasure[] = ['unit', 'kg', 'g', 'l', 'ml', 'm', 'pack', 'box'];
  const uom = validUnits.includes(row.unitOfMeasure as UnitOfMeasure)
    ? (row.unitOfMeasure as UnitOfMeasure)
    : 'unit';

  return {
    id: row.id,
    stableUid: row.stableUid ?? undefined,
    shopId: row.shopId,
    sku: row.sku,
    barcode: row.barcode ?? null,
    name: row.name,
    description: row.description,
    category: row.category,
    categoryId: row.categoryId ?? null,
    subcategory: row.subcategory,
    subcategoryId: row.subcategoryId ?? null,
    supplierId: row.supplierId ?? null,
    supplierName: row.supplierName,
    purchasePriceCents: row.purchasePriceCents,
    unitPriceCents: row.unitPriceCents,
    unitOfMeasure: uom,
    imageUrl: row.imageUrl ?? null,
    stockQuantity: row.stockQuantity,
    damagedQuantity: row.damagedQuantity,
    lowStockThreshold: row.lowStockThreshold,
    isActive: row.isActive,
    version: row.version,
    lastCountedAt: row.lastCountedAt ? toIso(row.lastCountedAt) : null,
    variations,
    taxProfileRef: row.taxProfileRef ?? null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

// ---------------------------------------------------------------------------
// Categories CRUD
// ---------------------------------------------------------------------------
export async function listCategories(): Promise<CategoryRecord[]> {
  try {
    const shop = await ensureShopBootstrap();
    const rows = await db
      .select()
      .from(categories)
      .where(eq(categories.shopId, shop.id))
      .orderBy(categories.parentId, categories.name);
    return rows.map(mapCategory);
  } catch (error) {
    console.error('Failed to list categories:', error);
    throw new Error('Unable to load categories.', { cause: error });
  }
}

export async function createCategory(input: {
  name: string;
  parentId?: number | null;
  description?: string;
  isActive?: boolean;
}): Promise<CategoryRecord> {
  try {
    const shop = await ensureShopBootstrap();
    const slugBase = slugifyCategory(input.name);
    const slug = input.parentId ? `${input.parentId}-${slugBase}` : slugBase;

    const [created] = await db
      .insert(categories)
      .values({
        shopId: shop.id,
        parentId: input.parentId ?? null,
        name: input.name.trim(),
        slug,
        description: input.description?.trim() ?? '',
        isActive: input.isActive ?? true,
      })
      .returning();
    return mapCategory(created);
  } catch (error) {
    if (isPgErrorCode(error, '23505')) {
      throw new DomainConflictError(
        'A category with this name already exists.',
        'CATEGORY_CONFLICT',
        409
      );
    }
    console.error('Failed to create category:', error);
    throw new Error('Unable to create category.', { cause: error });
  }
}

export async function updateCategory(
  categoryId: number,
  input: {
    name: string;
    parentId?: number | null;
    description?: string;
    isActive?: boolean;
  }
): Promise<CategoryRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    if (input.parentId === categoryId) {
      throw new DomainConflictError('A category cannot be its own parent.', 'INVALID_PARENT', 400);
    }
    const slugBase = slugifyCategory(input.name);
    const slug = input.parentId ? `${input.parentId}-${slugBase}` : slugBase;
    const [updated] = await db
      .update(categories)
      .set({
        name: input.name.trim(),
        parentId: input.parentId ?? null,
        slug,
        description: input.description?.trim() ?? '',
        isActive: input.isActive ?? true,
        updatedAt: new Date(),
      })
      .where(and(eq(categories.id, categoryId), eq(categories.shopId, shop.id)))
      .returning();
    return updated ? mapCategory(updated) : null;
  } catch (error) {
    if (error instanceof DomainConflictError) throw error;
    if (isPgErrorCode(error, '23505')) {
      throw new DomainConflictError(
        'A category with this name already exists.',
        'CATEGORY_CONFLICT',
        409
      );
    }
    console.error('Failed to update category:', error);
    throw new Error('Unable to update category.', { cause: error });
  }
}

export async function deleteCategory(categoryId: number): Promise<boolean> {
  try {
    const shop = await ensureShopBootstrap();
    // Detach child subcategories cleanly before removing parent
    await db
      .update(categories)
      .set({ parentId: null, updatedAt: new Date() })
      .where(and(eq(categories.shopId, shop.id), eq(categories.parentId, categoryId)));

    const deleted = await db
      .delete(categories)
      .where(and(eq(categories.id, categoryId), eq(categories.shopId, shop.id)))
      .returning({ id: categories.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Failed to delete category:', error);
    throw new Error('Unable to delete category.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Suppliers CRUD
// ---------------------------------------------------------------------------
export async function listSuppliers(): Promise<SupplierRecord[]> {
  try {
    const shop = await ensureShopBootstrap();
    const rows = await db
      .select()
      .from(suppliers)
      .where(eq(suppliers.shopId, shop.id))
      .orderBy(suppliers.name);
    return rows.map(mapSupplier);
  } catch (error) {
    console.error('Failed to list suppliers:', error);
    throw new Error('Unable to load suppliers.', { cause: error });
  }
}

export async function createSupplier(input: {
  code: string;
  name: string;
  contactName?: string;
  email?: string;
  phone?: string;
  city?: string;
  notes?: string;
  leadTimeDays?: number;
  isActive?: boolean;
}): Promise<SupplierRecord> {
  try {
    const shop = await ensureShopBootstrap();
    const [created] = await db
      .insert(suppliers)
      .values({
        shopId: shop.id,
        code: input.code,
        name: input.name.trim(),
        contactName: input.contactName?.trim() ?? '',
        email: input.email?.trim() ?? '',
        phone: input.phone?.trim() ?? '',
        city: input.city?.trim() ?? '',
        notes: input.notes?.trim() ?? '',
        leadTimeDays: input.leadTimeDays ?? 3,
        isActive: input.isActive ?? true,
      })
      .returning();
    return mapSupplier(created);
  } catch (error) {
    if (isPgErrorCode(error, '23505')) {
      throw new DomainConflictError(
        `Supplier code "${input.code}" already exists.`,
        'SUPPLIER_CONFLICT',
        409
      );
    }
    console.error('Failed to create supplier:', error);
    throw new Error('Unable to create supplier.', { cause: error });
  }
}

export async function updateSupplier(
  supplierId: number,
  input: {
    code: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    city?: string;
    notes?: string;
    leadTimeDays?: number;
    isActive?: boolean;
  }
): Promise<SupplierRecord | null> {
  try {
    const shop = await ensureShopBootstrap();
    const [updated] = await db
      .update(suppliers)
      .set({
        code: input.code,
        name: input.name.trim(),
        contactName: input.contactName?.trim() ?? '',
        email: input.email?.trim() ?? '',
        phone: input.phone?.trim() ?? '',
        city: input.city?.trim() ?? '',
        notes: input.notes?.trim() ?? '',
        leadTimeDays: input.leadTimeDays ?? 3,
        isActive: input.isActive ?? true,
        updatedAt: new Date(),
      })
      .where(and(eq(suppliers.id, supplierId), eq(suppliers.shopId, shop.id)))
      .returning();
    return updated ? mapSupplier(updated) : null;
  } catch (error) {
    if (isPgErrorCode(error, '23505')) {
      throw new DomainConflictError(
        `Supplier code "${input.code}" already exists.`,
        'SUPPLIER_CONFLICT',
        409
      );
    }
    console.error('Failed to update supplier:', error);
    throw new Error('Unable to update supplier.', { cause: error });
  }
}

export async function deleteSupplier(supplierId: number): Promise<boolean> {
  try {
    const shop = await ensureShopBootstrap();
    const deleted = await db
      .delete(suppliers)
      .where(and(eq(suppliers.id, supplierId), eq(suppliers.shopId, shop.id)))
      .returning({ id: suppliers.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Failed to delete supplier:', error);
    throw new Error('Unable to delete supplier.', { cause: error });
  }
}

// ---------------------------------------------------------------------------
// Products: Paginated Query, Full CRUD, Variations, Uniqueness & CSV Import
// ---------------------------------------------------------------------------
export async function listProductsPaginated(
  query: ProductQueryOptions = {}
): Promise<PaginatedResult<ProductRecord>> {
  try {
    const shop = await ensureShopBootstrap();
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(Math.max(1, query.pageSize ?? 20), 100);
    const offset = (page - 1) * pageSize;

    const conditions = [eq(products.shopId, shop.id)];

    if (query.status === 'active') {
      conditions.push(eq(products.isActive, true));
    } else if (query.status === 'inactive') {
      conditions.push(eq(products.isActive, false));
    }

    if (query.category && query.category.trim().length > 0) {
      conditions.push(eq(products.category, query.category.trim()));
    }

    if (query.subcategory && query.subcategory.trim().length > 0) {
      conditions.push(eq(products.subcategory, query.subcategory.trim()));
    }

    if (query.supplierId && query.supplierId > 0) {
      conditions.push(eq(products.supplierId, query.supplierId));
    }

    if (query.stockFilter === 'low') {
      conditions.push(lte(products.stockQuantity, products.lowStockThreshold));
      conditions.push(sql`${products.stockQuantity} > 0`);
    } else if (query.stockFilter === 'out') {
      conditions.push(eq(products.stockQuantity, 0));
    } else if (query.stockFilter === 'damaged') {
      conditions.push(sql`${products.damagedQuantity} > 0`);
    }

    if (query.search && query.search.trim().length > 0) {
      const pattern = `%${query.search.trim()}%`;
      conditions.push(
        or(
          ilike(products.name, pattern),
          ilike(products.sku, pattern),
          ilike(products.barcode, pattern),
          ilike(products.category, pattern),
          ilike(products.subcategory, pattern),
          ilike(products.supplierName, pattern)
        )!
      );
    }

    const whereClause = and(...conditions);

    const [countRows, productRows] = await Promise.all([
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(products)
        .where(whereClause),
      db
        .select()
        .from(products)
        .where(whereClause)
        .orderBy(desc(products.updatedAt), desc(products.id))
        .limit(pageSize)
        .offset(offset),
    ]);

    const total = countRows[0]?.total ?? 0;
    const productIds = productRows.map((p) => p.id);
    const variationMap = new Map<number, ProductVariationRecord[]>();

    if (productIds.length > 0) {
      const varRows = await db
        .select()
        .from(productVariations)
        .where(inArray(productVariations.productId, productIds))
        .orderBy(productVariations.id);

      for (const v of varRows) {
        const list = variationMap.get(v.productId) ?? [];
        list.push(mapVariation(v));
        variationMap.set(v.productId, list);
      }
    }

    return {
      items: productRows.map((row) => mapFullProduct(row, variationMap.get(row.id) ?? [])),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  } catch (error) {
    console.error('Failed to query paginated products:', error);
    throw new Error('Unable to load product catalog.', { cause: error });
  }
}

export async function createProductWithDetails(
  input: FullProductInput,
  actor?: ProductActor
): Promise<ProductRecord> {
  const shop = await ensureShopBootstrap();

  // Check for duplicate variation SKUs/barcodes inside payload
  const payloadSkus = new Set<string>([input.sku]);
  const payloadBarcodes = new Set<string>(input.barcode ? [input.barcode] : []);
  for (const v of input.variations ?? []) {
    if (payloadSkus.has(v.sku)) {
      throw new DomainConflictError(`Duplicate SKU "${v.sku}" in product variations.`, 'SKU_CONFLICT');
    }
    payloadSkus.add(v.sku);
    if (v.barcode) {
      if (payloadBarcodes.has(v.barcode)) {
        throw new DomainConflictError(
          `Duplicate barcode "${v.barcode}" in product variations.`,
          'BARCODE_CONFLICT'
        );
      }
      payloadBarcodes.add(v.barcode);
    }
  }

  try {
    return await db.transaction(async (tx) => {
      // Explicit uniqueness checks across products for clear actionable messages
      const existingSku = await tx
        .select({ id: products.id })
        .from(products)
        .where(and(eq(products.shopId, shop.id), eq(products.sku, input.sku)))
        .limit(1);
      if (existingSku[0]) {
        throw new DomainConflictError(`SKU "${input.sku}" already exists.`, 'SKU_CONFLICT');
      }

      if (input.barcode) {
        const existingBarcode = await tx
          .select({ id: products.id })
          .from(products)
          .where(and(eq(products.shopId, shop.id), eq(products.barcode, input.barcode)))
          .limit(1);
        if (existingBarcode[0]) {
          throw new DomainConflictError(
            `Barcode "${input.barcode}" is already assigned to another product.`,
            'BARCODE_CONFLICT'
          );
        }
      }

      const [inserted] = await tx
        .insert(products)
        .values({
          stableUid: `prod_${crypto.randomUUID()}`,
          shopId: shop.id,
          sku: input.sku,
          barcode: input.barcode,
          name: input.name,
          description: input.description ?? '',
          category: input.category,
          categoryId: input.categoryId ?? null,
          subcategory: input.subcategory ?? '',
          subcategoryId: input.subcategoryId ?? null,
          supplierId: input.supplierId ?? null,
          supplierName: input.supplierName ?? '',
          purchasePriceCents: input.purchasePriceCents ?? 0,
          unitPriceCents: input.unitPriceCents,
          unitOfMeasure: input.unitOfMeasure ?? 'unit',
          imageUrl: input.imageUrl ?? null,
          stockQuantity: input.stockQuantity,
          damagedQuantity: 0,
          lowStockThreshold: input.lowStockThreshold,
          isActive: input.isActive,
          taxProfileRef: null,
        })
        .returning();

      const createdVariations: ProductVariationRecord[] = [];
      for (const v of input.variations ?? []) {
        const [varRow] = await tx
          .insert(productVariations)
          .values({
            shopId: shop.id,
            productId: inserted.id,
            name: v.name,
            sku: v.sku,
            barcode: v.barcode,
            attributes: v.attributes,
            purchasePriceCents: v.purchasePriceCents,
            sellingPriceCents: v.sellingPriceCents,
            stockQuantity: v.stockQuantity,
            lowStockThreshold: v.lowStockThreshold,
            isActive: v.isActive,
          })
          .returning();
        createdVariations.push(mapVariation(varRow));
      }

      if (input.stockQuantity > 0) {
        await tx.insert(stockMovements).values({
          shopId: shop.id,
          productId: inserted.id,
          variationId: null,
          movementType: 'initial',
          quantityDelta: input.stockQuantity,
          quantityBefore: 0,
          quantityAfter: input.stockQuantity,
          unitCostCentsSnapshot: input.purchasePriceCents ?? 0,
          reason: 'Initial product opening stock',
          reference: inserted.sku,
          actorStaffId: actor?.staffId ?? null,
          actorEmail: actor?.email ?? '',
        });
      }

      return mapFullProduct(inserted, createdVariations);
    });
  } catch (error) {
    if (error instanceof DomainConflictError) throw error;
    if (isPgErrorCode(error, '23505')) {
      const constraint = pgConstraintName(error);
      if (constraint.includes('barcode')) {
        throw new DomainConflictError(
          'Barcode must be unique across products and variations.',
          'BARCODE_CONFLICT'
        );
      }
      throw new DomainConflictError(
        'SKU must be unique across products and variations.',
        'SKU_CONFLICT'
      );
    }
    console.error('Failed to create product:', error);
    throw new Error('Unable to create product.', { cause: error });
  }
}

export async function updateProductWithDetails(
  productId: number,
  input: FullProductInput,
  actor?: ProductActor
): Promise<ProductRecord | null> {
  const shop = await ensureShopBootstrap();

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
        .for('update');

      if (!existing) return null;

      const skuCollision = await tx
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            eq(products.shopId, shop.id),
            eq(products.sku, input.sku),
            ne(products.id, productId)
          )
        )
        .limit(1);
      if (skuCollision[0]) {
        throw new DomainConflictError(`SKU "${input.sku}" already exists.`, 'SKU_CONFLICT');
      }

      if (input.barcode) {
        const barcodeCollision = await tx
          .select({ id: products.id })
          .from(products)
          .where(
            and(
              eq(products.shopId, shop.id),
              eq(products.barcode, input.barcode),
              ne(products.id, productId)
            )
          )
          .limit(1);
        if (barcodeCollision[0]) {
          throw new DomainConflictError(
            `Barcode "${input.barcode}" is already assigned to another product.`,
            'BARCODE_CONFLICT'
          );
        }
      }

      const [updated] = await tx
        .update(products)
        .set({
          sku: input.sku,
          barcode: input.barcode,
          name: input.name,
          description: input.description ?? existing.description,
          category: input.category,
          categoryId: input.categoryId ?? null,
          subcategory: input.subcategory ?? '',
          subcategoryId: input.subcategoryId ?? null,
          supplierId: input.supplierId ?? null,
          supplierName: input.supplierName ?? '',
          purchasePriceCents: input.purchasePriceCents ?? existing.purchasePriceCents,
          unitPriceCents: input.unitPriceCents,
          unitOfMeasure: input.unitOfMeasure ?? existing.unitOfMeasure,
          imageUrl: input.imageUrl !== undefined ? input.imageUrl : existing.imageUrl,
          stockQuantity: input.stockQuantity,
          lowStockThreshold: input.lowStockThreshold,
          isActive: input.isActive,
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(products.id, productId), eq(products.shopId, shop.id)))
        .returning();

      if (input.stockQuantity !== existing.stockQuantity) {
        const delta = input.stockQuantity - existing.stockQuantity;
        await tx.insert(stockMovements).values({
          shopId: shop.id,
          productId,
          variationId: null,
          movementType: 'adjustment',
          quantityDelta: delta,
          quantityBefore: existing.stockQuantity,
          quantityAfter: input.stockQuantity,
          unitCostCentsSnapshot: updated.purchasePriceCents,
          reason: 'Direct catalog stock edit',
          reference: updated.sku,
          actorStaffId: actor?.staffId ?? null,
          actorEmail: actor?.email ?? '',
        });
      }

      // Sync product variations if provided
      let savedVariations: ProductVariationRecord[] = [];
      if (input.variations !== undefined) {
        await tx
          .delete(productVariations)
          .where(and(eq(productVariations.productId, productId), eq(productVariations.shopId, shop.id)));

        for (const v of input.variations) {
          const [varRow] = await tx
            .insert(productVariations)
            .values({
              shopId: shop.id,
              productId,
              name: v.name,
              sku: v.sku,
              barcode: v.barcode,
              attributes: v.attributes,
              purchasePriceCents: v.purchasePriceCents,
              sellingPriceCents: v.sellingPriceCents,
              stockQuantity: v.stockQuantity,
              lowStockThreshold: v.lowStockThreshold,
              isActive: v.isActive,
            })
            .returning();
          savedVariations.push(mapVariation(varRow));
        }
      } else {
        const varRows = await tx
          .select()
          .from(productVariations)
          .where(eq(productVariations.productId, productId));
        savedVariations = varRows.map(mapVariation);
      }

      return mapFullProduct(updated, savedVariations);
    });
  } catch (error) {
    if (error instanceof DomainConflictError) throw error;
    if (isPgErrorCode(error, '23505')) {
      const constraint = pgConstraintName(error);
      if (constraint.includes('barcode')) {
        throw new DomainConflictError(
          'Barcode must be unique across products and variations.',
          'BARCODE_CONFLICT'
        );
      }
      throw new DomainConflictError('SKU must be unique across products.', 'SKU_CONFLICT');
    }
    console.error('Failed to update product:', error);
    throw new Error('Unable to update product.', { cause: error });
  }
}

export async function importProductsBatch(
  rows: ParsedCsvProductRow[],
  updateExistingBySku: boolean,
  actor?: ProductActor
): Promise<CsvImportResult> {
  const shop = await ensureShopBootstrap();
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  const errors: CsvImportResult['errors'] = [];

  for (const row of rows) {
    try {
      const existing = await db
        .select({ id: products.id })
        .from(products)
        .where(and(eq(products.shopId, shop.id), eq(products.sku, row.sku)))
        .limit(1);

      if (existing[0]) {
        if (!updateExistingBySku) {
          skippedCount += 1;
          errors.push({
            rowNumber: row.rowNumber,
            sku: row.sku,
            message: `SKU "${row.sku}" already exists (skipped).`,
          });
          continue;
        }
        await updateProductWithDetails(
          existing[0].id,
          {
            sku: row.sku,
            barcode: row.barcode,
            name: row.name,
            description: row.description,
            category: row.category,
            subcategory: row.subcategory,
            supplierName: row.supplierName,
            purchasePriceCents: row.purchasePriceCents,
            unitPriceCents: row.unitPriceCents,
            unitOfMeasure: row.unitOfMeasure,
            stockQuantity: row.stockQuantity,
            lowStockThreshold: row.lowStockThreshold,
            isActive: row.isActive,
          },
          actor
        );
        updatedCount += 1;
      } else {
        await createProductWithDetails(
          {
            sku: row.sku,
            barcode: row.barcode,
            name: row.name,
            description: row.description,
            category: row.category,
            subcategory: row.subcategory,
            supplierName: row.supplierName,
            purchasePriceCents: row.purchasePriceCents,
            unitPriceCents: row.unitPriceCents,
            unitOfMeasure: row.unitOfMeasure,
            stockQuantity: row.stockQuantity,
            lowStockThreshold: row.lowStockThreshold,
            isActive: row.isActive,
          },
          actor
        );
        importedCount += 1;
      }
    } catch (error) {
      skippedCount += 1;
      errors.push({
        rowNumber: row.rowNumber,
        sku: row.sku,
        message: error instanceof Error ? error.message : 'Unable to import row.',
      });
    }
  }

  return { importedCount, updatedCount, skippedCount, errors };
}

// ---------------------------------------------------------------------------
// Atomic Inventory Updates (Row-Locked Transactions + Audit Trail)
// ---------------------------------------------------------------------------
export async function recordStockMovement(
  input: {
    productId: number;
    variationId?: number | null;
    movementType: 'addition' | 'reduction' | 'adjustment' | 'damage';
    quantity?: number;
    targetQuantity?: number;
    reason: string;
    reference?: string;
  },
  actor: ProductActor
): Promise<{ product: ProductRecord; movement: StockMovementRecord }> {
  const shop = await ensureShopBootstrap();

  try {
    return await db.transaction(async (tx) => {
      // Acquire PostgreSQL row-level lock (`FOR UPDATE`) to prevent lost updates under concurrency
      const [locked] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, input.productId), eq(products.shopId, shop.id)))
        .for('update');

      if (!locked) {
        throw new DomainConflictError('Product not found.', 'PRODUCT_NOT_FOUND', 404);
      }

      const quantityBefore = locked.stockQuantity;
      let quantityDelta = 0;
      let damagedDelta = 0;

      if (input.movementType === 'addition') {
        quantityDelta = Math.abs(input.quantity ?? 0);
      } else if (input.movementType === 'reduction') {
        quantityDelta = -Math.abs(input.quantity ?? 0);
      } else if (input.movementType === 'damage') {
        const dmg = Math.abs(input.quantity ?? 0);
        quantityDelta = -dmg;
        damagedDelta = dmg;
      } else if (input.movementType === 'adjustment') {
        if (input.targetQuantity !== undefined) {
          quantityDelta = input.targetQuantity - quantityBefore;
        } else {
          quantityDelta = input.quantity ?? 0;
        }
      }

      const quantityAfter = quantityBefore + quantityDelta;
      if (quantityAfter < 0) {
        throw new DomainConflictError(
          `Insufficient stock for ${locked.sku}: available ${quantityBefore}, requested change ${quantityDelta}.`,
          'INSUFFICIENT_STOCK',
          409
        );
      }

      const [updated] = await tx
        .update(products)
        .set({
          stockQuantity: quantityAfter,
          damagedQuantity: locked.damagedQuantity + damagedDelta,
          updatedAt: new Date(),
        })
        .where(and(eq(products.id, locked.id), eq(products.shopId, shop.id)))
        .returning();

      const [movementRow] = await tx
        .insert(stockMovements)
        .values({
          shopId: shop.id,
          productId: locked.id,
          variationId: input.variationId ?? null,
          movementType: input.movementType,
          quantityDelta,
          quantityBefore,
          quantityAfter,
          unitCostCentsSnapshot: locked.purchasePriceCents,
          reason: input.reason.trim(),
          reference: input.reference?.trim() ?? '',
          actorStaffId: actor.staffId,
          actorEmail: actor.email,
        })
        .returning();

      return {
        product: mapFullProduct(updated),
        movement: {
          id: movementRow.id,
          shopId: movementRow.shopId,
          productId: movementRow.productId,
          productName: updated.name,
          productSku: updated.sku,
          variationId: movementRow.variationId ?? null,
          movementType: movementRow.movementType as StockMovementType,
          quantityDelta: movementRow.quantityDelta,
          quantityBefore: movementRow.quantityBefore,
          quantityAfter: movementRow.quantityAfter,
          unitCostCentsSnapshot: movementRow.unitCostCentsSnapshot,
          reason: movementRow.reason,
          reference: movementRow.reference,
          actorStaffId: movementRow.actorStaffId ?? null,
          actorEmail: movementRow.actorEmail,
          createdAt: toIso(movementRow.createdAt),
        },
      };
    });
  } catch (error) {
    if (error instanceof DomainConflictError) throw error;
    console.error('Atomic stock movement failed:', error);
    throw new Error('Unable to record stock movement.', { cause: error });
  }
}

export async function listStockMovements(options: {
  productId?: number;
  movementType?: string;
  page?: number;
  pageSize?: number;
} = {}): Promise<PaginatedResult<StockMovementRecord>> {
  try {
    const shop = await ensureShopBootstrap();
    const page = Math.max(1, options.page ?? 1);
    const pageSize = Math.min(Math.max(1, options.pageSize ?? 25), 100);
    const offset = (page - 1) * pageSize;

    const conditions = [eq(stockMovements.shopId, shop.id)];
    if (options.productId && options.productId > 0) {
      conditions.push(eq(stockMovements.productId, options.productId));
    }
    if (options.movementType && options.movementType !== 'all') {
      conditions.push(eq(stockMovements.movementType, options.movementType));
    }

    const whereClause = and(...conditions);

    const [countRows, rows] = await Promise.all([
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(stockMovements)
        .where(whereClause),
      db
        .select({
          movement: stockMovements,
          productName: products.name,
          productSku: products.sku,
        })
        .from(stockMovements)
        .innerJoin(products, eq(stockMovements.productId, products.id))
        .where(whereClause)
        .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
        .limit(pageSize)
        .offset(offset),
    ]);

    const total = countRows[0]?.total ?? 0;

    return {
      items: rows.map(({ movement, productName, productSku }) => ({
        id: movement.id,
        shopId: movement.shopId,
        productId: movement.productId,
        productName,
        productSku,
        variationId: movement.variationId ?? null,
        movementType: movement.movementType as StockMovementType,
        quantityDelta: movement.quantityDelta,
        quantityBefore: movement.quantityBefore,
        quantityAfter: movement.quantityAfter,
        unitCostCentsSnapshot: movement.unitCostCentsSnapshot,
        reason: movement.reason,
        reference: movement.reference,
        actorStaffId: movement.actorStaffId ?? null,
        actorEmail: movement.actorEmail,
        createdAt: toIso(movement.createdAt),
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  } catch (error) {
    console.error('Failed to load stock movements:', error);
    throw new Error('Unable to load stock movement history.', { cause: error });
  }
}

export async function submitStockCount(
  input: {
    notes?: string;
    items: Array<{ productId: number; countedQuantity: number; notes?: string }>;
  },
  actor: ProductActor
): Promise<StockCountRecord> {
  const shop = await ensureShopBootstrap();
  const refCode = `CNT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
    .randomBytes(2)
    .toString('hex')
    .toUpperCase()}`;

  try {
    return await db.transaction(async (tx) => {
      const [countRow] = await tx
        .insert(stockCounts)
        .values({
          shopId: shop.id,
          referenceCode: refCode,
          status: 'completed',
          notes: input.notes?.trim() ?? '',
          totalItemsCounted: input.items.length,
          totalVarianceUnits: 0,
          actorStaffId: actor.staffId,
          actorEmail: actor.email,
        })
        .returning();

      let totalVariance = 0;
      const recordedItems: NonNullable<StockCountRecord['items']> = [];

      // Sort by productId to enforce consistent lock order and prevent deadlocks
      const sortedItems = [...input.items].sort((a, b) => a.productId - b.productId);

      for (const item of sortedItems) {
        const [locked] = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, item.productId), eq(products.shopId, shop.id)))
          .for('update');

        if (!locked) {
          throw new DomainConflictError(
            `Product ID ${item.productId} not found.`,
            'PRODUCT_NOT_FOUND',
            404
          );
        }

        const expectedQuantity = locked.stockQuantity;
        const varianceQuantity = item.countedQuantity - expectedQuantity;
        totalVariance += varianceQuantity;

        const [line] = await tx
          .insert(stockCountItems)
          .values({
            stockCountId: countRow.id,
            productId: locked.id,
            expectedQuantity,
            countedQuantity: item.countedQuantity,
            varianceQuantity,
            notes: item.notes?.trim() ?? '',
          })
          .returning();

        await tx
          .update(products)
          .set({
            stockQuantity: item.countedQuantity,
            lastCountedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(products.id, locked.id));

        if (varianceQuantity !== 0) {
          await tx.insert(stockMovements).values({
            shopId: shop.id,
            productId: locked.id,
            variationId: null,
            movementType: 'stock_count',
            quantityDelta: varianceQuantity,
            quantityBefore: expectedQuantity,
            quantityAfter: item.countedQuantity,
            unitCostCentsSnapshot: locked.purchasePriceCents,
            reason: item.notes?.trim() || `Physical stock count ${refCode}`,
            reference: refCode,
            actorStaffId: actor.staffId,
            actorEmail: actor.email,
          });
        }

        recordedItems.push({
          id: line.id,
          productId: locked.id,
          productName: locked.name,
          productSku: locked.sku,
          expectedQuantity,
          countedQuantity: item.countedQuantity,
          varianceQuantity,
          notes: line.notes,
        });
      }

      const [finalCount] = await tx
        .update(stockCounts)
        .set({ totalVarianceUnits: totalVariance })
        .where(eq(stockCounts.id, countRow.id))
        .returning();

      return {
        id: finalCount.id,
        shopId: finalCount.shopId,
        referenceCode: finalCount.referenceCode,
        status: 'completed',
        notes: finalCount.notes,
        totalItemsCounted: finalCount.totalItemsCounted,
        totalVarianceUnits: finalCount.totalVarianceUnits,
        actorStaffId: finalCount.actorStaffId ?? null,
        actorEmail: finalCount.actorEmail,
        countedAt: toIso(finalCount.countedAt),
        items: recordedItems,
      };
    });
  } catch (error) {
    if (error instanceof DomainConflictError) throw error;
    console.error('Stock count transaction failed:', error);
    throw new Error('Unable to record stock count.', { cause: error });
  }
}

export async function listStockCounts(limit = 20): Promise<StockCountRecord[]> {
  try {
    const shop = await ensureShopBootstrap();
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const rows = await db
      .select()
      .from(stockCounts)
      .where(eq(stockCounts.shopId, shop.id))
      .orderBy(desc(stockCounts.countedAt), desc(stockCounts.id))
      .limit(safeLimit);

    return rows.map((row) => ({
      id: row.id,
      shopId: row.shopId,
      referenceCode: row.referenceCode,
      status: 'completed',
      notes: row.notes,
      totalItemsCounted: row.totalItemsCounted,
      totalVarianceUnits: row.totalVarianceUnits,
      actorStaffId: row.actorStaffId ?? null,
      actorEmail: row.actorEmail,
      countedAt: toIso(row.countedAt),
    }));
  } catch (error) {
    console.error('Failed to load stock counts:', error);
    throw new Error('Unable to load stock counts.', { cause: error });
  }
}

export async function getStockValuation(): Promise<StockValuationSummary> {
  try {
    const shop = await ensureShopBootstrap();
    const [agg] = await db
      .select({
        totalSkus: sql<number>`count(*)::int`,
        activeSkus: sql<number>`count(*) filter (where ${products.isActive} = true)::int`,
        totalUnitsOnHand: sql<number>`coalesce(sum(${products.stockQuantity}), 0)::int`,
        totalDamagedUnits: sql<number>`coalesce(sum(${products.damagedQuantity}), 0)::int`,
        lowStockCount: sql<number>`count(*) filter (where ${products.stockQuantity} > 0 and ${products.stockQuantity} <= ${products.lowStockThreshold})::int`,
        outOfStockCount: sql<number>`count(*) filter (where ${products.stockQuantity} = 0)::int`,
        totalCostValuationCents: sql<number>`coalesce(sum(${products.stockQuantity}::bigint * ${products.purchasePriceCents}::bigint), 0)::bigint`,
        totalRetailValuationCents: sql<number>`coalesce(sum(${products.stockQuantity}::bigint * ${products.unitPriceCents}::bigint), 0)::bigint`,
      })
      .from(products)
      .where(eq(products.shopId, shop.id));

    const costCents = Number(agg?.totalCostValuationCents ?? 0);
    const retailCents = Number(agg?.totalRetailValuationCents ?? 0);

    return {
      totalSkus: agg?.totalSkus ?? 0,
      activeSkus: agg?.activeSkus ?? 0,
      totalUnitsOnHand: agg?.totalUnitsOnHand ?? 0,
      totalDamagedUnits: agg?.totalDamagedUnits ?? 0,
      lowStockCount: agg?.lowStockCount ?? 0,
      outOfStockCount: agg?.outOfStockCount ?? 0,
      totalCostValuationCents: costCents,
      totalRetailValuationCents: retailCents,
      potentialGrossMarginCents: retailCents - costCents,
    };
  } catch (error) {
    console.error('Failed to compute stock valuation:', error);
    throw new Error('Unable to calculate inventory valuation.', { cause: error });
  }
}

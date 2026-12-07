import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  FinancialBreakdownSnapshotSlot,
  FiscalMetadataSlot,
} from '../shared/types.ts';
import type {
  InvoiceLineSnapshot,
  TaxRateBucketBreakdown,
  VeriFactuReadinessMetadata,
} from '../shared/tax-types.ts';

/**
 * Single retail shop configuration (Spain / EUR).
 * Includes nullable `fiscal_config_reserved` JSONB for future Spanish fiscalisation
 * without implementing tax settings or VAT defaults in Phase 1.
 */
export const shops = pgTable('shops', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  addressLine: text('address_line').notNull().default(''),
  city: text('city').notNull().default(''),
  postalCode: text('postal_code').notNull().default(''),
  countryCode: text('country_code').notNull().default('ES'),
  currencyCode: text('currency_code').notNull().default('EUR'),
  defaultLocale: text('default_locale').notNull().default('es'),
  receiptFooter: text('receipt_footer').notNull().default(''),
  fiscalConfigReserved: jsonb('fiscal_config_reserved').$type<FiscalMetadataSlot | null>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * Checkout terminals (one checkout initially, extensible for additional terminals).
 */
export const terminals = pgTable('terminals', {
  id: serial('id').primaryKey(),
  shopId: integer('shop_id')
    .references(() => shops.id, { onDelete: 'cascade' })
    .notNull(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  status: text('status').notNull().default('active'),
  barcodeInputMode: text('barcode_input_mode').notNull().default('keyboard_wedge'),
  receiptPrinterProfile: text('receipt_printer_profile')
    .notNull()
    .default('escpos_80mm_unconfigured'),
  cardTerminalMode: text('card_terminal_mode')
    .notNull()
    .default('external_bank_terminal'),
  // Persisted terminal-to-device assignments (manufacturer/model stay null until physical hardware is chosen; zero credentials)
  assignedPrinterAdapterId: text('assigned_printer_adapter_id'),
  assignedPrinterName: text('assigned_printer_name'),
  printerManufacturer: text('printer_manufacturer'),
  printerModel: text('printer_model'),
  scannerManufacturer: text('scanner_manufacturer'),
  scannerModel: text('scanner_model'),
  cashDrawerAdapterId: text('cash_drawer_adapter_id'),
  cashDrawerEnabled: boolean('cash_drawer_enabled').notNull().default(false),
  cardAdapterId: text('card_adapter_id').notNull().default('external_bank_terminal'),
  cardTerminalManufacturer: text('card_terminal_manufacturer'),
  cardTerminalModel: text('card_terminal_model'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * Staff accounts (1–3 staff members initially, extensible) supporting
 * both server-hashed email/password auth and Google Sign-In.
 */
export const staffUsers = pgTable('staff_users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  shopId: integer('shop_id').references(() => shops.id, { onDelete: 'set null' }),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('cashier'),
  preferredLocale: text('preferred_locale').notNull().default('es'),
  passwordHash: text('password_hash'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  lastLoginAt: timestamp('last_login_at'),
  deactivatedAt: timestamp('deactivated_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/**
 * Server-managed revocable staff sessions with strict expiry.
 * Stores only SHA-256 hashes of opaque Bearer tokens.
 */
export const staffSessions = pgTable('staff_sessions', {
  id: serial('id').primaryKey(),
  staffUserId: integer('staff_user_id')
    .references(() => staffUsers.id, { onDelete: 'cascade' })
    .notNull(),
  terminalId: integer('terminal_id').references(() => terminals.id, {
    onDelete: 'set null',
  }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  revokedAt: timestamp('revoked_at'),
  lastActiveAt: timestamp('last_active_at').defaultNow().notNull(),
  userAgent: text('user_agent').notNull().default(''),
  ipAddress: text('ip_address').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * Single-use expiring password reset tokens (SHA-256 hashed at rest).
 */
export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  staffUserId: integer('staff_user_id')
    .references(() => staffUsers.id, { onDelete: 'cascade' })
    .notNull(),
  issuedByStaffId: integer('issued_by_staff_id').references(() => staffUsers.id, {
    onDelete: 'set null',
  }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * Immutable security and staff activity audit log.
 */
export const activityLogs = pgTable('activity_logs', {
  id: serial('id').primaryKey(),
  shopId: integer('shop_id').references(() => shops.id, { onDelete: 'cascade' }),
  actorStaffId: integer('actor_staff_id').references(() => staffUsers.id, {
    onDelete: 'set null',
  }),
  actorEmail: text('actor_email').notNull().default(''),
  actorRole: text('actor_role').notNull().default(''),
  action: text('action').notNull(),
  targetType: text('target_type').notNull().default(''),
  targetId: text('target_id').notNull().default(''),
  metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
  ipAddress: text('ip_address').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

/**
 * Product categories & subcategories (hierarchical via nullable parent_id)
 * with Phase 01 Spanish VAT & recargo de equivalencia classification metadata.
 * Defaults strictly to `unclassified` / `unverified` (never assumes 21%).
 */
export const categories = pgTable(
  'categories',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    parentId: integer('parent_id'),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    isActive: boolean('is_active').notNull().default(true),
    taxTreatment: text('tax_treatment').notNull().default('unclassified'),
    vatRateBps: integer('vat_rate_bps'),
    recargoRateBps: integer('recargo_rate_bps'),
    taxEffectiveFrom: timestamp('tax_effective_from'),
    taxEffectiveTo: timestamp('tax_effective_to'),
    taxVerificationStatus: text('tax_verification_status').notNull().default('unverified'),
    taxUpdatedAt: timestamp('tax_updated_at'),
    taxUpdatedByStaffId: integer('tax_updated_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    taxUpdatedByEmail: text('tax_updated_by_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('categories_shop_slug_uidx').on(table.shopId, table.slug),
    index('categories_shop_parent_idx').on(table.shopId, table.parentId),
    index('categories_shop_tax_verification_idx').on(table.shopId, table.taxVerificationStatus),
    check(
      'categories_vat_rate_bps_range',
      sql`${table.vatRateBps} IS NULL OR (${table.vatRateBps} >= 0 AND ${table.vatRateBps} <= 10000)`
    ),
    check(
      'categories_recargo_rate_bps_range',
      sql`${table.recargoRateBps} IS NULL OR (${table.recargoRateBps} >= 0 AND ${table.recargoRateBps} <= 10000)`
    ),
  ]
);

/**
 * Domestic Spanish retail suppliers for product sourcing & replenishment.
 * Strictly domestic mainland Spain (zero import/customs columns).
 */
export const suppliers = pgTable(
  'suppliers',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    taxId: text('tax_id').notNull().default(''),
    addressLine: text('address_line').notNull().default(''),
    postalCode: text('postal_code').notNull().default(''),
    contactName: text('contact_name').notNull().default(''),
    email: text('email').notNull().default(''),
    phone: text('phone').notNull().default(''),
    city: text('city').notNull().default(''),
    notes: text('notes').notNull().default(''),
    leadTimeDays: integer('lead_time_days').notNull().default(3),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('suppliers_shop_code_uidx').on(table.shopId, table.code),
    index('suppliers_shop_name_idx').on(table.shopId, table.name),
    check('suppliers_lead_time_non_negative', sql`${table.leadTimeDays} >= 0`),
  ]
);

/**
 * Mixed retail products catalog.
 *
 * Tax & Pricing Extensibility Note:
 * - `id` and `stable_uid` provide immutable identifiers for future tax-profile join tables
 *   (e.g., `product_tax_assignments`) without coupling `purchase_price_cents` or
 *   `unit_price_cents` (selling price) to any VAT calculation in Phase 1.
 * - `tax_profile_ref` remains strictly NULL in Phase 1 (zero invented VAT defaults).
 */
export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    stableUid: text('stable_uid').unique(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    sku: text('sku').notNull().unique(),
    barcode: text('barcode'),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull(),
    categoryId: integer('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    subcategory: text('subcategory').notNull().default(''),
    subcategoryId: integer('subcategory_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    supplierId: integer('supplier_id').references(() => suppliers.id, {
      onDelete: 'set null',
    }),
    supplierName: text('supplier_name').notNull().default(''),
    purchasePriceCents: integer('purchase_price_cents').notNull().default(0),
    unitPriceCents: integer('unit_price_cents').notNull(),
    unitOfMeasure: text('unit_of_measure').notNull().default('unit'),
    imageUrl: text('image_url'),
    stockQuantity: integer('stock_quantity').notNull().default(0),
    damagedQuantity: integer('damaged_quantity').notNull().default(0),
    lowStockThreshold: integer('low_stock_threshold').notNull().default(5),
    isActive: boolean('is_active').notNull().default(true),
    version: integer('version').notNull().default(1),
    lastCountedAt: timestamp('last_counted_at'),
    taxProfileRef: text('tax_profile_ref'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('products_shop_sku_uidx').on(table.shopId, table.sku),
    uniqueIndex('products_shop_barcode_uidx')
      .on(table.shopId, table.barcode)
      .where(sql`${table.barcode} is not null`),
    index('products_shop_category_idx').on(table.shopId, table.categoryId),
    index('products_shop_supplier_idx').on(table.shopId, table.supplierId),
    index('products_shop_active_idx').on(table.shopId, table.isActive),
    index('products_shop_stock_idx').on(table.shopId, table.stockQuantity),
    check('products_stock_non_negative', sql`${table.stockQuantity} >= 0`),
    check('products_damaged_non_negative', sql`${table.damagedQuantity} >= 0`),
    check('products_purchase_price_non_negative', sql`${table.purchasePriceCents} >= 0`),
    check('products_selling_price_non_negative', sql`${table.unitPriceCents} >= 0`),
    check('products_threshold_non_negative', sql`${table.lowStockThreshold} >= 0`),
  ]
);

/**
 * Optional product variations (e.g., Size / Color / Pack variant) linked to a parent product.
 */
export const productVariations = pgTable(
  'product_variations',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    sku: text('sku').notNull(),
    barcode: text('barcode'),
    attributes: jsonb('attributes').$type<Record<string, string>>().notNull().default({}),
    purchasePriceCents: integer('purchase_price_cents').notNull().default(0),
    sellingPriceCents: integer('selling_price_cents').notNull().default(0),
    stockQuantity: integer('stock_quantity').notNull().default(0),
    lowStockThreshold: integer('low_stock_threshold').notNull().default(5),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('product_variations_shop_sku_uidx').on(table.shopId, table.sku),
    uniqueIndex('product_variations_shop_barcode_uidx')
      .on(table.shopId, table.barcode)
      .where(sql`${table.barcode} is not null`),
    index('product_variations_product_idx').on(table.productId),
    check('product_variations_stock_non_negative', sql`${table.stockQuantity} >= 0`),
    check('product_variations_purchase_non_negative', sql`${table.purchasePriceCents} >= 0`),
    check('product_variations_selling_non_negative', sql`${table.sellingPriceCents} >= 0`),
  ]
);

/**
 * Immutable stock movement audit trail written atomically alongside stock updates.
 */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    variationId: integer('variation_id').references(() => productVariations.id, {
      onDelete: 'set null',
    }),
    movementType: text('movement_type').notNull(),
    quantityDelta: integer('quantity_delta').notNull(),
    quantityBefore: integer('quantity_before').notNull(),
    quantityAfter: integer('quantity_after').notNull(),
    unitCostCentsSnapshot: integer('unit_cost_cents_snapshot').notNull().default(0),
    reason: text('reason').notNull().default(''),
    reference: text('reference').notNull().default(''),
    actorStaffId: integer('actor_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('stock_movements_shop_created_idx').on(table.shopId, table.createdAt),
    index('stock_movements_product_created_idx').on(table.productId, table.createdAt),
    index('stock_movements_type_idx').on(table.movementType),
  ]
);

/**
 * Physical inventory stock count sessions.
 */
export const stockCounts = pgTable(
  'stock_counts',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    referenceCode: text('reference_code').notNull(),
    status: text('status').notNull().default('completed'),
    notes: text('notes').notNull().default(''),
    totalItemsCounted: integer('total_items_counted').notNull().default(0),
    totalVarianceUnits: integer('total_variance_units').notNull().default(0),
    actorStaffId: integer('actor_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull().default(''),
    countedAt: timestamp('counted_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('stock_counts_shop_ref_uidx').on(table.shopId, table.referenceCode),
    index('stock_counts_shop_counted_idx').on(table.shopId, table.countedAt),
  ]
);

/**
 * Line items for physical stock counts recording expected vs counted variance.
 */
export const stockCountItems = pgTable(
  'stock_count_items',
  {
    id: serial('id').primaryKey(),
    stockCountId: integer('stock_count_id')
      .references(() => stockCounts.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    expectedQuantity: integer('expected_quantity').notNull(),
    countedQuantity: integer('counted_quantity').notNull(),
    varianceQuantity: integer('variance_quantity').notNull(),
    notes: text('notes').notNull().default(''),
  },
  (table) => [
    index('stock_count_items_count_idx').on(table.stockCountId),
    check('stock_count_items_counted_non_negative', sql`${table.countedQuantity} >= 0`),
  ]
);

/**
 * Sales transactions table supporting unique transaction numbers, cashier & terminal
 * snapshots, split payments, idempotent submission (`client_sale_uuid`), and reserved
 * nullable future financial & tax breakdown hooks (`financial_breakdown_snapshot`,
 * `fiscal_metadata` — both strictly null in Phase 1).
 */
export const sales = pgTable(
  'sales',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    saleNumber: text('sale_number').unique(),
    terminalId: integer('terminal_id')
      .references(() => terminals.id, { onDelete: 'restrict' })
      .notNull(),
    terminalCodeSnapshot: text('terminal_code_snapshot').notNull().default(''),
    staffUserId: integer('staff_user_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    cashierNameSnapshot: text('cashier_name_snapshot').notNull().default(''),
    clientSaleUuid: text('client_sale_uuid').notNull().unique(),
    status: text('status').notNull().default('open'),
    currencyCode: text('currency_code').notNull().default('EUR'),
    subtotalCents: integer('subtotal_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    paidCents: integer('paid_cents').notNull().default(0),
    paymentMethod: text('payment_method').notNull().default('cash'),
    cashTenderedCents: integer('cash_tendered_cents'),
    changeDueCents: integer('change_due_cents'),
    externalCardReference: text('external_card_reference'),
    cancellationReason: text('cancellation_reason').notNull().default(''),
    financialBreakdownSnapshot: jsonb(
      'financial_breakdown_snapshot'
    ).$type<FinancialBreakdownSnapshotSlot | null>(),
    fiscalMetadata: jsonb('fiscal_metadata').$type<FiscalMetadataSlot | null>(),
    originDeviceId: text('origin_device_id'),
    localReceiptRef: text('local_receipt_ref'),
    createdOffline: boolean('created_offline').notNull().default(false),
    syncOperationId: text('sync_operation_id'),
    occurredAt: timestamp('occurred_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
    cancelledAt: timestamp('cancelled_at'),
    syncedAt: timestamp('synced_at').defaultNow().notNull(),
  },
  (table) => [
    index('sales_shop_occurred_idx').on(table.shopId, table.occurredAt),
    index('sales_shop_status_idx').on(table.shopId, table.status),
    index('sales_shop_staff_idx').on(table.shopId, table.staffUserId),
    index('sales_shop_terminal_idx').on(table.shopId, table.terminalId),
    check('sales_subtotal_non_negative', sql`${table.subtotalCents} >= 0`),
    check('sales_total_non_negative', sql`${table.totalCents} >= 0`),
    check('sales_paid_non_negative', sql`${table.paidCents} >= 0`),
  ]
);

/**
 * Sale line items with immutable historical product/price snapshots and nullable future
 * per-line tax allocation slot (`tax_allocation_snapshot`, strictly null in Phase 1).
 */
export const saleItems = pgTable(
  'sale_items',
  {
    id: serial('id').primaryKey(),
    saleId: integer('sale_id')
      .references(() => sales.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'restrict' })
      .notNull(),
    productStableUidSnapshot: text('product_stable_uid_snapshot'),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    skuSnapshot: text('sku_snapshot').notNull(),
    barcodeSnapshot: text('barcode_snapshot'),
    unitOfMeasureSnapshot: text('unit_of_measure_snapshot').notNull().default('unit'),
    variationId: integer('variation_id'),
    variationNameSnapshot: text('variation_name_snapshot').notNull().default(''),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    lineTotalCents: integer('line_total_cents').notNull(),
    taxAllocationSnapshot: jsonb('tax_allocation_snapshot').$type<Record<string, unknown> | null>(),
  },
  (table) => [
    index('sale_items_sale_idx').on(table.saleId),
    index('sale_items_product_idx').on(table.productId),
    check('sale_items_qty_positive', sql`${table.quantity} > 0`),
    check('sale_items_unit_price_non_negative', sql`${table.unitPriceCents} >= 0`),
    check('sale_items_line_total_non_negative', sql`${table.lineTotalCents} >= 0`),
  ]
);

/**
 * Payment legs attached to a sale supporting single cash, card, and split payments.
 * Enforces unique `idempotency_key` per shop to prevent duplicate charges and persists
 * explicit payment lifecycle states (`pending | approved | declined | cancelled | unknown`).
 */
export const salePayments = pgTable(
  'sale_payments',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    saleId: integer('sale_id')
      .references(() => sales.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    method: text('method').notNull(),
    adapterId: text('adapter_id').notNull(),
    status: text('status').notNull(),
    amountCents: integer('amount_cents').notNull(),
    tenderedCents: integer('tendered_cents'),
    changeDueCents: integer('change_due_cents'),
    providerReference: text('provider_reference').notNull().default(''),
    failureReason: text('failure_reason').notNull().default(''),
    isSimulated: boolean('is_simulated').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sale_payments_shop_idempotency_uidx').on(table.shopId, table.idempotencyKey),
    index('sale_payments_sale_idx').on(table.saleId),
    index('sale_payments_status_idx').on(table.status),
    check('sale_payments_amount_positive', sql`${table.amountCents} > 0`),
  ]
);

/**
 * Suspended (parked) POS carts allowing cashiers to pause a customer checkout
 * and resume it later without reserving or deducting inventory prematurely.
 */
export const suspendedSales = pgTable(
  'suspended_sales',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    terminalId: integer('terminal_id')
      .references(() => terminals.id, { onDelete: 'restrict' })
      .notNull(),
    terminalCodeSnapshot: text('terminal_code_snapshot').notNull().default(''),
    staffUserId: integer('staff_user_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    cashierNameSnapshot: text('cashier_name_snapshot').notNull().default(''),
    referenceCode: text('reference_code').notNull(),
    label: text('label').notNull().default(''),
    itemsSnapshot: jsonb('items_snapshot')
      .$type<
        Array<{
          productId: number;
          variationId?: number | null;
          sku: string;
          barcode: string | null;
          name: string;
          unitPriceCents: number;
          quantity: number;
        }>
      >()
      .notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    status: text('status').notNull().default('suspended'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('suspended_sales_shop_ref_uidx').on(table.shopId, table.referenceCode),
    index('suspended_sales_shop_status_idx').on(table.shopId, table.status),
    check('suspended_sales_subtotal_non_negative', sql`${table.subtotalCents} >= 0`),
  ]
);

export const shopsRelations = relations(shops, ({ many }) => ({
  terminals: many(terminals),
  staffUsers: many(staffUsers),
  categories: many(categories),
  suppliers: many(suppliers),
  products: many(products),
  stockMovements: many(stockMovements),
  stockCounts: many(stockCounts),
  sales: many(sales),
  salePayments: many(salePayments),
  suspendedSales: many(suspendedSales),
  activityLogs: many(activityLogs),
}));

export const terminalsRelations = relations(terminals, ({ one, many }) => ({
  shop: one(shops, { fields: [terminals.shopId], references: [shops.id] }),
  sales: many(sales),
  suspendedSales: many(suspendedSales),
  sessions: many(staffSessions),
}));

export const staffUsersRelations = relations(staffUsers, ({ one, many }) => ({
  shop: one(shops, { fields: [staffUsers.shopId], references: [shops.id] }),
  sales: many(sales),
  suspendedSales: many(suspendedSales),
  sessions: many(staffSessions),
  resetTokens: many(passwordResetTokens),
  stockMovements: many(stockMovements),
}));

export const staffSessionsRelations = relations(staffSessions, ({ one }) => ({
  staffUser: one(staffUsers, {
    fields: [staffSessions.staffUserId],
    references: [staffUsers.id],
  }),
  terminal: one(terminals, {
    fields: [staffSessions.terminalId],
    references: [terminals.id],
  }),
}));

export const passwordResetTokensRelations = relations(passwordResetTokens, ({ one }) => ({
  staffUser: one(staffUsers, {
    fields: [passwordResetTokens.staffUserId],
    references: [staffUsers.id],
  }),
}));

export const activityLogsRelations = relations(activityLogs, ({ one }) => ({
  shop: one(shops, { fields: [activityLogs.shopId], references: [shops.id] }),
  actor: one(staffUsers, {
    fields: [activityLogs.actorStaffId],
    references: [staffUsers.id],
  }),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  shop: one(shops, { fields: [categories.shopId], references: [shops.id] }),
  parent: one(categories, {
    fields: [categories.parentId],
    references: [categories.id],
    relationName: 'category_hierarchy',
  }),
  subcategories: many(categories, { relationName: 'category_hierarchy' }),
}));

export const suppliersRelations = relations(suppliers, ({ one, many }) => ({
  shop: one(shops, { fields: [suppliers.shopId], references: [shops.id] }),
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  shop: one(shops, { fields: [products.shopId], references: [shops.id] }),
  categoryRef: one(categories, { fields: [products.categoryId], references: [categories.id] }),
  supplierRef: one(suppliers, { fields: [products.supplierId], references: [suppliers.id] }),
  variations: many(productVariations),
  stockMovements: many(stockMovements),
  saleItems: many(saleItems),
}));

export const productVariationsRelations = relations(productVariations, ({ one }) => ({
  shop: one(shops, { fields: [productVariations.shopId], references: [shops.id] }),
  product: one(products, {
    fields: [productVariations.productId],
    references: [products.id],
  }),
}));

export const stockMovementsRelations = relations(stockMovements, ({ one }) => ({
  shop: one(shops, { fields: [stockMovements.shopId], references: [shops.id] }),
  product: one(products, { fields: [stockMovements.productId], references: [products.id] }),
  variation: one(productVariations, {
    fields: [stockMovements.variationId],
    references: [productVariations.id],
  }),
  actor: one(staffUsers, {
    fields: [stockMovements.actorStaffId],
    references: [staffUsers.id],
  }),
}));

export const stockCountsRelations = relations(stockCounts, ({ one, many }) => ({
  shop: one(shops, { fields: [stockCounts.shopId], references: [shops.id] }),
  actor: one(staffUsers, { fields: [stockCounts.actorStaffId], references: [staffUsers.id] }),
  items: many(stockCountItems),
}));

export const stockCountItemsRelations = relations(stockCountItems, ({ one }) => ({
  stockCount: one(stockCounts, {
    fields: [stockCountItems.stockCountId],
    references: [stockCounts.id],
  }),
  product: one(products, { fields: [stockCountItems.productId], references: [products.id] }),
}));

export const salesRelations = relations(sales, ({ one, many }) => ({
  shop: one(shops, { fields: [sales.shopId], references: [shops.id] }),
  terminal: one(terminals, { fields: [sales.terminalId], references: [terminals.id] }),
  staffUser: one(staffUsers, { fields: [sales.staffUserId], references: [staffUsers.id] }),
  items: many(saleItems),
  payments: many(salePayments),
}));

export const saleItemsRelations = relations(saleItems, ({ one }) => ({
  sale: one(sales, { fields: [saleItems.saleId], references: [sales.id] }),
  product: one(products, { fields: [saleItems.productId], references: [products.id] }),
}));

export const salePaymentsRelations = relations(salePayments, ({ one }) => ({
  shop: one(shops, { fields: [salePayments.shopId], references: [shops.id] }),
  sale: one(sales, { fields: [salePayments.saleId], references: [sales.id] }),
}));

export const suspendedSalesRelations = relations(suspendedSales, ({ one }) => ({
  shop: one(shops, { fields: [suspendedSales.shopId], references: [shops.id] }),
  terminal: one(terminals, { fields: [suspendedSales.terminalId], references: [terminals.id] }),
  staffUser: one(staffUsers, { fields: [suspendedSales.staffUserId], references: [staffUsers.id] }),
}));

/**
 * Durable server-side sync acknowledgement ledger keyed by `(shop_id, operation_id)`.
 * Guarantees strictly idempotent processing of offline operations, crash-recovery ack
 * lookups, and explicit conflict tracking without silently overwriting financial records.
 */
export const syncOperations = pgTable(
  'sync_operations',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    operationId: text('operation_id').notNull(),
    deviceId: text('device_id').notNull().default(''),
    terminalId: integer('terminal_id').references(() => terminals.id, {
      onDelete: 'set null',
    }),
    actorStaffId: integer('actor_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    entity: text('entity').notNull(),
    operation: text('operation').notNull(),
    status: text('status').notNull().default('applied'),
    resourceId: text('resource_id'),
    serverReference: text('server_reference'),
    conflictReason: text('conflict_reason'),
    responseSnapshot: jsonb('response_snapshot').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('sync_operations_shop_op_uidx').on(table.shopId, table.operationId),
    index('sync_operations_shop_created_idx').on(table.shopId, table.createdAt),
    index('sync_operations_device_idx').on(table.deviceId),
  ]
);

export const syncOperationsRelations = relations(syncOperations, ({ one }) => ({
  shop: one(shops, { fields: [syncOperations.shopId], references: [shops.id] }),
  terminal: one(terminals, { fields: [syncOperations.terminalId], references: [terminals.id] }),
  actor: one(staffUsers, { fields: [syncOperations.actorStaffId], references: [staffUsers.id] }),
}));

/**
 * Cash drawer shift sessions tracking opening balances, cash sales, deposits,
 * withdrawals, cash refunds, expected closing cash, actual cash count, and variance.
 * All monetary figures are integer EUR cents (zero VAT/tax fields).
 */
export const cashShifts = pgTable(
  'cash_shifts',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    shiftCode: text('shift_code').notNull(),
    terminalId: integer('terminal_id')
      .references(() => terminals.id, { onDelete: 'restrict' })
      .notNull(),
    terminalCodeSnapshot: text('terminal_code_snapshot').notNull().default(''),
    openedByStaffId: integer('opened_by_staff_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    openedByNameSnapshot: text('opened_by_name_snapshot').notNull().default(''),
    closedByStaffId: integer('closed_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    closedByNameSnapshot: text('closed_by_name_snapshot').notNull().default(''),
    status: text('status').notNull().default('open'),
    openingBalanceCents: integer('opening_balance_cents').notNull().default(0),
    cashSalesCents: integer('cash_sales_cents').notNull().default(0),
    cashDepositsCents: integer('cash_deposits_cents').notNull().default(0),
    cashWithdrawalsCents: integer('cash_withdrawals_cents').notNull().default(0),
    cashRefundsCents: integer('cash_refunds_cents').notNull().default(0),
    expectedClosingCents: integer('expected_closing_cents').notNull().default(0),
    actualCashCountCents: integer('actual_cash_count_cents'),
    varianceCents: integer('variance_cents'),
    openingNotes: text('opening_notes').notNull().default(''),
    closingNotes: text('closing_notes').notNull().default(''),
    openedAt: timestamp('opened_at').defaultNow().notNull(),
    closedAt: timestamp('closed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('cash_shifts_shop_code_uidx').on(table.shopId, table.shiftCode),
    uniqueIndex('cash_shifts_shop_terminal_open_uidx')
      .on(table.shopId, table.terminalId)
      .where(sql`${table.status} = 'open'`),
    index('cash_shifts_shop_terminal_status_idx').on(table.shopId, table.terminalId, table.status),
    index('cash_shifts_shop_opened_idx').on(table.shopId, table.openedAt),
    check('cash_shifts_opening_non_negative', sql`${table.openingBalanceCents} >= 0`),
    check('cash_shifts_sales_non_negative', sql`${table.cashSalesCents} >= 0`),
    check('cash_shifts_deposits_non_negative', sql`${table.cashDepositsCents} >= 0`),
    check('cash_shifts_withdrawals_non_negative', sql`${table.cashWithdrawalsCents} >= 0`),
    check('cash_shifts_refunds_non_negative', sql`${table.cashRefundsCents} >= 0`),
    check(
      'cash_shifts_actual_non_negative',
      sql`${table.actualCashCountCents} IS NULL OR ${table.actualCashCountCents} >= 0`
    ),
  ]
);

/**
 * Full and partial refunds linked to completed sales with explicit refund authorization
 * audit trail (processor + authorizer) and nullable future compliance hook (`fiscal_metadata`).
 */
export const refunds = pgTable(
  'refunds',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    refundNumber: text('refund_number').notNull().unique(),
    idempotencyKey: text('idempotency_key'),
    saleId: integer('sale_id')
      .references(() => sales.id, { onDelete: 'restrict' })
      .notNull(),
    saleNumberSnapshot: text('sale_number_snapshot').notNull().default(''),
    terminalId: integer('terminal_id')
      .references(() => terminals.id, { onDelete: 'restrict' })
      .notNull(),
    terminalCodeSnapshot: text('terminal_code_snapshot').notNull().default(''),
    cashShiftId: integer('cash_shift_id').references(() => cashShifts.id, {
      onDelete: 'set null',
    }),
    processedByStaffId: integer('processed_by_staff_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    processedByNameSnapshot: text('processed_by_name_snapshot').notNull().default(''),
    authorizedByStaffId: integer('authorized_by_staff_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    authorizedByNameSnapshot: text('authorized_by_name_snapshot').notNull().default(''),
    authorizedByRoleSnapshot: text('authorized_by_role_snapshot').notNull().default(''),
    refundType: text('refund_type').notNull().default('full'),
    refundMethod: text('refund_method').notNull().default('cash'),
    amountCents: integer('amount_cents').notNull(),
    reason: text('reason').notNull(),
    restockItems: boolean('restock_items').notNull().default(true),
    providerReference: text('provider_reference').notNull().default(''),
    fiscalMetadata: jsonb('fiscal_metadata').$type<FiscalMetadataSlot | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('refunds_shop_idempotency_uidx')
      .on(table.shopId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('refunds_shop_created_idx').on(table.shopId, table.createdAt),
    index('refunds_sale_idx').on(table.saleId),
    index('refunds_shift_idx').on(table.cashShiftId),
    check('refunds_amount_positive', sql`${table.amountCents} > 0`),
  ]
);

/**
 * Per-line refund snapshots ensuring exact partial refund quantity enforcement
 * and historical unit price preservation.
 */
export const refundItems = pgTable(
  'refund_items',
  {
    id: serial('id').primaryKey(),
    refundId: integer('refund_id')
      .references(() => refunds.id, { onDelete: 'cascade' })
      .notNull(),
    saleItemId: integer('sale_item_id')
      .references(() => saleItems.id, { onDelete: 'restrict' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'restrict' })
      .notNull(),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    skuSnapshot: text('sku_snapshot').notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    lineRefundCents: integer('line_refund_cents').notNull(),
    restocked: boolean('restocked').notNull().default(true),
  },
  (table) => [
    index('refund_items_refund_idx').on(table.refundId),
    index('refund_items_sale_item_idx').on(table.saleItemId),
    check('refund_items_qty_positive', sql`${table.quantity} > 0`),
    check('refund_items_line_non_negative', sql`${table.lineRefundCents} >= 0`),
  ]
);

/**
 * Immutable cash drawer movement ledger for deposits, withdrawals, and linked cash refunds.
 */
export const cashShiftMovements = pgTable(
  'cash_shift_movements',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    shiftId: integer('shift_id')
      .references(() => cashShifts.id, { onDelete: 'cascade' })
      .notNull(),
    movementType: text('movement_type').notNull(),
    amountCents: integer('amount_cents').notNull(),
    reason: text('reason').notNull(),
    referenceCode: text('reference_code').notNull().default(''),
    relatedRefundId: integer('related_refund_id').references(() => refunds.id, {
      onDelete: 'set null',
    }),
    actorStaffId: integer('actor_staff_id')
      .references(() => staffUsers.id, { onDelete: 'restrict' })
      .notNull(),
    actorNameSnapshot: text('actor_name_snapshot').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('cash_shift_movements_shift_idx').on(table.shiftId, table.createdAt),
    index('cash_shift_movements_shop_idx').on(table.shopId, table.createdAt),
    check('cash_shift_movements_amount_positive', sql`${table.amountCents} > 0`),
  ]
);

export const cashShiftsRelations = relations(cashShifts, ({ one, many }) => ({
  shop: one(shops, { fields: [cashShifts.shopId], references: [shops.id] }),
  terminal: one(terminals, { fields: [cashShifts.terminalId], references: [terminals.id] }),
  openedBy: one(staffUsers, { fields: [cashShifts.openedByStaffId], references: [staffUsers.id] }),
  closedBy: one(staffUsers, { fields: [cashShifts.closedByStaffId], references: [staffUsers.id] }),
  movements: many(cashShiftMovements),
  refunds: many(refunds),
}));

export const refundsRelations = relations(refunds, ({ one, many }) => ({
  shop: one(shops, { fields: [refunds.shopId], references: [shops.id] }),
  sale: one(sales, { fields: [refunds.saleId], references: [sales.id] }),
  terminal: one(terminals, { fields: [refunds.terminalId], references: [terminals.id] }),
  cashShift: one(cashShifts, { fields: [refunds.cashShiftId], references: [cashShifts.id] }),
  processedBy: one(staffUsers, {
    fields: [refunds.processedByStaffId],
    references: [staffUsers.id],
  }),
  authorizedBy: one(staffUsers, {
    fields: [refunds.authorizedByStaffId],
    references: [staffUsers.id],
  }),
  items: many(refundItems),
}));

export const refundItemsRelations = relations(refundItems, ({ one }) => ({
  refund: one(refunds, { fields: [refundItems.refundId], references: [refunds.id] }),
  saleItem: one(saleItems, { fields: [refundItems.saleItemId], references: [saleItems.id] }),
  product: one(products, { fields: [refundItems.productId], references: [products.id] }),
}));

export const cashShiftMovementsRelations = relations(cashShiftMovements, ({ one }) => ({
  shop: one(shops, { fields: [cashShiftMovements.shopId], references: [shops.id] }),
  shift: one(cashShifts, { fields: [cashShiftMovements.shiftId], references: [cashShifts.id] }),
  relatedRefund: one(refunds, {
    fields: [cashShiftMovements.relatedRefundId],
    references: [refunds.id],
  }),
  actor: one(staffUsers, {
    fields: [cashShiftMovements.actorStaffId],
    references: [staffUsers.id],
  }),
}));

// =============================================================================
// Phase 01: Spanish VAT Configuration, Overrides, Full Invoices & Domestic Purchases
// =============================================================================

/**
 * Per-shop Spanish VAT regime & seller invoicing configuration (OWNER-controlled).
 * Initial state MUST remain `regime = 'not_confirmed'` and `live_checkout_tax_enabled = false`.
 */
export const shopTaxConfigurations = pgTable(
  'shop_tax_configurations',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    territory: text('territory').notNull().default('mainland_spain'),
    businessStructure: text('business_structure').notNull().default('autonomo'),
    regime: text('regime').notNull().default('not_confirmed'),
    priceInputMode: text('price_input_mode').notNull().default('vat_inclusive'),
    liveCheckoutTaxEnabled: boolean('live_checkout_tax_enabled').notNull().default(false),
    invoicingEnabled: boolean('invoicing_enabled').notNull().default(false),
    verifactuEnabled: boolean('verifactu_enabled').notNull().default(false),
    sellerLegalName: text('seller_legal_name').notNull().default(''),
    sellerTaxId: text('seller_tax_id').notNull().default(''),
    sellerAddressLine: text('seller_address_line').notNull().default(''),
    sellerCity: text('seller_city').notNull().default(''),
    sellerPostalCode: text('seller_postal_code').notNull().default(''),
    defaultInvoiceSeries: text('default_invoice_series').notNull().default('F'),
    rectificativeInvoiceSeries: text('rectificative_invoice_series').notNull().default('R'),
    regimeEffectiveDate: timestamp('regime_effective_date'),
    regimeConfirmedAt: timestamp('regime_confirmed_at'),
    regimeConfirmedByStaffId: integer('regime_confirmed_by_staff_id').references(
      () => staffUsers.id,
      { onDelete: 'set null' }
    ),
    regimeConfirmedByEmail: text('regime_confirmed_by_email').notNull().default(''),
    configVersion: integer('config_version').notNull().default(1),
    notes: text('notes').notNull().default(''),
    updatedByStaffId: integer('updated_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    updatedByEmail: text('updated_by_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('shop_tax_configurations_shop_uidx').on(table.shopId),
    check('shop_tax_config_version_positive', sql`${table.configVersion} >= 1`),
    check(
      'shop_tax_unconfirmed_cannot_enable_live',
      sql`${table.regime} <> 'not_confirmed' OR (${table.liveCheckoutTaxEnabled} = false AND ${table.invoicingEnabled} = false AND ${table.verifactuEnabled} = false)`
    ),
    check('shop_tax_verifactu_phase01_disabled', sql`${table.verifactuEnabled} = false`),
  ]
);

/**
 * Immutable audit log of every Spanish tax regime, category tax, and product override change.
 */
export const taxConfigurationHistory = pgTable(
  'tax_configuration_history',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    changeType: text('change_type').notNull(),
    targetId: text('target_id').notNull(),
    effectiveDate: timestamp('effective_date'),
    previousState: jsonb('previous_state').$type<Record<string, unknown> | null>(),
    newState: jsonb('new_state').$type<Record<string, unknown>>().notNull(),
    reason: text('reason').notNull().default(''),
    actorStaffId: integer('actor_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull().default(''),
    actorRole: text('actor_role').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('tax_config_history_shop_created_idx').on(table.shopId, table.createdAt),
    index('tax_config_history_target_idx').on(table.shopId, table.changeType, table.targetId),
  ]
);

/**
 * Product-level Spanish VAT override table (takes precedence over category-level VAT).
 */
export const productTaxOverrides = pgTable(
  'product_tax_overrides',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    taxTreatment: text('tax_treatment').notNull().default('unclassified'),
    vatRateBps: integer('vat_rate_bps'),
    recargoRateBps: integer('recargo_rate_bps'),
    effectiveFrom: timestamp('effective_from'),
    effectiveTo: timestamp('effective_to'),
    isActive: boolean('is_active').notNull().default(true),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    reason: text('reason').notNull().default(''),
    updatedByStaffId: integer('updated_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    updatedByEmail: text('updated_by_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('product_tax_overrides_shop_product_uidx').on(table.shopId, table.productId),
    index('product_tax_overrides_shop_verified_idx').on(table.shopId, table.verificationStatus),
    check(
      'product_tax_override_vat_bps_range',
      sql`${table.vatRateBps} IS NULL OR (${table.vatRateBps} >= 0 AND ${table.vatRateBps} <= 10000)`
    ),
    check(
      'product_tax_override_recargo_bps_range',
      sql`${table.recargoRateBps} IS NULL OR (${table.recargoRateBps} >= 0 AND ${table.recargoRateBps} <= 10000)`
    ),
  ]
);

/**
 * Atomic sequential invoice counter per `(shop_id, invoice_series)` for concurrency-safe numbering.
 */
export const invoiceSequences = pgTable(
  'invoice_sequences',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    invoiceSeries: text('invoice_series').notNull(),
    lastSequenceNumber: integer('last_sequence_number').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('invoice_sequences_shop_series_uidx').on(table.shopId, table.invoiceSeries),
    check('invoice_sequences_non_negative', sql`${table.lastSequenceNumber} >= 0`),
  ]
);

/**
 * Spanish full invoices and rectificative (correction) invoices.
 * Immutable once issued; preserves seller/customer details, VAT breakdown,
 * original sale/invoice links, and inactive Veri*Factu readiness slot.
 */
export const invoices = pgTable(
  'invoices',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    invoiceSeries: text('invoice_series').notNull(),
    sequenceNumber: integer('sequence_number').notNull(),
    invoiceNumber: text('invoice_number').notNull(),
    invoiceType: text('invoice_type').notNull().default('full'),
    status: text('status').notNull().default('issued'),
    idempotencyKey: text('idempotency_key'),
    saleId: integer('sale_id').references(() => sales.id, { onDelete: 'restrict' }),
    saleNumberSnapshot: text('sale_number_snapshot').notNull().default(''),
    originalInvoiceId: integer('original_invoice_id').references(
      (): AnyPgColumn => invoices.id,
      { onDelete: 'restrict' }
    ),
    originalInvoiceNumber: text('original_invoice_number'),
    refundId: integer('refund_id').references(() => refunds.id, { onDelete: 'restrict' }),
    correctionReason: text('correction_reason').notNull().default(''),
    invoiceDate: timestamp('invoice_date').defaultNow().notNull(),
    sellerLegalName: text('seller_legal_name').notNull(),
    sellerTaxId: text('seller_tax_id').notNull(),
    sellerAddress: text('seller_address').notNull(),
    customerLegalName: text('customer_legal_name').notNull(),
    customerTaxId: text('customer_tax_id').notNull().default(''),
    customerBillingAddress: text('customer_billing_address').notNull().default(''),
    currencyCode: text('currency_code').notNull().default('EUR'),
    taxConfigVersion: integer('tax_config_version').notNull().default(1),
    taxRegimeSnapshot: text('tax_regime_snapshot').notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    discountCents: integer('discount_cents').notNull().default(0),
    taxableBaseCents: integer('taxable_base_cents').notNull(),
    totalVatCents: integer('total_vat_cents').notNull(),
    totalRecargoCents: integer('total_recargo_cents').notNull().default(0),
    totalPayableCents: integer('total_payable_cents').notNull(),
    vatBreakdown: jsonb('vat_breakdown').$type<TaxRateBucketBreakdown[]>().notNull(),
    lines: jsonb('lines').$type<InvoiceLineSnapshot[]>().notNull(),
    verifactuMetadata: jsonb('verifactu_metadata').$type<VeriFactuReadinessMetadata>().notNull(),
    issuedByStaffId: integer('issued_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    issuedByEmail: text('issued_by_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('invoices_shop_number_uidx').on(table.shopId, table.invoiceNumber),
    uniqueIndex('invoices_shop_series_seq_uidx').on(
      table.shopId,
      table.invoiceSeries,
      table.sequenceNumber
    ),
    uniqueIndex('invoices_shop_idempotency_uidx')
      .on(table.shopId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex('invoices_shop_sale_full_uidx')
      .on(table.shopId, table.saleId)
      .where(sql`${table.invoiceType} = 'full' AND ${table.saleId} IS NOT NULL`),
    index('invoices_shop_date_idx').on(table.shopId, table.invoiceDate),
    index('invoices_sale_idx').on(table.saleId),
    check('invoices_sequence_positive', sql`${table.sequenceNumber} > 0`),
    check('invoices_discount_non_negative', sql`${table.discountCents} >= 0`),
    check(
      'invoices_rectificative_requires_original',
      sql`${table.invoiceType} <> 'rectificative' OR ${table.originalInvoiceId} IS NOT NULL`
    ),
    check('invoices_currency_eur', sql`${table.currencyCode} = 'EUR'`),
  ]
);

/**
 * Domestic Spanish supplier purchase invoices with separately identifiable supplier VAT
 * and recargo de equivalencia. Strictly domestic Spain (zero import/customs fields).
 */
export const supplierPurchases = pgTable(
  'supplier_purchases',
  {
    id: serial('id').primaryKey(),
    shopId: integer('shop_id')
      .references(() => shops.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key'),
    supplierId: integer('supplier_id').references(() => suppliers.id, { onDelete: 'set null' }),
    supplierName: text('supplier_name').notNull(),
    supplierTaxId: text('supplier_tax_id').notNull(),
    supplierAddress: text('supplier_address').notNull().default(''),
    supplierInvoiceNumber: text('supplier_invoice_number').notNull(),
    invoiceDate: timestamp('invoice_date').notNull(),
    currencyCode: text('currency_code').notNull().default('EUR'),
    taxableBaseCents: integer('taxable_base_cents').notNull(),
    totalVatCents: integer('total_vat_cents').notNull(),
    totalRecargoCents: integer('total_recargo_cents').notNull().default(0),
    totalCostCents: integer('total_cost_cents').notNull(),
    vatDeductibleStatus: text('vat_deductible_status').notNull().default('pending_review'),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    documentReference: text('document_reference').notNull().default(''),
    notes: text('notes').notNull().default(''),
    recordedByStaffId: integer('recorded_by_staff_id').references(() => staffUsers.id, {
      onDelete: 'set null',
    }),
    recordedByEmail: text('recorded_by_email').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('supplier_purchases_shop_supplier_inv_uidx').on(
      table.shopId,
      table.supplierTaxId,
      table.supplierInvoiceNumber
    ),
    uniqueIndex('supplier_purchases_shop_idempotency_uidx')
      .on(table.shopId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('supplier_purchases_shop_date_idx').on(table.shopId, table.invoiceDate),
    check('supplier_purchases_base_non_negative', sql`${table.taxableBaseCents} >= 0`),
    check('supplier_purchases_vat_non_negative', sql`${table.totalVatCents} >= 0`),
    check('supplier_purchases_recargo_non_negative', sql`${table.totalRecargoCents} >= 0`),
    check('supplier_purchases_total_non_negative', sql`${table.totalCostCents} >= 0`),
  ]
);

/**
 * Line items for domestic Spanish supplier purchase invoices.
 */
export const supplierPurchaseItems = pgTable(
  'supplier_purchase_items',
  {
    id: serial('id').primaryKey(),
    purchaseId: integer('purchase_id')
      .references(() => supplierPurchases.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
    description: text('description').notNull(),
    sku: text('sku').notNull().default(''),
    quantity: integer('quantity').notNull(),
    unitCostCents: integer('unit_cost_cents').notNull(),
    taxableBaseCents: integer('taxable_base_cents').notNull(),
    vatRateBps: integer('vat_rate_bps').notNull(),
    vatCents: integer('vat_cents').notNull(),
    recargoApplicable: boolean('recargo_applicable').notNull(),
    recargoRateBps: integer('recargo_rate_bps').notNull().default(0),
    recargoCents: integer('recargo_cents').notNull().default(0),
    lineTotalCents: integer('line_total_cents').notNull(),
    calculatedVatCents: integer('calculated_vat_cents').notNull().default(0),
    calculatedRecargoCents: integer('calculated_recargo_cents').notNull().default(0),
    calculatedLineTotalCents: integer('calculated_line_total_cents').notNull().default(0),
    reconciliationVarianceCents: integer('reconciliation_variance_cents').notNull().default(0),
  },
  (table) => [
    index('supplier_purchase_items_purchase_idx').on(table.purchaseId),
    check('supplier_purchase_items_qty_positive', sql`${table.quantity} > 0`),
    check('supplier_purchase_items_unit_non_negative', sql`${table.unitCostCents} >= 0`),
    check(
      'supplier_purchase_items_vat_bps_range',
      sql`${table.vatRateBps} >= 0 AND ${table.vatRateBps} <= 10000`
    ),
    check(
      'supplier_purchase_items_recargo_bps_range',
      sql`${table.recargoRateBps} >= 0 AND ${table.recargoRateBps} <= 10000`
    ),
    check(
      'supplier_purchase_items_recargo_consistency',
      sql`(${table.recargoApplicable} = false AND ${table.recargoRateBps} = 0 AND ${table.recargoCents} = 0) OR (${table.recargoApplicable} = true AND ${table.recargoRateBps} > 0)`
    ),
    check(
      'supplier_purchase_items_total_reconciles',
      sql`${table.lineTotalCents} = ${table.taxableBaseCents} + ${table.vatCents} + ${table.recargoCents}`
    ),
    check(
      'supplier_purchase_items_variance_bounded',
      sql`abs(${table.reconciliationVarianceCents}) <= 4`
    ),
  ]
);

export const shopTaxConfigurationsRelations = relations(shopTaxConfigurations, ({ one }) => ({
  shop: one(shops, { fields: [shopTaxConfigurations.shopId], references: [shops.id] }),
}));

export const productTaxOverridesRelations = relations(productTaxOverrides, ({ one }) => ({
  shop: one(shops, { fields: [productTaxOverrides.shopId], references: [shops.id] }),
  product: one(products, { fields: [productTaxOverrides.productId], references: [products.id] }),
}));

export const invoicesRelations = relations(invoices, ({ one }) => ({
  shop: one(shops, { fields: [invoices.shopId], references: [shops.id] }),
  sale: one(sales, { fields: [invoices.saleId], references: [sales.id] }),
  refund: one(refunds, { fields: [invoices.refundId], references: [refunds.id] }),
}));

export const supplierPurchasesRelations = relations(supplierPurchases, ({ one, many }) => ({
  shop: one(shops, { fields: [supplierPurchases.shopId], references: [shops.id] }),
  supplier: one(suppliers, { fields: [supplierPurchases.supplierId], references: [suppliers.id] }),
  items: many(supplierPurchaseItems),
}));

export const supplierPurchaseItemsRelations = relations(supplierPurchaseItems, ({ one }) => ({
  purchase: one(supplierPurchases, {
    fields: [supplierPurchaseItems.purchaseId],
    references: [supplierPurchases.id],
  }),
  product: one(products, { fields: [supplierPurchaseItems.productId], references: [products.id] }),
}));




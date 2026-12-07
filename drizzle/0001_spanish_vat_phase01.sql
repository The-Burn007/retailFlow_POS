-- Phase 01: Spanish VAT Configuration, Category-Level Tax Engine,
-- Product Tax Overrides, Atomic Full Invoice Numbering, and Domestic Spanish Supplier Purchases.
-- Strictly domestic mainland Spain (zero import, customs, duty, freight, or FX columns).
-- Safe, additive, non-destructive PostgreSQL migration (preserves all historical financial records).

-- 1. Extend categories with Spanish category-level VAT metadata (defaults strictly unverified/unclassified)
ALTER TABLE "categories"
  ADD COLUMN IF NOT EXISTS "tax_treatment" text NOT NULL DEFAULT 'unclassified',
  ADD COLUMN IF NOT EXISTS "vat_rate_bps" integer,
  ADD COLUMN IF NOT EXISTS "recargo_rate_bps" integer,
  ADD COLUMN IF NOT EXISTS "tax_effective_from" timestamp,
  ADD COLUMN IF NOT EXISTS "tax_effective_to" timestamp,
  ADD COLUMN IF NOT EXISTS "tax_verification_status" text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS "tax_updated_at" timestamp,
  ADD COLUMN IF NOT EXISTS "tax_updated_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "tax_updated_by_email" text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS "categories_shop_tax_verification_idx"
  ON "categories" ("shop_id", "tax_verification_status");

DO $$ BEGIN
  ALTER TABLE "categories"
    ADD CONSTRAINT "categories_vat_rate_bps_range"
    CHECK ("vat_rate_bps" IS NULL OR ("vat_rate_bps" >= 0 AND "vat_rate_bps" <= 10000));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "categories"
    ADD CONSTRAINT "categories_recargo_rate_bps_range"
    CHECK ("recargo_rate_bps" IS NULL OR ("recargo_rate_bps" >= 0 AND "recargo_rate_bps" <= 10000));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Extend domestic Spanish suppliers with optional NIF/CIF and address fields
ALTER TABLE "suppliers"
  ADD COLUMN IF NOT EXISTS "tax_id" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "address_line" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "postal_code" text NOT NULL DEFAULT '';

-- 3. Per-shop Spanish VAT regime configuration (initial regime strictly 'not_confirmed', live tax disabled)
CREATE TABLE IF NOT EXISTS "shop_tax_configurations" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "territory" text NOT NULL DEFAULT 'mainland_spain',
  "business_structure" text NOT NULL DEFAULT 'autonomo',
  "regime" text NOT NULL DEFAULT 'not_confirmed',
  "price_input_mode" text NOT NULL DEFAULT 'vat_inclusive',
  "live_checkout_tax_enabled" boolean NOT NULL DEFAULT false,
  "invoicing_enabled" boolean NOT NULL DEFAULT false,
  "verifactu_enabled" boolean NOT NULL DEFAULT false,
  "seller_legal_name" text NOT NULL DEFAULT '',
  "seller_tax_id" text NOT NULL DEFAULT '',
  "seller_address_line" text NOT NULL DEFAULT '',
  "seller_city" text NOT NULL DEFAULT '',
  "seller_postal_code" text NOT NULL DEFAULT '',
  "default_invoice_series" text NOT NULL DEFAULT 'F',
  "rectificative_invoice_series" text NOT NULL DEFAULT 'R',
  "regime_effective_date" timestamp,
  "regime_confirmed_at" timestamp,
  "regime_confirmed_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "regime_confirmed_by_email" text NOT NULL DEFAULT '',
  "config_version" integer NOT NULL DEFAULT 1,
  "notes" text NOT NULL DEFAULT '',
  "updated_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "updated_by_email" text NOT NULL DEFAULT '',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "shop_tax_config_version_positive" CHECK ("config_version" >= 1),
  CONSTRAINT "shop_tax_unconfirmed_cannot_enable_live"
    CHECK ("regime" <> 'not_confirmed' OR "live_checkout_tax_enabled" = false)
);

CREATE UNIQUE INDEX IF NOT EXISTS "shop_tax_configurations_shop_uidx"
  ON "shop_tax_configurations" ("shop_id");

-- 4. Immutable tax configuration audit history
CREATE TABLE IF NOT EXISTS "tax_configuration_history" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "change_type" text NOT NULL,
  "target_id" text NOT NULL,
  "effective_date" timestamp,
  "previous_state" jsonb,
  "new_state" jsonb NOT NULL,
  "reason" text NOT NULL DEFAULT '',
  "actor_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "actor_email" text NOT NULL DEFAULT '',
  "actor_role" text NOT NULL DEFAULT '',
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "tax_config_history_shop_created_idx"
  ON "tax_configuration_history" ("shop_id", "created_at");

CREATE INDEX IF NOT EXISTS "tax_config_history_target_idx"
  ON "tax_configuration_history" ("shop_id", "change_type", "target_id");

-- 5. Product-level Spanish VAT overrides (Priority 1 over category-level VAT)
CREATE TABLE IF NOT EXISTS "product_tax_overrides" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "product_id" integer NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "tax_treatment" text NOT NULL DEFAULT 'unclassified',
  "vat_rate_bps" integer,
  "recargo_rate_bps" integer,
  "effective_from" timestamp,
  "effective_to" timestamp,
  "is_active" boolean NOT NULL DEFAULT true,
  "verification_status" text NOT NULL DEFAULT 'unverified',
  "reason" text NOT NULL DEFAULT '',
  "updated_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "updated_by_email" text NOT NULL DEFAULT '',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "product_tax_override_vat_bps_range"
    CHECK ("vat_rate_bps" IS NULL OR ("vat_rate_bps" >= 0 AND "vat_rate_bps" <= 10000)),
  CONSTRAINT "product_tax_override_recargo_bps_range"
    CHECK ("recargo_rate_bps" IS NULL OR ("recargo_rate_bps" >= 0 AND "recargo_rate_bps" <= 10000))
);

CREATE UNIQUE INDEX IF NOT EXISTS "product_tax_overrides_shop_product_uidx"
  ON "product_tax_overrides" ("shop_id", "product_id");

CREATE INDEX IF NOT EXISTS "product_tax_overrides_shop_verified_idx"
  ON "product_tax_overrides" ("shop_id", "verification_status");

-- 6. Concurrency-safe sequential invoice series counters
CREATE TABLE IF NOT EXISTS "invoice_sequences" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "invoice_series" text NOT NULL,
  "last_sequence_number" integer NOT NULL DEFAULT 0,
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "invoice_sequences_non_negative" CHECK ("last_sequence_number" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "invoice_sequences_shop_series_uidx"
  ON "invoice_sequences" ("shop_id", "invoice_series");

-- 7. Full Spanish invoices and rectificative (correction) invoices
CREATE TABLE IF NOT EXISTS "invoices" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "invoice_series" text NOT NULL,
  "sequence_number" integer NOT NULL,
  "invoice_number" text NOT NULL,
  "invoice_type" text NOT NULL DEFAULT 'full',
  "status" text NOT NULL DEFAULT 'issued',
  "idempotency_key" text,
  "sale_id" integer REFERENCES "sales"("id") ON DELETE RESTRICT,
  "sale_number_snapshot" text NOT NULL DEFAULT '',
  "original_invoice_id" integer,
  "original_invoice_number" text,
  "refund_id" integer REFERENCES "refunds"("id") ON DELETE RESTRICT,
  "correction_reason" text NOT NULL DEFAULT '',
  "invoice_date" timestamp NOT NULL DEFAULT now(),
  "seller_legal_name" text NOT NULL,
  "seller_tax_id" text NOT NULL,
  "seller_address" text NOT NULL,
  "customer_legal_name" text NOT NULL,
  "customer_tax_id" text NOT NULL DEFAULT '',
  "customer_billing_address" text NOT NULL DEFAULT '',
  "currency_code" text NOT NULL DEFAULT 'EUR',
  "tax_config_version" integer NOT NULL DEFAULT 1,
  "tax_regime_snapshot" text NOT NULL,
  "subtotal_cents" integer NOT NULL,
  "discount_cents" integer NOT NULL DEFAULT 0,
  "taxable_base_cents" integer NOT NULL,
  "total_vat_cents" integer NOT NULL,
  "total_recargo_cents" integer NOT NULL DEFAULT 0,
  "total_payable_cents" integer NOT NULL,
  "vat_breakdown" jsonb NOT NULL,
  "lines" jsonb NOT NULL,
  "verifactu_metadata" jsonb NOT NULL,
  "issued_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "issued_by_email" text NOT NULL DEFAULT '',
  "created_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "invoices_sequence_positive" CHECK ("sequence_number" > 0),
  CONSTRAINT "invoices_discount_non_negative" CHECK ("discount_cents" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_shop_number_uidx"
  ON "invoices" ("shop_id", "invoice_number");

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_shop_series_seq_uidx"
  ON "invoices" ("shop_id", "invoice_series", "sequence_number");

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_shop_idempotency_uidx"
  ON "invoices" ("shop_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "invoices_shop_date_idx"
  ON "invoices" ("shop_id", "invoice_date");

CREATE INDEX IF NOT EXISTS "invoices_sale_idx"
  ON "invoices" ("sale_id");

-- 8. Domestic Spanish supplier purchases (separate VAT & recargo; zero import/customs fields)
CREATE TABLE IF NOT EXISTS "supplier_purchases" (
  "id" serial PRIMARY KEY,
  "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
  "idempotency_key" text,
  "supplier_id" integer REFERENCES "suppliers"("id") ON DELETE SET NULL,
  "supplier_name" text NOT NULL,
  "supplier_tax_id" text NOT NULL,
  "supplier_address" text NOT NULL DEFAULT '',
  "supplier_invoice_number" text NOT NULL,
  "invoice_date" timestamp NOT NULL,
  "currency_code" text NOT NULL DEFAULT 'EUR',
  "taxable_base_cents" integer NOT NULL,
  "total_vat_cents" integer NOT NULL,
  "total_recargo_cents" integer NOT NULL DEFAULT 0,
  "total_cost_cents" integer NOT NULL,
  "vat_deductible_status" text NOT NULL DEFAULT 'pending_review',
  "payment_status" text NOT NULL DEFAULT 'unpaid',
  "document_reference" text NOT NULL DEFAULT '',
  "notes" text NOT NULL DEFAULT '',
  "recorded_by_staff_id" integer REFERENCES "staff_users"("id") ON DELETE SET NULL,
  "recorded_by_email" text NOT NULL DEFAULT '',
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "supplier_purchases_base_non_negative" CHECK ("taxable_base_cents" >= 0),
  CONSTRAINT "supplier_purchases_vat_non_negative" CHECK ("total_vat_cents" >= 0),
  CONSTRAINT "supplier_purchases_recargo_non_negative" CHECK ("total_recargo_cents" >= 0),
  CONSTRAINT "supplier_purchases_total_non_negative" CHECK ("total_cost_cents" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "supplier_purchases_shop_supplier_inv_uidx"
  ON "supplier_purchases" ("shop_id", "supplier_tax_id", "supplier_invoice_number");

CREATE UNIQUE INDEX IF NOT EXISTS "supplier_purchases_shop_idempotency_uidx"
  ON "supplier_purchases" ("shop_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "supplier_purchases_shop_date_idx"
  ON "supplier_purchases" ("shop_id", "invoice_date");

-- 9. Domestic Spanish supplier purchase line items
CREATE TABLE IF NOT EXISTS "supplier_purchase_items" (
  "id" serial PRIMARY KEY,
  "purchase_id" integer NOT NULL REFERENCES "supplier_purchases"("id") ON DELETE CASCADE,
  "product_id" integer REFERENCES "products"("id") ON DELETE SET NULL,
  "description" text NOT NULL,
  "sku" text NOT NULL DEFAULT '',
  "quantity" integer NOT NULL,
  "unit_cost_cents" integer NOT NULL,
  "taxable_base_cents" integer NOT NULL,
  "vat_rate_bps" integer NOT NULL,
  "vat_cents" integer NOT NULL,
  "recargo_applicable" boolean NOT NULL DEFAULT false,
  "recargo_rate_bps" integer NOT NULL DEFAULT 0,
  "recargo_cents" integer NOT NULL DEFAULT 0,
  "line_total_cents" integer NOT NULL,
  CONSTRAINT "supplier_purchase_items_qty_positive" CHECK ("quantity" > 0),
  CONSTRAINT "supplier_purchase_items_unit_non_negative" CHECK ("unit_cost_cents" >= 0),
  CONSTRAINT "supplier_purchase_items_vat_bps_range"
    CHECK ("vat_rate_bps" >= 0 AND "vat_rate_bps" <= 10000),
  CONSTRAINT "supplier_purchase_items_recargo_bps_range"
    CHECK ("recargo_rate_bps" >= 0 AND "recargo_rate_bps" <= 10000)
);

CREATE INDEX IF NOT EXISTS "supplier_purchase_items_purchase_idx"
  ON "supplier_purchase_items" ("purchase_id");

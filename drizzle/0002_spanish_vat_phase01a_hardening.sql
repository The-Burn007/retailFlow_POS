-- Phase 01A: Spanish VAT Safety Hardening & Integrity Constraints (Additive, Idempotent)
-- Applies cleanly on top of 0001_spanish_vat_phase01.sql without modifying or dropping existing financial records.
-- Strictly domestic mainland Spain (zero import, customs, duty, freight, or FX columns).

-- 1. Strengthen shop_tax_configurations constraints so unconfirmed regime blocks live tax, invoicing, and Veri*Factu
DO $$ BEGIN
  ALTER TABLE "shop_tax_configurations"
    DROP CONSTRAINT IF EXISTS "shop_tax_unconfirmed_cannot_enable_live";
  ALTER TABLE "shop_tax_configurations"
    ADD CONSTRAINT "shop_tax_unconfirmed_cannot_enable_live"
    CHECK (
      "regime" <> 'not_confirmed'
      OR (
        "live_checkout_tax_enabled" = false
        AND "invoicing_enabled" = false
        AND "verifactu_enabled" = false
      )
    );
END $$;

DO $$ BEGIN
  ALTER TABLE "shop_tax_configurations"
    ADD CONSTRAINT "shop_tax_verifactu_phase01_disabled"
    CHECK ("verifactu_enabled" = false);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Harden invoices integrity: original invoice FK, rectificative constraint, single full invoice per sale, EUR-only, and immutability trigger
DO $$ BEGIN
  ALTER TABLE "invoices"
    ADD CONSTRAINT "invoices_original_invoice_id_fkey"
    FOREIGN KEY ("original_invoice_id")
    REFERENCES "invoices"("id")
    ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "invoices"
    ADD CONSTRAINT "invoices_rectificative_requires_original"
    CHECK ("invoice_type" <> 'rectificative' OR "original_invoice_id" IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "invoices"
    ADD CONSTRAINT "invoices_currency_eur"
    CHECK ("currency_code" = 'EUR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_shop_sale_full_uidx"
  ON "invoices" ("shop_id", "sale_id")
  WHERE "invoice_type" = 'full' AND "sale_id" IS NOT NULL;

-- Immutability guard: issued Spanish invoices cannot be edited or deleted; corrections must issue a rectificative invoice.
CREATE OR REPLACE FUNCTION prevent_issued_invoice_mutation()
RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'issued' THEN
    RAISE EXCEPTION 'Issued Spanish invoice % is immutable and cannot be modified or deleted. Issue a rectificative invoice instead.', OLD.invoice_number
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "invoices_prevent_mutation_trigger" ON "invoices";
CREATE TRIGGER "invoices_prevent_mutation_trigger"
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_issued_invoice_mutation();

-- 3. Add printed-vs-calculated reconciliation audit columns to supplier_purchase_items & remove silent recargo default
ALTER TABLE "supplier_purchase_items"
  ALTER COLUMN "recargo_applicable" DROP DEFAULT;

ALTER TABLE "supplier_purchase_items"
  ADD COLUMN IF NOT EXISTS "calculated_vat_cents" integer,
  ADD COLUMN IF NOT EXISTS "calculated_recargo_cents" integer,
  ADD COLUMN IF NOT EXISTS "calculated_line_total_cents" integer,
  ADD COLUMN IF NOT EXISTS "reconciliation_variance_cents" integer;

-- Backfill existing supplier_purchase_items safely so pre-existing records remain 100% preserved
UPDATE "supplier_purchase_items"
SET
  "calculated_vat_cents" = COALESCE("calculated_vat_cents", "vat_cents"),
  "calculated_recargo_cents" = COALESCE("calculated_recargo_cents", "recargo_cents"),
  "calculated_line_total_cents" = COALESCE("calculated_line_total_cents", "line_total_cents"),
  "reconciliation_variance_cents" = COALESCE("reconciliation_variance_cents", 0)
WHERE
  "calculated_vat_cents" IS NULL
  OR "calculated_recargo_cents" IS NULL
  OR "calculated_line_total_cents" IS NULL
  OR "reconciliation_variance_cents" IS NULL;

ALTER TABLE "supplier_purchase_items"
  ALTER COLUMN "calculated_vat_cents" SET NOT NULL,
  ALTER COLUMN "calculated_vat_cents" SET DEFAULT 0,
  ALTER COLUMN "calculated_recargo_cents" SET NOT NULL,
  ALTER COLUMN "calculated_recargo_cents" SET DEFAULT 0,
  ALTER COLUMN "calculated_line_total_cents" SET NOT NULL,
  ALTER COLUMN "calculated_line_total_cents" SET DEFAULT 0,
  ALTER COLUMN "reconciliation_variance_cents" SET NOT NULL,
  ALTER COLUMN "reconciliation_variance_cents" SET DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE "supplier_purchase_items"
    ADD CONSTRAINT "supplier_purchase_items_recargo_consistency"
    CHECK (
      ("recargo_applicable" = false AND "recargo_rate_bps" = 0 AND "recargo_cents" = 0)
      OR ("recargo_applicable" = true AND "recargo_rate_bps" > 0)
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "supplier_purchase_items"
    ADD CONSTRAINT "supplier_purchase_items_total_reconciles"
    CHECK ("line_total_cents" = "taxable_base_cents" + "vat_cents" + "recargo_cents");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "supplier_purchase_items"
    ADD CONSTRAINT "supplier_purchase_items_variance_bounded"
    CHECK (abs("reconciliation_variance_cents") <= 4);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =============================================================================
-- ROLLBACK & RECOVERY STRATEGY (Reference — do not execute automatically)
-- =============================================================================
-- All Phase 01A changes are additive and reversible without deleting any sales,
-- refunds, invoices, or supplier purchases:
--   1. DROP TRIGGER IF EXISTS "invoices_prevent_mutation_trigger" ON "invoices";
--   2. DROP FUNCTION IF EXISTS prevent_issued_invoice_mutation();
--   3. DROP INDEX IF EXISTS "invoices_shop_sale_full_uidx";
--   4. ALTER TABLE "invoices"
--        DROP CONSTRAINT IF EXISTS "invoices_original_invoice_id_fkey",
--        DROP CONSTRAINT IF EXISTS "invoices_rectificative_requires_original",
--        DROP CONSTRAINT IF EXISTS "invoices_currency_eur";
--   5. ALTER TABLE "supplier_purchase_items"
--        DROP CONSTRAINT IF EXISTS "supplier_purchase_items_recargo_consistency",
--        DROP CONSTRAINT IF EXISTS "supplier_purchase_items_total_reconciles",
--        DROP CONSTRAINT IF EXISTS "supplier_purchase_items_variance_bounded",
--        DROP COLUMN IF EXISTS "calculated_vat_cents",
--        DROP COLUMN IF EXISTS "calculated_recargo_cents",
--        DROP COLUMN IF EXISTS "calculated_line_total_cents",
--        DROP COLUMN IF EXISTS "reconciliation_variance_cents";
--   6. ALTER TABLE "shop_tax_configurations"
--        DROP CONSTRAINT IF EXISTS "shop_tax_verifactu_phase01_disabled";

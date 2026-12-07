import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

const migration0001Sql = readFileSync(
  resolve(process.cwd(), 'drizzle/0001_spanish_vat_phase01.sql'),
  'utf8'
);
const migration0002Sql = readFileSync(
  resolve(process.cwd(), 'drizzle/0002_spanish_vat_phase01a_hardening.sql'),
  'utf8'
);

/**
 * Minimal pre-Phase 01 base tables matching src/db/schema.ts so 0001 and 0002
 * execute against an authentic pre-Phase 01 PostgreSQL database state.
 */
const PRE_PHASE_01_BASE_DDL = `
  CREATE TABLE "shops" (
    "id" serial PRIMARY KEY,
    "name" text NOT NULL,
    "address_line" text NOT NULL DEFAULT '',
    "city" text NOT NULL DEFAULT '',
    "postal_code" text NOT NULL DEFAULT '',
    "country_code" text NOT NULL DEFAULT 'ES',
    "currency_code" text NOT NULL DEFAULT 'EUR',
    "default_locale" text NOT NULL DEFAULT 'es',
    "receipt_footer" text NOT NULL DEFAULT '',
    "created_at" timestamp NOT NULL DEFAULT now(),
    "updated_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "staff_users" (
    "id" serial PRIMARY KEY,
    "uid" text NOT NULL UNIQUE,
    "shop_id" integer REFERENCES "shops"("id") ON DELETE CASCADE,
    "email" text NOT NULL UNIQUE,
    "display_name" text NOT NULL,
    "role" text NOT NULL DEFAULT 'cashier',
    "is_active" boolean NOT NULL DEFAULT true,
    "created_at" timestamp NOT NULL DEFAULT now(),
    "updated_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "categories" (
    "id" serial PRIMARY KEY,
    "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
    "parent_id" integer,
    "name" text NOT NULL,
    "slug" text NOT NULL,
    "description" text NOT NULL DEFAULT '',
    "is_active" boolean NOT NULL DEFAULT true,
    "created_at" timestamp NOT NULL DEFAULT now(),
    "updated_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "suppliers" (
    "id" serial PRIMARY KEY,
    "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
    "name" text NOT NULL,
    "contact_name" text NOT NULL DEFAULT '',
    "phone" text NOT NULL DEFAULT '',
    "email" text NOT NULL DEFAULT '',
    "notes" text NOT NULL DEFAULT '',
    "is_active" boolean NOT NULL DEFAULT true,
    "created_at" timestamp NOT NULL DEFAULT now(),
    "updated_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "products" (
    "id" serial PRIMARY KEY,
    "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
    "sku" text NOT NULL,
    "name" text NOT NULL,
    "category" text NOT NULL DEFAULT 'General',
    "category_id" integer REFERENCES "categories"("id") ON DELETE SET NULL,
    "unit_price_cents" integer NOT NULL,
    "stock_quantity" integer NOT NULL DEFAULT 0,
    "is_active" boolean NOT NULL DEFAULT true,
    "created_at" timestamp NOT NULL DEFAULT now(),
    "updated_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "sales" (
    "id" serial PRIMARY KEY,
    "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
    "sale_number" text NOT NULL,
    "status" text NOT NULL DEFAULT 'completed',
    "currency_code" text NOT NULL DEFAULT 'EUR',
    "subtotal_cents" integer NOT NULL,
    "total_cents" integer NOT NULL,
    "financial_breakdown_snapshot" jsonb,
    "created_at" timestamp NOT NULL DEFAULT now()
  );

  CREATE TABLE "refunds" (
    "id" serial PRIMARY KEY,
    "shop_id" integer NOT NULL REFERENCES "shops"("id") ON DELETE CASCADE,
    "sale_id" integer NOT NULL REFERENCES "sales"("id") ON DELETE RESTRICT,
    "total_refund_cents" integer NOT NULL,
    "reason" text NOT NULL DEFAULT '',
    "created_at" timestamp NOT NULL DEFAULT now()
  );
`;

async function createSeededPrePhase01Db(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(PRE_PHASE_01_BASE_DDL);

  await db.exec(`
    INSERT INTO "shops" ("name", "address_line", "city", "postal_code")
    VALUES ('Tienda Africana Madrid', 'Calle de Lavapiés 24', 'Madrid', '28012');

    INSERT INTO "staff_users" ("uid", "shop_id", "email", "display_name", "role")
    VALUES ('owner-uid-1', 1, 'owner@tienda.es', 'Amara Diallo', 'owner');

    INSERT INTO "categories" ("shop_id", "name", "slug", "description")
    VALUES (1, 'Fresh Food', 'fresh-food', 'Pre-existing category');

    INSERT INTO "suppliers" ("shop_id", "name", "email")
    VALUES (1, 'Distribuciones Iberia SL', 'ventas@iberia.es');

    INSERT INTO "products" ("shop_id", "sku", "name", "category", "category_id", "unit_price_cents", "stock_quantity")
    VALUES (1, 'YAM-1', 'Fresh Plantain 1kg', 'Fresh Food', 1, 520, 40);

    INSERT INTO "sales" ("shop_id", "sale_number", "status", "subtotal_cents", "total_cents")
    VALUES (1, 'RF-2026-000001', 'completed', 520, 520);

    INSERT INTO "refunds" ("shop_id", "sale_id", "total_refund_cents", "reason")
    VALUES (1, 1, 520, 'Pre-Phase 01 refund record');
  `);

  return db;
}

describe('Real PostgreSQL (PGlite) execution of Phase 01 & Phase 01A migrations', () => {
  it('applies 0001 and 0002 cleanly, is idempotent on re-run, and preserves all pre-Phase 01 records', async () => {
    const db = await createSeededPrePhase01Db();
    try {
      // First application
      await db.exec(migration0001Sql);
      await db.exec(migration0002Sql);

      // Second application (strict idempotency check)
      await db.exec(migration0001Sql);
      await db.exec(migration0002Sql);

      // Pre-existing sales & refunds remain intact
      const salesRes = await db.query<{ sale_number: string; total_cents: number }>(
        `SELECT "sale_number", "total_cents" FROM "sales"`
      );
      expect(salesRes.rows).toEqual([{ sale_number: 'RF-2026-000001', total_cents: 520 }]);

      const refundsRes = await db.query<{ total_refund_cents: number; reason: string }>(
        `SELECT "total_refund_cents", "reason" FROM "refunds"`
      );
      expect(refundsRes.rows).toEqual([
        { total_refund_cents: 520, reason: 'Pre-Phase 01 refund record' },
      ]);

      // Pre-existing category defaults strictly to unclassified & unverified (never 21%)
      const catRes = await db.query<{
        name: string;
        tax_treatment: string;
        vat_rate_bps: number | null;
        tax_verification_status: string;
      }>(
        `SELECT "name", "tax_treatment", "vat_rate_bps", "tax_verification_status" FROM "categories"`
      );
      expect(catRes.rows).toEqual([
        {
          name: 'Fresh Food',
          tax_treatment: 'unclassified',
          vat_rate_bps: null,
          tax_verification_status: 'unverified',
        },
      ]);

      // Default shop_tax_configurations row starts strictly inactive
      await db.exec(`INSERT INTO "shop_tax_configurations" ("shop_id") VALUES (1)`);
      const cfgRes = await db.query<{
        regime: string;
        live_checkout_tax_enabled: boolean;
        invoicing_enabled: boolean;
        verifactu_enabled: boolean;
        territory: string;
        business_structure: string;
      }>(
        `SELECT "regime", "live_checkout_tax_enabled", "invoicing_enabled", "verifactu_enabled", "territory", "business_structure"
         FROM "shop_tax_configurations" WHERE "shop_id" = 1`
      );
      expect(cfgRes.rows).toEqual([
        {
          regime: 'not_confirmed',
          live_checkout_tax_enabled: false,
          invoicing_enabled: false,
          verifactu_enabled: false,
          territory: 'mainland_spain',
          business_structure: 'autonomo',
        },
      ]);
    } finally {
      await db.close();
    }
  }, 20000);

  it('enforces PostgreSQL CHECK constraints on shop_tax_configurations (blocks live tax, invoicing, and Veri*Factu)', async () => {
    const db = await createSeededPrePhase01Db();
    try {
      await db.exec(migration0001Sql);
      await db.exec(migration0002Sql);

      // Cannot enable live_checkout_tax_enabled while not_confirmed
      await expect(
        db.exec(
          `INSERT INTO "shop_tax_configurations" ("shop_id", "regime", "live_checkout_tax_enabled")
           VALUES (1, 'not_confirmed', true)`
        )
      ).rejects.toThrow(/shop_tax_unconfirmed_cannot_enable_live/i);

      // Cannot enable invoicing_enabled while not_confirmed
      await expect(
        db.exec(
          `INSERT INTO "shop_tax_configurations" ("shop_id", "regime", "invoicing_enabled")
           VALUES (1, 'not_confirmed', true)`
        )
      ).rejects.toThrow(/shop_tax_unconfirmed_cannot_enable_live/i);

      // Cannot enable verifactu_enabled even when regime is confirmed (Phase 01 safeguard)
      await expect(
        db.exec(
          `INSERT INTO "shop_tax_configurations" ("shop_id", "regime", "verifactu_enabled")
           VALUES (1, 'general_vat', true)`
        )
      ).rejects.toThrow(/shop_tax_verifactu_phase01_disabled/i);

      // Valid insert + unique index prevents duplicate shop_tax_configurations per shop
      await db.exec(
        `INSERT INTO "shop_tax_configurations" ("shop_id", "regime", "live_checkout_tax_enabled", "invoicing_enabled", "verifactu_enabled")
         VALUES (1, 'general_vat', true, true, false)`
      );
      await expect(
        db.exec(`INSERT INTO "shop_tax_configurations" ("shop_id") VALUES (1)`)
      ).rejects.toThrow(/shop_tax_configurations_shop_uidx|duplicate key/i);
    } finally {
      await db.close();
    }
  }, 20000);

  it('enforces PostgreSQL invoice uniqueness, rectificative FK/CHECK, EUR-only CHECK, and issued-invoice immutability trigger', async () => {
    const db = await createSeededPrePhase01Db();
    try {
      await db.exec(migration0001Sql);
      await db.exec(migration0002Sql);

      // Reject non-EUR currency
      await expect(
        db.exec(`
          INSERT INTO "invoices" (
            "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type",
            "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
            "currency_code", "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
            "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
          ) VALUES (
            1, 'F', 1, 'F-2026-000001', 'full',
            'Amara Diallo', 'X1234567L', 'Madrid', 'Cliente Uno',
            'USD', 'general_vat', 520, 500, 20, 520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
          )
        `)
      ).rejects.toThrow(/invoices_currency_eur/i);

      // Reject rectificative invoice without original_invoice_id
      await expect(
        db.exec(`
          INSERT INTO "invoices" (
            "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type",
            "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
            "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
            "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
          ) VALUES (
            1, 'R', 1, 'R-2026-000001', 'rectificative',
            'Amara Diallo', 'X1234567L', 'Madrid', 'Cliente Uno',
            'general_vat', -520, -500, -20, -520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
          )
        `)
      ).rejects.toThrow(/invoices_rectificative_requires_original/i);

      // Insert valid full invoice for sale_id = 1 and capture its PostgreSQL serial ID
      const insertedFull = await db.query<{ id: number }>(`
        INSERT INTO "invoices" (
          "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type", "status",
          "sale_id", "sale_number_snapshot",
          "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
          "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
          "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
        ) VALUES (
          1, 'F', 1, 'F-2026-000001', 'full', 'issued',
          1, 'RF-2026-000001',
          'Amara Diallo', 'X1234567L', 'Calle de Lavapiés 24, 28012, Madrid', 'Cliente Uno',
          'general_vat', 520, 500, 20, 520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
        )
        RETURNING "id"
      `);
      const fullInvoiceId = insertedFull.rows[0].id;

      // Partial unique index blocks a second full invoice for the same sale_id
      await expect(
        db.exec(`
          INSERT INTO "invoices" (
            "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type", "status",
            "sale_id", "sale_number_snapshot",
            "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
            "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
            "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
          ) VALUES (
            1, 'F', 2, 'F-2026-000002', 'full', 'issued',
            1, 'RF-2026-000001',
            'Amara Diallo', 'X1234567L', 'Calle de Lavapiés 24, 28012, Madrid', 'Cliente Uno',
            'general_vat', 520, 500, 20, 520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
          )
        `)
      ).rejects.toThrow(/invoices_shop_sale_full_uidx|duplicate key/i);

      // Valid rectificative referencing fullInvoiceId AND same sale_id = 1 IS allowed
      await db.query(
        `
        INSERT INTO "invoices" (
          "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type", "status",
          "sale_id", "original_invoice_id", "original_invoice_number", "correction_reason",
          "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
          "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
          "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
        ) VALUES (
          1, 'R', 1, 'R-2026-000001', 'rectificative', 'issued',
          1, $1, 'F-2026-000001', 'Address correction',
          'Amara Diallo', 'X1234567L', 'Calle de Lavapiés 24, 28012, Madrid', 'Cliente Uno',
          'general_vat', -520, -500, -20, -520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
        )
        `,
        [fullInvoiceId]
      );

      // Foreign key rejects rectificative pointing to non-existent original_invoice_id
      await expect(
        db.exec(`
          INSERT INTO "invoices" (
            "shop_id", "invoice_series", "sequence_number", "invoice_number", "invoice_type",
            "original_invoice_id", "correction_reason",
            "seller_legal_name", "seller_tax_id", "seller_address", "customer_legal_name",
            "tax_regime_snapshot", "subtotal_cents", "taxable_base_cents",
            "total_vat_cents", "total_payable_cents", "vat_breakdown", "lines", "verifactu_metadata"
          ) VALUES (
            1, 'R', 2, 'R-2026-000002', 'rectificative',
            9999, 'Broken FK',
            'Amara Diallo', 'X1234567L', 'Madrid', 'Cliente Uno',
            'general_vat', -520, -500, -20, -520, '[]'::jsonb, '[]'::jsonb, '{"status":"inactive_phase_01"}'::jsonb
          )
        `)
      ).rejects.toThrow(/invoices_original_invoice_id_fkey|foreign key/i);

      // Immutability trigger blocks UPDATE on issued invoice
      await expect(
        db.query(`UPDATE "invoices" SET "total_payable_cents" = 999 WHERE "id" = $1`, [
          fullInvoiceId,
        ])
      ).rejects.toThrow(/immutable/i);

      // Immutability trigger blocks DELETE on issued invoice
      await expect(
        db.query(`DELETE FROM "invoices" WHERE "id" = $1`, [fullInvoiceId])
      ).rejects.toThrow(/immutable/i);
    } finally {
      await db.close();
    }
  }, 20000);

  it('enforces PostgreSQL supplier_purchase_items explicit recargo, arithmetic reconciliation, variance cap, and safe rollback/re-apply', async () => {
    const db = await createSeededPrePhase01Db();
    try {
      await db.exec(migration0001Sql);

      // Insert a pre-Phase 01A supplier purchase & item BEFORE running 0002 to verify safe backfill
      await db.exec(`
        INSERT INTO "supplier_purchases" (
          "shop_id", "supplier_id", "supplier_name", "supplier_tax_id", "supplier_invoice_number",
          "invoice_date", "taxable_base_cents", "total_vat_cents", "total_recargo_cents", "total_cost_cents"
        ) VALUES (
          1, 1, 'Distribuciones Iberia SL', 'B12345678', 'FAC-PRE-01A',
          now(), 10000, 1000, 140, 11140
        );

        INSERT INTO "supplier_purchase_items" (
          "purchase_id", "description", "quantity", "unit_cost_cents",
          "taxable_base_cents", "vat_rate_bps", "vat_cents",
          "recargo_applicable", "recargo_rate_bps", "recargo_cents", "line_total_cents"
        ) VALUES (
          1, 'Existing Harina 25kg', 10, 1000,
          10000, 1000, 1000,
          true, 140, 140, 11140
        );
      `);

      // Apply 0002 on top of existing supplier purchase record
      await db.exec(migration0002Sql);

      // Verify existing record was backfilled cleanly with 0 variance
      const backfilled = await db.query<{
        calculated_vat_cents: number;
        calculated_recargo_cents: number;
        calculated_line_total_cents: number;
        reconciliation_variance_cents: number;
      }>(
        `SELECT "calculated_vat_cents", "calculated_recargo_cents", "calculated_line_total_cents", "reconciliation_variance_cents"
         FROM "supplier_purchase_items" WHERE "purchase_id" = 1`
      );
      expect(backfilled.rows).toEqual([
        {
          calculated_vat_cents: 1000,
          calculated_recargo_cents: 140,
          calculated_line_total_cents: 11140,
          reconciliation_variance_cents: 0,
        },
      ]);

      // Omitting recargo_applicable MUST fail (silent default dropped in 0002)
      await expect(
        db.exec(`
          INSERT INTO "supplier_purchase_items" (
            "purchase_id", "description", "quantity", "unit_cost_cents",
            "taxable_base_cents", "vat_rate_bps", "vat_cents",
            "recargo_rate_bps", "recargo_cents", "line_total_cents"
          ) VALUES (
            1, 'Missing recargo flag', 1, 1000, 1000, 1000, 100, 0, 0, 1100
          )
        `)
      ).rejects.toThrow(/recargo_applicable|not-null/i);

      // recargo_applicable = true with recargo_rate_bps = 0 MUST fail CHECK
      await expect(
        db.exec(`
          INSERT INTO "supplier_purchase_items" (
            "purchase_id", "description", "quantity", "unit_cost_cents",
            "taxable_base_cents", "vat_rate_bps", "vat_cents",
            "recargo_applicable", "recargo_rate_bps", "recargo_cents", "line_total_cents"
          ) VALUES (
            1, 'Bad recargo true with 0 rate', 1, 1000, 1000, 1000, 100, true, 0, 0, 1100
          )
        `)
      ).rejects.toThrow(/supplier_purchase_items_recargo_consistency/i);

      // line_total_cents != base + vat + recargo MUST fail CHECK
      await expect(
        db.exec(`
          INSERT INTO "supplier_purchase_items" (
            "purchase_id", "description", "quantity", "unit_cost_cents",
            "taxable_base_cents", "vat_rate_bps", "vat_cents",
            "recargo_applicable", "recargo_rate_bps", "recargo_cents", "line_total_cents"
          ) VALUES (
            1, 'Bad total', 1, 1000, 1000, 1000, 100, false, 0, 0, 1105
          )
        `)
      ).rejects.toThrow(/supplier_purchase_items_total_reconciles/i);

      // Variance beyond ±4 cents MUST fail CHECK
      await expect(
        db.exec(`
          INSERT INTO "supplier_purchase_items" (
            "purchase_id", "description", "quantity", "unit_cost_cents",
            "taxable_base_cents", "vat_rate_bps", "vat_cents",
            "recargo_applicable", "recargo_rate_bps", "recargo_cents", "line_total_cents",
            "calculated_vat_cents", "calculated_recargo_cents", "calculated_line_total_cents", "reconciliation_variance_cents"
          ) VALUES (
            1, 'Excessive variance', 1, 1000, 1000, 1000, 105, false, 0, 0, 1105,
            100, 0, 1100, 5
          )
        `)
      ).rejects.toThrow(/supplier_purchase_items_variance_bounded/i);

      // Valid ±0.01 EUR printed rounding variance succeeds and persists both printed & calculated values
      await db.exec(`
        INSERT INTO "supplier_purchase_items" (
          "purchase_id", "description", "quantity", "unit_cost_cents",
          "taxable_base_cents", "vat_rate_bps", "vat_cents",
          "recargo_applicable", "recargo_rate_bps", "recargo_cents", "line_total_cents",
          "calculated_vat_cents", "calculated_recargo_cents", "calculated_line_total_cents", "reconciliation_variance_cents"
        ) VALUES (
          1, 'Reconciled +0.01 EUR item', 1, 1000, 1000, 1000, 101, false, 0, 0, 1101,
          100, 0, 1100, 1
        )
      `);

      // Verify documented Phase 01A rollback SQL preserves all existing data and allows clean re-application
      await db.exec(`
        DROP TRIGGER IF EXISTS "invoices_prevent_mutation_trigger" ON "invoices";
        DROP FUNCTION IF EXISTS prevent_issued_invoice_mutation();
        DROP INDEX IF EXISTS "invoices_shop_sale_full_uidx";
        ALTER TABLE "invoices"
          DROP CONSTRAINT IF EXISTS "invoices_original_invoice_id_fkey",
          DROP CONSTRAINT IF EXISTS "invoices_rectificative_requires_original",
          DROP CONSTRAINT IF EXISTS "invoices_currency_eur";
        ALTER TABLE "supplier_purchase_items"
          DROP CONSTRAINT IF EXISTS "supplier_purchase_items_recargo_consistency",
          DROP CONSTRAINT IF EXISTS "supplier_purchase_items_total_reconciles",
          DROP CONSTRAINT IF EXISTS "supplier_purchase_items_variance_bounded",
          DROP COLUMN IF EXISTS "calculated_vat_cents",
          DROP COLUMN IF EXISTS "calculated_recargo_cents",
          DROP COLUMN IF EXISTS "calculated_line_total_cents",
          DROP COLUMN IF EXISTS "reconciliation_variance_cents";
        ALTER TABLE "shop_tax_configurations"
          DROP CONSTRAINT IF EXISTS "shop_tax_verifactu_phase01_disabled";
      `);

      const remainingItems = await db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "supplier_purchase_items"`
      );
      expect(remainingItems.rows[0].count).toBe('2');

      // Re-apply 0002 after rollback succeeds cleanly
      await db.exec(migration0002Sql);
      const reapplied = await db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "supplier_purchase_items" WHERE "calculated_line_total_cents" > 0`
      );
      expect(reapplied.rows[0].count).toBe('2');
    } finally {
      await db.close();
    }
  }, 20000);

  it('matches src/db/schema.ts table and column definitions across all Phase 01 / 01A tables and supports Drizzle ORM queries', async () => {
    const { drizzle } = await import('drizzle-orm/pglite');
    const schema = await import('../src/db/schema.ts');
    const { getTableConfig } = await import('drizzle-orm/pg-core');

    const db = await createSeededPrePhase01Db();
    try {
      await db.exec(migration0001Sql);
      await db.exec(migration0002Sql);

      // Verify every column declared in src/db/schema.ts for the 7 Phase 01 tables exists in migrated PostgreSQL
      const phase01Tables = [
        schema.shopTaxConfigurations,
        schema.taxConfigurationHistory,
        schema.productTaxOverrides,
        schema.invoiceSequences,
        schema.invoices,
        schema.supplierPurchases,
        schema.supplierPurchaseItems,
      ];

      for (const tbl of phase01Tables) {
        const cfg = getTableConfig(tbl);
        const colRes = await db.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
          [cfg.name]
        );
        const actualCols = new Set(colRes.rows.map((r) => r.column_name));
        for (const col of cfg.columns) {
          expect(
            actualCols.has(col.name),
            `Expected column ${cfg.name}.${col.name} from src/db/schema.ts to exist after migrations 0001+0002`
          ).toBe(true);
        }
      }

      // Verify Drizzle ORM queries execute cleanly against migrated PostgreSQL tables
      const orm = drizzle(db, { schema });
      const [insertedCfg] = await orm
        .insert(schema.shopTaxConfigurations)
        .values({ shopId: 1 })
        .returning();
      expect(insertedCfg.regime).toBe('not_confirmed');
      expect(insertedCfg.liveCheckoutTaxEnabled).toBe(false);
      expect(insertedCfg.invoicingEnabled).toBe(false);
      expect(insertedCfg.verifactuEnabled).toBe(false);

      // Verify PL/pgSQL trigger exists in pg_trigger (which drizzle-kit push alone would NOT create)
      const trigRes = await db.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger WHERE tgname = 'invoices_prevent_mutation_trigger' AND NOT tgisinternal`
      );
      expect(trigRes.rows).toHaveLength(1);
    } finally {
      await db.close();
    }
  }, 20000);
});


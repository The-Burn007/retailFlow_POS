import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration0001Sql = readFileSync(
  resolve(process.cwd(), 'drizzle/0001_spanish_vat_phase01.sql'),
  'utf8'
);
const migration0002Sql = readFileSync(
  resolve(process.cwd(), 'drizzle/0002_spanish_vat_phase01a_hardening.sql'),
  'utf8'
);
const schemaTs = readFileSync(resolve(process.cwd(), 'src/db/schema.ts'), 'utf8');

describe('Spanish VAT Phase 01 & 01A PostgreSQL migration & schema static safety', () => {
  it('defines all 7 new Phase 01 tables and extends categories & suppliers additively', () => {
    const requiredTables = [
      'shop_tax_configurations',
      'tax_configuration_history',
      'product_tax_overrides',
      'invoice_sequences',
      'invoices',
      'supplier_purchases',
      'supplier_purchase_items',
    ];
    for (const table of requiredTables) {
      expect(migration0001Sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
    expect(migration0001Sql).toContain('ALTER TABLE "categories"');
    expect(migration0001Sql).toContain('ALTER TABLE "suppliers"');
  });

  it('enforces safe inactive defaults and Phase 01A database-level CHECK & trigger invariants', () => {
    expect(migration0001Sql).toContain("DEFAULT 'not_confirmed'");
    expect(migration0001Sql).toContain('"live_checkout_tax_enabled" boolean NOT NULL DEFAULT false');
    expect(migration0001Sql).toContain('"invoicing_enabled" boolean NOT NULL DEFAULT false');
    expect(migration0001Sql).toContain('"verifactu_enabled" boolean NOT NULL DEFAULT false');
    expect(migration0001Sql).toContain("DEFAULT 'unclassified'");
    expect(migration0001Sql).toContain("DEFAULT 'unverified'");
    expect(migration0001Sql).toContain('categories_vat_rate_bps_range');
    expect(migration0001Sql).toContain('categories_recargo_rate_bps_range');
    expect(migration0001Sql).toContain('product_tax_override_vat_bps_range');

    // Phase 01A hardening checks
    expect(migration0002Sql).toContain('shop_tax_unconfirmed_cannot_enable_live');
    expect(migration0002Sql).toContain('shop_tax_verifactu_phase01_disabled');
    expect(migration0002Sql).toContain('invoices_original_invoice_id_fkey');
    expect(migration0002Sql).toContain('invoices_rectificative_requires_original');
    expect(migration0002Sql).toContain('invoices_currency_eur');
    expect(migration0002Sql).toContain('invoices_shop_sale_full_uidx');
    expect(migration0002Sql).toContain('invoices_prevent_mutation_trigger');
    expect(migration0002Sql).toContain('ALTER COLUMN "recargo_applicable" DROP DEFAULT');
    expect(migration0002Sql).toContain('supplier_purchase_items_recargo_consistency');
    expect(migration0002Sql).toContain('supplier_purchase_items_total_reconciles');
    expect(migration0002Sql).toContain('supplier_purchase_items_variance_bounded');
  });

  it('contains sequential invoice numbering uniqueness and supplier invoice deduplication indexes', () => {
    expect(migration0001Sql).toContain('invoice_sequences_shop_series_uidx');
    expect(migration0001Sql).toContain('invoices_shop_number_uidx');
    expect(migration0001Sql).toContain('invoices_shop_series_seq_uidx');
    expect(migration0001Sql).toContain('supplier_purchases_shop_supplier_inv_uidx');
  });

  it('contains ZERO import, customs, duty, freight, insurance, or foreign-exchange columns', () => {
    const forbiddenTokens = [
      'customs_duty',
      'import_duty',
      'customs_agent',
      'freight_cost',
      'freight_cents',
      'shipping_insurance',
      'exchange_rate',
      'fx_rate',
      'landed_cost',
      'incoterms',
      'hs_code',
      'tariff_code',
    ];
    const lowerSql01 = migration0001Sql.toLowerCase();
    const lowerSql02 = migration0002Sql.toLowerCase();
    const lowerSchema = schemaTs.toLowerCase();
    for (const token of forbiddenTokens) {
      expect(lowerSql01).not.toContain(token);
      expect(lowerSql02).not.toContain(token);
      expect(lowerSchema).not.toContain(token);
    }
  });
});

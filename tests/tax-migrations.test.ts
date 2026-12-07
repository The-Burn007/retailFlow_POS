import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationSql = readFileSync(
  resolve(process.cwd(), 'drizzle/0001_spanish_vat_phase01.sql'),
  'utf8'
);
const schemaTs = readFileSync(resolve(process.cwd(), 'src/db/schema.ts'), 'utf8');

describe('Spanish VAT Phase 01 PostgreSQL migration & schema safety', () => {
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
      expect(migrationSql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
    expect(migrationSql).toContain('ALTER TABLE "categories"');
    expect(migrationSql).toContain('ALTER TABLE "suppliers"');
  });

  it('enforces safe inactive defaults and database-level CHECK invariants', () => {
    expect(migrationSql).toContain("DEFAULT 'not_confirmed'");
    expect(migrationSql).toContain('"live_checkout_tax_enabled" boolean NOT NULL DEFAULT false');
    expect(migrationSql).toContain('"invoicing_enabled" boolean NOT NULL DEFAULT false');
    expect(migrationSql).toContain('"verifactu_enabled" boolean NOT NULL DEFAULT false');
    expect(migrationSql).toContain("DEFAULT 'unclassified'");
    expect(migrationSql).toContain("DEFAULT 'unverified'");
    expect(migrationSql).toContain('shop_tax_unconfirmed_cannot_enable_live');
    expect(migrationSql).toContain('"regime" <> \'not_confirmed\' OR "live_checkout_tax_enabled" = false');
    expect(migrationSql).toContain('categories_vat_rate_bps_range');
    expect(migrationSql).toContain('categories_recargo_rate_bps_range');
    expect(migrationSql).toContain('product_tax_override_vat_bps_range');
  });

  it('contains sequential invoice numbering uniqueness and supplier invoice deduplication indexes', () => {
    expect(migrationSql).toContain('invoice_sequences_shop_series_uidx');
    expect(migrationSql).toContain('invoices_shop_number_uidx');
    expect(migrationSql).toContain('invoices_shop_series_seq_uidx');
    expect(migrationSql).toContain('supplier_purchases_shop_supplier_inv_uidx');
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
    const lowerSql = migrationSql.toLowerCase();
    const lowerSchema = schemaTs.toLowerCase();
    for (const token of forbiddenTokens) {
      expect(lowerSql).not.toContain(token);
      expect(lowerSchema).not.toContain(token);
    }
  });
});

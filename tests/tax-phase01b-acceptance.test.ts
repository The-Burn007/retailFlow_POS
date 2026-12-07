import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApiApp } from '../src/server/app.ts';
import { PaymentAdapterRegistry } from '../src/server/payment-adapters.ts';
import { createInMemoryRepos } from './helpers/in-memory-repos.ts';
import {
  calculateAmountTaxBreakdown,
  calculateProportionalRefundLineCents,
  calculateRefundTaxFromSaleSnapshot,
  calculateSaleTax,
  resolveProductTaxClassification,
} from '../src/shared/tax-engine.ts';
import { INITIAL_SPANISH_CATEGORIES, type SaleTaxSnapshot } from '../src/shared/tax-types.ts';
import { createNodeSqliteStorageAdapter } from '../src/lib/offline/sqlite-node-driver.ts';
import { processOfflineQueue } from '../src/lib/offline/queue-dispatcher.ts';
import {
  computeOfflineSaleIntegritySeal,
  createDeviceIdentity,
  verifyOfflineSaleIntegritySeal,
} from '../src/lib/offline/local-security.ts';
import type { OfflineCashSaleRecord, SyncOperationAck } from '../src/shared/types.ts';

const activeApps: FastifyInstance[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeApps.length > 0) {
    const app = activeApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function bootstrapAuditEnv() {
  const { repos } = createInMemoryRepos();
  const paymentAdapters = new PaymentAdapterRegistry({
    includeDevSimulator: true,
    allowSimulatorInProd: true,
  });
  const app = await createApiApp({ repos, paymentAdapters });
  activeApps.push(app);

  // Setup OWNER
  const ownerRes = await app.inject({
    method: 'POST',
    url: '/api/auth/setup-owner',
    payload: {
      displayName: 'Amara Diallo',
      email: 'owner.audit@tienda-africana.es',
      password: 'OwnerPassword123',
      shopName: 'Tienda Africana Madrid',
      preferredLocale: 'es',
    },
  });
  expect(ownerRes.statusCode).toBe(201);
  const ownerToken = ownerRes.json().token as string;

  const terminalsRes = await app.inject({
    method: 'GET',
    url: '/api/terminals',
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  const terminalId = terminalsRes.json()[0].id as number;

  // Create MANAGER
  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Lucia Manager',
      email: 'manager.audit@tienda-africana.es',
      role: 'manager',
      preferredLocale: 'es',
      temporaryPassword: 'ManagerTemp123',
    },
  });
  const managerLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'manager.audit@tienda-africana.es',
      password: 'ManagerTemp123',
      terminalCode: 'TERM-01',
    },
  });
  const managerToken = managerLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${managerToken}` },
    payload: { currentPassword: 'ManagerTemp123', newPassword: 'ManagerPassword123' },
  });

  // Create CASHIER
  await app.inject({
    method: 'POST',
    url: '/api/staff',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      displayName: 'Diego Cashier',
      email: 'cashier.audit@tienda-africana.es',
      role: 'cashier',
      preferredLocale: 'es',
      temporaryPassword: 'CashierTemp123',
    },
  });
  const cashierLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: {
      email: 'cashier.audit@tienda-africana.es',
      password: 'CashierTemp123',
      terminalCode: 'TERM-01',
    },
  });
  const cashierToken = cashierLogin.json().token as string;
  await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { authorization: `Bearer ${cashierToken}` },
    payload: { currentPassword: 'CashierTemp123', newPassword: 'CashierPassword123' },
  });

  return { app, repos, ownerToken, managerToken, cashierToken, terminalId };
}

async function createSyntheticProduct(
  app: FastifyInstance,
  ownerToken: string,
  params: {
    sku: string;
    name: string;
    category: string;
    categoryId: number;
    unitPriceCents: number;
    stockQuantity?: number;
  }
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/products',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: {
      sku: params.sku,
      name: params.name,
      category: params.category,
      categoryId: params.categoryId,
      unitPriceCents: params.unitPriceCents,
      purchasePriceCents: Math.floor(params.unitPriceCents * 0.6),
      stockQuantity: params.stockQuantity ?? 40,
      lowStockThreshold: 5,
      isActive: true,
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: number; sku: string; name: string; unitPriceCents: number; stockQuantity: number; categoryId: number };
}

// =============================================================================
// AREA 1: Category Configuration Acceptance Tests
// =============================================================================
describe('Phase 01B — Area 1: Category configuration acceptance tests', () => {
  it('seeds all 7 initial categories unclassified/unverified, blocks silent default VAT rates, enforces override precedence, effective dates, audit history, and unclassified warnings', async () => {
    const { app, ownerToken } = await bootstrapAuditEnv();

    // 1. Seed all 7 initial Spanish retail categories
    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(seedRes.statusCode).toBe(201);
    const seededCategories = seedRes.json().categories as Array<{
      id: number;
      name: string;
      taxTreatment: string;
      vatRateBps: number | null;
      recargoRateBps: number | null;
      taxVerificationStatus: string;
    }>;

    // Verify all 7 exact initial categories exist and NONE silently received a default VAT rate
    for (const def of INITIAL_SPANISH_CATEGORIES) {
      const cat = seededCategories.find((c) => c.name === def.name);
      expect(cat, `Missing initial category ${def.name}`).toBeDefined();
      expect(cat!.taxTreatment).toBe('unclassified');
      expect(cat!.vatRateBps).toBeNull();
      expect(cat!.recargoRateBps).toBeNull();
      expect(cat!.taxVerificationStatus).toBe('unverified');
    }

    const freshCat = seededCategories.find((c) => c.name === 'Fresh Food')!;
    const hairCat = seededCategories.find((c) => c.name === 'Hair Products and Extensions')!;
    const dryCat = seededCategories.find((c) => c.name === 'Packaged Food')!;

    // 2. Confirm a category CANNOT silently receive a default VAT rate or be verified while unclassified
    const badVerifyUnclassified = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'unclassified',
        vatRateBps: null,
        recargoRateBps: null,
        taxVerificationStatus: 'verified',
      },
    });
    expect(badVerifyUnclassified.statusCode).toBe(400);

    const badMissingRate = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: null,
        recargoRateBps: null,
        taxVerificationStatus: 'verified',
      },
    });
    expect(badMissingRate.statusCode).toBe(400);

    // Invalid effective date range (effectiveTo < effectiveFrom) MUST be rejected
    const badRange = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'super_reduced',
        vatRateBps: 400,
        recargoRateBps: 50,
        taxEffectiveFrom: '2026-06-01T00:00:00.000Z',
        taxEffectiveTo: '2026-05-01T00:00:00.000Z',
        taxVerificationStatus: 'verified',
      },
    });
    expect(badRange.statusCode).toBe(400);

    // 3. Configure category-level VAT on Fresh Food (4%) and Dry Goods (10%); leave Hair & Cosmetics unclassified
    const cfgFresh = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'super_reduced',
        vatRateBps: 400,
        recargoRateBps: 50,
        taxEffectiveFrom: '2026-01-01T00:00:00.000Z',
        taxEffectiveTo: null,
        taxVerificationStatus: 'verified',
        reason: 'Verified with asesor fiscal — basic fresh produce 4%',
      },
    });
    expect(cfgFresh.statusCode).toBe(200);
    expect(cfgFresh.json().vatRateBps).toBe(400);
    expect(cfgFresh.json().taxVerificationStatus).toBe('verified');

    const cfgDry = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${dryCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxEffectiveFrom: '2026-01-01T00:00:00.000Z',
        taxVerificationStatus: 'verified',
        reason: 'Verified with asesor fiscal — packaged dry staples 10%',
      },
    });
    expect(cfgDry.statusCode).toBe(200);

    // 4. Create synthetic products in verified and unclassified categories
    const plantain = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-PLANTAIN',
      name: 'Fresh Plantain 1kg',
      category: freshCat.name,
      categoryId: freshCat.id,
      unitPriceCents: 416,
    });
    const specialtySpice = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-SPICE',
      name: 'Specialty Spice Blend (Override 21%)',
      category: dryCat.name,
      categoryId: dryCat.id,
      unitPriceCents: 1210,
    });
    const sheaButter = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-SHEA',
      name: 'Unclassified Shea Butter',
      category: hairCat.name,
      categoryId: hairCat.id,
      unitPriceCents: 890,
    });

    // 5. Add product-specific override with effective dates on specialtySpice (21% instead of Dry Goods 10%)
    const ovRes = await app.inject({
      method: 'PUT',
      url: `/api/tax/product-overrides/${specialtySpice.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        effectiveFrom: '2026-03-01T00:00:00.000Z',
        effectiveTo: '2026-09-30T23:59:59.000Z',
        isActive: true,
        verificationStatus: 'verified',
        reason: 'Product-specific 21% override during seasonal packaging',
      },
    });
    expect(ovRes.statusCode).toBe(200);
    expect(ovRes.json().vatRateBps).toBe(2100);

    // 6. Verify override precedence inside effective window via isolated preview
    const previewInside = await app.inject({
      method: 'POST',
      url: '/api/tax/preview',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        priceInputMode: 'vat_inclusive',
        asOfDate: '2026-06-15T12:00:00.000Z',
        lines: [
          { productId: plantain.id, quantity: 1 },
          { productId: specialtySpice.id, quantity: 1 },
        ],
      },
    });
    expect(previewInside.statusCode).toBe(200);
    const snapInside = previewInside.json() as SaleTaxSnapshot;
    expect(snapInside.lines[0].classificationSource).toBe('category');
    expect(snapInside.lines[0].vatRateBps).toBe(400);
    expect(snapInside.lines[1].classificationSource).toBe('product_override');
    expect(snapInside.lines[1].vatRateBps).toBe(2100);

    // 7. Verify effective date boundary: BEFORE effectiveFrom and AFTER effectiveTo fall back to category (10%)
    const previewBefore = await app.inject({
      method: 'POST',
      url: '/api/tax/preview',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        priceInputMode: 'vat_inclusive',
        asOfDate: '2026-02-15T12:00:00.000Z',
        lines: [{ productId: specialtySpice.id, quantity: 1 }],
      },
    });
    expect(previewBefore.statusCode).toBe(200);
    expect(previewBefore.json().lines[0].classificationSource).toBe('category');
    expect(previewBefore.json().lines[0].vatRateBps).toBe(1000);

    const previewAfter = await app.inject({
      method: 'POST',
      url: '/api/tax/preview',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        priceInputMode: 'vat_inclusive',
        asOfDate: '2026-10-15T12:00:00.000Z',
        lines: [{ productId: specialtySpice.id, quantity: 1 }],
      },
    });
    expect(previewAfter.statusCode).toBe(200);
    expect(previewAfter.json().lines[0].classificationSource).toBe('category');
    expect(previewAfter.json().lines[0].vatRateBps).toBe(1000);

    // 8. Verify active UNVERIFIED override blocks calculation rather than silently falling back to category
    const unverifiedResolution = resolveProductTaxClassification({
      product: {
        id: specialtySpice.id,
        name: specialtySpice.name,
        categoryId: dryCat.id,
        category: dryCat.name,
      },
      category: {
        id: dryCat.id,
        name: dryCat.name,
        isActive: true,
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxEffectiveFrom: null,
        taxEffectiveTo: null,
        taxVerificationStatus: 'verified',
      },
      productOverride: {
        id: 99,
        shopId: 1,
        productId: specialtySpice.id,
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isActive: true,
        verificationStatus: 'unverified',
        reason: 'Pending fiscal confirmation',
        updatedByStaffId: 1,
        updatedByEmail: 'owner.audit@tienda-africana.es',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      asOfIso: '2026-06-15T12:00:00.000Z',
    });
    expect(unverifiedResolution.verified).toBe(false);
    expect(unverifiedResolution.rejectionReason).toMatch(/unverified/i);

    // 9. Verify unclassified product blocks tax calculation preview (never defaults to 21%)
    const previewUnclassified = await app.inject({
      method: 'POST',
      url: '/api/tax/preview',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        priceInputMode: 'vat_inclusive',
        lines: [{ productId: sheaButter.id, quantity: 1 }],
      },
    });
    expect(previewUnclassified.statusCode).toBe(422);
    expect(previewUnclassified.json().code).toBe('UNVERIFIED_PRODUCT_TAX');

    // 10. Verify unclassified product warnings surface in /api/reports/tax
    const reportRes = await app.inject({
      method: 'GET',
      url: '/api/reports/tax',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const report = reportRes.json();
    expect(report.summary.unclassifiedProductsCount).toBeGreaterThanOrEqual(1);
    expect(report.summary.unverifiedCategoriesCount).toBeGreaterThanOrEqual(5);
    expect(report.unclassifiedProducts.some((p: { sku: string }) => p.sku === 'SYN-SHEA')).toBe(true);

    // 11. Delete override & confirm complete audit history trail
    const delOv = await app.inject({
      method: 'DELETE',
      url: `/api/tax/product-overrides/${specialtySpice.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(delOv.statusCode).toBe(204);

    const historyRes = await app.inject({
      method: 'GET',
      url: '/api/tax/history',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(historyRes.statusCode).toBe(200);
    const history = historyRes.json() as Array<{ changeType: string; actorEmail: string }>;
    const types = history.map((h) => h.changeType);
    expect(types).toContain('category_tax');
    expect(types).toContain('product_override_upsert');
    expect(types).toContain('product_override_delete');
    expect(history.every((h) => h.actorEmail === 'owner.audit@tienda-africana.es')).toBe(true);
  });
});

// =============================================================================
// AREA 2: Calculation Acceptance Tests
// =============================================================================
describe('Phase 01B — Area 2: Calculation acceptance tests', () => {
  it('computes VAT-inclusive and VAT-exclusive accurately at 4%, 10%, 21%, mixed baskets, discounts, quantities, and rounding invariants', () => {
    // 1. VAT-inclusive & VAT-exclusive at 4%, 10%, 21%
    const cases: Array<{
      mode: 'vat_inclusive' | 'vat_exclusive';
      treatment: 'super_reduced' | 'reduced' | 'standard';
      amount: number;
      vatBps: number;
      base: number;
      vat: number;
      total: number;
    }> = [
      { mode: 'vat_inclusive', treatment: 'super_reduced', amount: 1040, vatBps: 400, base: 1000, vat: 40, total: 1040 },
      { mode: 'vat_inclusive', treatment: 'reduced', amount: 1100, vatBps: 1000, base: 1000, vat: 100, total: 1100 },
      { mode: 'vat_inclusive', treatment: 'standard', amount: 1210, vatBps: 2100, base: 1000, vat: 210, total: 1210 },
      { mode: 'vat_exclusive', treatment: 'super_reduced', amount: 1000, vatBps: 400, base: 1000, vat: 40, total: 1040 },
      { mode: 'vat_exclusive', treatment: 'reduced', amount: 1000, vatBps: 1000, base: 1000, vat: 100, total: 1100 },
      { mode: 'vat_exclusive', treatment: 'standard', amount: 1000, vatBps: 2100, base: 1000, vat: 210, total: 1210 },
    ];
    for (const c of cases) {
      const res = calculateAmountTaxBreakdown({
        amountCents: c.amount,
        taxTreatment: c.treatment,
        vatRateBps: c.vatBps,
        recargoRateBps: 0,
        priceInputMode: c.mode,
      });
      expect(res.taxableBaseCents).toBe(c.base);
      expect(res.vatCents).toBe(c.vat);
      expect(res.totalCents).toBe(c.total);
      expect(res.taxableBaseCents + res.vatCents + res.recargoCents).toBe(res.totalCents);
    }

    // 2. Mixed-rate basket (4% + 10% + 21%) with multi-unit quantities, line discounts, AND cart discount
    const mixed = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_inclusive',
      cartDiscountCents: 300,
      lines: [
        {
          productId: 1,
          quantity: 3,
          unitPriceCents: 416, // 1248 gross
          lineDiscountCents: 48, // 1200 after line discount
          classification: {
            productId: 1,
            source: 'category',
            verified: true,
            taxTreatment: 'super_reduced',
            vatRateBps: 400,
            recargoRateBps: 50,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 1,
            categoryName: 'Fresh Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
        {
          productId: 2,
          quantity: 2,
          unitPriceCents: 550, // 1100 gross
          lineDiscountCents: 0,
          classification: {
            productId: 2,
            source: 'category',
            verified: true,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 2,
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
        {
          productId: 3,
          quantity: 4,
          unitPriceCents: 303, // 1212 gross
          lineDiscountCents: 12, // 1200 after line discount
          classification: {
            productId: 3,
            source: 'category',
            verified: true,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 3,
            categoryName: 'Household and Cleaning Products',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    expect(mixed.breakdownByRate).toHaveLength(3);
    expect(mixed.grossTotalCents).toBe(1248 + 1100 + 1212);
    expect(mixed.totalDiscountCents).toBe(48 + 12 + 300);
    expect(mixed.totalPayableCents).toBe(mixed.grossTotalCents - mixed.totalDiscountCents);
    expect(mixed.taxableBaseCents + mixed.totalVatCents + mixed.totalRecargoCents).toBe(
      mixed.totalPayableCents
    );

    // 3. Defect #2 regression: recargo rounding invariant in calculateRefundTaxFromSaleSnapshot
    const saleWithRecargo = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_exclusive',
      includeRecargoOnSale: true,
      lines: [
        {
          productId: 10,
          quantity: 3,
          unitPriceCents: 1, // extreme low-cent edge case with recargo
          classification: {
            productId: 10,
            source: 'category',
            verified: true,
            taxTreatment: 'super_reduced',
            vatRateBps: 400,
            recargoRateBps: 50,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 1,
            categoryName: 'Fresh Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });
    const partialRecargoRefund = calculateRefundTaxFromSaleSnapshot({
      originalSaleId: 50,
      originalSnapshot: saleWithRecargo,
      refundLines: [{ productId: 10, quantity: 1 }],
    });
    expect(partialRecargoRefund.taxableBaseCents).toBeGreaterThanOrEqual(0);
    expect(partialRecargoRefund.totalVatCents).toBeGreaterThanOrEqual(0);
    expect(partialRecargoRefund.totalRecargoCents).toBeGreaterThanOrEqual(0);
    expect(
      partialRecargoRefund.taxableBaseCents +
        partialRecargoRefund.totalVatCents +
        partialRecargoRefund.totalRecargoCents
    ).toBe(partialRecargoRefund.totalRefundCents);

    // 4. Sequential partial refund cent-remainder absorption (1000c / 3 units = 333 + 333 + 334 = 1000)
    const r1 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 1000,
      originalQuantity: 3,
      alreadyRefundedLineCents: 0,
      remainingQuantity: 3,
      refundQuantity: 1,
    });
    const r2 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 1000,
      originalQuantity: 3,
      alreadyRefundedLineCents: r1,
      remainingQuantity: 2,
      refundQuantity: 1,
    });
    const r3 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 1000,
      originalQuantity: 3,
      alreadyRefundedLineCents: r1 + r2,
      remainingQuantity: 1,
      refundQuantity: 1,
    });
    expect([r1, r2, r3]).toEqual([333, 333, 334]);
    expect(r1 + r2 + r3).toBe(1000);
  });

  it('guarantees strict isolation from live checkout while regime is not_confirmed, and preserves VAT-exclusive full/partial refunds and historical rate immutability once enabled in synthetic tests', async () => {
    const { app, ownerToken, terminalId } = await bootstrapAuditEnv();

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const householdCat = cats.find((c) => c.name === 'Household and Cleaning Products')!;

    // Verify category to 21%, while shop regime stays NOT CONFIRMED
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${householdCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        taxVerificationStatus: 'verified',
      },
    });

    const prod = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-POT',
      name: 'Cooking Pot',
      category: householdCat.name,
      categoryId: householdCat.id,
      unitPriceCents: 1000, // €10.00
    });

    // 1. Live checkout MUST remain completely isolated (zero VAT snapshot, subtotal == total) while not_confirmed
    const isolatedDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'iso-sale-001',
        terminalId,
        items: [{ productId: prod.id, quantity: 2 }],
      },
    });
    expect(isolatedDraft.statusCode).toBe(201);
    const isoSale = isolatedDraft.json().sale;
    expect(isoSale.subtotalCents).toBe(2000);
    expect(isoSale.totalCents).toBe(2000);
    expect(isoSale.financialBreakdownSnapshot).toBeNull();
    expect(isoSale.items[0].taxAllocationSnapshot).toBeNull();

    // 2. Enable synthetic VAT-exclusive live checkout to verify Defect #1 fix (VAT-exclusive refunds) & historical rate immutability
    const enableVatExcl = await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        regime: 'general_vat',
        priceInputMode: 'vat_exclusive',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: false,
        confirmFutureTransactions: true,
        reason: 'Synthetic test activation for VAT-exclusive refund verification',
      },
    });
    expect(enableVatExcl.statusCode).toBe(200);

    // Create VAT-exclusive sale: 2 × €10.00 net + 21% VAT = €24.20 (2420c)
    const vatExclDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'vat-excl-sale-001',
        terminalId,
        items: [{ productId: prod.id, quantity: 2 }],
      },
    });
    expect(vatExclDraft.statusCode).toBe(201);
    const vatExclSale = vatExclDraft.json().sale;
    expect(vatExclSale.totalCents).toBe(2420);
    expect(vatExclSale.items[0].lineTotalCents).toBe(2420);
    expect(vatExclSale.financialBreakdownSnapshot.taxableBaseCents).toBe(2000);
    expect(vatExclSale.financialBreakdownSnapshot.totalVatCents).toBe(420);

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${vatExclSale.id}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-vat-excl-001',
        method: 'cash',
        amountCents: 2420,
        cashTenderedCents: 2500,
      },
    });
    expect(payRes.statusCode).toBe(201);
    const completeRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${vatExclSale.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(completeRes.statusCode).toBe(200);
    expect(completeRes.json().sale.status).toBe('completed');

    // Change category rate AFTER sale completes (21% -> 10%) to prove historical rate immutability
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${householdCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxVerificationStatus: 'verified',
        reason: 'Simulated future statutory VAT rate change',
      },
    });

    // Partial refund 1 of 2 units -> MUST refund €12.10 (1210c) at original 21% (1000 base + 210 VAT), NOT 1000c or 10%
    const partRefRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${vatExclSale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'ref-vat-excl-part-1',
        refundMethod: 'cash',
        reason: 'Damaged handle on 1 pot',
        restockItems: true,
        items: [{ saleItemId: vatExclSale.items[0].id, quantity: 1 }],
      },
    });
    expect(partRefRes.statusCode).toBe(201);
    const partRef = partRefRes.json().refund;
    expect(partRef.refundType).toBe('partial');
    expect(partRef.amountCents).toBe(1210);
    expect(partRef.fiscalMetadata.totalRefundCents).toBe(1210);
    expect(partRef.fiscalMetadata.taxableBaseCents).toBe(1000);
    expect(partRef.fiscalMetadata.totalVatCents).toBe(210);

    // Refund remaining 1 unit -> MUST refund €12.10 (1210c) and promote refundType to 'full'!
    const fullRefRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${vatExclSale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'ref-vat-excl-part-2',
        refundMethod: 'cash',
        reason: 'Customer returned second pot',
        restockItems: true,
        items: [{ saleItemId: vatExclSale.items[0].id, quantity: 1 }],
      },
    });
    expect(fullRefRes.statusCode).toBe(201);
    const fullRef = fullRefRes.json().refund;
    expect(fullRef.refundType).toBe('full');
    expect(fullRef.amountCents).toBe(1210);
    expect(fullRef.fiscalMetadata.totalRefundCents).toBe(1210);
    expect(fullRef.fiscalMetadata.totalVatCents).toBe(210);

    // Prior sale's immutable snapshot MUST still show 21%
    const refetchedSale = await app.inject({
      method: 'GET',
      url: `/api/sales/${vatExclSale.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(refetchedSale.json().financialBreakdownSnapshot.totalVatCents).toBe(420);
  });

  it('reconciles multi-step sequential partial refunds on discounted, fractional, and recargo lines to the exact cent and rejects over-quantity refunds', async () => {
    // 1. Discounted 3-unit VAT-inclusive line: 3 × 350c - 50c discount = 1000c (21% VAT => 826c base + 174c VAT)
    const discountedSale = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 101,
          quantity: 3,
          unitPriceCents: 350,
          lineDiscountCents: 50,
          classification: {
            productId: 101,
            source: 'category',
            verified: true,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 1,
            categoryName: 'Household and Cleaning Products',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });
    expect(discountedSale.totalPayableCents).toBe(1000);
    expect(discountedSale.taxableBaseCents).toBe(826);
    expect(discountedSale.totalVatCents).toBe(174);

    // Replay [1, 1, 1] and [2, 1] sequential partial refunds
    for (const sequence of [
      [1, 1, 1],
      [2, 1],
    ]) {
      const prior: number[] = [];
      let sumTotal = 0;
      let sumBase = 0;
      let sumVat = 0;
      let sumRecargo = 0;

      for (const qty of sequence) {
        const step = calculateRefundTaxFromSaleSnapshot({
          originalSaleId: 77,
          originalSnapshot: discountedSale,
          refundLines: [{ productId: 101, saleItemIndex: 0, quantity: qty, priorRefundQuantities: [...prior] }],
        });
        expect(step.taxableBaseCents).toBeGreaterThanOrEqual(0);
        expect(step.totalVatCents).toBeGreaterThanOrEqual(0);
        expect(step.totalRecargoCents).toBeGreaterThanOrEqual(0);
        expect(step.taxableBaseCents + step.totalVatCents + step.totalRecargoCents).toBe(step.totalRefundCents);
        sumTotal += step.totalRefundCents;
        sumBase += step.taxableBaseCents;
        sumVat += step.totalVatCents;
        sumRecargo += step.totalRecargoCents;
        prior.push(qty);
      }

      expect(sumTotal).toBe(discountedSale.totalPayableCents);
      expect(sumBase).toBe(discountedSale.taxableBaseCents);
      expect(sumVat).toBe(discountedSale.totalVatCents);
      expect(sumRecargo).toBe(discountedSale.totalRecargoCents);

      // Exceeding remaining quantity must throw
      expect(() =>
        calculateRefundTaxFromSaleSnapshot({
          originalSaleId: 77,
          originalSnapshot: discountedSale,
          refundLines: [{ productId: 101, saleItemIndex: 0, quantity: 1, priorRefundQuantities: prior }],
        })
      ).toThrow(/exceeds/i);
    }

    // 2. 7-unit fractional basket with cart discount + recargo -> 7 sequential 1-unit refunds reconcile exactly
    const fractionalRecargoSale = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_exclusive',
      includeRecargoOnSale: true,
      cartDiscountCents: 13,
      lines: [
        {
          productId: 202,
          quantity: 7,
          unitPriceCents: 143,
          lineDiscountCents: 5,
          classification: {
            productId: 202,
            source: 'category',
            verified: true,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 2,
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });
    const priorSeven: number[] = [];
    let sevenTotal = 0;
    let sevenBase = 0;
    let sevenVat = 0;
    let sevenRec = 0;
    for (let i = 0; i < 7; i += 1) {
      const step = calculateRefundTaxFromSaleSnapshot({
        originalSaleId: 88,
        originalSnapshot: fractionalRecargoSale,
        refundLines: [{ productId: 202, saleItemIndex: 0, quantity: 1, priorRefundQuantities: [...priorSeven] }],
      });
      expect(step.taxableBaseCents).toBeGreaterThanOrEqual(0);
      expect(step.totalVatCents).toBeGreaterThanOrEqual(0);
      expect(step.totalRecargoCents).toBeGreaterThanOrEqual(0);
      expect(step.taxableBaseCents + step.totalVatCents + step.totalRecargoCents).toBe(step.totalRefundCents);
      sevenTotal += step.totalRefundCents;
      sevenBase += step.taxableBaseCents;
      sevenVat += step.totalVatCents;
      sevenRec += step.totalRecargoCents;
      priorSeven.push(1);
    }
    expect(sevenTotal).toBe(fractionalRecargoSale.totalPayableCents);
    expect(sevenBase).toBe(fractionalRecargoSale.taxableBaseCents);
    expect(sevenVat).toBe(fractionalRecargoSale.totalVatCents);
    expect(sevenRec).toBe(fractionalRecargoSale.totalRecargoCents);

    // 3. Sub-cent fractional guard on calculateProportionalRefundLineCents (2c / 3 units = [1, 1, 0]) & over-qty guard
    const sc1 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 2,
      originalQuantity: 3,
      alreadyRefundedLineCents: 0,
      remainingQuantity: 3,
      refundQuantity: 1,
    });
    const sc2 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 2,
      originalQuantity: 3,
      alreadyRefundedLineCents: sc1,
      remainingQuantity: 2,
      refundQuantity: 1,
    });
    const sc3 = calculateProportionalRefundLineCents({
      originalLineTotalCents: 2,
      originalQuantity: 3,
      alreadyRefundedLineCents: sc1 + sc2,
      remainingQuantity: 1,
      refundQuantity: 1,
    });
    expect([sc1, sc2, sc3]).toEqual([1, 1, 0]);
    expect(sc1 + sc2 + sc3).toBe(2);
    expect(() =>
      calculateProportionalRefundLineCents({
        originalLineTotalCents: 1000,
        originalQuantity: 3,
        alreadyRefundedLineCents: 666,
        remainingQuantity: 1,
        refundQuantity: 2,
      })
    ).toThrow(/exceeds remaining/i);

    // 4. End-to-end API 3-step sequential partial refunds on non-divisible VAT-exclusive sale (3 × 275c net = 825c base + 173c VAT = 998c total)
    const { app, ownerToken, terminalId } = await bootstrapAuditEnv();
    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const householdCat = cats.find((c) => c.name === 'Household and Cleaning Products')!;
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${householdCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        taxVerificationStatus: 'verified',
      },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        regime: 'general_vat',
        priceInputMode: 'vat_exclusive',
        liveCheckoutTaxEnabled: true,
        invoicingEnabled: false,
        confirmFutureTransactions: true,
      },
    });
    const prod = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-FRAC-SOAP',
      name: 'Artisan Black Soap',
      category: householdCat.name,
      categoryId: householdCat.id,
      unitPriceCents: 275, // 3 × 275 = 825 base; 21% VAT = 173; total = 998 (not divisible by 3!)
    });

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'seq-partial-refund-sale-001',
        terminalId,
        items: [{ productId: prod.id, quantity: 3 }],
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const sale = draftRes.json().sale;
    expect(sale.totalCents).toBe(998);
    expect(sale.financialBreakdownSnapshot.taxableBaseCents).toBe(825);
    expect(sale.financialBreakdownSnapshot.totalVatCents).toBe(173);

    await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-seq-ref-001',
        method: 'cash',
        amountCents: 998,
        cashTenderedCents: 1000,
      },
    });
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(confirmRes.statusCode).toBe(200);

    const saleItemId = sale.items[0].id as number;

    // Refund #1 (1 of 3)
    const ref1Res = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'seq-ref-step-1',
        refundMethod: 'cash',
        reason: 'Partial return 1 of 3',
        restockItems: true,
        items: [{ saleItemId, quantity: 1 }],
      },
    });
    expect(ref1Res.statusCode).toBe(201);
    const ref1 = ref1Res.json().refund;
    expect(ref1.refundType).toBe('partial');
    expect(ref1.amountCents).toBe(ref1.fiscalMetadata.totalRefundCents);

    // Refund #2 (1 of 3)
    const ref2Res = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'seq-ref-step-2',
        refundMethod: 'cash',
        reason: 'Partial return 2 of 3',
        restockItems: true,
        items: [{ saleItemId, quantity: 1 }],
      },
    });
    expect(ref2Res.statusCode).toBe(201);
    const ref2 = ref2Res.json().refund;
    expect(ref2.refundType).toBe('partial');
    expect(ref2.amountCents).toBe(ref2.fiscalMetadata.totalRefundCents);

    // Attempt to refund 2 when only 1 unit remains -> MUST be rejected with 409
    const overQtyRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'seq-ref-over-qty',
        refundMethod: 'cash',
        reason: 'Over-quantity attempt',
        restockItems: true,
        items: [{ saleItemId, quantity: 2 }],
      },
    });
    expect(overQtyRes.statusCode).toBe(409);
    expect(overQtyRes.json().code).toBe('REFUND_QUANTITY_EXCEEDED');

    // Refund #3 (final 1 of 3 -> absorbs remaining cents & promotes to 'full')
    const ref3Res = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'seq-ref-step-3',
        refundMethod: 'cash',
        reason: 'Final return 3 of 3',
        restockItems: true,
        items: [{ saleItemId, quantity: 1 }],
      },
    });
    expect(ref3Res.statusCode).toBe(201);
    const ref3 = ref3Res.json().refund;
    expect(ref3.refundType).toBe('full');
    expect(ref3.amountCents).toBe(ref3.fiscalMetadata.totalRefundCents);

    // 4th refund attempt after full refund -> MUST be rejected with 409
    const fourthRes = await app.inject({
      method: 'POST',
      url: `/api/sales/${sale.id}/refunds`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'seq-ref-step-4',
        refundMethod: 'cash',
        reason: 'Excess return after full refund',
        restockItems: true,
        items: [{ saleItemId, quantity: 1 }],
      },
    });
    expect(fourthRes.statusCode).toBe(409);
    expect(fourthRes.json().code).toBe('SALE_ALREADY_FULLY_REFUNDED');

    // Cumulative reconciliation across all 3 partial refunds MUST match original sale snapshot to the exact cent
    const allRefs = [ref1, ref2, ref3];
    for (const r of allRefs) {
      expect(
        r.fiscalMetadata.taxableBaseCents +
          r.fiscalMetadata.totalVatCents +
          r.fiscalMetadata.totalRecargoCents
      ).toBe(r.fiscalMetadata.totalRefundCents);
      expect(r.amountCents).toBe(r.fiscalMetadata.totalRefundCents);
    }
    expect(allRefs.reduce((s, r) => s + r.amountCents, 0)).toBe(998);
    expect(allRefs.reduce((s, r) => s + r.fiscalMetadata.totalRefundCents, 0)).toBe(998);
    expect(allRefs.reduce((s, r) => s + r.fiscalMetadata.taxableBaseCents, 0)).toBe(825);
    expect(allRefs.reduce((s, r) => s + r.fiscalMetadata.totalVatCents, 0)).toBe(173);
    expect(allRefs.reduce((s, r) => s + r.fiscalMetadata.totalRecargoCents, 0)).toBe(0);
  });
});

// =============================================================================
// AREA 3: Supplier Purchase Acceptance Tests
// =============================================================================
describe('Phase 01B — Area 3: Spanish supplier purchase acceptance tests', () => {
  it('records mixed-rate Spanish invoices with and without recargo, reconciles ±0.02 EUR rounding, and blocks >0.02 EUR or inconsistent records', async () => {
    const { app, ownerToken } = await bootstrapAuditEnv();

    // 1. Multi-line Spanish supplier invoice WITHOUT recargo (4%, 10%, 21%) + ±€0.02 printed rounding tolerance
    const noRecargoRes = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'sup-inv-no-re-1',
        supplierName: 'Mayorista Alimentación Madrid SL',
        supplierTaxId: 'B81234567',
        supplierAddress: 'Mercamadrid Nave 12, 28053 Madrid',
        supplierInvoiceNumber: 'FAC-2026-1001',
        invoiceDate: '2026-04-10T10:00:00.000Z',
        paymentStatus: 'paid',
        vatDeductibleStatus: 'pending_review',
        lines: [
          {
            description: 'Harina de Yuca 25kg (4% IVA)',
            quantity: 2,
            unitCostCents: 2500,
            printedTaxableBaseCents: 5000,
            vatRateBps: 400,
            printedVatCents: 201, // calculated = 200 -> +0.01 EUR within ±0.02 tolerance
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 5201,
          },
          {
            description: 'Salsa de Palma 12x500ml (10% IVA)',
            quantity: 3,
            unitCostCents: 1111,
            printedTaxableBaseCents: 3333,
            vatRateBps: 1000,
            printedVatCents: 331, // calculated = 333 -> -0.02 EUR exact boundary
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 3664,
          },
          {
            description: 'Aceite Capilar 24u (21% IVA)',
            quantity: 1,
            unitCostCents: 4000,
            printedTaxableBaseCents: 4000,
            vatRateBps: 2100,
            printedVatCents: 840, // exact
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 4840,
          },
        ],
      },
    });
    expect(noRecargoRes.statusCode).toBe(201);
    const invNoRe = noRecargoRes.json().purchase;
    expect(invNoRe.taxableBaseCents).toBe(5000 + 3333 + 4000);
    expect(invNoRe.totalVatCents).toBe(201 + 331 + 840);
    expect(invNoRe.totalRecargoCents).toBe(0);
    expect(invNoRe.totalCostCents).toBe(5201 + 3664 + 4840);
    // Both printed and calculated values preserved
    expect(invNoRe.lines[0].vatCents).toBe(201);
    expect(invNoRe.lines[0].calculatedVatCents).toBe(200);
    expect(invNoRe.lines[0].reconciliationVarianceCents).toBe(1);
    expect(invNoRe.lines[1].vatCents).toBe(331);
    expect(invNoRe.lines[1].calculatedVatCents).toBe(333);
    expect(invNoRe.lines[1].reconciliationVarianceCents).toBe(-2);

    // 2. Multi-line Spanish supplier invoice WITH recargo de equivalencia (0.5%, 1.4%, 5.2%)
    const withRecargoRes = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'sup-inv-with-re-1',
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierAddress: 'Polígono Villaverde, 28021 Madrid',
        supplierInvoiceNumber: 'FAC-2026-2002',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        paymentStatus: 'unpaid',
        vatDeductibleStatus: 'non_deductible',
        lines: [
          {
            description: 'Plátano Macho Caja 20kg (4% + 0.5% RE)',
            quantity: 1,
            unitCostCents: 10000,
            printedTaxableBaseCents: 10000,
            vatRateBps: 400,
            printedVatCents: 400,
            recargoApplicable: true,
            recargoRateBps: 50,
            printedRecargoCents: 50,
            printedLineTotalCents: 10450,
          },
          {
            description: 'Arroz Jazmín 20kg (10% + 1.4% RE)',
            quantity: 1,
            unitCostCents: 10000,
            printedTaxableBaseCents: 10000,
            vatRateBps: 1000,
            printedVatCents: 1000,
            recargoApplicable: true,
            recargoRateBps: 140,
            printedRecargoCents: 140,
            printedLineTotalCents: 11140,
          },
          {
            description: 'Cosmética Natural Lote (21% + 5.2% RE)',
            quantity: 1,
            unitCostCents: 10000,
            printedTaxableBaseCents: 10000,
            vatRateBps: 2100,
            printedVatCents: 2100,
            recargoApplicable: true,
            recargoRateBps: 520,
            printedRecargoCents: 520,
            printedLineTotalCents: 12620,
          },
        ],
      },
    });
    expect(withRecargoRes.statusCode).toBe(201);
    const invWithRe = withRecargoRes.json().purchase;
    expect(invWithRe.taxableBaseCents).toBe(30000);
    expect(invWithRe.totalVatCents).toBe(3500);
    expect(invWithRe.totalRecargoCents).toBe(710);
    expect(invWithRe.totalCostCents).toBe(34210);

    // 3. Reject printed VAT variance > €0.02 (±3c)
    const badVariance = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierInvoiceNumber: 'FAC-BAD-VAR',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        lines: [
          {
            description: 'Over-tolerance VAT',
            quantity: 1,
            unitCostCents: 10000,
            printedTaxableBaseCents: 10000,
            vatRateBps: 1000,
            printedVatCents: 1003, // +3c > 2c tolerance
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 11003,
          },
        ],
      },
    });
    expect(badVariance.statusCode).toBe(400);

    // 4. Reject arithmetic total mismatch (base + printedVat + printedRecargo != printedLineTotal)
    const badTotal = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierInvoiceNumber: 'FAC-BAD-TOT',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        lines: [
          {
            description: 'Arithmetic mismatch',
            quantity: 1,
            unitCostCents: 10000,
            printedTaxableBaseCents: 10000,
            vatRateBps: 1000,
            printedVatCents: 1000,
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 11005,
          },
        ],
      },
    });
    expect(badTotal.statusCode).toBe(400);

    // 5. Reject missing recargoApplicable & inconsistent recargo states
    const missingRecargoFlag = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierInvoiceNumber: 'FAC-NO-FLAG',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        lines: [
          {
            description: 'Missing recargo flag',
            quantity: 1,
            unitCostCents: 1000,
            printedTaxableBaseCents: 1000,
            vatRateBps: 1000,
            printedVatCents: 100,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 1100,
          },
        ],
      },
    });
    expect(missingRecargoFlag.statusCode).toBe(400);

    const badRecargoTrueZeroRate = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierInvoiceNumber: 'FAC-BAD-RE-1',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        lines: [
          {
            description: 'recargoApplicable=true with 0 rate',
            quantity: 1,
            unitCostCents: 1000,
            printedTaxableBaseCents: 1000,
            vatRateBps: 1000,
            printedVatCents: 100,
            recargoApplicable: true,
            recargoRateBps: 0,
            printedRecargoCents: 0,
            printedLineTotalCents: 1100,
          },
        ],
      },
    });
    expect(badRecargoTrueZeroRate.statusCode).toBe(400);

    const badRecargoFalseWithAmount = await app.inject({
      method: 'POST',
      url: '/api/supplier-purchases',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        supplierName: 'Distribuciones Ibéricas SA',
        supplierTaxId: 'A28999991',
        supplierInvoiceNumber: 'FAC-BAD-RE-2',
        invoiceDate: '2026-04-12T10:00:00.000Z',
        lines: [
          {
            description: 'recargoApplicable=false with recargo amount',
            quantity: 1,
            unitCostCents: 1000,
            printedTaxableBaseCents: 1000,
            vatRateBps: 1000,
            printedVatCents: 100,
            recargoApplicable: false,
            recargoRateBps: 0,
            printedRecargoCents: 14,
            printedLineTotalCents: 1114,
          },
        ],
      },
    });
    expect(badRecargoFalseWithAmount.statusCode).toBe(400);
  });
});

// =============================================================================
// AREA 4: Offline & Synchronisation Acceptance Tests
// =============================================================================
describe('Phase 01B — Area 4: Offline and synchronisation acceptance tests', () => {
  it('persists synthetic offline sale with tax snapshot in SQLite, syncs via queue dispatcher, verifies stock & tax, blocks duplicate retries, and rejects tampered snapshots', async () => {
    const { app, ownerToken, cashierToken, terminalId } = await bootstrapAuditEnv();

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const dryCat = cats.find((c) => c.name === 'Packaged Food')!;

    const rice = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-RICE-5KG',
      name: 'Jasmine Rice 5kg',
      category: dryCat.name,
      categoryId: dryCat.id,
      unitPriceCents: 1100, // €11.00 VAT-inclusive (10% VAT => €10.00 base + €1.00 VAT)
      stockQuantity: 25,
    });

    // 1. Compute synthetic verified tax snapshot offline
    const offlineSnapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 3,
      priceInputMode: 'vat_inclusive',
      calculatedAt: '2026-05-01T10:00:00.000Z',
      lines: [
        {
          productId: rice.id,
          quantity: 2,
          unitPriceCents: 1100,
          classification: {
            productId: rice.id,
            source: 'category',
            verified: true,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: dryCat.id,
            categoryName: dryCat.name,
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });
    expect(offlineSnapshot.totalPayableCents).toBe(2200);
    expect(offlineSnapshot.taxableBaseCents).toBe(2000);
    expect(offlineSnapshot.totalVatCents).toBe(200);

    // 2. Persist offline cash sale & sync queue entry in real local SQLite adapter
    const tempDir = mkdtempSync(join(tmpdir(), 'rf-phase01b-offline-'));
    tempDirs.push(tempDir);
    const storage = createNodeSqliteStorageAdapter(join(tempDir, 'pos-offline.sqlite'));
    await storage.initialize();

    const identity = await createDeviceIdentity('desktop_sqlite', 'Audit Terminal 01');
    await storage.saveDeviceIdentity(identity);

    const clientSaleUuid = 'offline-tax-audit-uuid-001';
    const operationId = 'op_cash_audit_001';
    const occurredAt = '2026-05-01T10:00:00.000Z';

    const baseOfflineSale: OfflineCashSaleRecord = {
      clientSaleUuid,
      operationId,
      localReceiptRef: 'LOC-TERM01-0001',
      deviceId: identity.deviceId,
      terminalId,
      terminalCode: 'TERM-01',
      cashierStaffId: 3,
      cashierName: 'Diego Cashier',
      currencyCode: 'EUR',
      paymentMethod: 'cash',
      subtotalCents: 2200,
      totalCents: 2200,
      cashTenderedCents: 2500,
      changeDueCents: 300,
      items: [
        {
          productId: rice.id,
          variationId: null,
          sku: rice.sku,
          barcode: null,
          name: rice.name,
          unitPriceCents: 1100,
          quantity: 2,
          lineTotalCents: 2200,
        },
      ],
      occurredAt,
      syncStatus: 'pending_sync',
      serverSaleId: null,
      serverSaleNumber: null,
      serverAckId: null,
      conflictWarning: null,
      lastError: null,
      integritySeal: null,
      taxConfigVersion: 3,
      taxSnapshot: offlineSnapshot,
      syncedAt: null,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };

    const seal = await computeOfflineSaleIntegritySeal(baseOfflineSale, identity.fingerprint);
    await storage.saveOfflineCashSale({ ...baseOfflineSale, integritySeal: seal });

    // Confirm local SQLite preserves exact tax snapshot & valid integrity seal
    const localSales = await storage.listOfflineCashSales();
    expect(localSales).toHaveLength(1);
    expect(localSales[0].taxConfigVersion).toBe(3);
    expect(localSales[0].taxSnapshot?.totalVatCents).toBe(200);
    expect(await verifyOfflineSaleIntegritySeal(localSales[0], identity.fingerprint)).toBe(true);

    await storage.enqueue({
      id: operationId,
      operationId,
      entity: 'cash_sale',
      operation: 'create',
      deviceId: identity.deviceId,
      payload: {
        clientSaleUuid,
        localReceiptRef: 'LOC-TERM01-0001',
        terminalId,
        terminalCode: 'TERM-01',
        paymentMethod: 'cash',
        cashTenderedCents: 2500,
        occurredAt,
        taxConfigVersion: 3,
        taxSnapshot: offlineSnapshot,
        items: [
          {
            productId: rice.id,
            variationId: null,
            sku: rice.sku,
            barcode: null,
            name: rice.name,
            unitPriceCents: 1100,
            quantity: 2,
          },
        ],
      },
    });

    // 3. Reconnect & flush queue against real Fastify /api/sync/operations
    const flushSummary = await processOfflineQueue(
      storage,
      {
        submitOperation: async (params) => {
          const res = await app.inject({
            method: 'POST',
            url: '/api/sync/operations',
            headers: {
              authorization: `Bearer ${cashierToken}`,
              'x-retailflow-device-id': params.deviceId,
            },
            payload: {
              operationId: params.operationId,
              entity: params.entity,
              operation: params.operation,
              deviceId: params.deviceId,
              payload: params.payload,
            },
          });
          if (res.statusCode >= 400) {
            const body = res.json();
            const err = new Error(body.error || 'Sync failed') as Error & {
              status?: number;
              code?: string;
            };
            err.status = res.statusCode;
            err.code = body.code;
            throw err;
          }
          return res.json() as SyncOperationAck;
        },
      },
      { deviceId: identity.deviceId }
    );

    expect(flushSummary.synced).toBe(1);
    expect(flushSummary.failed).toBe(0);
    expect(flushSummary.conflicts).toBe(0);

    // 4. Verify server sale, tax snapshot preservation, payment record, and stock deduction (25 -> 23)
    const syncedLocal = (await storage.listOfflineCashSales())[0];
    expect(syncedLocal.syncStatus).toBe('synced');
    expect(syncedLocal.serverSaleId).toBeGreaterThan(0);

    const serverSaleRes = await app.inject({
      method: 'GET',
      url: `/api/sales/${syncedLocal.serverSaleId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(serverSaleRes.statusCode).toBe(200);
    const serverSale = serverSaleRes.json();
    expect(serverSale.totalCents).toBe(2200);
    expect(serverSale.subtotalCents).toBe(2000);
    expect(serverSale.financialBreakdownSnapshot.totalVatCents).toBe(200);
    expect(serverSale.financialBreakdownSnapshot.taxConfigVersion).toBe(3);
    expect(serverSale.items[0].taxAllocationSnapshot.vatRateBps).toBe(1000);
    expect(serverSale.payments).toHaveLength(1);

    const prodsAfterSyncRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const riceAfterSync = (prodsAfterSyncRes.json() as Array<{ id: number; stockQuantity: number }>).find(
      (p) => p.id === rice.id
    )!;
    expect(riceAfterSync.stockQuantity).toBe(23);

    // 5. Retry exact same sync operation (same operationId AND fresh operationId with same clientSaleUuid)
    const retrySameOp = await app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-device-id': identity.deviceId,
      },
      payload: {
        operationId,
        entity: 'cash_sale',
        operation: 'create',
        deviceId: identity.deviceId,
        payload: {
          clientSaleUuid,
          localReceiptRef: 'LOC-TERM01-0001',
          terminalId,
          terminalCode: 'TERM-01',
          paymentMethod: 'cash',
          cashTenderedCents: 2500,
          occurredAt,
          taxConfigVersion: 3,
          taxSnapshot: offlineSnapshot,
          items: [
            {
              productId: rice.id,
              sku: rice.sku,
              name: rice.name,
              unitPriceCents: 1100,
              quantity: 2,
            },
          ],
        },
      },
    });
    expect(retrySameOp.statusCode).toBe(200);
    expect(retrySameOp.json().status).toBe('duplicate');

    const retryNewOpSameUuid = await app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-device-id': identity.deviceId,
      },
      payload: {
        operationId: 'op_cash_audit_001_retry_2',
        entity: 'cash_sale',
        operation: 'create',
        deviceId: identity.deviceId,
        payload: {
          clientSaleUuid,
          localReceiptRef: 'LOC-TERM01-0001',
          terminalId,
          terminalCode: 'TERM-01',
          paymentMethod: 'cash',
          cashTenderedCents: 2500,
          occurredAt,
          taxConfigVersion: 3,
          taxSnapshot: offlineSnapshot,
          items: [
            {
              productId: rice.id,
              sku: rice.sku,
              name: rice.name,
              unitPriceCents: 1100,
              quantity: 2,
            },
          ],
        },
      },
    });
    expect(retryNewOpSameUuid.statusCode).toBe(200);
    expect(retryNewOpSameUuid.json().status).toBe('duplicate');

    // Confirm ZERO duplicate sales, ZERO duplicate payments, ZERO double stock deduction
    const salesListRes = await app.inject({
      method: 'GET',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(salesListRes.json().items).toHaveLength(1);
    const prodsAfterRetriesRes = await app.inject({
      method: 'GET',
      url: '/api/products',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const riceAfterRetries = (
      prodsAfterRetriesRes.json() as Array<{ id: number; stockQuantity: number }>
    ).find((p) => p.id === rice.id)!;
    expect(riceAfterRetries.stockQuantity).toBe(23);

    // 6. Altered & invalid tax snapshots MUST be rejected with 400
    const tamperedVat = structuredClone(offlineSnapshot);
    tamperedVat.totalVatCents = 999; // breaks taxableBase + totalVat == totalPayable
    const tamperedRes = await app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-device-id': identity.deviceId,
      },
      payload: {
        operationId: 'op_cash_tampered_1',
        entity: 'cash_sale',
        operation: 'create',
        deviceId: identity.deviceId,
        payload: {
          clientSaleUuid: 'offline-tampered-uuid-1',
          localReceiptRef: 'LOC-TERM01-0002',
          terminalId,
          terminalCode: 'TERM-01',
          paymentMethod: 'cash',
          cashTenderedCents: 2500,
          occurredAt,
          taxConfigVersion: 3,
          taxSnapshot: tamperedVat,
          items: [
            {
              productId: rice.id,
              sku: rice.sku,
              name: rice.name,
              unitPriceCents: 1100,
              quantity: 2,
            },
          ],
        },
      },
    });
    expect(tamperedRes.statusCode).toBe(400);

    const mismatchedTotal = structuredClone(offlineSnapshot);
    mismatchedTotal.totalPayableCents = 9999;
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/api/sync/operations',
      headers: {
        authorization: `Bearer ${cashierToken}`,
        'x-retailflow-device-id': identity.deviceId,
      },
      payload: {
        operationId: 'op_cash_tampered_2',
        entity: 'cash_sale',
        operation: 'create',
        deviceId: identity.deviceId,
        payload: {
          clientSaleUuid: 'offline-tampered-uuid-2',
          localReceiptRef: 'LOC-TERM01-0003',
          terminalId,
          terminalCode: 'TERM-01',
          paymentMethod: 'cash',
          cashTenderedCents: 2500,
          occurredAt,
          taxConfigVersion: 3,
          taxSnapshot: mismatchedTotal,
          items: [
            {
              productId: rice.id,
              sku: rice.sku,
              name: rice.name,
              unitPriceCents: 1100,
              quantity: 2,
            },
          ],
        },
      },
    });
    expect(mismatchRes.statusCode).toBe(400);

    await storage.close();
  });

  it('survives SQLite close/reopen restart, detects local tax snapshot seal tampering, preserves historical offline rates after server rate changes, and rejects version/negative/bucket/line tampering', async () => {
    const { app, ownerToken, cashierToken, terminalId } = await bootstrapAuditEnv();

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const dryCat = cats.find((c) => c.name === 'Packaged Food')!;

    // Configure Packaged Food at 10% initially
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${dryCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'reduced',
        vatRateBps: 1000,
        recargoRateBps: 140,
        taxVerificationStatus: 'verified',
      },
    });

    const fufu = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-FUFU-2KG',
      name: 'Plantain Fufu Flour 2kg',
      category: dryCat.name,
      categoryId: dryCat.id,
      unitPriceCents: 1100, // €11.00 VAT-inclusive at 10% => 1000c base + 100c VAT per unit
      stockQuantity: 15,
    });

    const offlineSnapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 3,
      priceInputMode: 'vat_inclusive',
      calculatedAt: '2026-05-05T09:30:00.000Z',
      lines: [
        {
          productId: fufu.id,
          quantity: 2,
          unitPriceCents: 1100,
          classification: {
            productId: fufu.id,
            source: 'category',
            verified: true,
            taxTreatment: 'reduced',
            vatRateBps: 1000,
            recargoRateBps: 140,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: dryCat.id,
            categoryName: dryCat.name,
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    const tempDir = mkdtempSync(join(tmpdir(), 'rf-phase01b-restart-'));
    tempDirs.push(tempDir);
    const dbPath = join(tempDir, 'pos-restart.sqlite');

    // 1. Write offline sale + sync queue entry into SQLite, then CLOSE storage (simulate app shutdown/restart)
    const storageBeforeRestart = createNodeSqliteStorageAdapter(dbPath);
    await storageBeforeRestart.initialize();
    const identity = await createDeviceIdentity('desktop_sqlite', 'Restart Terminal 01');
    await storageBeforeRestart.saveDeviceIdentity(identity);

    const clientSaleUuid = 'offline-restart-uuid-001';
    const operationId = 'op_cash_restart_001';
    const occurredAt = '2026-05-05T09:30:00.000Z';

    const saleRecord: OfflineCashSaleRecord = {
      clientSaleUuid,
      operationId,
      localReceiptRef: 'LOC-RST-0001',
      deviceId: identity.deviceId,
      terminalId,
      terminalCode: 'TERM-01',
      cashierStaffId: 3,
      cashierName: 'Diego Cashier',
      currencyCode: 'EUR',
      paymentMethod: 'cash',
      subtotalCents: 2200,
      totalCents: 2200,
      cashTenderedCents: 3000,
      changeDueCents: 800,
      items: [
        {
          productId: fufu.id,
          variationId: null,
          sku: fufu.sku,
          barcode: null,
          name: fufu.name,
          unitPriceCents: 1100,
          quantity: 2,
          lineTotalCents: 2200,
        },
      ],
      occurredAt,
      syncStatus: 'pending_sync',
      serverSaleId: null,
      serverSaleNumber: null,
      serverAckId: null,
      conflictWarning: null,
      lastError: null,
      integritySeal: null,
      taxConfigVersion: 3,
      taxSnapshot: offlineSnapshot,
      syncedAt: null,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };

    const seal = await computeOfflineSaleIntegritySeal(saleRecord, identity.fingerprint);
    await storageBeforeRestart.saveOfflineCashSale({ ...saleRecord, integritySeal: seal });
    await storageBeforeRestart.enqueue({
      id: operationId,
      operationId,
      entity: 'cash_sale',
      operation: 'create',
      deviceId: identity.deviceId,
      payload: {
        clientSaleUuid,
        localReceiptRef: 'LOC-RST-0001',
        terminalId,
        terminalCode: 'TERM-01',
        paymentMethod: 'cash',
        cashTenderedCents: 3000,
        occurredAt,
        taxConfigVersion: 3,
        taxSnapshot: offlineSnapshot,
        items: [
          {
            productId: fufu.id,
            variationId: null,
            sku: fufu.sku,
            barcode: null,
            name: fufu.name,
            unitPriceCents: 1100,
            quantity: 2,
          },
        ],
      },
    });
    await storageBeforeRestart.close();

    // 2. While terminal is offline/restarting, server updates category VAT rate from 10% -> 21%!
    const rateChangeRes = await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${dryCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'standard',
        vatRateBps: 2100,
        recargoRateBps: 520,
        taxVerificationStatus: 'verified',
        reason: 'Simulated future rate change while terminal offline',
      },
    });
    expect(rateChangeRes.statusCode).toBe(200);

    // 3. Reopen brand-new SQLite adapter on the same file (simulating full process restart)
    const storageAfterRestart = createNodeSqliteStorageAdapter(dbPath);
    await storageAfterRestart.initialize();

    const reloadedIdentity = await storageAfterRestart.getDeviceIdentity();
    expect(reloadedIdentity?.deviceId).toBe(identity.deviceId);
    expect(reloadedIdentity?.fingerprint).toBe(identity.fingerprint);

    const reloadedSales = await storageAfterRestart.listOfflineCashSales();
    expect(reloadedSales).toHaveLength(1);
    const reloadedSale = reloadedSales[0];
    expect(reloadedSale.taxConfigVersion).toBe(3);
    expect(reloadedSale.taxSnapshot?.taxableBaseCents).toBe(2000);
    expect(reloadedSale.taxSnapshot?.totalVatCents).toBe(200);
    expect(reloadedSale.taxSnapshot?.totalPayableCents).toBe(2200);
    expect(await verifyOfflineSaleIntegritySeal(reloadedSale, identity.fingerprint)).toBe(true);

    // 4. Local tampering with taxSnapshot or taxConfigVersion MUST invalidate the integrity seal
    const locallyTamperedVat: OfflineCashSaleRecord = {
      ...reloadedSale,
      taxSnapshot: { ...reloadedSale.taxSnapshot!, totalVatCents: 199, taxableBaseCents: 2001 },
    };
    expect(await verifyOfflineSaleIntegritySeal(locallyTamperedVat, identity.fingerprint)).toBe(false);

    const locallyTamperedVersion: OfflineCashSaleRecord = {
      ...reloadedSale,
      taxConfigVersion: 99,
    };
    expect(await verifyOfflineSaleIntegritySeal(locallyTamperedVersion, identity.fingerprint)).toBe(false);

    // 5. Flush reopened queue against server -> historical 10% snapshot & version 3 MUST survive intact (NEVER adopt 21%)
    const flushSummary = await processOfflineQueue(
      storageAfterRestart,
      {
        submitOperation: async (params) => {
          const res = await app.inject({
            method: 'POST',
            url: '/api/sync/operations',
            headers: {
              authorization: `Bearer ${cashierToken}`,
              'x-retailflow-device-id': params.deviceId,
            },
            payload: {
              operationId: params.operationId,
              entity: params.entity,
              operation: params.operation,
              deviceId: params.deviceId,
              payload: params.payload,
            },
          });
          if (res.statusCode >= 400) {
            const body = res.json();
            const err = new Error(body.error || 'Sync failed') as Error & { status?: number; code?: string };
            err.status = res.statusCode;
            err.code = body.code;
            throw err;
          }
          return res.json() as SyncOperationAck;
        },
      },
      { deviceId: identity.deviceId }
    );
    expect(flushSummary.synced).toBe(1);
    expect(flushSummary.failed).toBe(0);

    const syncedRecord = (await storageAfterRestart.listOfflineCashSales())[0];
    const serverSaleRes = await app.inject({
      method: 'GET',
      url: `/api/sales/${syncedRecord.serverSaleId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(serverSaleRes.statusCode).toBe(200);
    const serverSale = serverSaleRes.json();
    expect(serverSale.financialBreakdownSnapshot.taxConfigVersion).toBe(3);
    expect(serverSale.financialBreakdownSnapshot.taxableBaseCents).toBe(2000);
    expect(serverSale.financialBreakdownSnapshot.totalVatCents).toBe(200);
    expect(serverSale.items[0].taxAllocationSnapshot.vatRateBps).toBe(1000);

    // 6. Verify all 4 newly-hardened tamper vectors are rejected with 400 on /api/sync/operations
    const submitTampered = async (
      opId: string,
      uuid: string,
      taxConfigVersion: number,
      snapshot: SaleTaxSnapshot
    ) =>
      app.inject({
        method: 'POST',
        url: '/api/sync/operations',
        headers: {
          authorization: `Bearer ${cashierToken}`,
          'x-retailflow-device-id': identity.deviceId,
        },
        payload: {
          operationId: opId,
          entity: 'cash_sale',
          operation: 'create',
          deviceId: identity.deviceId,
          payload: {
            clientSaleUuid: uuid,
            localReceiptRef: `LOC-TMP-${opId}`,
            terminalId,
            terminalCode: 'TERM-01',
            paymentMethod: 'cash',
            cashTenderedCents: 3000,
            occurredAt,
            taxConfigVersion,
            taxSnapshot: snapshot,
            items: [
              {
                productId: fufu.id,
                sku: fufu.sku,
                name: fufu.name,
                unitPriceCents: 1100,
                quantity: 2,
              },
            ],
          },
        },
      });

    // Vector A: Payload taxConfigVersion !== snapshot.taxConfigVersion
    const versionMismatch = await submitTampered(
      'op_tamper_ver',
      'uuid_tamper_ver',
      99,
      structuredClone(offlineSnapshot)
    );
    expect(versionMismatch.statusCode).toBe(400);
    expect(versionMismatch.json().code).toBe('OFFLINE_TAX_VERSION_MISMATCH');

    // Vector B: Negative VAT balanced by inflated base (3000 + (-800) = 2200)
    const negativeVat = structuredClone(offlineSnapshot);
    negativeVat.taxableBaseCents = 3000;
    negativeVat.totalVatCents = -800;
    negativeVat.lines[0].taxableBaseCents = 3000;
    negativeVat.lines[0].vatCents = -800;
    negativeVat.breakdownByRate[0].taxableBaseCents = 3000;
    negativeVat.breakdownByRate[0].vatCents = -800;
    const negVatRes = await submitTampered('op_tamper_neg', 'uuid_tamper_neg', 3, negativeVat);
    expect(negVatRes.statusCode).toBe(400);

    // Vector C: Forged breakdownByRate bucket (reports wrong VAT bucket while top-level totals untouched)
    const forgedBucket = structuredClone(offlineSnapshot);
    forgedBucket.breakdownByRate[0].vatCents = 999;
    forgedBucket.breakdownByRate[0].totalCents = 2999;
    const forgedBucketRes = await submitTampered('op_tamper_bucket', 'uuid_tamper_bucket', 3, forgedBucket);
    expect(forgedBucketRes.statusCode).toBe(400);

    // Vector D: Mismatched line productId / quantity inside taxSnapshot.lines[0]
    const mismatchedLine = structuredClone(offlineSnapshot);
    mismatchedLine.lines[0].quantity = 5;
    const mismatchedLineRes = await submitTampered('op_tamper_line', 'uuid_tamper_line', 3, mismatchedLine);
    expect(mismatchedLineRes.statusCode).toBe(400);

    await storageAfterRestart.close();
  });
});

// =============================================================================
// AREA 5: Invoice Acceptance Tests (Synthetic Only)
// =============================================================================
describe('Phase 01B — Area 5: Synthetic invoice acceptance tests', () => {
  it('validates all 5 seller fields, enforces gapless numbering, idempotency, duplicate prevention, rectificative references, and immutability', async () => {
    const { app, ownerToken, terminalId } = await bootstrapAuditEnv();

    const seedRes = await app.inject({
      method: 'POST',
      url: '/api/tax/categories/seed-defaults',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const cats = seedRes.json().categories as Array<{ id: number; name: string }>;
    const freshCat = cats.find((c) => c.name === 'Fresh Food')!;
    await app.inject({
      method: 'PUT',
      url: `/api/tax/categories/${freshCat.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        taxTreatment: 'super_reduced',
        vatRateBps: 400,
        recargoRateBps: 50,
        taxVerificationStatus: 'verified',
      },
    });
    const yam = await createSyntheticProduct(app, ownerToken, {
      sku: 'SYN-YAM',
      name: 'Fresh Yam 2kg',
      category: freshCat.name,
      categoryId: freshCat.id,
      unitPriceCents: 520,
    });

    // 1. Validate EVERY single one of the 5 seller legal fields is enforced
    const completeSeller = {
      regime: 'general_vat',
      liveCheckoutTaxEnabled: true,
      invoicingEnabled: true,
      confirmFutureTransactions: true,
      sellerLegalName: 'Amara Diallo',
      sellerTaxId: 'X1234567L',
      sellerAddressLine: 'Calle de Lavapiés 24',
      sellerCity: 'Madrid',
      sellerPostalCode: '28012',
    };
    for (const missingField of [
      'sellerLegalName',
      'sellerTaxId',
      'sellerAddressLine',
      'sellerCity',
      'sellerPostalCode',
    ] as const) {
      // Enabling invoicing with any missing seller legal field MUST be rejected at configuration time
      const cfgReject = await app.inject({
        method: 'PUT',
        url: '/api/tax/config',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { ...completeSeller, [missingField]: '' },
      });
      expect(cfgReject.statusCode, `Missing ${missingField} must be rejected on PUT /api/tax/config`).toBe(400);
      expect(cfgReject.json().code).toBe('INCOMPLETE_SELLER_FISCAL_PROFILE');

      // And attempting to issue an invoice while invoicing remains blocked MUST also be rejected
      const attempt = await app.inject({
        method: 'POST',
        url: '/api/invoices',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          customerLegalName: 'Cliente Prueba',
          lines: [{ productId: yam.id, quantity: 1 }],
        },
      });
      expect(attempt.statusCode, `Invoice issuance must stay blocked when ${missingField} is missing`).toBe(409);
    }

    // Complete seller profile
    const cfgOk = await app.inject({
      method: 'PUT',
      url: '/api/tax/config',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: completeSeller,
    });
    expect(cfgOk.statusCode).toBe(200);

    // Complete a synthetic sale
    const saleDraft = await app.inject({
      method: 'POST',
      url: '/api/sales',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        clientSaleUuid: 'inv-sale-001',
        terminalId,
        items: [{ productId: yam.id, quantity: 2 }],
      },
    });
    const saleId = saleDraft.json().sale.id as number;
    await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/payments`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'pay-inv-sale-001',
        method: 'cash',
        amountCents: 1040,
        cashTenderedCents: 1500,
      },
    });
    const compInvSale = await app.inject({
      method: 'POST',
      url: `/api/sales/${saleId}/confirm`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(compInvSale.statusCode).toBe(200);

    // 2. Issue Full Invoice #1 with customer details & idempotencyKey
    const inv1Res = await app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'inv-key-001',
        saleId,
        customerLegalName: 'Carlos García Pérez',
        customerTaxId: '12345678Z',
        customerBillingAddress: 'Calle Mayor 10, 28013 Madrid',
      },
    });
    expect(inv1Res.statusCode).toBe(201);
    const inv1 = inv1Res.json().invoice;
    expect(inv1.invoiceNumber).toMatch(/^F-\d{4}-000001$/);
    expect(inv1.sequenceNumber).toBe(1);
    expect(inv1.customerLegalName).toBe('Carlos García Pérez');
    expect(inv1.customerTaxId).toBe('12345678Z');
    expect(inv1.customerBillingAddress).toBe('Calle Mayor 10, 28013 Madrid');
    expect(inv1.taxableBaseCents).toBe(1000);
    expect(inv1.totalVatCents).toBe(40);
    expect(inv1.totalPayableCents).toBe(1040);
    expect(inv1.verifactuMetadata.status).toBe('inactive_phase_01');

    // 3. Idempotent replay returns 200 with exact same invoice & does NOT increment sequence
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'inv-key-001',
        saleId,
        customerLegalName: 'Carlos García Pérez',
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().idempotentReplay).toBe(true);
    expect(replayRes.json().invoice.invoiceNumber).toBe(inv1.invoiceNumber);

    // 4. Duplicate full invoice for same saleId with new idempotencyKey MUST be blocked (409)
    const dupSaleInv = await app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'inv-key-001-duplicate',
        saleId,
        customerLegalName: 'Carlos García Pérez',
      },
    });
    expect(dupSaleInv.statusCode).toBe(409);
    expect(dupSaleInv.json().code).toBe('SALE_ALREADY_INVOICED');

    // 5. Issue Full Invoice #2 (standalone) -> gapless sequence #2
    const inv2Res = await app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'inv-key-002',
        customerLegalName: 'Restaurante Baobab SL',
        customerTaxId: 'B99887766',
        lines: [{ productId: yam.id, quantity: 1 }],
      },
    });
    expect(inv2Res.statusCode).toBe(201);
    expect(inv2Res.json().invoice.sequenceNumber).toBe(2);
    expect(inv2Res.json().invoice.invoiceNumber).toMatch(/^F-\d{4}-000002$/);

    // 6. Issued invoice immutability: no PUT/PATCH/DELETE endpoints exist
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const mutRes = await app.inject({
        method,
        url: `/api/invoices/${inv1.id}`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { customerLegalName: 'Tampered Name' },
      });
      expect(mutRes.statusCode).toBe(404);
    }

    // 7. Correction workflow via Rectificative Invoice (Series R)
    const rectRes = await app.inject({
      method: 'POST',
      url: `/api/invoices/${inv1.id}/rectify`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        idempotencyKey: 'rect-key-001',
        correctionReason: 'Customer returned goods in full',
      },
    });
    expect(rectRes.statusCode).toBe(201);
    const rect = rectRes.json().invoice;
    expect(rect.invoiceType).toBe('rectificative');
    expect(rect.invoiceNumber).toMatch(/^R-\d{4}-000001$/);
    expect(rect.originalInvoiceId).toBe(inv1.id);
    expect(rect.originalInvoiceNumber).toBe(inv1.invoiceNumber);
    expect(rect.correctionReason).toBe('Customer returned goods in full');
    expect(rect.taxableBaseCents).toBe(-1000);
    expect(rect.totalVatCents).toBe(-40);
    expect(rect.totalPayableCents).toBe(-1040);

    // Rectifying a rectificative MUST be blocked (409)
    const rectOfRect = await app.inject({
      method: 'POST',
      url: `/api/invoices/${rect.id}/rectify`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        correctionReason: 'Invalid nested rectification',
      },
    });
    expect(rectOfRect.statusCode).toBe(409);
  });
});

// =============================================================================
// AREA 7: Complete 17-Endpoint Security & RBAC Verification Matrix
// =============================================================================
describe('Phase 01B — Area 7: Complete RBAC security matrix (OWNER vs MANAGER vs CASHIER vs unauthenticated)', () => {
  it('enforces backend OWNER-only access on all 17 Spanish VAT, supplier purchase, invoice, and tax report endpoints', async () => {
    const { app, ownerToken, managerToken, cashierToken } = await bootstrapAuditEnv();

    const endpoints: Array<{
      label: string;
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      url: string;
      payload?: Record<string, unknown>;
    }> = [
      { label: 'GET /api/tax/config', method: 'GET', url: '/api/tax/config' },
      {
        label: 'PUT /api/tax/config',
        method: 'PUT',
        url: '/api/tax/config',
        payload: { regime: 'not_confirmed', liveCheckoutTaxEnabled: false, invoicingEnabled: false },
      },
      { label: 'POST /api/tax/categories/seed-defaults', method: 'POST', url: '/api/tax/categories/seed-defaults' },
      { label: 'GET /api/tax/categories', method: 'GET', url: '/api/tax/categories' },
      {
        label: 'PUT /api/tax/categories/:id',
        method: 'PUT',
        url: '/api/tax/categories/1',
        payload: { taxTreatment: 'unclassified', vatRateBps: null, recargoRateBps: null, taxVerificationStatus: 'unverified' },
      },
      { label: 'GET /api/tax/product-overrides', method: 'GET', url: '/api/tax/product-overrides' },
      {
        label: 'PUT /api/tax/product-overrides/:productId',
        method: 'PUT',
        url: '/api/tax/product-overrides/1',
        payload: { taxTreatment: 'unclassified', vatRateBps: null, recargoRateBps: null, verificationStatus: 'unverified' },
      },
      { label: 'DELETE /api/tax/product-overrides/:productId', method: 'DELETE', url: '/api/tax/product-overrides/1' },
      { label: 'GET /api/tax/history', method: 'GET', url: '/api/tax/history' },
      {
        label: 'POST /api/tax/preview',
        method: 'POST',
        url: '/api/tax/preview',
        payload: { items: [{ productId: 1, quantity: 1 }] },
      },
      { label: 'GET /api/supplier-purchases', method: 'GET', url: '/api/supplier-purchases' },
      {
        label: 'POST /api/supplier-purchases',
        method: 'POST',
        url: '/api/supplier-purchases',
        payload: {
          supplierName: 'Test SL',
          supplierTaxId: 'B12345678',
          supplierInvoiceNumber: 'RBAC-1',
          invoiceDate: '2026-04-01T00:00:00.000Z',
          lines: [
            {
              description: 'Item',
              quantity: 1,
              unitCostCents: 100,
              printedTaxableBaseCents: 100,
              vatRateBps: 1000,
              printedVatCents: 10,
              recargoApplicable: false,
              recargoRateBps: 0,
              printedRecargoCents: 0,
              printedLineTotalCents: 110,
            },
          ],
        },
      },
      {
        label: 'PATCH /api/supplier-purchases/:id',
        method: 'PATCH',
        url: '/api/supplier-purchases/1',
        payload: { paymentStatus: 'paid' },
      },
      { label: 'GET /api/invoices', method: 'GET', url: '/api/invoices' },
      { label: 'GET /api/invoices/:id', method: 'GET', url: '/api/invoices/1' },
      {
        label: 'POST /api/invoices',
        method: 'POST',
        url: '/api/invoices',
        payload: { customerLegalName: 'Test Customer', lines: [{ productId: 1, quantity: 1 }] },
      },
      {
        label: 'POST /api/invoices/:id/rectify',
        method: 'POST',
        url: '/api/invoices/1/rectify',
        payload: { correctionReason: 'RBAC check' },
      },
      { label: 'GET /api/reports/tax', method: 'GET', url: '/api/reports/tax' },
    ];

    for (const ep of endpoints) {
      // 1. Unauthenticated MUST receive 401
      const unauthRes = await app.inject({
        method: ep.method,
        url: ep.url,
        payload: ep.payload,
      });
      expect(unauthRes.statusCode, `${ep.label} unauthenticated must return 401`).toBe(401);

      // 2. CASHIER MUST receive 403
      const cashierRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { authorization: `Bearer ${cashierToken}` },
        payload: ep.payload,
      });
      expect(cashierRes.statusCode, `${ep.label} CASHIER must return 403`).toBe(403);

      // 3. MANAGER MUST receive 403
      const managerRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { authorization: `Bearer ${managerToken}` },
        payload: ep.payload,
      });
      expect(managerRes.statusCode, `${ep.label} MANAGER must return 403`).toBe(403);

      // 4. OWNER passes authorization (status must NOT be 401 or 403)
      const ownerRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: ep.payload,
      });
      expect(
        ownerRes.statusCode !== 401 && ownerRes.statusCode !== 403,
        `${ep.label} OWNER must pass auth/RBAC (got ${ownerRes.statusCode})`
      ).toBe(true);
    }
  });
});

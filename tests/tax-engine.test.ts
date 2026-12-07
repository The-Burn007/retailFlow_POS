import { describe, expect, it } from 'vitest';
import {
  buildSpanishTaxReport,
  calculateAmountTaxBreakdown,
  calculateRefundTaxFromSaleSnapshot,
  calculateSaleTax,
  calculateSupplierPurchaseLine,
  resolveProductTaxClassification,
  roundDivHalfUp,
  TaxCalculationError,
  validateOfflineSaleTaxSnapshot,
} from '../src/shared/tax-engine.ts';
import type {
  ProductTaxOverrideRecord,
  SaleTaxSnapshot,
  SupplierPurchaseRecord,
} from '../src/shared/tax-types.ts';
import type { CategoryRecord, ProductRecord, RefundRecord, SaleRecord } from '../src/shared/types.ts';

describe('Spanish VAT calculation engine (Phase 01)', () => {
  it('performs deterministic half-away-from-zero BigInt integer division rounding', () => {
    expect(roundDivHalfUp(1n, 2n)).toBe(1n);
    expect(roundDivHalfUp(3n, 2n)).toBe(2n);
    expect(roundDivHalfUp(5n, 2n)).toBe(3n);
    expect(roundDivHalfUp(4n, 2n)).toBe(2n);
    expect(roundDivHalfUp(-1n, 2n)).toBe(-1n);
    expect(roundDivHalfUp(-3n, 2n)).toBe(-2n);
    expect(roundDivHalfUp(0n, 100n)).toBe(0n);
    expect(() => roundDivHalfUp(10n, 0n)).toThrow();
  });

  it('calculates VAT-inclusive 21%, 10%, 4%, and arbitrary legal rates (5%, 7.5%) accurately', () => {
    // €121.00 VAT-inclusive @ 21% => €100.00 base + €21.00 VAT = €121.00 total
    expect(
      calculateAmountTaxBreakdown({
        amountCents: 12100,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'standard',
        vatRateBps: 2100,
      })
    ).toMatchObject({ taxableBaseCents: 10000, vatCents: 2100, recargoCents: 0, totalCents: 12100 });

    // €110.00 VAT-inclusive @ 10% => €100.00 base + €10.00 VAT = €110.00 total
    expect(
      calculateAmountTaxBreakdown({
        amountCents: 11000,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'reduced',
        vatRateBps: 1000,
      })
    ).toMatchObject({ taxableBaseCents: 10000, vatCents: 1000, recargoCents: 0, totalCents: 11000 });

    // €104.00 VAT-inclusive @ 4% => €100.00 base + €4.00 VAT = €104.00 total
    expect(
      calculateAmountTaxBreakdown({
        amountCents: 10400,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'super_reduced',
        vatRateBps: 400,
      })
    ).toMatchObject({ taxableBaseCents: 10000, vatCents: 400, recargoCents: 0, totalCents: 10400 });

    // Arbitrary Spanish legal rates: 5% and 7.5%
    expect(
      calculateAmountTaxBreakdown({
        amountCents: 10500,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'other_rate',
        vatRateBps: 500,
      })
    ).toMatchObject({ taxableBaseCents: 10000, vatCents: 500, totalCents: 10500 });

    expect(
      calculateAmountTaxBreakdown({
        amountCents: 10750,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'other_rate',
        vatRateBps: 750,
      })
    ).toMatchObject({ taxableBaseCents: 10000, vatCents: 750, totalCents: 10750 });
  });

  it('calculates VAT-exclusive pricing accurately and preserves base + vat + recargo = total', () => {
    const r21 = calculateAmountTaxBreakdown({
      amountCents: 10000,
      priceInputMode: 'vat_exclusive',
      taxTreatment: 'standard',
      vatRateBps: 2100,
    });
    expect(r21).toMatchObject({ taxableBaseCents: 10000, vatCents: 2100, recargoCents: 0, totalCents: 12100 });

    // With recargo de equivalencia (5.2% = 520 bps) separated cleanly from VAT
    const rWithRecargo = calculateAmountTaxBreakdown({
      amountCents: 10000,
      priceInputMode: 'vat_exclusive',
      taxTreatment: 'standard',
      vatRateBps: 2100,
      recargoRateBps: 520,
      includeRecargo: true,
    });
    expect(rWithRecargo).toMatchObject({
      taxableBaseCents: 10000,
      vatCents: 2100,
      recargoCents: 520,
      totalCents: 12620,
    });
    expect(rWithRecargo.taxableBaseCents + rWithRecargo.vatCents + rWithRecargo.recargoCents).toBe(
      rWithRecargo.totalCents
    );
  });

  it('distinguishes exempt vs zero-rated treatments and rejects unclassified without defaulting to 21%', () => {
    expect(
      calculateAmountTaxBreakdown({
        amountCents: 5000,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'exempt',
        vatRateBps: 0,
      })
    ).toMatchObject({ taxableBaseCents: 5000, vatCents: 0, totalCents: 5000 });

    expect(
      calculateAmountTaxBreakdown({
        amountCents: 5000,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'zero_rated',
        vatRateBps: 0,
      })
    ).toMatchObject({ taxableBaseCents: 5000, vatCents: 0, totalCents: 5000 });

    expect(() =>
      calculateAmountTaxBreakdown({
        amountCents: 5000,
        priceInputMode: 'vat_inclusive',
        taxTreatment: 'unclassified',
        vatRateBps: null,
      })
    ).toThrow(TaxCalculationError);
  });

  it('enforces 3-tier resolution: verified active product override > verified category > unverified (NEVER defaults to 21%)', () => {
    const product = { id: 99, name: 'Hibiscus Drink', categoryId: 1, category: 'Packaged Food' };
    const verifiedCat = {
      id: 1,
      name: 'Packaged Food',
      isActive: true,
      taxTreatment: 'super_reduced' as const,
      vatRateBps: 400,
      recargoRateBps: 50,
      taxVerificationStatus: 'verified' as const,
      taxEffectiveFrom: null,
      taxEffectiveTo: null,
    };
    const unverifiedCat = {
      id: 2,
      name: 'Drinks',
      isActive: true,
      taxTreatment: 'unclassified' as const,
      vatRateBps: null,
      recargoRateBps: null,
      taxVerificationStatus: 'unverified' as const,
      taxEffectiveFrom: null,
      taxEffectiveTo: null,
    };

    // Tier 3: Unverified category with no override -> unverified, NEVER defaults to 21%
    const unverifiedRes = resolveProductTaxClassification({
      product,
      category: unverifiedCat,
      productOverride: null,
      asOfIso: '2026-06-15T12:00:00.000Z',
    });
    expect(unverifiedRes.verified).toBe(false);
    expect(unverifiedRes.source).toBe('unverified');
    expect(unverifiedRes.vatRateBps).toBeNull();

    // Tier 2: Verified category inheritance
    const catRes = resolveProductTaxClassification({
      product,
      category: verifiedCat,
      productOverride: null,
      asOfIso: '2026-06-15T12:00:00.000Z',
    });
    expect(catRes.verified).toBe(true);
    expect(catRes.source).toBe('category');
    expect(catRes.vatRateBps).toBe(400);
    expect(catRes.recargoRateBps).toBe(50);

    // Tier 1: Verified product override within effective window beats category
    const activeOverride: ProductTaxOverrideRecord = {
      id: 10,
      shopId: 1,
      productId: 99,
      taxTreatment: 'standard',
      vatRateBps: 2100,
      recargoRateBps: 520,
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      effectiveTo: '2026-12-31T23:59:59.000Z',
      isActive: true,
      verificationStatus: 'verified',
      reason: 'Sweetened beverage taxed at 21%',
      updatedByStaffId: 1,
      updatedByEmail: 'owner@shop.es',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const overrideRes = resolveProductTaxClassification({
      product,
      category: verifiedCat,
      productOverride: activeOverride,
      asOfIso: '2026-06-15T12:00:00.000Z',
    });
    expect(overrideRes.verified).toBe(true);
    expect(overrideRes.source).toBe('product_override');
    expect(overrideRes.vatRateBps).toBe(2100);
    expect(overrideRes.recargoRateBps).toBe(520);

    // Expired override falls back to verified category
    const expiredOverrideRes = resolveProductTaxClassification({
      product,
      category: verifiedCat,
      productOverride: activeOverride,
      asOfIso: '2027-02-01T00:00:00.000Z',
    });
    expect(expiredOverrideRes.source).toBe('category');
    expect(expiredOverrideRes.vatRateBps).toBe(400);
  });

  it('computes mixed-rate sales with quantities, line discounts, and proportional cart discounts', () => {
    const snapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_inclusive',
      cartDiscountCents: 1000, // €10.00 distributed proportionally
      lines: [
        {
          productId: 1,
          quantity: 2,
          unitPriceCents: 1040, // €20.80 @ 4%
          lineDiscountCents: 0,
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
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
        {
          productId: 2,
          quantity: 1,
          unitPriceCents: 2420, // €24.20 - €4.20 line discount = €20.00 @ 21%
          lineDiscountCents: 420,
          classification: {
            productId: 2,
            source: 'product_override',
            verified: true,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 5,
            categoryName: 'Cosmetics and Skincare',
            overrideId: 7,
            rejectionReason: null,
          },
        },
      ],
    });

    expect(snapshot.schemaVersion).toBe('es-vat-v1');
    expect(snapshot.regime).toBe('general_vat');
    expect(snapshot.totalPayableCents).toBe(3080);
    expect(snapshot.taxableBaseCents + snapshot.totalVatCents).toBe(snapshot.totalPayableCents);
    expect(snapshot.breakdownByRate).toHaveLength(2);
    expect(
      snapshot.lines[0].allocatedCartDiscountCents + snapshot.lines[1].allocatedCartDiscountCents
    ).toBe(1000);
    expect(snapshot.totalRecargoCents).toBe(0);
  });

  it('handles recargo_de_equivalencia retail sales (consumers pay VAT only unless includeRecargoOnSale is true)', () => {
    const snapshot = calculateSaleTax({
      regime: 'recargo_de_equivalencia',
      taxConfigVersion: 3,
      priceInputMode: 'vat_inclusive',
      includeRecargoOnSale: false,
      lines: [
        {
          productId: 1,
          quantity: 1,
          unitPriceCents: 1210,
          classification: {
            productId: 1,
            source: 'category',
            verified: true,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 4,
            categoryName: 'Drinks',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    expect(snapshot.regime).toBe('recargo_de_equivalencia');
    expect(snapshot.taxableBaseCents).toBe(1000);
    expect(snapshot.totalVatCents).toBe(210);
    expect(snapshot.totalRecargoCents).toBe(0);
    expect(snapshot.totalPayableCents).toBe(1210);
  });

  it('reverses exact historical VAT on partial and full refunds from original sale snapshot', () => {
    const saleSnapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 1,
          quantity: 2,
          unitPriceCents: 520, // €10.40 @ 4% => €10.00 base + €0.40 VAT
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
          quantity: 1,
          unitPriceCents: 1210, // €12.10 @ 21% => €10.00 base + €2.10 VAT
          classification: {
            productId: 2,
            source: 'category',
            verified: true,
            taxTreatment: 'standard',
            vatRateBps: 2100,
            recargoRateBps: 520,
            effectiveFrom: null,
            effectiveTo: null,
            categoryId: 5,
            categoryName: 'Cosmetics and Skincare',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    // Partial refund: 1 of the 2 yams (€5.20)
    const partialRefund = calculateRefundTaxFromSaleSnapshot({
      originalSaleId: 101,
      originalSnapshot: saleSnapshot,
      refundLines: [{ productId: 1, quantity: 1 }],
    });
    expect(partialRefund.totalRefundCents).toBe(520);
    expect(partialRefund.taxableBaseCents).toBe(500);
    expect(partialRefund.totalVatCents).toBe(20);
    expect(partialRefund.breakdownByRate).toHaveLength(1);
    expect(partialRefund.breakdownByRate[0].vatRateBps).toBe(400);

    // Full refund: all lines (€22.50)
    const fullRefund = calculateRefundTaxFromSaleSnapshot({
      originalSaleId: 101,
      originalSnapshot: saleSnapshot,
      refundLines: [
        { productId: 1, quantity: 2 },
        { productId: 2, quantity: 1 },
      ],
    });
    expect(fullRefund.totalRefundCents).toBe(saleSnapshot.totalPayableCents);
    expect(fullRefund.taxableBaseCents).toBe(saleSnapshot.taxableBaseCents);
    expect(fullRefund.totalVatCents).toBe(saleSnapshot.totalVatCents);
  });

  it('separates domestic Spanish supplier VAT and Recargo de Equivalencia on purchase lines', () => {
    const line = calculateSupplierPurchaseLine({
      quantity: 10,
      unitCostCents: 1000, // €100.00 base
      vatRateBps: 2100, // 21% => €21.00 VAT
      recargoApplicable: true,
      recargoRateBps: 520, // 5.2% => €5.20 Recargo
    });

    expect(line).toEqual({
      taxableBaseCents: 10000,
      vatCents: 2100,
      recargoCents: 520,
      lineTotalCents: 12620,
      vatRateBps: 2100,
      recargoRateBps: 520,
      calculatedVatCents: 2100,
      calculatedRecargoCents: 520,
      calculatedLineTotalCents: 12620,
      reconciliationVarianceCents: 0,
    });
  });

  it('enforces explicit supplier recargo consistency and ±0.02 EUR printed invoice reconciliation (Phase 01A)', () => {
    // recargoApplicable: true with 0/missing recargoRateBps MUST fail
    expect(() =>
      calculateSupplierPurchaseLine({
        quantity: 2,
        unitCostCents: 1000,
        vatRateBps: 1000,
        recargoApplicable: true,
        recargoRateBps: 0,
      })
    ).toThrow(TaxCalculationError);

    // recargoApplicable: false with non-zero recargoRateBps MUST fail
    expect(() =>
      calculateSupplierPurchaseLine({
        quantity: 2,
        unitCostCents: 1000,
        vatRateBps: 1000,
        recargoApplicable: false,
        recargoRateBps: 140,
      })
    ).toThrow(TaxCalculationError);

    // Printed invoice amounts within ±€0.02 tolerance succeed and preserve both printed & calculated figures
    const reconciled = calculateSupplierPurchaseLine({
      quantity: 3,
      unitCostCents: 333, // €9.99 base -> calculated 21% VAT = 210c, calculated 5.2% RE = 52c, calc total = 1261c
      vatRateBps: 2100,
      recargoApplicable: true,
      recargoRateBps: 520,
      printedTaxableBaseCents: 999,
      printedVatCents: 211, // +1c rounding difference on supplier invoice
      printedRecargoCents: 51, // -1c rounding difference on supplier invoice
      printedLineTotalCents: 1261,
    });
    expect(reconciled.vatCents).toBe(211);
    expect(reconciled.calculatedVatCents).toBe(210);
    expect(reconciled.recargoCents).toBe(51);
    expect(reconciled.calculatedRecargoCents).toBe(52);
    expect(reconciled.lineTotalCents).toBe(1261);
    expect(reconciled.calculatedLineTotalCents).toBe(1261);
    expect(reconciled.reconciliationVarianceCents).toBe(0);

    // Printed VAT variance of +2c is within tolerance and records +2c variance
    const withinTwoCents = calculateSupplierPurchaseLine({
      quantity: 1,
      unitCostCents: 1000,
      vatRateBps: 1000,
      recargoApplicable: false,
      printedVatCents: 102,
      printedLineTotalCents: 1102,
    });
    expect(withinTwoCents.vatCents).toBe(102);
    expect(withinTwoCents.calculatedVatCents).toBe(100);
    expect(withinTwoCents.reconciliationVarianceCents).toBe(2);

    // Printed VAT variance of +3c exceeds ±€0.02 tolerance -> MUST reject
    expect(() =>
      calculateSupplierPurchaseLine({
        quantity: 1,
        unitCostCents: 1000,
        vatRateBps: 1000,
        recargoApplicable: false,
        printedVatCents: 103,
        printedLineTotalCents: 1103,
      })
    ).toThrow(TaxCalculationError);

    // Printed total != base + vat + recargo -> MUST reject
    expect(() =>
      calculateSupplierPurchaseLine({
        quantity: 1,
        unitCostCents: 1000,
        vatRateBps: 1000,
        recargoApplicable: false,
        printedVatCents: 100,
        printedLineTotalCents: 1101,
      })
    ).toThrow(TaxCalculationError);
  });

  it('validates offline sale tax snapshots strictly without recalculating with current rates (Phase 01A)', () => {
    const validSnap = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 1,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 1,
          quantity: 1,
          unitPriceCents: 1040,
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
            categoryName: 'Packaged Food',
            overrideId: null,
            rejectionReason: null,
          },
        },
      ],
    });

    const verified = validateOfflineSaleTaxSnapshot({
      snapshot: validSnap,
      expectedTotalCents: 1040,
      expectedLineCount: 1,
    });
    expect(verified.totalVatCents).toBe(40);
    expect(verified.taxableBaseCents).toBe(1000);

    // Tampered totalPayableCents must fail
    expect(() =>
      validateOfflineSaleTaxSnapshot({
        snapshot: { ...validSnap, totalPayableCents: 999 },
        expectedTotalCents: 1040,
        expectedLineCount: 1,
      })
    ).toThrow(TaxCalculationError);

    // Tampered arithmetic (base + vat != totalPayableCents) must fail
    expect(() =>
      validateOfflineSaleTaxSnapshot({
        snapshot: { ...validSnap, totalVatCents: 0 },
        expectedTotalCents: 1040,
        expectedLineCount: 1,
      })
    ).toThrow(TaxCalculationError);
  });

  it('aggregates Spanish tax report across sales, refunds, and domestic supplier purchases', () => {
    const saleSnap: SaleTaxSnapshot = calculateSaleTax({
      regime: 'general_vat',
      taxConfigVersion: 2,
      priceInputMode: 'vat_inclusive',
      lines: [
        {
          productId: 1,
          quantity: 1,
          unitPriceCents: 12100,
          classification: {
            productId: 1,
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
    const refundSnap = calculateRefundTaxFromSaleSnapshot({
      originalSaleId: 1,
      originalSnapshot: saleSnap,
      refundLines: [{ productId: 1, quantity: 1 }],
    });

    const mockSale = {
      id: 1,
      status: 'completed',
      occurredAt: '2026-02-10T10:00:00.000Z',
      completedAt: '2026-02-10T10:00:00.000Z',
      financialBreakdownSnapshot: saleSnap as unknown as SaleRecord['financialBreakdownSnapshot'],
    } as SaleRecord;

    const mockRefund = {
      id: 1,
      createdAt: '2026-02-12T10:00:00.000Z',
      fiscalMetadata: refundSnap as unknown as RefundRecord['fiscalMetadata'],
    } as RefundRecord;

    const supplierPurchase: SupplierPurchaseRecord = {
      id: 1,
      shopId: 1,
      idempotencyKey: null,
      supplierId: 1,
      supplierName: 'Distribuciones Iberia SL',
      supplierTaxId: 'B12345678',
      supplierAddress: 'Madrid',
      supplierInvoiceNumber: 'FAC-2026-001',
      invoiceDate: '2026-02-15T00:00:00.000Z',
      currencyCode: 'EUR',
      taxableBaseCents: 5000,
      totalVatCents: 1050,
      totalRecargoCents: 260,
      totalCostCents: 6310,
      vatDeductibleStatus: 'deductible',
      paymentStatus: 'paid',
      documentReference: '',
      notes: '',
      lines: [
        {
          id: 1,
          purchaseId: 1,
          productId: null,
          description: 'Detergent',
          sku: 'DET-1',
          quantity: 5,
          unitCostCents: 1000,
          taxableBaseCents: 5000,
          vatRateBps: 2100,
          vatCents: 1050,
          recargoApplicable: true,
          recargoRateBps: 520,
          recargoCents: 260,
          lineTotalCents: 6310,
          calculatedVatCents: 1050,
          calculatedRecargoCents: 260,
          calculatedLineTotalCents: 6310,
          reconciliationVarianceCents: 0,
        },
      ],
      recordedByStaffId: 1,
      recordedByEmail: 'owner@shop.es',
      createdAt: '2026-02-15T10:00:00.000Z',
      updatedAt: '2026-02-15T10:00:00.000Z',
    };

    const categories: CategoryRecord[] = [
      {
        id: 1,
        shopId: 1,
        parentId: null,
        name: 'Drinks',
        slug: 'drinks',
        description: '',
        isActive: true,
        taxTreatment: 'unclassified',
        vatRateBps: null,
        recargoRateBps: null,
        taxVerificationStatus: 'unverified',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const products = [
      {
        id: 50,
        sku: 'UNVER-1',
        name: 'Unclassified Drink',
        category: 'Drinks',
        categoryId: 1,
        isActive: true,
      },
    ] as ProductRecord[];

    const report = buildSpanishTaxReport({
      regime: 'general_vat',
      liveCheckoutTaxEnabled: true,
      dateFrom: '2026-01-01T00:00:00.000Z',
      dateTo: '2026-03-31T23:59:59.999Z',
      sales: [mockSale],
      refunds: [mockRefund],
      supplierPurchases: [supplierPurchase],
      products,
      categories,
      productOverrides: [],
    });

    expect(report.regime).toBe('general_vat');
    expect(report.modeloAutomationEnabled).toBe(false);
    expect(report.summary.salesTaxableBaseCents).toBe(10000);
    expect(report.summary.salesOutputVatCents).toBe(2100);
    expect(report.summary.refundOutputVatCents).toBe(2100);
    expect(report.summary.netOutputVatCents).toBe(0);
    expect(report.summary.supplierVatPaidCents).toBe(1050);
    expect(report.summary.potentiallyDeductibleInputVatCents).toBe(1050);
    expect(report.summary.supplierRecargoDeEquivalenciaCents).toBe(260);
    expect(report.summary.unclassifiedProductsCount).toBe(1);
    expect(report.summary.unverifiedCategoriesCount).toBe(1);
    expect(report.quarterlySummaries).toHaveLength(1);
    expect(report.quarterlySummaries[0].periodKey).toBe('2026-Q1');
  });
});

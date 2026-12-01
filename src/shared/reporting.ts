import { sanitizeCsvCell, serializeRowsToCsv } from './csv.ts';
import type {
  CashShiftRecord,
  CashierPerformanceRow,
  CategoryPerformanceRow,
  LowStockReportRow,
  PaymentMethodBreakdown,
  ProductPerformanceRow,
  ProductRecord,
  RefundRecord,
  ReportCsvDataset,
  ReportGranularity,
  ReportsOverviewResponse,
  SaleRecord,
  SalesTimeSeriesBucket,
} from './types.ts';

/**
 * Pure integer-cent cash drawer reconciliation math.
 * Expected closing cash = Opening + Cash Sales + Cash Deposits - Withdrawals - Cash Refunds.
 */
export function computeExpectedClosingCashCents(params: {
  openingBalanceCents: number;
  cashSalesCents: number;
  cashDepositsCents: number;
  cashWithdrawalsCents: number;
  cashRefundsCents: number;
}): number {
  return (
    params.openingBalanceCents +
    params.cashSalesCents +
    params.cashDepositsCents -
    params.cashWithdrawalsCents -
    params.cashRefundsCents
  );
}

/**
 * Positive variance = cash overage; negative variance = cash shortage; 0 = balanced.
 */
export function computeCashVarianceCents(
  actualCashCountCents: number,
  expectedClosingCents: number
): number {
  return actualCashCountCents - expectedClosingCents;
}

/**
 * Formats an ISO timestamp into a deterministic UTC period bucket key (`daily`, `weekly` ISO-week, `monthly`).
 */
export function getPeriodBucket(
  isoTimestamp: string,
  granularity: ReportGranularity
): { periodKey: string; label: string } {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return { periodKey: 'unknown', label: 'Unknown' };
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');

  if (granularity === 'daily') {
    const key = `${yyyy}-${mm}-${dd}`;
    return { periodKey: key, label: `${dd}/${mm}` };
  }

  if (granularity === 'monthly') {
    const key = `${yyyy}-${mm}`;
    return { periodKey: key, label: key };
  }

  // ISO-8601 week calculation (UTC)
  const tmp = new Date(Date.UTC(yyyy, date.getUTCMonth(), date.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  const weekStr = String(weekNo).padStart(2, '0');
  const weekYear = tmp.getUTCFullYear();
  const key = `${weekYear}-W${weekStr}`;
  return { periodKey: key, label: `W${weekStr} ${String(weekYear).slice(2)}` };
}

export interface ReportsAggregationInput {
  sales: SaleRecord[];
  refunds: RefundRecord[];
  products: ProductRecord[];
  filters: {
    granularity: ReportGranularity;
    dateFrom: string | null;
    dateTo: string | null;
    staffUserId: number | null;
    paymentMethod: string | null;
    terminalId: number | null;
  };
}

function isWithinDateWindow(
  isoDate: string,
  dateFrom: string | null,
  dateTo: string | null
): boolean {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return false;
  if (dateFrom) {
    const fromIso = dateFrom.length === 10 ? `${dateFrom}T00:00:00.000Z` : dateFrom;
    const fromTs = Date.parse(fromIso);
    if (!Number.isNaN(fromTs) && ts < fromTs) return false;
  }
  if (dateTo) {
    const toIso = dateTo.length === 10 ? `${dateTo}T23:59:59.999Z` : dateTo;
    const toTs = Date.parse(toIso);
    if (!Number.isNaN(toTs) && ts > toTs) return false;
  }
  return true;
}

/**
 * Authoritative, tax-free operational & financial report aggregator.
 * Computes exact integer-cent totals across sales, partial/full refunds, split payments,
 * products, categories, cashiers, and live inventory valuation.
 */
export function buildReportsOverview(input: ReportsAggregationInput): ReportsOverviewResponse {
  const { filters } = input;
  const productMap = new Map<number, ProductRecord>();
  for (const p of input.products) {
    productMap.set(p.id, p);
  }

  // Filter completed sales matching report filters
  const filteredSales = input.sales.filter((sale) => {
    if (sale.status !== 'completed') return false;
    if (!isWithinDateWindow(sale.completedAt ?? sale.occurredAt, filters.dateFrom, filters.dateTo)) {
      return false;
    }
    if (filters.staffUserId && sale.staffUserId !== filters.staffUserId) return false;
    if (filters.terminalId && sale.terminalId !== filters.terminalId) return false;
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      if (sale.paymentMethod !== filters.paymentMethod) return false;
    }
    return true;
  });

  const saleById = new Map<number, SaleRecord>();
  for (const s of input.sales) {
    saleById.set(s.id, s);
  }

  // Filter refunds matching report filters
  const filteredRefunds = input.refunds.filter((ref) => {
    if (!isWithinDateWindow(ref.createdAt, filters.dateFrom, filters.dateTo)) return false;
    const origSale = saleById.get(ref.saleId);
    if (filters.staffUserId) {
      const matchesCashier =
        origSale?.staffUserId === filters.staffUserId ||
        ref.processedByStaffId === filters.staffUserId;
      if (!matchesCashier) return false;
    }
    if (filters.terminalId && ref.terminalId !== filters.terminalId) return false;
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      if (filters.paymentMethod === 'cash' && ref.refundMethod !== 'cash') return false;
      if (
        filters.paymentMethod === 'external_card_terminal' &&
        ref.refundMethod !== 'card_external'
      ) {
        return false;
      }
      if (filters.paymentMethod === 'split' && origSale?.paymentMethod !== 'split') return false;
    }
    return true;
  });

  // 1. Period Time Series (Daily / Weekly / Monthly)
  const bucketMap = new Map<string, SalesTimeSeriesBucket>();
  const ensureBucket = (iso: string): SalesTimeSeriesBucket => {
    const { periodKey, label } = getPeriodBucket(iso, filters.granularity);
    let bucket = bucketMap.get(periodKey);
    if (!bucket) {
      bucket = {
        periodKey,
        label,
        salesCount: 0,
        grossSalesCents: 0,
        refundsCount: 0,
        refundsCents: 0,
        netSalesCents: 0,
        averageTicketCents: 0,
      };
      bucketMap.set(periodKey, bucket);
    }
    return bucket;
  };

  let grossSalesCents = 0;
  for (const sale of filteredSales) {
    grossSalesCents += sale.totalCents;
    const bucket = ensureBucket(sale.completedAt ?? sale.occurredAt);
    bucket.salesCount += 1;
    bucket.grossSalesCents += sale.totalCents;
  }

  let totalRefundsCents = 0;
  for (const ref of filteredRefunds) {
    totalRefundsCents += ref.amountCents;
    const bucket = ensureBucket(ref.createdAt);
    bucket.refundsCount += 1;
    bucket.refundsCents += ref.amountCents;
  }

  const periodSeries = Array.from(bucketMap.values())
    .sort((a, b) => a.periodKey.localeCompare(b.periodKey))
    .map((b) => ({
      ...b,
      netSalesCents: b.grossSalesCents - b.refundsCents,
      averageTicketCents: b.salesCount > 0 ? Math.round(b.grossSalesCents / b.salesCount) : 0,
    }));

  // 2. Payment Method Breakdown (cash vs card attributed precisely from approved legs)
  let cashCents = 0;
  let cashCount = 0;
  let cardCents = 0;
  let cardCount = 0;
  let splitSalesCount = 0;

  for (const sale of filteredSales) {
    if (sale.paymentMethod === 'split') splitSalesCount += 1;
    const approvedLegs = (sale.payments ?? []).filter((p) => p.status === 'approved');
    if (approvedLegs.length > 0) {
      for (const leg of approvedLegs) {
        if (leg.method === 'cash') {
          cashCents += leg.amountCents;
          cashCount += 1;
        } else {
          cardCents += leg.amountCents;
          cardCount += 1;
        }
      }
    } else if (sale.paymentMethod === 'external_card_terminal') {
      cardCents += sale.totalCents;
      cardCount += 1;
    } else {
      cashCents += sale.totalCents;
      cashCount += 1;
    }
  }

  const totalCollectedCents = cashCents + cardCents;
  const paymentBreakdown: PaymentMethodBreakdown = {
    cashCents,
    cashCount,
    cashSharePct:
      totalCollectedCents > 0 ? Math.round((cashCents / totalCollectedCents) * 1000) / 10 : 0,
    cardCents,
    cardCount,
    cardSharePct:
      totalCollectedCents > 0 ? Math.round((cardCents / totalCollectedCents) * 1000) / 10 : 0,
    splitSalesCount,
    totalCollectedCents,
  };

  // 3. Product Performance & Category Performance
  const productPerfMap = new Map<number, ProductPerformanceRow>();
  const categoryPerfMap = new Map<
    string,
    {
      category: string;
      productIds: Set<number>;
      unitsSold: number;
      grossRevenueCents: number;
      refundedCents: number;
    }
  >();

  const ensureCategory = (catName: string) => {
    const key = catName.trim() || 'Uncategorized';
    let entry = categoryPerfMap.get(key);
    if (!entry) {
      entry = {
        category: key,
        productIds: new Set<number>(),
        unitsSold: 0,
        grossRevenueCents: 0,
        refundedCents: 0,
      };
      categoryPerfMap.set(key, entry);
    }
    return entry;
  };

  for (const sale of filteredSales) {
    for (const item of sale.items ?? []) {
      const prod = productMap.get(item.productId);
      const categoryName = prod?.category || 'Uncategorized';
      let row = productPerfMap.get(item.productId);
      if (!row) {
        row = {
          productId: item.productId,
          sku: item.skuSnapshot,
          name: item.productNameSnapshot,
          category: categoryName,
          unitsSold: 0,
          unitsRefunded: 0,
          netUnitsSold: 0,
          grossRevenueCents: 0,
          refundedCents: 0,
          netRevenueCents: 0,
          currentStock: prod?.stockQuantity ?? 0,
          lowStockThreshold: prod?.lowStockThreshold ?? 0,
        };
        productPerfMap.set(item.productId, row);
      }
      row.unitsSold += item.quantity;
      row.grossRevenueCents += item.lineTotalCents;

      const cat = ensureCategory(categoryName);
      cat.productIds.add(item.productId);
      cat.unitsSold += item.quantity;
      cat.grossRevenueCents += item.lineTotalCents;
    }
  }

  for (const ref of filteredRefunds) {
    for (const item of ref.items ?? []) {
      const prod = productMap.get(item.productId);
      const categoryName = prod?.category || 'Uncategorized';
      let row = productPerfMap.get(item.productId);
      if (!row) {
        row = {
          productId: item.productId,
          sku: item.skuSnapshot,
          name: item.productNameSnapshot,
          category: categoryName,
          unitsSold: 0,
          unitsRefunded: 0,
          netUnitsSold: 0,
          grossRevenueCents: 0,
          refundedCents: 0,
          netRevenueCents: 0,
          currentStock: prod?.stockQuantity ?? 0,
          lowStockThreshold: prod?.lowStockThreshold ?? 0,
        };
        productPerfMap.set(item.productId, row);
      }
      row.unitsRefunded += item.quantity;
      row.refundedCents += item.lineRefundCents;

      const cat = ensureCategory(categoryName);
      cat.productIds.add(item.productId);
      cat.refundedCents += item.lineRefundCents;
    }
  }

  const productPerformance: ProductPerformanceRow[] = Array.from(productPerfMap.values())
    .map((r) => ({
      ...r,
      netUnitsSold: r.unitsSold - r.unitsRefunded,
      netRevenueCents: r.grossRevenueCents - r.refundedCents,
    }))
    .sort((a, b) => b.netRevenueCents - a.netRevenueCents || b.unitsSold - a.unitsSold);

  const totalCatGross = Array.from(categoryPerfMap.values()).reduce(
    (sum, c) => sum + c.grossRevenueCents,
    0
  );
  const categoryPerformance: CategoryPerformanceRow[] = Array.from(categoryPerfMap.values())
    .map((c) => ({
      category: c.category,
      productCount: c.productIds.size,
      unitsSold: c.unitsSold,
      grossRevenueCents: c.grossRevenueCents,
      refundedCents: c.refundedCents,
      netRevenueCents: c.grossRevenueCents - c.refundedCents,
      sharePct:
        totalCatGross > 0 ? Math.round((c.grossRevenueCents / totalCatGross) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.netRevenueCents - a.netRevenueCents);

  // 4. Cashier Performance
  const cashierMap = new Map<number, CashierPerformanceRow>();
  const ensureCashier = (staffUserId: number, cashierName: string): CashierPerformanceRow => {
    let row = cashierMap.get(staffUserId);
    if (!row) {
      row = {
        staffUserId,
        cashierName: cashierName || `Staff #${staffUserId}`,
        salesCount: 0,
        grossSalesCents: 0,
        cashSalesCents: 0,
        cardSalesCents: 0,
        refundsCount: 0,
        refundsCents: 0,
        netSalesCents: 0,
        averageTicketCents: 0,
      };
      cashierMap.set(staffUserId, row);
    }
    return row;
  };

  for (const sale of filteredSales) {
    const row = ensureCashier(sale.staffUserId, sale.cashierNameSnapshot);
    row.salesCount += 1;
    row.grossSalesCents += sale.totalCents;

    const approvedLegs = (sale.payments ?? []).filter((p) => p.status === 'approved');
    if (approvedLegs.length > 0) {
      for (const leg of approvedLegs) {
        if (leg.method === 'cash') row.cashSalesCents += leg.amountCents;
        else row.cardSalesCents += leg.amountCents;
      }
    } else if (sale.paymentMethod === 'external_card_terminal') {
      row.cardSalesCents += sale.totalCents;
    } else {
      row.cashSalesCents += sale.totalCents;
    }
  }

  for (const ref of filteredRefunds) {
    const origSale = saleById.get(ref.saleId);
    const cashierId = origSale?.staffUserId ?? ref.processedByStaffId;
    const cashierName = origSale?.cashierNameSnapshot ?? ref.processedByName;
    const row = ensureCashier(cashierId, cashierName);
    row.refundsCount += 1;
    row.refundsCents += ref.amountCents;
  }

  const cashierPerformance: CashierPerformanceRow[] = Array.from(cashierMap.values())
    .map((c) => ({
      ...c,
      netSalesCents: c.grossSalesCents - c.refundsCents,
      averageTicketCents: c.salesCount > 0 ? Math.round(c.grossSalesCents / c.salesCount) : 0,
    }))
    .sort((a, b) => b.netSalesCents - a.netSalesCents);

  // 5. Refund Summary Report
  let fullRefundsCount = 0;
  let partialRefundsCount = 0;
  let cashRefundedCents = 0;
  let cardRefundedCents = 0;
  for (const ref of filteredRefunds) {
    if (ref.refundType === 'full') fullRefundsCount += 1;
    else partialRefundsCount += 1;
    if (ref.refundMethod === 'cash') cashRefundedCents += ref.amountCents;
    else cardRefundedCents += ref.amountCents;
  }

  // 6. Live Inventory Valuation & Low-Stock Products
  const activeProducts = input.products.filter((p) => p.isActive);
  let inventoryCostValueCents = 0;
  let inventoryRetailValueCents = 0;
  let totalStockUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  const lowStockProducts: LowStockReportRow[] = [];

  for (const prod of activeProducts) {
    const qty = Math.max(0, prod.stockQuantity);
    totalStockUnits += qty;
    inventoryCostValueCents += qty * Math.max(0, prod.purchasePriceCents ?? 0);
    inventoryRetailValueCents += qty * Math.max(0, prod.unitPriceCents);

    if (qty === 0) outOfStockCount += 1;
    if (qty <= prod.lowStockThreshold) {
      lowStockCount += 1;
      lowStockProducts.push({
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        category: prod.category,
        supplierName: prod.supplierName ?? '',
        stockQuantity: qty,
        lowStockThreshold: prod.lowStockThreshold,
        purchasePriceCents: prod.purchasePriceCents ?? 0,
        unitPriceCents: prod.unitPriceCents,
        deficitUnits: Math.max(0, prod.lowStockThreshold - qty),
      });
    }
  }

  lowStockProducts.sort((a, b) => a.stockQuantity - b.stockQuantity || b.deficitUnits - a.deficitUnits);

  const salesCount = filteredSales.length;
  const netSalesCents = grossSalesCents - totalRefundsCents;
  const averageTransactionValueCents =
    salesCount > 0 ? Math.round(grossSalesCents / salesCount) : 0;

  return {
    filters,
    kpis: {
      grossSalesCents,
      totalRefundsCents,
      netSalesCents,
      salesCount,
      refundsCount: filteredRefunds.length,
      averageTransactionValueCents,
      inventoryCostValueCents,
      inventoryRetailValueCents,
      potentialGrossMarginCents: inventoryRetailValueCents - inventoryCostValueCents,
      totalActiveSkus: activeProducts.length,
      totalStockUnits,
      lowStockCount,
      outOfStockCount,
    },
    periodSeries,
    paymentBreakdown,
    productPerformance,
    categoryPerformance,
    cashierPerformance,
    refundReport: {
      totalRefundsCount: filteredRefunds.length,
      fullRefundsCount,
      partialRefundsCount,
      totalRefundedCents: totalRefundsCents,
      cashRefundedCents,
      cardRefundedCents,
      recentRefunds: [...filteredRefunds].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    },
    lowStockProducts,
    generatedAt: new Date().toISOString(),
  };
}

function centsToDecimalString(cents: number): string {
  const safe = Math.trunc(cents);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const euros = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}${euros}.${String(rem).padStart(2, '0')}`;
}

/**
 * Generates RFC-4180 formula-injection-safe CSV exports for operational reports & shift history.
 * Strictly tax-free (gross/net EUR only).
 */
export function exportReportDatasetToCsv(
  dataset: ReportCsvDataset,
  overview: ReportsOverviewResponse,
  shifts: CashShiftRecord[] = []
): { filename: string; csv: string } {
  const dateTag = new Date().toISOString().slice(0, 10);

  switch (dataset) {
    case 'sales_series':
      return {
        filename: `retailflow-sales-${overview.filters.granularity}-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'period_key',
            'sales_count',
            'gross_sales_eur',
            'refunds_count',
            'refunds_eur',
            'net_sales_eur',
            'avg_ticket_eur',
          ],
          overview.periodSeries.map((row) => [
            row.periodKey,
            row.salesCount,
            centsToDecimalString(row.grossSalesCents),
            row.refundsCount,
            centsToDecimalString(row.refundsCents),
            centsToDecimalString(row.netSalesCents),
            centsToDecimalString(row.averageTicketCents),
          ])
        ),
      };

    case 'product_performance':
      return {
        filename: `retailflow-product-performance-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'sku',
            'product_name',
            'category',
            'units_sold',
            'units_refunded',
            'net_units_sold',
            'gross_revenue_eur',
            'refunded_eur',
            'net_revenue_eur',
            'current_stock',
          ],
          overview.productPerformance.map((row) => [
            row.sku,
            row.name,
            row.category,
            row.unitsSold,
            row.unitsRefunded,
            row.netUnitsSold,
            centsToDecimalString(row.grossRevenueCents),
            centsToDecimalString(row.refundedCents),
            centsToDecimalString(row.netRevenueCents),
            row.currentStock,
          ])
        ),
      };

    case 'category_performance':
      return {
        filename: `retailflow-category-performance-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'category',
            'skus_sold',
            'units_sold',
            'gross_revenue_eur',
            'refunded_eur',
            'net_revenue_eur',
            'share_pct',
          ],
          overview.categoryPerformance.map((row) => [
            row.category,
            row.productCount,
            row.unitsSold,
            centsToDecimalString(row.grossRevenueCents),
            centsToDecimalString(row.refundedCents),
            centsToDecimalString(row.netRevenueCents),
            row.sharePct.toFixed(1),
          ])
        ),
      };

    case 'cashier_performance':
      return {
        filename: `retailflow-cashier-performance-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'cashier_name',
            'sales_count',
            'gross_sales_eur',
            'cash_sales_eur',
            'card_sales_eur',
            'refunds_count',
            'refunds_eur',
            'net_sales_eur',
            'avg_ticket_eur',
          ],
          overview.cashierPerformance.map((row) => [
            row.cashierName,
            row.salesCount,
            centsToDecimalString(row.grossSalesCents),
            centsToDecimalString(row.cashSalesCents),
            centsToDecimalString(row.cardSalesCents),
            row.refundsCount,
            centsToDecimalString(row.refundsCents),
            centsToDecimalString(row.netSalesCents),
            centsToDecimalString(row.averageTicketCents),
          ])
        ),
      };

    case 'refunds':
      return {
        filename: `retailflow-refunds-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'refund_number',
            'sale_number',
            'created_at',
            'terminal_code',
            'refund_type',
            'refund_method',
            'amount_eur',
            'processed_by',
            'authorized_by',
            'authorized_role',
            'restocked',
            'reason',
          ],
          overview.refundReport.recentRefunds.map((r) => [
            r.refundNumber,
            r.saleNumberSnapshot,
            r.createdAt,
            r.terminalCodeSnapshot,
            r.refundType,
            r.refundMethod,
            centsToDecimalString(r.amountCents),
            r.processedByName,
            r.authorizedByName,
            r.authorizedByRole,
            r.restockItems ? 'true' : 'false',
            r.reason,
          ])
        ),
      };

    case 'low_stock':
      return {
        filename: `retailflow-low-stock-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'sku',
            'product_name',
            'category',
            'supplier',
            'stock_quantity',
            'low_stock_threshold',
            'deficit_units',
            'purchase_price_eur',
            'selling_price_eur',
          ],
          overview.lowStockProducts.map((row) => [
            row.sku,
            row.name,
            row.category,
            row.supplierName,
            row.stockQuantity,
            row.lowStockThreshold,
            row.deficitUnits,
            centsToDecimalString(row.purchasePriceCents),
            centsToDecimalString(row.unitPriceCents),
          ])
        ),
      };

    case 'cash_shifts':
      return {
        filename: `retailflow-cash-shifts-${dateTag}.csv`,
        csv: serializeRowsToCsv(
          [
            'shift_code',
            'terminal_code',
            'status',
            'opened_by',
            'closed_by',
            'opened_at',
            'closed_at',
            'opening_balance_eur',
            'cash_sales_eur',
            'cash_deposits_eur',
            'cash_withdrawals_eur',
            'cash_refunds_eur',
            'expected_closing_eur',
            'actual_cash_count_eur',
            'variance_eur',
          ],
          shifts.map((s) => [
            s.shiftCode,
            s.terminalCodeSnapshot,
            s.status,
            s.openedByName,
            s.closedByName || '',
            s.openedAt,
            s.closedAt || '',
            centsToDecimalString(s.openingBalanceCents),
            centsToDecimalString(s.cashSalesCents),
            centsToDecimalString(s.cashDepositsCents),
            centsToDecimalString(s.cashWithdrawalsCents),
            centsToDecimalString(s.cashRefundsCents),
            centsToDecimalString(s.expectedClosingCents),
            s.actualCashCountCents !== null ? centsToDecimalString(s.actualCashCountCents) : '',
            s.varianceCents !== null ? centsToDecimalString(s.varianceCents) : '',
          ])
        ),
      };

    default:
      return {
        filename: `retailflow-report-${sanitizeCsvCell(dataset)}-${dateTag}.csv`,
        csv: '',
      };
  }
}

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Euro,
  Package,
  Plus,
  Receipt,
  ScanBarcode,
  Wallet,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import type { DashboardSummary, ProductRecord } from '../../shared/types.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import { DEV_FIXTURE_DASHBOARD, DEV_FIXTURE_PRODUCTS } from '../../lib/fixtures/devFixtures.ts';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Card } from '../../components/ui/Card.tsx';
import { SalesTrendChart } from '../../components/ui/SalesTrendChart.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { Skeleton } from '../../components/ui/Skeleton.tsx';
import type { NavSection } from '../../components/layout/Sidebar.tsx';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  products: ProductRecord[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate: (section: NavSection) => void;
  onOpenNewProduct: () => void;
}

export function DashboardView({
  summary,
  products,
  loading,
  error,
  onRetry,
  onNavigate,
  onOpenNewProduct,
}: DashboardViewProps) {
  const { locale, t } = useI18n();
  const [forceEmpty, setForceEmpty] = useState(false);

  const hasLiveData =
    Boolean(summary && (summary.salesCount > 0 || summary.activeProductsCount > 0)) ||
    products.length > 0;

  const usingFixtures = !hasLiveData && !forceEmpty;

  const effectiveSummary: DashboardSummary | null = forceEmpty
    ? {
        totalSalesCents: 0,
        totalRefundsCents: 0,
        netSalesCents: 0,
        salesCount: 0,
        refundsCount: 0,
        averageTicketCents: 0,
        cashSalesCents: 0,
        cardSalesCents: 0,
        activeProductsCount: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
        inventoryCostValueCents: 0,
        inventoryRetailValueCents: 0,
        activeTerminalsCount: 1,
        activeStaffCount: 1,
        openShiftsCount: 0,
        openShiftExpectedCashCents: 0,
        monthlySeries: [],
        topProducts: [],
        categoryBreakdown: [],
        recentSales: [],
      }
    : hasLiveData
      ? summary
      : DEV_FIXTURE_DASHBOARD;

  const effectiveProducts = forceEmpty
    ? []
    : products.length > 0
      ? products
      : DEV_FIXTURE_PRODUCTS;

  const netSalesCents =
    effectiveSummary?.netSalesCents ?? effectiveSummary?.totalSalesCents ?? 0;
  const salesCount = effectiveSummary?.salesCount ?? 0;
  const avgTicketCents =
    effectiveSummary?.averageTicketCents ??
    (salesCount > 0 ? Math.round((effectiveSummary?.totalSalesCents ?? 0) / salesCount) : 0);

  const activeProductsCount =
    effectiveSummary?.activeProductsCount ??
    effectiveProducts.filter((p) => p.isActive).length;
  const lowStockCount =
    effectiveSummary?.lowStockCount ??
    effectiveProducts.filter((p) => p.isActive && p.stockQuantity <= p.lowStockThreshold).length;
  const outOfStockCount =
    effectiveSummary?.outOfStockCount ??
    effectiveProducts.filter((p) => p.isActive && p.stockQuantity === 0).length;

  const inventoryRetailCents =
    effectiveSummary?.inventoryRetailValueCents ??
    effectiveProducts.reduce((sum, p) => sum + p.unitPriceCents * p.stockQuantity, 0);
  const inventoryCostCents =
    effectiveSummary?.inventoryCostValueCents ??
    effectiveProducts.reduce((sum, p) => sum + (p.purchasePriceCents ?? 0) * p.stockQuantity, 0);

  const openShiftsCount = effectiveSummary?.openShiftsCount ?? 0;
  const openShiftExpectedCashCents = effectiveSummary?.openShiftExpectedCashCents ?? 0;
  const activeTerminalsCount = effectiveSummary?.activeTerminalsCount ?? 1;

  const cashSalesCents = effectiveSummary?.cashSalesCents ?? 0;
  const cardSalesCents = effectiveSummary?.cardSalesCents ?? 0;
  const totalCollectedCents = cashSalesCents + cardSalesCents;
  const cashSharePct =
    totalCollectedCents > 0 ? Math.round((cashSalesCents / totalCollectedCents) * 100) : 0;
  const cardSharePct = totalCollectedCents > 0 ? 100 - cashSharePct : 0;

  const watchlistProducts = useMemo(() => {
    return [...effectiveProducts]
      .sort((a, b) => {
        const aLow = a.stockQuantity <= a.lowStockThreshold ? 0 : 1;
        const bLow = b.stockQuantity <= b.lowStockThreshold ? 0 : 1;
        if (aLow !== bLow) return aLow - bLow;
        return a.stockQuantity - b.stockQuantity;
      })
      .slice(0, 6);
  }, [effectiveProducts]);

  const productColumns: Array<DataTableColumn<ProductRecord>> = [
    {
      key: 'name',
      header: t.catalog.colProduct,
      sortValue: (p) => p.name,
      render: (p) => (
        <span className="font-medium text-ink">
          {p.name}
          {p.pendingSync ? (
            <span className="ml-2 text-xs text-highlight-ink">
              · {t.catalog.statusPendingSync}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'sku',
      header: t.catalog.colSkuBarcode,
      sortValue: (p) => p.sku,
      render: (p) => (
        <span className="font-mono text-xs text-ink-muted rf-tabular">
          {p.sku}
          {p.barcode ? ` · ${p.barcode}` : ''}
        </span>
      ),
    },
    {
      key: 'category',
      header: t.catalog.colCategory,
      sortValue: (p) => p.category,
      render: (p) => <span className="text-ink-muted">{p.category}</span>,
    },
    {
      key: 'price',
      header: t.catalog.colPrice,
      align: 'right',
      sortValue: (p) => p.unitPriceCents,
      render: (p) => (
        <span className="font-mono rf-tabular font-medium text-ink">
          {formatEurCents(p.unitPriceCents, locale)}
        </span>
      ),
    },
    {
      key: 'stock',
      header: t.catalog.colStock,
      align: 'right',
      sortValue: (p) => p.stockQuantity,
      render: (p) => {
        const isLow = p.stockQuantity <= p.lowStockThreshold;
        return (
          <span
            className={`font-mono rf-tabular font-medium ${
              p.stockQuantity === 0
                ? 'text-status-danger'
                : isLow
                  ? 'text-status-warn'
                  : 'text-ink'
            }`}
          >
            {p.stockQuantity} {t.dashboard.inStockLabel}
          </span>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-ink tracking-tight">
            {t.dashboard.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.dashboard.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="md"
            onClick={() => onNavigate('reports')}
            icon={<BarChart3 className="w-4 h-4" />}
          >
            {t.dashboard.openReports}
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => onNavigate('pos')}
            icon={<ScanBarcode className="w-4 h-4" />}
          >
            {t.dashboard.openPos}
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={onOpenNewProduct}
            icon={<Plus className="w-4 h-4" />}
          >
            {t.catalog.addProduct}
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState
          title={t.common.errorTitle}
          message={error}
          retryLabel={t.common.retry}
          onRetry={onRetry}
        />
      ) : null}

      {!hasLiveData && (
        <FixtureNotice
          label={t.common.devDataLabel}
          description={t.common.devDataDescription}
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setForceEmpty((prev) => !prev)}
            >
              {forceEmpty ? t.common.showFixtures : t.common.showEmptyState}
            </Button>
          }
        />
      )}

      {/* 4-Column KPI Strip */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-surface border border-line rounded-[12px] p-5 space-y-3"
            >
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-7 w-32" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <KpiCard
            label={t.dashboard.kpiTotalSales}
            value={formatEurCents(netSalesCents, locale)}
            meta={`${salesCount} ${t.dashboard.kpiOrdersCount.toLowerCase()} · ${t.dashboard.kpiAvgTicket}: ${formatEurCents(avgTicketCents, locale)}${
              usingFixtures ? ` · ${t.common.devDataLabel}` : ''
            }`}
            icon={<Euro className="w-5 h-5" />}
            tone="brand"
          />
          <KpiCard
            label={t.dashboard.kpiInventoryValue}
            value={formatEurCents(inventoryRetailCents, locale)}
            meta={`${t.dashboard.kpiCostBasis}: ${formatEurCents(inventoryCostCents, locale)} · ${activeProductsCount} SKUs`}
            icon={<Package className="w-5 h-5" />}
            tone="highlight"
          />
          <KpiCard
            label={t.dashboard.kpiLowStock}
            value={String(lowStockCount)}
            meta={`${outOfStockCount} ${t.dashboard.kpiOutOfStock}`}
            icon={<AlertTriangle className="w-5 h-5" />}
            tone="warn"
          />
          <KpiCard
            label={t.dashboard.kpiCashShift}
            value={
              openShiftsCount > 0
                ? formatEurCents(openShiftExpectedCashCents, locale)
                : t.dashboard.kpiNoOpenShift
            }
            meta={`${openShiftsCount} ${t.dashboard.kpiOpenShifts} · ${activeTerminalsCount} ${t.dashboard.kpiTerminals.toLowerCase()}`}
            icon={<Wallet className="w-5 h-5" />}
            tone="neutral"
          />
        </div>
      )}

      {/* 8 / 4 Analytics & Cash vs Card + Category Mix Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-8 flex flex-col min-w-0">
          <Card
            title={t.dashboard.salesTrendTitle}
            subtitle={
              usingFixtures
                ? `${t.dashboard.salesTrendSubtitle} · ${t.common.devDataLabel}`
                : t.dashboard.salesTrendSubtitle
            }
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onNavigate('reports')}
                icon={<ArrowRight className="w-4 h-4" />}
              >
                {t.dashboard.openReports}
              </Button>
            }
            className="flex-1"
          >
            <SalesTrendChart
              data={effectiveSummary?.monthlySeries ?? []}
              locale={locale}
              emptyTitle={t.dashboard.salesTrendEmptyTitle}
              emptyBody={t.dashboard.salesTrendEmptyBody}
            />
          </Card>
        </div>

        <div className="lg:col-span-4 flex flex-col min-w-0">
          <Card
            title={t.dashboard.paymentMixTitle}
            subtitle={usingFixtures ? t.common.devDataLabel : undefined}
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onNavigate('cash')}
                icon={<ArrowRight className="w-4 h-4" />}
              >
                {t.dashboard.openCash}
              </Button>
            }
            className="flex-1"
          >
            <div className="space-y-5">
              {/* Cash vs Card Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{t.dashboard.cashShareLabel}</span>
                  <span className="font-mono rf-tabular font-semibold text-ink">
                    {formatEurCents(cashSalesCents, locale)} ({cashSharePct}%)
                  </span>
                </div>
                <div className="h-3 rounded-full bg-surface-subtle border border-line overflow-hidden flex">
                  <div
                    className="h-full bg-brand transition-all duration-300"
                    style={{ width: `${cashSharePct}%` }}
                  />
                  <div
                    className="h-full bg-[#2a363d] transition-all duration-300"
                    style={{ width: `${cardSharePct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{t.dashboard.cardShareLabel}</span>
                  <span className="font-mono rf-tabular font-semibold text-ink">
                    {formatEurCents(cardSalesCents, locale)} ({cardSharePct}%)
                  </span>
                </div>
              </div>

              {/* Category Performance Bars */}
              <div className="pt-3 border-t border-line space-y-2.5">
                <p className="text-xs font-semibold text-ink uppercase tracking-wide">
                  {t.dashboard.topCategoriesLabel}
                </p>
                {(effectiveSummary?.categoryBreakdown ?? []).length === 0 ? (
                  <p className="text-xs text-ink-muted">{t.dashboard.topProductsEmptyTitle}</p>
                ) : (
                  (effectiveSummary?.categoryBreakdown ?? []).slice(0, 4).map((cat) => (
                    <div key={cat.category} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-ink truncate">{cat.category}</span>
                        <span className="font-mono rf-tabular text-ink-muted">
                          {formatEurCents(cat.revenueCents, locale)} · {cat.sharePct}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-surface-subtle overflow-hidden">
                        <div
                          className="h-full bg-brand/85 rounded-full"
                          style={{ width: `${Math.max(4, cat.sharePct)}%` }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>

      {/* Top Products & Recent Transactions Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-5 flex flex-col min-w-0">
          <Card
            title={t.dashboard.topProductsTitle}
            subtitle={usingFixtures ? t.common.devDataLabel : undefined}
            className="flex-1"
          >
            {effectiveSummary && effectiveSummary.topProducts.length > 0 ? (
              <ul className="divide-y divide-line">
                {effectiveSummary.topProducts.map((item) => (
                  <li
                    key={item.productId}
                    className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">{item.name}</p>
                      <p className="text-xs text-ink-muted font-mono rf-tabular">
                        {item.sku} · {item.unitsSold} {t.dashboard.inStockLabel}
                      </p>
                    </div>
                    <span className="text-sm font-semibold font-mono rf-tabular text-ink shrink-0">
                      {formatEurCents(item.revenueCents, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={<Receipt className="w-5 h-5" />}
                title={t.dashboard.topProductsEmptyTitle}
                description={t.dashboard.topProductsEmptyBody}
              />
            )}
          </Card>
        </div>

        <div className="lg:col-span-7 flex flex-col min-w-0">
          <Card
            title={t.dashboard.recentSalesTitle}
            subtitle={usingFixtures ? t.common.devDataLabel : undefined}
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onNavigate('sales')}
                icon={<ArrowRight className="w-4 h-4" />}
              >
                {t.dashboard.openSales}
              </Button>
            }
            className="flex-1"
          >
            {effectiveSummary?.recentSales && effectiveSummary.recentSales.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line text-ink-muted">
                      <th className="py-2 pr-3 font-semibold">{t.sales.colTicket}</th>
                      <th className="py-2 pr-3 font-semibold">{t.sales.colCashier}</th>
                      <th className="py-2 pr-3 font-semibold">{t.sales.colMethod}</th>
                      <th className="py-2 pr-3 font-semibold text-right">{t.sales.colTotal}</th>
                      <th className="py-2 font-semibold text-right">{t.sales.colDate}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {effectiveSummary.recentSales.slice(0, 6).map((sale) => (
                      <tr key={sale.id} className="hover:bg-surface-subtle/60">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-ink whitespace-nowrap">
                          {sale.saleNumber}
                        </td>
                        <td className="py-2.5 pr-3 text-ink whitespace-nowrap">
                          {sale.cashierName}
                        </td>
                        <td className="py-2.5 pr-3 text-ink-muted whitespace-nowrap">
                          {sale.paymentMethod === 'split'
                            ? t.sales.methodSplit
                            : sale.paymentMethod === 'external_card_terminal'
                              ? t.sales.methodCard
                              : t.sales.methodCash}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono rf-tabular whitespace-nowrap">
                          <span className="font-semibold text-ink">
                            {formatEurCents(Math.max(0, sale.totalCents - sale.refundedCents), locale)}
                          </span>
                          {sale.refundedCents > 0 ? (
                            <span className="ml-1.5 text-[11px] text-status-danger">
                              ({t.dashboard.refundedTag})
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 text-right font-mono rf-tabular text-ink-muted whitespace-nowrap">
                          {formatDateTime(sale.occurredAt, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                icon={<Receipt className="w-5 h-5" />}
                title={t.dashboard.recentSalesEmptyTitle}
                description={t.dashboard.recentSalesEmptyBody}
              />
            )}
          </Card>
        </div>
      </div>

      {/* Inventory Watchlist Table */}
      <Card
        title={t.dashboard.catalogSnapshotTitle}
        subtitle={usingFixtures ? t.common.devDataLabel : undefined}
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onNavigate('products')}
            icon={<ArrowRight className="w-4 h-4" />}
          >
            {t.dashboard.openCatalog}
          </Button>
        }
      >
        <DataTable
          rows={watchlistProducts}
          columns={productColumns}
          rowKey={(row) => row.id}
          loading={loading}
          caption={t.dashboard.catalogSnapshotTitle}
          emptyState={
            <EmptyState
              icon={<Package className="w-5 h-5" />}
              title={t.dashboard.catalogSnapshotEmptyTitle}
              description={t.dashboard.catalogSnapshotEmptyBody}
              action={
                <Button
                  variant="primary"
                  size="md"
                  onClick={onOpenNewProduct}
                  icon={<Plus className="w-4 h-4" />}
                >
                  {t.dashboard.addFirstProduct}
                </Button>
              }
            />
          }
        />
      </Card>
    </div>
  );
}

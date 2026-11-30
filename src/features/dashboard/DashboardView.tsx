import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Euro,
  Monitor,
  Package,
  Plus,
  Receipt,
  ScanBarcode,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import type { DashboardSummary, ProductRecord } from '../../shared/types.ts';
import { formatEurCents } from '../../shared/format.ts';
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

  const hasLiveData = Boolean(
    summary && (summary.salesCount > 0 || summary.activeProductsCount > 0)
  ) || products.length > 0;

  const usingFixtures = !hasLiveData && !forceEmpty;

  const effectiveSummary: DashboardSummary | null = forceEmpty
    ? {
        totalSalesCents: 0,
        salesCount: 0,
        activeProductsCount: 0,
        lowStockCount: 0,
        activeTerminalsCount: 1,
        activeStaffCount: 1,
        monthlySeries: [],
        topProducts: [],
      }
    : hasLiveData
      ? summary
      : DEV_FIXTURE_DASHBOARD;

  const effectiveProducts = forceEmpty
    ? []
    : products.length > 0
      ? products
      : DEV_FIXTURE_PRODUCTS;

  const activeProductsCount =
    effectiveSummary?.activeProductsCount ??
    effectiveProducts.filter((p) => p.isActive).length;
  const lowStockCount =
    effectiveSummary?.lowStockCount ??
    effectiveProducts.filter((p) => p.isActive && p.stockQuantity <= p.lowStockThreshold).length;
  const totalSalesCents = effectiveSummary?.totalSalesCents ?? 0;
  const salesCount = effectiveSummary?.salesCount ?? 0;
  const activeTerminalsCount = effectiveSummary?.activeTerminalsCount ?? 1;

  const recentProducts = effectiveProducts.slice(0, 6);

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
            value={formatEurCents(totalSalesCents, locale)}
            meta={`${salesCount} ${t.dashboard.kpiOrdersCount.toLowerCase()}${
              usingFixtures ? ` · ${t.common.devDataLabel}` : ''
            }`}
            icon={<Euro className="w-5 h-5" />}
            tone="brand"
          />
          <KpiCard
            label={t.dashboard.kpiActiveProducts}
            value={String(activeProductsCount)}
            meta={`${effectiveProducts.length} SKUs`}
            icon={<Package className="w-5 h-5" />}
            tone="highlight"
          />
          <KpiCard
            label={t.dashboard.kpiLowStock}
            value={String(lowStockCount)}
            icon={<AlertTriangle className="w-5 h-5" />}
            tone="warn"
          />
          <KpiCard
            label={t.dashboard.kpiTerminals}
            value={String(activeTerminalsCount)}
            meta="TERM-01"
            icon={<Monitor className="w-5 h-5" />}
            tone="neutral"
          />
        </div>
      )}

      {/* 8 / 4 Analytics & Top Products Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-8 flex flex-col min-w-0">
          <Card
            title={t.dashboard.salesTrendTitle}
            subtitle={
              usingFixtures
                ? `${t.dashboard.salesTrendSubtitle} · ${t.common.devDataLabel}`
                : t.dashboard.salesTrendSubtitle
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
      </div>

      {/* Recent Catalog Items Table */}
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
          rows={recentProducts}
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

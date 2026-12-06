import { useMemo } from 'react';
import { motion } from 'motion/react';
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
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import type { DashboardSummary, ProductRecord } from '../../shared/types.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import { DEV_FIXTURE_DASHBOARD, DEV_FIXTURE_PRODUCTS } from '../../lib/fixtures/devFixtures.ts';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Card } from '../../components/ui/Card.tsx';
import { SalesTrendChart } from '../../components/ui/SalesTrendChart.tsx';
import { RadialProgressGauge } from '../../components/ui/RadialProgressGauge.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { Skeleton } from '../../components/ui/Skeleton.tsx';
import {
  PanelReveal,
  RF_EASE,
  StaggerContainer,
  StaggerItem,
} from '../../components/ui/MotionPrimitives.tsx';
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

function getTimeGreeting(locale: 'es' | 'en'): string {
  const hour = new Date().getHours();
  if (hour < 12) return locale === 'es' ? 'Buenos días' : 'Good morning';
  if (hour < 20) return locale === 'es' ? 'Buenas tardes' : 'Good afternoon';
  return locale === 'es' ? 'Buenas noches' : 'Good evening';
}

function formatTodayLabel(locale: 'es' | 'en'): string {
  const raw = new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());
  return raw.charAt(0).toUpperCase() + raw.slice(1);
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
  const { staff, shop } = useAuth();

  const hasLiveData =
    Boolean(summary && (summary.salesCount > 0 || summary.activeProductsCount > 0)) ||
    products.length > 0;

  const effectiveSummary: DashboardSummary | null = hasLiveData ? summary : DEV_FIXTURE_DASHBOARD;

  const effectiveProducts = products.length > 0 ? products : DEV_FIXTURE_PRODUCTS;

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

  const greeting = getTimeGreeting(locale);
  const todayLabel = formatTodayLabel(locale);
  const recipientName =
    staff?.displayName?.split(/\s+/)[0] || shop?.name || 'RetailFlow Shop';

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
        <span className="rf-tabular font-semibold text-ink">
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
            className={`rf-tabular font-semibold ${
              p.stockQuantity === 0
                ? 'text-status-danger'
                : isLow
                  ? 'text-status-warn'
                  : 'text-brand'
            }`}
          >
            {p.stockQuantity} {t.dashboard.inStockLabel}
          </span>
        );
      },
    },
  ];

  const quickActions = [
    {
      id: 'pos',
      label: t.dashboard.openPos,
      hint: locale === 'es' ? 'Cobro rápido' : 'Fast checkout',
      icon: ScanBarcode,
      cardStyle: 'bg-highlight border-highlight-border text-brand hover:bg-highlight-hover',
      iconStyle: 'bg-brand text-highlight shadow-[0_2px_8px_rgba(69,32,25,0.2)]',
      titleStyle: 'text-brand',
      hintStyle: 'text-brand/75',
      onClick: () => onNavigate('pos'),
    },
    {
      id: 'product',
      label: t.catalog.addProduct,
      hint: locale === 'es' ? 'Nuevo artículo' : 'New SKU',
      icon: Plus,
      cardStyle: 'bg-surface border-line hover:bg-highlight-soft/60 hover:border-highlight-border',
      iconStyle: 'bg-brand-soft text-brand',
      titleStyle: 'text-ink group-hover:text-brand',
      hintStyle: 'text-ink-muted',
      onClick: onOpenNewProduct,
    },
    {
      id: 'cash',
      label: t.nav.cash,
      hint: locale === 'es' ? 'Arqueo y turno' : 'Drawer & shift',
      icon: Wallet,
      cardStyle: 'bg-surface border-line hover:bg-highlight-soft/60 hover:border-highlight-border',
      iconStyle: 'bg-brand-soft text-brand',
      titleStyle: 'text-ink group-hover:text-brand',
      hintStyle: 'text-ink-muted',
      onClick: () => onNavigate('cash'),
    },
    {
      id: 'sales',
      label: t.nav.sales,
      hint: locale === 'es' ? 'Tickets y abonos' : 'Tickets & refunds',
      icon: Receipt,
      cardStyle: 'bg-surface border-line hover:bg-highlight-soft/60 hover:border-highlight-border',
      iconStyle: 'bg-brand-soft text-brand',
      titleStyle: 'text-ink group-hover:text-brand',
      hintStyle: 'text-ink-muted',
      onClick: () => onNavigate('sales'),
    },
    {
      id: 'reports',
      label: t.nav.reports,
      hint: locale === 'es' ? 'Ventas y stock' : 'Sales & stock',
      icon: BarChart3,
      cardStyle: 'bg-surface border-line hover:bg-highlight-soft/60 hover:border-highlight-border',
      iconStyle: 'bg-brand-soft text-brand',
      titleStyle: 'text-ink group-hover:text-brand',
      hintStyle: 'text-ink-muted',
      onClick: () => onNavigate('reports'),
    },
  ];

  return (
    <div className="space-y-7">
      {/* Airy Editorial Greeting Band on Warm Ivory Canvas */}
      <PanelReveal>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="text-[13px] font-medium text-ink-muted">
              {greeting} · {todayLabel}
            </p>
            <h1 className="font-heading text-[26px] sm:text-[32px] font-bold text-ink tracking-tight leading-tight">
              {recipientName}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button
              variant="secondary"
              size="md"
              onClick={onOpenNewProduct}
              icon={<Plus className="w-4 h-4" />}
            >
              {t.catalog.addProduct}
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => onNavigate('pos')}
              icon={<ScanBarcode className="w-4 h-4" />}
            >
              {t.dashboard.openPos}
            </Button>
          </div>
        </div>
      </PanelReveal>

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
        />
      )}

      {/* Focal 4-Metric KPI Deck */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-surface border border-line rounded-[14px] p-5 space-y-3 rf-card-shadow"
            >
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-3 w-40" />
            </div>
          ))}
        </div>
      ) : (
        <StaggerContainer className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
          <StaggerItem>
            <KpiCard
              label={t.dashboard.kpiTotalSales}
              value={formatEurCents(netSalesCents, locale)}
              meta={`${salesCount} ${t.dashboard.kpiOrdersCount.toLowerCase()} · ${t.dashboard.kpiAvgTicket} ${formatEurCents(avgTicketCents, locale)}`}
              icon={<Euro className="w-5 h-5" />}
              tone="brand"
              actionLabel={t.nav.sales}
              onAction={() => onNavigate('sales')}
            />
          </StaggerItem>
          <StaggerItem>
            <KpiCard
              label={t.dashboard.kpiInventoryValue}
              value={formatEurCents(inventoryRetailCents, locale)}
              meta={`${t.dashboard.kpiCostBasis}: ${formatEurCents(inventoryCostCents, locale)} · ${activeProductsCount} SKUs`}
              icon={<Package className="w-5 h-5" />}
              tone="highlight"
              actionLabel={t.nav.products}
              onAction={() => onNavigate('products')}
            />
          </StaggerItem>
          <StaggerItem>
            <KpiCard
              label={t.dashboard.kpiLowStock}
              value={String(lowStockCount)}
              meta={`${outOfStockCount} ${t.dashboard.kpiOutOfStock}`}
              icon={<AlertTriangle className="w-5 h-5" />}
              tone="warn"
              actionLabel={t.nav.inventory}
              onAction={() => onNavigate('inventory')}
            />
          </StaggerItem>
          <StaggerItem>
            <KpiCard
              label={t.dashboard.kpiCashShift}
              value={
                openShiftsCount > 0
                  ? formatEurCents(openShiftExpectedCashCents, locale)
                  : t.dashboard.kpiNoOpenShift
              }
              meta={`${openShiftsCount} ${t.dashboard.kpiOpenShifts} · ${activeTerminalsCount} ${t.dashboard.kpiTerminals.toLowerCase()}`}
              icon={<Wallet className="w-5 h-5" />}
              tone="accent"
              actionLabel={t.nav.cash}
              onAction={() => onNavigate('cash')}
            />
          </StaggerItem>
        </StaggerContainer>
      )}

      {/* Quick Actions Icon Dock */}
      <section
        aria-label={locale === 'es' ? 'Accesos rápidos' : 'Quick actions'}
        className="space-y-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[17px] font-bold text-ink tracking-tight">
            {locale === 'es' ? 'Accesos rápidos' : 'Quick actions'}
          </h2>
        </div>
        <StaggerContainer
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4"
          staggerDelay={0.035}
        >
          {quickActions.map((item) => {
            const Icon = item.icon;
            return (
              <StaggerItem key={item.id}>
                <motion.button
                  type="button"
                  onClick={item.onClick}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.985 }}
                  transition={{ duration: 0.16, ease: RF_EASE }}
                  className={`group w-full border rounded-[14px] rf-card-shadow hover:rf-card-shadow-hover transition-colors duration-150 px-4 py-5 flex flex-col items-center justify-center text-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${item.cardStyle}`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-12 h-12 rounded-[12px] flex items-center justify-center shrink-0 transition-transform duration-180 group-hover:scale-105 ${item.iconStyle}`}
                  >
                    <Icon className="w-5 h-5" />
                  </span>
                  <span className="space-y-0.5">
                    <span
                      className={`block text-sm font-bold transition-colors leading-snug ${item.titleStyle}`}
                    >
                      {item.label}
                    </span>
                    <span className={`block text-xs leading-snug ${item.hintStyle}`}>
                      {item.hint}
                    </span>
                  </span>
                </motion.button>
              </StaggerItem>
            );
          })}
        </StaggerContainer>
      </section>

      {/* 8 / 4 Analytics & Payment Mix Split */}
      <PanelReveal delay={0.08}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-8 flex flex-col min-w-0">
            <Card
              title={t.dashboard.salesTrendTitle}
              subtitle={t.dashboard.salesTrendSubtitle}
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
                {/* Animated Semi-Circular Radial Gauge (Cash vs Card) */}
                <RadialProgressGauge
                  primaryPct={cashSharePct}
                  primaryLabel={t.dashboard.cashShareLabel}
                  secondaryLabel={t.dashboard.cardShareLabel}
                  primaryFormatted={formatEurCents(cashSalesCents, locale)}
                  secondaryFormatted={formatEurCents(cardSalesCents, locale)}
                />

                {/* Animated Category Performance Bars */}
                <div className="pt-4 border-t border-line/80 space-y-3">
                  <p className="text-[13px] font-semibold text-ink">
                    {t.dashboard.topCategoriesLabel}
                  </p>
                  {(effectiveSummary?.categoryBreakdown ?? []).length === 0 ? (
                    <p className="text-xs text-ink-muted">{t.dashboard.topProductsEmptyTitle}</p>
                  ) : (
                    (effectiveSummary?.categoryBreakdown ?? []).slice(0, 4).map((cat, idx) => (
                      <div key={cat.category} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-ink">{cat.category}</span>
                          <span className="rf-tabular font-medium text-ink-muted shrink-0">
                            {formatEurCents(cat.revenueCents, locale)} · {cat.sharePct}%
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-subtle overflow-hidden">
                          <motion.div
                            className={`h-full rounded-full ${
                              idx === 0 ? 'bg-brand' : 'bg-brand/65'
                            }`}
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: 1 }}
                            transition={{
                              duration: 0.6,
                              delay: 0.1 + idx * 0.06,
                              ease: RF_EASE,
                            }}
                            style={{
                              width: `${Math.max(4, cat.sharePct)}%`,
                              transformOrigin: 'left center',
                            }}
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
      </PanelReveal>

      {/* Top Products & Recent Activity Split */}
      <PanelReveal delay={0.12}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-5 flex flex-col min-w-0">
            <Card title={t.dashboard.topProductsTitle} className="flex-1">
              {effectiveSummary && effectiveSummary.topProducts.length > 0 ? (
                <ul className="divide-y divide-line">
                  {effectiveSummary.topProducts.map((item, idx) => (
                    <li
                      key={item.productId}
                      className="py-3.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-[8px] flex items-center justify-center text-xs font-bold rf-tabular shrink-0 ${
                            idx === 0
                              ? 'bg-brand text-highlight'
                              : 'bg-surface-subtle text-ink-muted border border-line'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink truncate">{item.name}</p>
                          <p className="mt-0.5 text-xs text-ink-muted rf-tabular">
                            <span className="font-mono">{item.sku}</span> · {item.unitsSold}{' '}
                            {t.dashboard.inStockLabel}
                          </p>
                        </div>
                      </div>
                      <span className="text-sm font-bold rf-tabular text-ink shrink-0">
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
                <div className="overflow-x-auto rounded-[12px] border border-line">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="bg-surface-subtle border-b border-line text-xs text-ink-muted">
                        <th className="py-2.5 pl-3.5 pr-3 font-semibold">{t.sales.colTicket}</th>
                        <th className="py-2.5 pr-3 font-semibold">{t.sales.colCashier}</th>
                        <th className="py-2.5 pr-3 font-semibold">{t.sales.colMethod}</th>
                        <th className="py-2.5 pr-3 font-semibold text-right">{t.sales.colTotal}</th>
                        <th className="py-2.5 pr-3.5 font-semibold text-right">{t.sales.colDate}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/80 bg-surface">
                      {effectiveSummary.recentSales.slice(0, 6).map((sale) => (
                        <tr
                          key={sale.id}
                          className="hover:bg-highlight-soft/60 transition-colors duration-150"
                        >
                          <td className="py-3.5 pl-3.5 pr-3 font-mono text-xs font-semibold text-brand whitespace-nowrap">
                            {sale.saleNumber}
                          </td>
                          <td className="py-3.5 pr-3 font-medium text-ink whitespace-nowrap">
                            {sale.cashierName}
                          </td>
                          <td className="py-3.5 pr-3 text-ink-muted whitespace-nowrap">
                            {sale.paymentMethod === 'split'
                              ? t.sales.methodSplit
                              : sale.paymentMethod === 'external_card_terminal'
                                ? t.sales.methodCard
                                : t.sales.methodCash}
                          </td>
                          <td className="py-3.5 pr-3 text-right rf-tabular whitespace-nowrap">
                            <span className="font-bold text-ink">
                              {formatEurCents(
                                Math.max(0, sale.totalCents - sale.refundedCents),
                                locale
                              )}
                            </span>
                            {sale.refundedCents > 0 ? (
                              <span className="ml-1.5 text-[11px] font-medium text-status-danger">
                                ({t.dashboard.refundedTag})
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3.5 pr-3.5 text-right text-xs rf-tabular text-ink-muted whitespace-nowrap">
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
      </PanelReveal>

      {/* Inventory Watchlist Table */}
      <PanelReveal delay={0.16}>
        <Card
          title={t.dashboard.catalogSnapshotTitle}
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
      </PanelReveal>
    </div>
  );
}

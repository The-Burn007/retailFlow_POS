import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CreditCard,
  Download,
  Euro,
  Package,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Users,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import type {
  CashierPerformanceRow,
  CategoryPerformanceRow,
  LowStockReportRow,
  ProductPerformanceRow,
  RefundRecord,
  ReportCsvDataset,
  ReportGranularity,
  ReportsOverviewResponse,
  SalesTimeSeriesBucket,
  StaffMember,
  TerminalRecord,
} from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface ReportsViewProps {
  staffList: StaffMember[];
  terminals: TerminalRecord[];
}

type ReportTab = 'series' | 'products' | 'categories' | 'cashiers' | 'refunds' | 'inventory';
type DatePreset = 'today' | '7d' | '30d' | '90d' | 'all';

const TAB_TO_CSV_DATASET: Record<ReportTab, ReportCsvDataset> = {
  series: 'sales_series',
  products: 'product_performance',
  categories: 'category_performance',
  cashiers: 'cashier_performance',
  refunds: 'refunds',
  inventory: 'low_stock',
};

function toDateInputValue(date: Date): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function triggerCsvDownload(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function ReportsView({ staffList }: ReportsViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, getToken, handleApiAuthError } = useAuth();

  const [granularity, setGranularity] = useState<ReportGranularity>('daily');
  const [datePreset, setDatePreset] = useState<DatePreset>('30d');
  const [dateFrom, setDateFrom] = useState<string>(() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 29);
    return toDateInputValue(d);
  });
  const [dateTo, setDateTo] = useState<string>(() => toDateInputValue(new Date()));
  const [staffUserId, setStaffUserId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [activeTab, setActiveTab] = useState<ReportTab>('series');

  const [report, setReport] = useState<ReportsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const applyPreset = (preset: DatePreset) => {
    setDatePreset(preset);
    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
      return;
    }
    const end = new Date();
    const start = new Date();
    if (preset === '7d') start.setUTCDate(end.getUTCDate() - 6);
    else if (preset === '30d') start.setUTCDate(end.getUTCDate() - 29);
    else if (preset === '90d') start.setUTCDate(end.getUTCDate() - 89);
    setDateFrom(toDateInputValue(start));
    setDateTo(toDateInputValue(end));
  };

  const queryFilters = useMemo(
    () => ({
      granularity,
      dateFrom: dateFrom ? new Date(`${dateFrom}T00:00:00.000Z`).toISOString() : undefined,
      dateTo: dateTo ? new Date(`${dateTo}T23:59:59.999Z`).toISOString() : undefined,
      staffUserId: staffUserId ? Number(staffUserId) : undefined,
      paymentMethod: paymentMethod || undefined,
    }),
    [dateFrom, dateTo, granularity, paymentMethod, staffUserId]
  );

  const loadReports = useCallback(async () => {
    if (!isAuthenticated) {
      setReport(null);
      return;
    }
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const data = await apiClient.getReportsOverview(token, queryFilters);
      setReport(data);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: error instanceof Error ? error.message : 'Unable to load reports.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [getToken, handleApiAuthError, isAuthenticated, queryFilters]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handleExportActiveCsv = async () => {
    const token = await getToken();
    if (!token) return;
    setExporting(true);
    try {
      const dataset = TAB_TO_CSV_DATASET[activeTab];
      const { filename, csv } = await apiClient.exportReportCsv(token, dataset, queryFilters);
      triggerCsvDownload(filename, csv);
      setNotice({ tone: 'success', message: t.reports.csvExportedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: error instanceof Error ? error.message : 'Unable to export CSV.',
        });
      }
    } finally {
      setExporting(false);
    }
  };

  const chartBuckets = useMemo(() => (report?.periodSeries ?? []).slice(-12), [report]);
  const chartMax = useMemo(
    () => Math.max(...chartBuckets.map((b) => Math.max(b.grossSalesCents, b.netSalesCents)), 1),
    [chartBuckets]
  );

  const seriesColumns: Array<DataTableColumn<SalesTimeSeriesBucket>> = [
    {
      key: 'period',
      header: t.reports.colPeriod,
      sortValue: (r) => r.periodKey,
      render: (r) => <span className="font-mono text-xs font-semibold text-ink">{r.periodKey}</span>,
    },
    {
      key: 'tickets',
      header: t.reports.colTickets,
      align: 'right',
      sortValue: (r) => r.salesCount,
      render: (r) => <span className="font-mono rf-tabular text-ink">{r.salesCount}</span>,
    },
    {
      key: 'gross',
      header: t.reports.colGross,
      align: 'right',
      sortValue: (r) => r.grossSalesCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink">
          {formatEurCents(r.grossSalesCents, locale)}
        </span>
      ),
    },
    {
      key: 'refunds',
      header: t.reports.colRefunds,
      align: 'right',
      sortValue: (r) => r.refundsCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-status-danger">
          {r.refundsCents > 0 ? `−${formatEurCents(r.refundsCents, locale)}` : '—'}
        </span>
      ),
    },
    {
      key: 'net',
      header: t.reports.colNet,
      align: 'right',
      sortValue: (r) => r.netSalesCents,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(r.netSalesCents, locale)}
        </span>
      ),
    },
    {
      key: 'avg',
      header: t.reports.colAvgTicket,
      align: 'right',
      sortValue: (r) => r.averageTicketCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(r.averageTicketCents, locale)}
        </span>
      ),
    },
  ];

  const productColumns: Array<DataTableColumn<ProductPerformanceRow>> = [
    {
      key: 'product',
      header: t.reports.colProduct,
      sortValue: (r) => r.name,
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.name}</p>
          <p className="font-mono text-[11px] text-ink-muted">{r.sku}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: t.reports.colCategory,
      sortValue: (r) => r.category,
      render: (r) => <span className="text-ink-muted">{r.category}</span>,
    },
    {
      key: 'unitsSold',
      header: t.reports.colUnitsSold,
      align: 'right',
      sortValue: (r) => r.unitsSold,
      render: (r) => <span className="font-mono rf-tabular text-ink">{r.unitsSold}</span>,
    },
    {
      key: 'unitsRefunded',
      header: t.reports.colUnitsRefunded,
      align: 'right',
      sortValue: (r) => r.unitsRefunded,
      render: (r) => (
        <span className="font-mono rf-tabular text-status-danger">
          {r.unitsRefunded > 0 ? r.unitsRefunded : '—'}
        </span>
      ),
    },
    {
      key: 'netRevenue',
      header: t.reports.colNetRevenue,
      align: 'right',
      sortValue: (r) => r.netRevenueCents,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(r.netRevenueCents, locale)}
        </span>
      ),
    },
    {
      key: 'stock',
      header: t.reports.colStock,
      align: 'right',
      sortValue: (r) => r.currentStock,
      render: (r) => (
        <span
          className={`font-mono rf-tabular font-medium ${
            r.currentStock === 0
              ? 'text-status-danger'
              : r.currentStock <= r.lowStockThreshold
                ? 'text-status-warn'
                : 'text-ink-muted'
          }`}
        >
          {r.currentStock}
        </span>
      ),
    },
  ];

  const categoryColumns: Array<DataTableColumn<CategoryPerformanceRow>> = [
    {
      key: 'category',
      header: t.reports.colCategory,
      sortValue: (r) => r.category,
      render: (r) => <span className="font-medium text-ink">{r.category}</span>,
    },
    {
      key: 'units',
      header: t.reports.colUnitsSold,
      align: 'right',
      sortValue: (r) => r.unitsSold,
      render: (r) => <span className="font-mono rf-tabular text-ink">{r.unitsSold}</span>,
    },
    {
      key: 'gross',
      header: t.reports.colGross,
      align: 'right',
      sortValue: (r) => r.grossRevenueCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(r.grossRevenueCents, locale)}
        </span>
      ),
    },
    {
      key: 'net',
      header: t.reports.colNetRevenue,
      align: 'right',
      sortValue: (r) => r.netRevenueCents,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(r.netRevenueCents, locale)}
        </span>
      ),
    },
    {
      key: 'share',
      header: t.reports.colShare,
      align: 'right',
      sortValue: (r) => r.sharePct,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-brand">{r.sharePct}%</span>
      ),
    },
  ];

  const cashierColumns: Array<DataTableColumn<CashierPerformanceRow>> = [
    {
      key: 'cashier',
      header: t.reports.colCashier,
      sortValue: (r) => r.cashierName,
      render: (r) => <span className="font-medium text-ink">{r.cashierName}</span>,
    },
    {
      key: 'tickets',
      header: t.reports.colTickets,
      align: 'right',
      sortValue: (r) => r.salesCount,
      render: (r) => <span className="font-mono rf-tabular text-ink">{r.salesCount}</span>,
    },
    {
      key: 'cash',
      header: t.reports.colCashSales,
      align: 'right',
      sortValue: (r) => r.cashSalesCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(r.cashSalesCents, locale)}
        </span>
      ),
    },
    {
      key: 'card',
      header: t.reports.colCardSales,
      align: 'right',
      sortValue: (r) => r.cardSalesCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(r.cardSalesCents, locale)}
        </span>
      ),
    },
    {
      key: 'refunds',
      header: t.reports.colRefunds,
      align: 'right',
      sortValue: (r) => r.refundsCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-status-danger">
          {r.refundsCents > 0 ? `−${formatEurCents(r.refundsCents, locale)}` : '—'}
        </span>
      ),
    },
    {
      key: 'net',
      header: t.reports.colNet,
      align: 'right',
      sortValue: (r) => r.netSalesCents,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(r.netSalesCents, locale)}
        </span>
      ),
    },
    {
      key: 'avg',
      header: t.reports.colAvgTicket,
      align: 'right',
      sortValue: (r) => r.averageTicketCents,
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(r.averageTicketCents, locale)}
        </span>
      ),
    },
  ];

  const refundColumns: Array<DataTableColumn<RefundRecord>> = [
    {
      key: 'number',
      header: t.reports.colRefundNumber,
      sortValue: (r) => r.refundNumber,
      render: (r) => <span className="font-mono text-xs font-semibold text-ink">{r.refundNumber}</span>,
    },
    {
      key: 'sale',
      header: t.reports.colOriginalSale,
      sortValue: (r) => r.saleNumberSnapshot,
      render: (r) => <span className="font-mono text-xs text-ink-muted">{r.saleNumberSnapshot}</span>,
    },
    {
      key: 'date',
      header: t.sales.colDate,
      sortValue: (r) => r.createdAt,
      render: (r) => (
        <span className="font-mono text-xs text-ink-muted rf-tabular">
          {formatDateTime(r.createdAt, locale)}
        </span>
      ),
    },
    {
      key: 'type',
      header: t.reports.colRefundType,
      sortValue: (r) => r.refundType,
      render: (r) => <span className="text-xs capitalize text-ink">{r.refundType}</span>,
    },
    {
      key: 'method',
      header: t.reports.colRefundMethod,
      sortValue: (r) => r.refundMethod,
      render: (r) => (
        <span className="text-xs text-ink-muted">
          {r.refundMethod === 'cash' ? t.sales.methodCash : t.sales.methodCard}
        </span>
      ),
    },
    {
      key: 'authorizer',
      header: t.reports.colAuthorizer,
      sortValue: (r) => r.authorizedByName,
      render: (r) => (
        <span className="text-xs text-ink">
          {r.authorizedByName} ({r.authorizedByRole})
        </span>
      ),
    },
    {
      key: 'amount',
      header: t.reports.colAmount,
      align: 'right',
      sortValue: (r) => r.amountCents,
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-status-danger">
          −{formatEurCents(r.amountCents, locale)}
        </span>
      ),
    },
  ];

  const lowStockColumns: Array<DataTableColumn<LowStockReportRow>> = [
    {
      key: 'product',
      header: t.reports.colProduct,
      sortValue: (r) => r.name,
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.name}</p>
          <p className="font-mono text-[11px] text-ink-muted">{r.sku}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: t.reports.colCategory,
      sortValue: (r) => r.category,
      render: (r) => <span className="text-ink-muted">{r.category}</span>,
    },
    {
      key: 'supplier',
      header: t.catalog.colSupplier,
      sortValue: (r) => r.supplierName,
      render: (r) => <span className="text-ink-muted">{r.supplierName || '—'}</span>,
    },
    {
      key: 'stock',
      header: t.reports.colStock,
      align: 'right',
      sortValue: (r) => r.stockQuantity,
      render: (r) => (
        <span
          className={`font-mono rf-tabular font-semibold ${
            r.stockQuantity === 0 ? 'text-status-danger' : 'text-status-warn'
          }`}
        >
          {r.stockQuantity} / {r.lowStockThreshold}
        </span>
      ),
    },
    {
      key: 'deficit',
      header: t.reports.colDeficit,
      align: 'right',
      sortValue: (r) => r.deficitUnits,
      render: (r) => (
        <span className="font-mono rf-tabular text-status-danger">
          {r.deficitUnits > 0 ? `−${r.deficitUnits}` : '0'}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-ink tracking-tight">{t.reports.title}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t.reports.subtitle}</p>
        </div>
        {isAuthenticated ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadReports()}
              disabled={loading}
            >
              {t.staff.activityRefresh}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Download className="w-4 h-4" />}
              onClick={() => void handleExportActiveCsv()}
              disabled={exporting || !report}
            >
              {t.reports.exportCsv}
            </Button>
          </div>
        ) : null}
      </div>

      {!isAuthenticated ? <ToastNotice tone="info" message={t.reports.signInRequired} /> : null}
      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {/* Filter Bar */}
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Date preset"
              className="inline-flex items-center p-1 rounded-[10px] bg-surface-subtle border border-line"
            >
              {(
                [
                  { id: 'today', label: t.reports.presetToday },
                  { id: '7d', label: t.reports.preset7d },
                  { id: '30d', label: t.reports.preset30d },
                  { id: '90d', label: t.reports.preset90d },
                  { id: 'all', label: t.reports.presetAll },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={datePreset === preset.id}
                  onClick={() => applyPreset(preset.id)}
                  className={`min-h-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    datePreset === preset.id
                      ? 'bg-surface text-ink border border-line'
                      : 'text-ink-muted hover:text-ink border border-transparent'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div
              role="group"
              aria-label="Report granularity"
              className="inline-flex items-center p-1 rounded-[10px] bg-surface-subtle border border-line"
            >
              {(
                [
                  { id: 'daily', label: t.reports.granularityDaily },
                  { id: 'weekly', label: t.reports.granularityWeekly },
                  { id: 'monthly', label: t.reports.granularityMonthly },
                ] as const
              ).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={granularity === g.id}
                  onClick={() => setGranularity(g.id)}
                  className={`min-h-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    granularity === g.id
                      ? 'bg-brand text-white'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
              <span>{t.sales.dateFromLabel}</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDatePreset('all');
                  setDateFrom(e.target.value);
                }}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-2.5 py-1 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
              <span>{t.sales.dateToLabel}</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDatePreset('all');
                  setDateTo(e.target.value);
                }}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-2.5 py-1 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </label>
            {staffList.length > 0 ? (
              <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
                <span>{t.reports.colCashier}</span>
                <select
                  value={staffUserId}
                  onChange={(e) => setStaffUserId(e.target.value)}
                  className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-2.5 py-1 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <option value="">{t.reports.filterCashierAll}</option>
                  {staffList.map((member) => (
                    <option key={member.id} value={String(member.id)}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="flex flex-col gap-1 text-[11px] font-medium text-ink-muted">
              <span>{t.sales.colMethod}</span>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-2.5 py-1 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <option value="">{t.reports.filterPaymentAll}</option>
                <option value="cash">{t.sales.filterCash}</option>
                <option value="external_card_terminal">{t.sales.filterCard}</option>
                <option value="split">{t.sales.filterSplit}</option>
              </select>
            </label>
          </div>
        </div>
      </Card>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label={t.reports.kpiNetSales}
          value={formatEurCents(report?.kpis.netSalesCents ?? 0, locale)}
          meta={`${t.reports.kpiGrossSub}: ${formatEurCents(report?.kpis.grossSalesCents ?? 0, locale)} · ${t.reports.kpiRefundsSub}: ${formatEurCents(report?.kpis.totalRefundsCents ?? 0, locale)}`}
          icon={<Euro className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={t.reports.kpiAvgTicket}
          value={formatEurCents(report?.kpis.averageTransactionValueCents ?? 0, locale)}
          meta={`${report?.kpis.salesCount ?? 0} ${t.reports.kpiTicketsSub}`}
          icon={<ReceiptText className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.reports.kpiPaymentSplit}
          value={`${report?.paymentBreakdown.cashSharePct ?? 0}% / ${report?.paymentBreakdown.cardSharePct ?? 0}%`}
          meta={`${formatEurCents(report?.paymentBreakdown.cashCents ?? 0, locale)} / ${formatEurCents(report?.paymentBreakdown.cardCents ?? 0, locale)}`}
          icon={<CreditCard className="w-5 h-5" />}
          tone="neutral"
        />
        <KpiCard
          label={t.reports.kpiInventoryRetail}
          value={formatEurCents(report?.kpis.inventoryRetailValueCents ?? 0, locale)}
          meta={`${t.reports.kpiInventoryCost}: ${formatEurCents(report?.kpis.inventoryCostValueCents ?? 0, locale)} · ${report?.kpis.lowStockCount ?? 0} ${t.reports.kpiLowStockSub}`}
          icon={<Package className="w-5 h-5" />}
          tone="warn"
        />
      </div>

      {/* 8/4 Visual Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-8 flex flex-col min-w-0">
          <Card
            title={t.reports.chartPeriodTitle}
            subtitle={t.reports.chartPeriodSubtitle}
            className="flex-1"
          >
            {chartBuckets.length === 0 ? (
              <EmptyState
                icon={<BarChart3 className="w-5 h-5" />}
                title={t.reports.emptyTableTitle}
                description={t.reports.emptyTableBody}
              />
            ) : (
              <div className="space-y-4">
                <div className="grid grid-flow-col auto-cols-fr gap-2 sm:gap-3 items-end h-56 pt-4">
                  {chartBuckets.map((bucket, idx) => {
                    const isLatest = idx === chartBuckets.length - 1;
                    const netPct = Math.max(8, Math.round((bucket.netSalesCents / chartMax) * 100));
                    return (
                      <div
                        key={bucket.periodKey}
                        className="flex flex-col items-center gap-1.5 h-full justify-end min-w-0"
                        title={`${bucket.periodKey}: ${formatEurCents(bucket.netSalesCents, locale)}`}
                      >
                        <span className="text-[10px] font-mono rf-tabular text-ink-muted truncate max-w-full">
                          {formatEurCents(bucket.netSalesCents, locale)}
                        </span>
                        <div className="w-full max-w-11 flex-1 flex items-end">
                          <div
                            className={`w-full rounded-t-[8px] transition-all duration-300 ${
                              isLatest ? 'bg-brand' : 'bg-[#2a363d]/80 hover:bg-brand/80'
                            }`}
                            style={{ height: `${netPct}%` }}
                          />
                        </div>
                        <span className="text-[11px] font-mono text-ink-muted truncate max-w-full">
                          {bucket.periodKey.slice(-5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Card>
        </div>

        <div className="lg:col-span-4 flex flex-col min-w-0">
          <Card title={t.reports.chartPaymentTitle} className="flex-1">
            <div className="space-y-5">
              {/* Cash vs Card Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{t.sales.methodCash}</span>
                  <span className="font-mono rf-tabular font-semibold text-ink">
                    {formatEurCents(report?.paymentBreakdown.cashCents ?? 0, locale)} (
                    {report?.paymentBreakdown.cashSharePct ?? 0}%)
                  </span>
                </div>
                <div className="h-3 rounded-full bg-surface-subtle border border-line overflow-hidden flex">
                  <div
                    className="h-full bg-brand transition-all duration-300"
                    style={{ width: `${report?.paymentBreakdown.cashSharePct ?? 0}%` }}
                  />
                  <div
                    className="h-full bg-[#2a363d] transition-all duration-300"
                    style={{ width: `${report?.paymentBreakdown.cardSharePct ?? 0}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{t.sales.methodCard}</span>
                  <span className="font-mono rf-tabular font-semibold text-ink">
                    {formatEurCents(report?.paymentBreakdown.cardCents ?? 0, locale)} (
                    {report?.paymentBreakdown.cardSharePct ?? 0}%)
                  </span>
                </div>
              </div>

              {/* Top Categories Breakdown */}
              <div className="pt-3 border-t border-line space-y-2.5">
                <p className="text-xs font-semibold text-ink uppercase tracking-wide">
                  {t.reports.chartCategoryTitle}
                </p>
                {(report?.categoryPerformance ?? []).slice(0, 5).length === 0 ? (
                  <p className="text-xs text-ink-muted">{t.reports.emptyTableTitle}</p>
                ) : (
                  (report?.categoryPerformance ?? []).slice(0, 5).map((cat) => (
                    <div key={cat.category} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-ink truncate">{cat.category}</span>
                        <span className="font-mono rf-tabular text-ink-muted">
                          {formatEurCents(cat.netRevenueCents, locale)} · {cat.sharePct}%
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

      {/* Tabbed Analytical Tables */}
      <Card padded={false}>
        <div className="p-4 sm:p-5 border-b border-line flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'series', label: t.reports.tabSeries, icon: BarChart3 },
                { id: 'products', label: t.reports.tabProducts, icon: Package },
                { id: 'categories', label: t.reports.tabCategories, icon: ReceiptText },
                { id: 'cashiers', label: t.reports.tabCashiers, icon: Users },
                { id: 'refunds', label: t.reports.tabRefunds, icon: RotateCcw },
                { id: 'inventory', label: t.reports.tabInventory, icon: AlertTriangle },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-10 px-3 rounded-[8px] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    selected
                      ? 'bg-brand text-white'
                      : 'text-ink-muted hover:text-ink hover:bg-surface-subtle'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-ink-muted">{t.reports.noTaxDisclaimer}</p>
        </div>

        <div className="p-4 sm:p-6 space-y-5">
          {activeTab === 'series' && (
            <DataTable
              rows={report?.periodSeries ?? []}
              columns={seriesColumns}
              rowKey={(r) => r.periodKey}
              loading={loading}
              caption={t.reports.tabSeries}
              emptyState={
                <EmptyState
                  icon={<BarChart3 className="w-5 h-5" />}
                  title={t.reports.emptyTableTitle}
                  description={t.reports.emptyTableBody}
                />
              }
            />
          )}

          {activeTab === 'products' && (
            <DataTable
              rows={report?.productPerformance ?? []}
              columns={productColumns}
              rowKey={(r) => r.productId}
              loading={loading}
              caption={t.reports.tabProducts}
              emptyState={
                <EmptyState
                  icon={<Package className="w-5 h-5" />}
                  title={t.reports.emptyTableTitle}
                  description={t.reports.emptyTableBody}
                />
              }
            />
          )}

          {activeTab === 'categories' && (
            <DataTable
              rows={report?.categoryPerformance ?? []}
              columns={categoryColumns}
              rowKey={(r) => r.category}
              loading={loading}
              caption={t.reports.tabCategories}
              emptyState={
                <EmptyState
                  icon={<ReceiptText className="w-5 h-5" />}
                  title={t.reports.emptyTableTitle}
                  description={t.reports.emptyTableBody}
                />
              }
            />
          )}

          {activeTab === 'cashiers' && (
            <DataTable
              rows={report?.cashierPerformance ?? []}
              columns={cashierColumns}
              rowKey={(r) => r.staffUserId}
              loading={loading}
              caption={t.reports.tabCashiers}
              emptyState={
                <EmptyState
                  icon={<Users className="w-5 h-5" />}
                  title={t.reports.emptyTableTitle}
                  description={t.reports.emptyTableBody}
                />
              }
            />
          )}

          {activeTab === 'refunds' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.refundSummaryTotal}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-status-danger">
                    {formatEurCents(report?.refundReport.totalRefundedCents ?? 0, locale)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.refundSummaryFull}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-ink">
                    {report?.refundReport.fullRefundsCount ?? 0}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.refundSummaryPartial}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-ink">
                    {report?.refundReport.partialRefundsCount ?? 0}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.refundSummarySplit}</p>
                  <p className="mt-1 text-xs font-semibold font-mono rf-tabular text-ink">
                    {formatEurCents(report?.refundReport.cashRefundedCents ?? 0, locale)} /{' '}
                    {formatEurCents(report?.refundReport.cardRefundedCents ?? 0, locale)}
                  </p>
                </div>
              </div>

              <DataTable
                rows={report?.refundReport.recentRefunds ?? []}
                columns={refundColumns}
                rowKey={(r) => r.id}
                loading={loading}
                caption={t.reports.tabRefunds}
                emptyState={
                  <EmptyState
                    icon={<RotateCcw className="w-5 h-5" />}
                    title={t.reports.emptyTableTitle}
                    description={t.reports.emptyTableBody}
                  />
                }
              />
            </div>
          )}

          {activeTab === 'inventory' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.inventorySummaryCost}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-ink">
                    {formatEurCents(report?.kpis.inventoryCostValueCents ?? 0, locale)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.inventorySummaryRetail}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-ink">
                    {formatEurCents(report?.kpis.inventoryRetailValueCents ?? 0, locale)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.inventorySummaryMargin}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-status-ok">
                    {formatEurCents(report?.kpis.potentialGrossMarginCents ?? 0, locale)}
                  </p>
                </div>
                <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5">
                  <p className="text-[11px] text-ink-muted">{t.reports.inventorySummaryAlerts}</p>
                  <p className="mt-1 text-base font-semibold font-mono rf-tabular text-status-warn">
                    {report?.kpis.lowStockCount ?? 0} / {report?.kpis.outOfStockCount ?? 0}
                  </p>
                </div>
              </div>

              <DataTable
                rows={report?.lowStockProducts ?? []}
                columns={lowStockColumns}
                rowKey={(r) => r.productId}
                loading={loading}
                caption={t.reports.tabInventory}
                emptyState={
                  <EmptyState
                    icon={<AlertTriangle className="w-5 h-5" />}
                    title={t.reports.emptyTableTitle}
                    description={t.reports.emptyTableBody}
                  />
                }
              />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

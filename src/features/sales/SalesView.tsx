import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CreditCard,
  Euro,
  Eye,
  FileText,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import { sumCentsExact } from '../../shared/money.ts';
import type { SaleRecord, ShopProfile, StaffMember } from '../../shared/types.ts';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { Pagination } from '../../components/ui/Pagination.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';
import {
  ReceiptModal,
  saleRecordToReceiptData,
  type ReceiptPreviewData,
} from './ReceiptModal.tsx';
import { RefundModal } from './RefundModal.tsx';
import { InvoiceModal } from './InvoiceModal.tsx';

type PaymentFilter = 'all' | 'cash' | 'external_card_terminal' | 'split';
type StatusFilter = 'all' | 'completed' | 'cancelled' | 'pending_payment' | 'payment_uncertain';

interface SalesViewProps {
  shop: ShopProfile | null;
  staffList?: StaffMember[];
  onRefreshWorkspace?: () => Promise<void>;
}

export function SalesView({ shop, staffList = [], onRefreshWorkspace }: SalesViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [cashierFilter, setCashierFilter] = useState<string>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [salesRows, setSalesRows] = useState<SaleRecord[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptPreviewData | null>(null);
  const [detailSale, setDetailSale] = useState<SaleRecord | null>(null);
  const [refundSale, setRefundSale] = useState<SaleRecord | null>(null);
  const [invoiceSale, setInvoiceSale] = useState<SaleRecord | null>(null);

  const canFilterCashier = isAuthenticated && can('sales:view');
  const canManageInvoices = isAuthenticated && can('invoices:manage');

  const loadSales = useCallback(async () => {
    if (!isAuthenticated) {
      setSalesRows([]);
      setTotalRows(0);
      return;
    }
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await apiClient.listSales(token, {
        search: deferredSearch.trim() || undefined,
        paymentMethod: paymentFilter === 'all' ? undefined : paymentFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        staffUserId: cashierFilter ? Number(cashierFilter) : undefined,
        dateFrom: dateFrom ? new Date(`${dateFrom}T00:00:00.000Z`).toISOString() : undefined,
        dateTo: dateTo ? new Date(`${dateTo}T23:59:59.999Z`).toISOString() : undefined,
        page,
        pageSize,
      });
      setSalesRows(res.items);
      setTotalRows(res.total);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar el historial de ventas.',
            en: 'Could not load sales history.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [
    cashierFilter,
    dateFrom,
    dateTo,
    deferredSearch,
    getToken,
    handleApiAuthError,
    isAuthenticated,
    page,
    paymentFilter,
    statusFilter,
  ]);

  useEffect(() => {
    void loadSales();
  }, [loadSales]);

  useEffect(() => {
    setPage(1);
  }, [deferredSearch, paymentFilter, statusFilter, cashierFilter, dateFrom, dateTo]);

  const kpis = useMemo(() => {
    const completed = salesRows.filter((r) => r.status === 'completed');
    const grossCents = sumCentsExact(completed.map((r) => r.totalCents));
    const refundedCents = sumCentsExact(completed.map((r) => r.refundedCents ?? 0));
    const netCents = Math.max(0, grossCents - refundedCents);
    const cashCount = completed.filter((r) => r.paymentMethod === 'cash').length;
    const cardOrSplitCount = completed.filter(
      (r) => r.paymentMethod === 'external_card_terminal' || r.paymentMethod === 'split'
    ).length;
    return {
      grossCents,
      refundedCents,
      netCents,
      completedCount: completed.length,
      cashCount,
      cardOrSplitCount,
    };
  }, [salesRows]);

  const methodLabel = (method: SaleRecord['paymentMethod']): string => {
    if (method === 'split') return t.sales.methodSplit;
    if (method === 'external_card_terminal') return t.sales.methodCard;
    return t.sales.methodCash;
  };

  const statusMeta = (sale: SaleRecord): { label: string; tone: string } => {
    if (sale.status === 'completed') {
      if (sale.refundStatus === 'refunded') {
        return { label: t.sales.refundStatusFull, tone: 'text-status-danger' };
      }
      if (sale.refundStatus === 'partially_refunded') {
        return { label: t.sales.refundStatusPartial, tone: 'text-status-warn' };
      }
      return { label: t.sales.statusCompleted, tone: 'text-status-ok' };
    }
    if (sale.status === 'cancelled')
      return { label: t.sales.statusCancelled, tone: 'text-status-danger' };
    if (sale.status === 'payment_uncertain')
      return { label: t.sales.statusUncertain, tone: 'text-status-warn' };
    if (sale.status === 'pending_payment')
      return { label: t.sales.statusPending, tone: 'text-status-warn' };
    if (sale.status === 'failed') return { label: t.sales.statusFailed, tone: 'text-status-danger' };
    return { label: t.sales.statusOpen, tone: 'text-ink-muted' };
  };

  const hasActiveFilters = Boolean(
    search.trim() ||
      paymentFilter !== 'all' ||
      statusFilter !== 'all' ||
      cashierFilter ||
      dateFrom ||
      dateTo
  );

  const handleClearFilters = () => {
    setSearch('');
    setPaymentFilter('all');
    setStatusFilter('all');
    setCashierFilter('');
    setDateFrom('');
    setDateTo('');
  };

  const canIssueRefundForSale = (sale: SaleRecord) =>
    isAuthenticated && sale.status === 'completed' && sale.refundStatus !== 'refunded';

  const columns: Array<DataTableColumn<SaleRecord>> = [
    {
      key: 'ticket',
      header: t.sales.colTicket,
      sortValue: (r) => r.saleNumber,
      render: (r) => (
        <span className="font-mono text-xs font-semibold text-ink">{r.saleNumber}</span>
      ),
    },
    {
      key: 'date',
      header: t.sales.colDate,
      sortValue: (r) => r.occurredAt,
      render: (r) => (
        <span className="font-mono text-xs text-ink-muted rf-tabular">
          {formatDateTime(r.completedAt ?? r.occurredAt, locale)}
        </span>
      ),
    },
    {
      key: 'terminal',
      header: t.sales.colTerminal,
      sortValue: (r) => r.terminalCodeSnapshot,
      render: (r) => (
        <span className="font-mono text-xs text-ink-muted">{r.terminalCodeSnapshot || '—'}</span>
      ),
    },
    {
      key: 'cashier',
      header: t.sales.colCashier,
      sortValue: (r) => r.cashierNameSnapshot,
      render: (r) => <span className="text-ink">{r.cashierNameSnapshot || '—'}</span>,
    },
    {
      key: 'items',
      header: t.sales.colItems,
      align: 'right',
      sortValue: (r) => r.items.reduce((sum, item) => sum + item.quantity, 0),
      render: (r) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {r.items.reduce((sum, item) => sum + item.quantity, 0)}
        </span>
      ),
    },
    {
      key: 'method',
      header: t.sales.colMethod,
      sortValue: (r) => r.paymentMethod,
      render: (r) => (
        <div className="min-w-0">
          <span className="text-xs text-ink">{methodLabel(r.paymentMethod)}</span>
          {r.externalCardReference ? (
            <p className="text-[11px] font-mono text-ink-muted truncate max-w-[140px]">
              {r.externalCardReference}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'total',
      header: t.sales.colTotal,
      align: 'right',
      sortValue: (r) => r.totalCents,
      render: (r) => {
        const refunded = r.refundedCents ?? 0;
        const net = r.netTotalCents ?? Math.max(0, r.totalCents - refunded);
        return (
          <div className="text-right">
            <span className="font-mono rf-tabular font-semibold text-ink">
              {formatEurCents(net, locale)}
            </span>
            {refunded > 0 ? (
              <p className="text-[11px] font-mono rf-tabular text-status-danger">
                −{formatEurCents(refunded, locale)}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t.sales.colStatus,
      sortValue: (r) => r.status,
      render: (r) => {
        const meta = statusMeta(r);
        return <span className={`text-xs font-semibold ${meta.tone}`}>{meta.label}</span>;
      },
    },
    {
      key: 'actions',
      header: t.sales.colActions,
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={<Eye className="w-3.5 h-3.5" />}
            onClick={() => setDetailSale(r)}
          >
            {t.sales.viewDetails}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<ReceiptText className="w-3.5 h-3.5" />}
            onClick={() => setSelectedReceipt(saleRecordToReceiptData(r))}
          >
            {t.sales.viewReceipt}
          </Button>
          {canIssueRefundForSale(r) ? (
            <Button
              size="sm"
              variant="secondary"
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              onClick={() => setRefundSale(r)}
            >
              {t.sales.issueRefund}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-ink tracking-tight leading-tight">
            {t.sales.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.sales.subtitle}</p>
        </div>
        {isAuthenticated ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadSales()}
            disabled={loading}
          >
            {t.staff.activityRefresh}
          </Button>
        ) : null}
      </div>

      {!isAuthenticated ? <ToastNotice tone="info" message={t.sales.signInRequired} /> : null}
      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label={t.sales.kpiNetVolume}
          value={formatEurCents(kpis.netCents, locale)}
          meta={`${t.sales.detailsGrossLabel}: ${formatEurCents(kpis.grossCents, locale)}`}
          icon={<Euro className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={t.sales.kpiRefundedVolume}
          value={formatEurCents(kpis.refundedCents, locale)}
          meta={`${kpis.completedCount} ${t.sales.kpiTickets.toLowerCase()}`}
          icon={<RotateCcw className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.sales.kpiCashTickets}
          value={String(kpis.cashCount)}
          icon={<Banknote className="w-5 h-5" />}
          tone="accent"
        />
        <KpiCard
          label={t.sales.kpiCardTickets}
          value={String(kpis.cardOrSplitCount)}
          icon={<CreditCard className="w-5 h-5" />}
          tone="neutral"
        />
      </div>

      <Card padded={false}>
        <div className="p-4 sm:p-5 border-b border-line space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.sales.searchPlaceholder}
                aria-label={t.sales.searchPlaceholder}
                className="w-full min-h-11 pl-10 pr-3.5 py-2 rounded-[10px] border border-line bg-surface-subtle text-sm text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Filter payment method"
                className="inline-flex items-center p-1 rounded-[10px] bg-surface-subtle border border-line"
              >
                {(
                  [
                    { id: 'all', label: t.sales.filterAll },
                    { id: 'cash', label: t.sales.filterCash },
                    { id: 'external_card_terminal', label: t.sales.filterCard },
                    { id: 'split', label: t.sales.filterSplit },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPaymentFilter(tab.id)}
                    aria-pressed={paymentFilter === tab.id}
                    className={`min-h-10 px-3 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      paymentFilter === tab.id
                        ? 'bg-surface text-ink border border-line rf-card-shadow'
                        : 'text-ink-muted hover:text-ink border border-transparent'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-ink-muted">
              <span>{t.sales.dateFromLabel}</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-3 py-1.5 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-ink-muted">
              <span>{t.sales.dateToLabel}</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-3 py-1.5 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </label>

            {canFilterCashier && staffList.length > 0 ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-ink-muted">
                <span>{t.sales.colCashier}</span>
                <select
                  aria-label={t.sales.colCashier}
                  value={cashierFilter}
                  onChange={(e) => setCashierFilter(e.target.value)}
                  className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-3 py-1.5 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <option value="">{t.sales.cashierFilterAll}</option>
                  {staffList.map((member) => (
                    <option key={member.id} value={String(member.id)}>
                      {member.displayName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="flex flex-col gap-1 text-xs font-medium text-ink-muted">
              <span>{t.sales.colStatus}</span>
              <select
                aria-label={t.sales.colStatus}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                className="min-h-10 rounded-[10px] border border-line bg-surface-subtle px-3 py-1.5 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <option value="all">{t.sales.statusFilterAll}</option>
                <option value="completed">{t.sales.statusFilterCompleted}</option>
                <option value="cancelled">{t.sales.statusFilterCancelled}</option>
                <option value="pending_payment">{t.sales.statusFilterPending}</option>
                <option value="payment_uncertain">{t.sales.statusFilterUncertain}</option>
              </select>
            </label>

            {hasActiveFilters ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<X className="w-3.5 h-3.5" />}
                onClick={handleClearFilters}
              >
                {t.sales.clearFilters}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="p-4 sm:p-6 space-y-4">
          <DataTable
            rows={salesRows}
            columns={columns}
            rowKey={(r) => r.id}
            caption={t.sales.title}
            emptyState={
              <EmptyState
                icon={<ReceiptText className="w-5 h-5" />}
                title={t.sales.emptyTitle}
                description={t.sales.emptyBody}
              />
            }
          />

          <Pagination
            page={page}
            totalPages={Math.max(1, Math.ceil(totalRows / pageSize))}
            totalItems={totalRows}
            pageSize={pageSize}
            onPageChange={setPage}
            prevLabel={t.catalog.paginationPrev}
            nextLabel={t.catalog.paginationNext}
            summaryText={`${totalRows} ${t.sales.colTicket}`}
            rowsPerPageLabel={t.catalog.paginationRows}
          />
        </div>
      </Card>

      {/* Sale Details Modal */}
      <Modal
        open={detailSale !== null}
        title={
          detailSale
            ? `${t.sales.detailsModalTitle} · ${detailSale.saleNumber}`
            : t.sales.detailsModalTitle
        }
        onClose={() => setDetailSale(null)}
        closeLabel={t.designSystem.close}
        size="lg"
      >
        {detailSale ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-[10px] bg-surface-subtle border border-line p-3.5 text-xs">
              <div>
                <p className="text-ink-muted">{t.sales.colDate}</p>
                <p className="font-mono rf-tabular font-medium text-ink mt-0.5">
                  {formatDateTime(detailSale.completedAt ?? detailSale.occurredAt, locale)}
                </p>
              </div>
              <div>
                <p className="text-ink-muted">{t.sales.colCashier}</p>
                <p className="font-medium text-ink mt-0.5">{detailSale.cashierNameSnapshot}</p>
              </div>
              <div>
                <p className="text-ink-muted">{t.sales.colTerminal}</p>
                <p className="font-mono text-ink mt-0.5">{detailSale.terminalCodeSnapshot}</p>
              </div>
              <div>
                <p className="text-ink-muted">{t.sales.colStatus}</p>
                <p className={`font-semibold mt-0.5 ${statusMeta(detailSale).tone}`}>
                  {statusMeta(detailSale).label}
                </p>
              </div>
            </div>

            <div>
              <h3 className="text-[13px] font-semibold text-ink mb-2">
                {t.sales.detailsItemsTitle}
              </h3>
              <div className="border border-line rounded-[10px] overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface-subtle text-ink-muted">
                      <th className="py-2 px-3 font-semibold">{t.catalog.colProduct}</th>
                      <th className="py-2 px-3 font-semibold text-right">
                        {locale === 'es' ? 'Cant.' : 'Qty'}
                      </th>
                      <th className="py-2 px-3 font-semibold text-right">{t.catalog.colPrice}</th>
                      <th className="py-2 px-3 font-semibold text-right">{t.sales.colTotal}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {detailSale.items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2 px-3">
                          <span className="font-medium text-ink">{item.productNameSnapshot}</span>
                          <span className="ml-2 font-mono text-[11px] text-ink-muted">
                            {item.skuSnapshot}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right font-mono rf-tabular text-ink">
                          {item.quantity}
                        </td>
                        <td className="py-2 px-3 text-right font-mono rf-tabular text-ink-muted">
                          {formatEurCents(item.unitPriceCents, locale)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono rf-tabular font-semibold text-ink">
                          {formatEurCents(item.lineTotalCents, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-[10px] border border-line bg-surface-subtle/50 p-4 text-xs">
              <div>
                <p className="text-ink-muted">{t.sales.detailsGrossLabel}</p>
                <p className="text-lg font-bold rf-tabular text-ink mt-0.5">
                  {formatEurCents(detailSale.totalCents, locale)}
                </p>
              </div>
              <div>
                <p className="text-ink-muted">{t.sales.detailsRefundedLabel}</p>
                <p className="text-lg font-bold rf-tabular text-status-danger mt-0.5">
                  {formatEurCents(detailSale.refundedCents ?? 0, locale)}
                </p>
              </div>
              <div>
                <p className="text-ink-muted">{t.sales.detailsNetLabel}</p>
                <p className="text-lg font-bold rf-tabular text-brand mt-0.5">
                  {formatEurCents(
                    detailSale.netTotalCents ??
                      Math.max(0, detailSale.totalCents - (detailSale.refundedCents ?? 0)),
                    locale
                  )}
                </p>
              </div>
            </div>

            {detailSale.payments.length > 0 ? (
              <div>
                <h3 className="text-[13px] font-semibold text-ink mb-2">
                  {t.sales.receiptPaymentsTitle}
                </h3>
                <ul className="divide-y divide-line border border-line rounded-[10px]">
                  {detailSale.payments.map((leg) => (
                    <li
                      key={leg.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <span className="font-medium text-ink">
                          {leg.method === 'cash' ? t.sales.methodCash : t.sales.methodCard}
                        </span>
                        <span className="ml-2 text-ink-muted">
                          · {t.pos[`paymentStatus_${leg.status}`]}
                        </span>
                        {leg.providerReference ? (
                          <span className="ml-2 font-mono text-ink-muted">
                            ({leg.providerReference})
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono rf-tabular font-semibold text-ink">
                        {formatEurCents(leg.amountCents, locale)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div>
              <h3 className="text-[13px] font-semibold text-ink mb-2">
                {t.sales.detailsRefundsTitle}
              </h3>
              {detailSale.refunds && detailSale.refunds.length > 0 ? (
                <ul className="divide-y divide-line border border-line rounded-[10px]">
                  {detailSale.refunds.map((ref) => (
                    <li key={ref.id} className="px-3.5 py-3 space-y-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-ink">
                          {ref.refundNumber} ·{' '}
                          {ref.refundType === 'full'
                            ? t.sales.refundStatusFull
                            : t.sales.refundStatusPartial}{' '}
                          · {ref.refundMethod === 'cash' ? t.sales.methodCash : t.sales.methodCard}
                        </span>
                        <span className="font-mono rf-tabular font-semibold text-status-danger">
                          −{formatEurCents(ref.amountCents, locale)}
                        </span>
                      </div>
                      <p className="text-ink-muted">{ref.reason}</p>
                      <p className="text-[11px] text-ink-muted">
                        {t.sales.detailsProcessedBy}: {ref.processedByName} ·{' '}
                        {t.sales.detailsAuthorizedBy}: {ref.authorizedByName} (
                        {ref.authorizedByRole === 'owner'
                          ? t.auth.roleOwner
                          : ref.authorizedByRole === 'manager'
                            ? t.auth.roleManager
                            : t.auth.roleCashier}
                        ) ·{' '}
                        <span className="font-mono rf-tabular">
                          {formatDateTime(ref.createdAt, locale)}
                        </span>
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ink-muted">{t.sales.detailsNoRefunds}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-line">
              <Button
                variant="secondary"
                size="sm"
                icon={<ReceiptText className="w-4 h-4" />}
                onClick={() => {
                  const target = detailSale;
                  setDetailSale(null);
                  setSelectedReceipt(saleRecordToReceiptData(target));
                }}
              >
                {t.sales.viewReceipt}
              </Button>
              {canManageInvoices && detailSale.status === 'completed' ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<FileText className="w-4 h-4" />}
                  onClick={() => {
                    const target = detailSale;
                    setDetailSale(null);
                    setInvoiceSale(target);
                  }}
                >
                  {locale === 'es' ? 'Factura Completa' : 'Full Invoice'}
                </Button>
              ) : null}
              {canIssueRefundForSale(detailSale) ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<RotateCcw className="w-4 h-4" />}
                  onClick={() => {
                    const target = detailSale;
                    setDetailSale(null);
                    setRefundSale(target);
                  }}
                >
                  {t.sales.issueRefund}
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => setDetailSale(null)}>
                {t.designSystem.close}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      <RefundModal
        open={refundSale !== null}
        sale={refundSale}
        onClose={() => setRefundSale(null)}
        onRefundCreated={async () => {
          setNotice({ tone: 'success', message: t.sales.refundSuccess });
          await loadSales();
          if (onRefreshWorkspace) {
            await onRefreshWorkspace();
          }
        }}
      />

      <ReceiptModal
        open={selectedReceipt !== null}
        receipt={selectedReceipt}
        shop={shop}
        onClose={() => setSelectedReceipt(null)}
      />

      <InvoiceModal sale={invoiceSale} onClose={() => setInvoiceSale(null)} />
    </div>
  );
}

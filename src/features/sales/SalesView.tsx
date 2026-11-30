import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Banknote, CreditCard, Euro, ReceiptText, RefreshCw, Search } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import { sumCentsExact } from '../../shared/money.ts';
import type { SaleRecord, ShopProfile } from '../../shared/types.ts';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { Pagination } from '../../components/ui/Pagination.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { ToastNotice } from '../../components/ui/Toast.tsx';
import {
  ReceiptModal,
  saleRecordToReceiptData,
  type ReceiptPreviewData,
} from './ReceiptModal.tsx';

type PaymentFilter = 'all' | 'cash' | 'external_card_terminal' | 'split';
type StatusFilter = 'all' | 'completed' | 'cancelled' | 'pending_payment' | 'payment_uncertain';

interface SalesViewProps {
  shop: ShopProfile | null;
}

export function SalesView({ shop }: SalesViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, getToken, handleApiAuthError } = useAuth();

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [salesRows, setSalesRows] = useState<SaleRecord[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptPreviewData | null>(null);

  const loadSales = useCallback(async () => {
    if (!isAuthenticated) {
      setSalesRows([]);
      setTotalRows(0);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await apiClient.listSales(token, {
        search: deferredSearch.trim() || undefined,
        paymentMethod: paymentFilter === 'all' ? undefined : paymentFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        page,
        pageSize,
      });
      setSalesRows(res.items);
      setTotalRows(res.total);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setErrorMsg(error instanceof Error ? error.message : 'Unable to load sales history.');
      }
    } finally {
      setLoading(false);
    }
  }, [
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

  // Reset pagination when filters change
  useEffect(() => {
    setPage(1);
  }, [deferredSearch, paymentFilter, statusFilter]);

  const kpis = useMemo(() => {
    const completed = salesRows.filter((r) => r.status === 'completed');
    const grossCents = sumCentsExact(completed.map((r) => r.totalCents));
    const cashCount = completed.filter((r) => r.paymentMethod === 'cash').length;
    const cardOrSplitCount = completed.filter(
      (r) => r.paymentMethod === 'external_card_terminal' || r.paymentMethod === 'split'
    ).length;
    return {
      grossCents,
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

  const statusMeta = (status: SaleRecord['status']): { label: string; tone: string } => {
    if (status === 'completed') return { label: t.sales.statusCompleted, tone: 'text-status-ok' };
    if (status === 'cancelled')
      return { label: t.sales.statusCancelled, tone: 'text-status-danger' };
    if (status === 'payment_uncertain')
      return { label: t.sales.statusUncertain, tone: 'text-status-warn' };
    if (status === 'pending_payment')
      return { label: t.sales.statusPending, tone: 'text-status-warn' };
    if (status === 'failed') return { label: t.sales.statusFailed, tone: 'text-status-danger' };
    return { label: t.sales.statusOpen, tone: 'text-ink-muted' };
  };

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
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(r.totalCents, locale)}
        </span>
      ),
    },
    {
      key: 'status',
      header: t.sales.colStatus,
      sortValue: (r) => r.status,
      render: (r) => {
        const meta = statusMeta(r.status);
        return <span className={`text-xs font-semibold ${meta.tone}`}>{meta.label}</span>;
      },
    },
    {
      key: 'actions',
      header: t.sales.colActions,
      align: 'right',
      render: (r) => (
        <Button
          size="sm"
          variant="ghost"
          icon={<ReceiptText className="w-3.5 h-3.5" />}
          onClick={() => setSelectedReceipt(saleRecordToReceiptData(r))}
        >
          {t.sales.viewReceipt}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink tracking-tight">{t.sales.title}</h1>
          <p className="mt-1 text-sm text-ink-muted">{t.sales.subtitle}</p>
        </div>
        {isAuthenticated ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="w-4 h-4" />}
            onClick={() => void loadSales()}
            disabled={loading}
          >
            {t.staff.activityRefresh}
          </Button>
        ) : null}
      </div>

      {!isAuthenticated ? <ToastNotice tone="info" message={t.sales.signInRequired} /> : null}
      {errorMsg ? <ToastNotice tone="error" message={errorMsg} /> : null}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label={t.sales.kpiGrossVolume}
          value={formatEurCents(kpis.grossCents, locale)}
          icon={<Euro className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={t.sales.kpiTickets}
          value={String(kpis.completedCount)}
          icon={<ReceiptText className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.sales.kpiCashTickets}
          value={String(kpis.cashCount)}
          icon={<Banknote className="w-5 h-5" />}
          tone="neutral"
        />
        <KpiCard
          label={t.sales.kpiCardTickets}
          value={String(kpis.cardOrSplitCount)}
          icon={<CreditCard className="w-5 h-5" />}
          tone="neutral"
        />
      </div>

      <Card padded={false}>
        <div className="p-4 sm:p-5 border-b border-line flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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
            <select
              aria-label={t.sales.colStatus}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="min-h-11 rounded-[10px] border border-line bg-surface-subtle px-3 py-2 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <option value="all">{t.sales.statusFilterAll}</option>
              <option value="completed">{t.sales.statusFilterCompleted}</option>
              <option value="cancelled">{t.sales.statusFilterCancelled}</option>
              <option value="pending_payment">{t.sales.statusFilterPending}</option>
              <option value="payment_uncertain">{t.sales.statusFilterUncertain}</option>
            </select>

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
                      ? 'bg-surface text-ink border border-line'
                      : 'text-ink-muted hover:text-ink border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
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

      <ReceiptModal
        open={selectedReceipt !== null}
        receipt={selectedReceipt}
        shop={shop}
        onClose={() => setSelectedReceipt(null)}
      />
    </div>
  );
}

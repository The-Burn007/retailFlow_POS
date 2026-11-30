import { useMemo, useState } from 'react';
import { BarChart3, Contact, Search, Truck, Wallet } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { formatEurCents } from '../../shared/format.ts';
import {
  DEV_FIXTURE_CASH_SESSIONS,
  DEV_FIXTURE_CUSTOMERS,
  DEV_FIXTURE_REPORTS,
  DEV_FIXTURE_SUPPLIERS,
  type CashSessionFixtureRow,
  type CustomerFixtureRow,
  type OperationalReportFixtureRow,
  type SupplierFixtureRow,
} from '../../lib/fixtures/devFixtures.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ToastNotice } from '../../components/ui/Toast.tsx';

export type ShellModuleKind = 'customers' | 'suppliers' | 'cash' | 'reports';

interface ModuleOverviewViewProps {
  kind: ShellModuleKind;
}

export function ModuleOverviewView({ kind }: ModuleOverviewViewProps) {
  const { locale, t } = useI18n();
  const [search, setSearch] = useState('');
  const [forceEmpty, setForceEmpty] = useState(false);

  const q = search.trim().toLowerCase();

  const headerMeta: Record<ShellModuleKind, { title: string; subtitle: string; searchLabel?: string }> = {
    customers: {
      title: t.modules.customersTitle,
      subtitle: t.modules.customersSubtitle,
      searchLabel: t.modules.customersSearch,
    },
    suppliers: {
      title: t.modules.suppliersTitle,
      subtitle: t.modules.suppliersSubtitle,
      searchLabel: t.modules.suppliersSearch,
    },
    cash: {
      title: t.modules.cashTitle,
      subtitle: t.modules.cashSubtitle,
    },
    reports: {
      title: t.modules.reportsTitle,
      subtitle: t.modules.reportsSubtitle,
    },
  };

  const customerRows = useMemo(() => {
    if (forceEmpty) return [];
    return DEV_FIXTURE_CUSTOMERS.filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [forceEmpty, q]);

  const supplierRows = useMemo(() => {
    if (forceEmpty) return [];
    return DEV_FIXTURE_SUPPLIERS.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.city.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q)
    );
  }, [forceEmpty, q]);

  const cashRows = useMemo(() => (forceEmpty ? [] : DEV_FIXTURE_CASH_SESSIONS), [forceEmpty]);
  const reportRows = useMemo(() => (forceEmpty ? [] : DEV_FIXTURE_REPORTS), [forceEmpty]);

  const customerColumns: Array<DataTableColumn<CustomerFixtureRow>> = [
    {
      key: 'code',
      header: t.modules.customersColCode,
      sortValue: (c) => c.code,
      render: (c) => <span className="font-mono text-xs text-ink-muted">{c.code}</span>,
    },
    {
      key: 'name',
      header: t.modules.customersColName,
      sortValue: (c) => c.name,
      render: (c) => <span className="font-medium text-ink">{c.name}</span>,
    },
    {
      key: 'contact',
      header: t.modules.customersColContact,
      render: (c) => <span className="text-ink-muted">{c.contact}</span>,
    },
    {
      key: 'visits',
      header: t.modules.customersColVisits,
      align: 'right',
      sortValue: (c) => c.visitsCount,
      render: (c) => <span className="font-mono rf-tabular text-ink">{c.visitsCount}</span>,
    },
    {
      key: 'lastVisit',
      header: t.modules.customersColLastVisit,
      align: 'right',
      sortValue: (c) => c.lastVisit,
      render: (c) => <span className="font-mono text-xs text-ink-muted">{c.lastVisit}</span>,
    },
  ];

  const supplierColumns: Array<DataTableColumn<SupplierFixtureRow>> = [
    {
      key: 'code',
      header: t.modules.suppliersColCode,
      sortValue: (s) => s.code,
      render: (s) => <span className="font-mono text-xs text-ink-muted">{s.code}</span>,
    },
    {
      key: 'name',
      header: t.modules.suppliersColName,
      sortValue: (s) => s.name,
      render: (s) => <span className="font-medium text-ink">{s.name}</span>,
    },
    {
      key: 'category',
      header: t.modules.suppliersColCategory,
      render: (s) => <span className="text-ink-muted">{s.categoryFocus}</span>,
    },
    {
      key: 'city',
      header: t.modules.suppliersColCity,
      sortValue: (s) => s.city,
      render: (s) => <span className="text-ink">{s.city}</span>,
    },
    {
      key: 'lead',
      header: t.modules.suppliersColLead,
      align: 'right',
      sortValue: (s) => s.leadTimeDays,
      render: (s) => <span className="font-mono rf-tabular text-ink">{s.leadTimeDays}</span>,
    },
  ];

  const cashColumns: Array<DataTableColumn<CashSessionFixtureRow>> = [
    {
      key: 'session',
      header: t.modules.cashColSession,
      sortValue: (c) => c.sessionCode,
      render: (c) => <span className="font-mono text-xs font-semibold text-ink">{c.sessionCode}</span>,
    },
    {
      key: 'terminal',
      header: t.modules.cashColTerminal,
      render: (c) => <span className="font-mono text-xs text-ink-muted">{c.terminalCode}</span>,
    },
    {
      key: 'opened',
      header: t.modules.cashColOpened,
      render: (c) => <span className="font-mono text-xs text-ink-muted">{c.openedAt}</span>,
    },
    {
      key: 'float',
      header: t.modules.cashColFloat,
      align: 'right',
      sortValue: (c) => c.openingFloatCents,
      render: (c) => (
        <span className="font-mono rf-tabular text-ink">
          {formatEurCents(c.openingFloatCents, locale)}
        </span>
      ),
    },
    {
      key: 'expected',
      header: t.modules.cashColExpected,
      align: 'right',
      sortValue: (c) => c.expectedDrawerCents,
      render: (c) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(c.expectedDrawerCents, locale)}
        </span>
      ),
    },
    {
      key: 'status',
      header: t.modules.cashColStatus,
      render: (c) => (
        <span
          className={`text-xs font-semibold ${
            c.status === 'open' ? 'text-status-ok' : 'text-ink-muted'
          }`}
        >
          {c.status === 'open' ? t.modules.cashOpen : t.modules.cashClosed}
        </span>
      ),
    },
  ];

  const reportColumns: Array<DataTableColumn<OperationalReportFixtureRow>> = [
    {
      key: 'code',
      header: t.modules.reportsColCode,
      sortValue: (r) => r.reportCode,
      render: (r) => <span className="font-mono text-xs text-ink-muted">{r.reportCode}</span>,
    },
    {
      key: 'title',
      header: t.modules.reportsColTitle,
      render: (r) => (
        <span className="font-medium text-ink">
          {locale === 'es' ? r.titleEs : r.titleEn}
        </span>
      ),
    },
    {
      key: 'scope',
      header: t.modules.reportsColScope,
      render: (r) => (
        <span className="text-ink-muted">{locale === 'es' ? r.scopeEs : r.scopeEn}</span>
      ),
    },
    {
      key: 'metric',
      header: t.modules.reportsColMetric,
      align: 'right',
      render: (r) => (
        <span className="font-mono rf-tabular font-semibold text-ink">{r.metricValue}</span>
      ),
    },
  ];

  const current = headerMeta[kind];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-ink tracking-tight">{current.title}</h1>
        <p className="mt-1 text-sm text-ink-muted">{current.subtitle}</p>
      </div>

      <ToastNotice tone="info" message={t.modules.moduleRoadmapNote} />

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

      <Card padded={false}>
        {current.searchLabel ? (
          <div className="p-4 sm:p-5 border-b border-line">
            <div className="relative max-w-md">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={current.searchLabel}
                aria-label={current.searchLabel}
                className="w-full min-h-11 pl-10 pr-3.5 py-2 rounded-[10px] border border-line bg-surface-subtle text-sm text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </div>
          </div>
        ) : null}

        <div className="p-4 sm:p-6">
          {kind === 'customers' && (
            <DataTable
              rows={customerRows}
              columns={customerColumns}
              rowKey={(c) => c.id}
              caption={current.title}
              emptyState={
                <EmptyState
                  icon={<Contact className="w-5 h-5" />}
                  title={current.title}
                  description={t.modules.moduleRoadmapNote}
                />
              }
            />
          )}

          {kind === 'suppliers' && (
            <DataTable
              rows={supplierRows}
              columns={supplierColumns}
              rowKey={(s) => s.id}
              caption={current.title}
              emptyState={
                <EmptyState
                  icon={<Truck className="w-5 h-5" />}
                  title={current.title}
                  description={t.modules.moduleRoadmapNote}
                />
              }
            />
          )}

          {kind === 'cash' && (
            <DataTable
              rows={cashRows}
              columns={cashColumns}
              rowKey={(c) => c.id}
              caption={current.title}
              emptyState={
                <EmptyState
                  icon={<Wallet className="w-5 h-5" />}
                  title={current.title}
                  description={t.modules.moduleRoadmapNote}
                />
              }
            />
          )}

          {kind === 'reports' && (
            <DataTable
              rows={reportRows}
              columns={reportColumns}
              rowKey={(r) => r.id}
              caption={current.title}
              emptyState={
                <EmptyState
                  icon={<BarChart3 className="w-5 h-5" />}
                  title={current.title}
                  description={t.modules.moduleRoadmapNote}
                />
              }
            />
          )}
        </div>
      </Card>
    </div>
  );
}

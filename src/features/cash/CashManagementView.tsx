import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Calculator,
  CheckCircle2,
  Download,
  Eye,
  Lock,
  Plus,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents, parseEurToCents } from '../../shared/format.ts';
import type { CashShiftRecord, StaffMember, TerminalRecord } from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface CashManagementViewProps {
  terminals: TerminalRecord[];
  staffList?: StaffMember[];
  onRefreshWorkspace?: () => Promise<void>;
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

export function CashManagementView({
  terminals,
  onRefreshWorkspace,
}: CashManagementViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();

  const [shifts, setShifts] = useState<CashShiftRecord[]>([]);
  const [scope, setScope] = useState<'all' | 'own'>('own');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  // Open shift modal
  const [openModal, setOpenModal] = useState(false);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string>('');
  const [openingBalanceRaw, setOpeningBalanceRaw] = useState('150.00');
  const [openingNotes, setOpeningNotes] = useState('');
  const [savingOpen, setSavingOpen] = useState(false);

  // Movement modal (deposit / withdrawal)
  const [movementModal, setMovementModal] = useState<{
    shift: CashShiftRecord;
    type: 'deposit' | 'withdrawal';
  } | null>(null);
  const [movementAmountRaw, setMovementAmountRaw] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [movementRef, setMovementRef] = useState('');
  const [savingMovement, setSavingMovement] = useState(false);

  // Close shift modal
  const [closeShiftTarget, setCloseShiftTarget] = useState<CashShiftRecord | null>(null);
  const [actualCountRaw, setActualCountRaw] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [savingClose, setSavingClose] = useState(false);

  // Inspect shift detail modal
  const [inspectShift, setInspectShift] = useState<CashShiftRecord | null>(null);

  const canExport = isAuthenticated && can('reports:view');

  const activeTerminals = useMemo(
    () => terminals.filter((term) => term.status === 'active'),
    [terminals]
  );

  useEffect(() => {
    if (!selectedTerminalId && activeTerminals.length > 0) {
      setSelectedTerminalId(String(activeTerminals[0].id));
    }
  }, [activeTerminals, selectedTerminalId]);

  const loadShifts = useCallback(async () => {
    if (!isAuthenticated) {
      setShifts([]);
      return;
    }
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await apiClient.listCashShifts(token);
      setShifts(res.items);
      setScope(res.scope);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudieron cargar los turnos de caja.',
            en: 'Could not load cash shifts.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [getToken, handleApiAuthError, isAuthenticated]);

  useEffect(() => {
    void loadShifts();
  }, [loadShifts]);

  const openShifts = useMemo(() => shifts.filter((s) => s.status === 'open'), [shifts]);
  const primaryOpenShift = openShifts[0] ?? null;

  const summaryKpis = useMemo(() => {
    const totalExpectedOpen = openShifts.reduce((sum, s) => sum + s.expectedClosingCents, 0);
    const totalCashSalesOpen = openShifts.reduce((sum, s) => sum + s.cashSalesCents, 0);
    const closedShifts = shifts.filter((s) => s.status === 'closed');
    const netVarianceClosed = closedShifts.reduce((sum, s) => sum + (s.varianceCents ?? 0), 0);
    return {
      openCount: openShifts.length,
      totalExpectedOpen,
      totalCashSalesOpen,
      closedCount: closedShifts.length,
      netVarianceClosed,
    };
  }, [openShifts, shifts]);

  const parsedActualCloseCents = useMemo(() => parseEurToCents(actualCountRaw), [actualCountRaw]);
  const liveCloseVarianceCents = useMemo(() => {
    if (!closeShiftTarget || parsedActualCloseCents === null) return null;
    return parsedActualCloseCents - closeShiftTarget.expectedClosingCents;
  }, [closeShiftTarget, parsedActualCloseCents]);

  const handleOpenShift = async (event: FormEvent) => {
    event.preventDefault();
    const openingBalanceCents = parseEurToCents(openingBalanceRaw);
    if (openingBalanceCents === null || openingBalanceCents < 0) {
      setNotice({ tone: 'error', message: t.catalog.invalidPrice });
      return;
    }
    const token = await getToken();
    if (!token) return;
    setSavingOpen(true);
    setNotice(null);
    try {
      await apiClient.openCashShift(token, {
        terminalId: selectedTerminalId ? Number(selectedTerminalId) : undefined,
        openingBalanceCents,
        openingNotes: openingNotes.trim() || undefined,
      });
      setOpenModal(false);
      setOpeningNotes('');
      setNotice({ tone: 'success', message: t.cash.shiftOpenedOk });
      await loadShifts();
      if (onRefreshWorkspace) await onRefreshWorkspace();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo abrir el turno de caja.',
            en: 'Could not open the cash shift.',
          }),
        });
      }
    } finally {
      setSavingOpen(false);
    }
  };

  const handleRecordMovement = async (event: FormEvent) => {
    event.preventDefault();
    if (!movementModal) return;
    const amountCents = parseEurToCents(movementAmountRaw);
    if (amountCents === null || amountCents <= 0) {
      setNotice({ tone: 'error', message: t.catalog.invalidPrice });
      return;
    }
    const token = await getToken();
    if (!token) return;
    setSavingMovement(true);
    setNotice(null);
    try {
      await apiClient.recordCashShiftMovement(token, movementModal.shift.id, {
        movementType: movementModal.type,
        amountCents,
        reason: movementReason.trim(),
        referenceCode: movementRef.trim() || undefined,
      });
      setMovementModal(null);
      setMovementAmountRaw('');
      setMovementReason('');
      setMovementRef('');
      setNotice({ tone: 'success', message: t.cash.movementSavedOk });
      await loadShifts();
      if (onRefreshWorkspace) await onRefreshWorkspace();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo registrar el movimiento.',
            en: 'Could not record the movement.',
          }),
        });
      }
    } finally {
      setSavingMovement(false);
    }
  };

  const handleCloseShift = async (event: FormEvent) => {
    event.preventDefault();
    if (!closeShiftTarget) return;
    const actualCashCountCents = parseEurToCents(actualCountRaw);
    if (actualCashCountCents === null || actualCashCountCents < 0) {
      setNotice({ tone: 'error', message: t.catalog.invalidPrice });
      return;
    }
    const token = await getToken();
    if (!token) return;
    setSavingClose(true);
    setNotice(null);
    try {
      await apiClient.closeCashShift(token, closeShiftTarget.id, {
        actualCashCountCents,
        closingNotes: closingNotes.trim() || undefined,
      });
      setCloseShiftTarget(null);
      setActualCountRaw('');
      setClosingNotes('');
      setNotice({ tone: 'success', message: t.cash.shiftClosedOk });
      await loadShifts();
      if (onRefreshWorkspace) await onRefreshWorkspace();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cerrar el turno de caja.',
            en: 'Could not close the cash shift.',
          }),
        });
      }
    } finally {
      setSavingClose(false);
    }
  };

  const handleExportCsv = async () => {
    const token = await getToken();
    if (!token) return;
    try {
      const { filename, csv } = await apiClient.exportReportCsv(token, 'cash_shifts');
      triggerCsvDownload(filename, csv);
      setNotice({ tone: 'success', message: t.reports.csvExportedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo exportar el archivo CSV.',
            en: 'Could not export the CSV file.',
          }),
        });
      }
    }
  };

  const renderVariance = (varianceCents: number | null) => {
    if (varianceCents === null) return <span className="text-ink-muted">—</span>;
    if (varianceCents === 0) {
      return (
        <span className="font-mono rf-tabular text-xs font-semibold text-status-ok">
          {t.cash.varianceBalanced}
        </span>
      );
    }
    const isOver = varianceCents > 0;
    return (
      <span
        className={`font-mono rf-tabular text-xs font-semibold ${
          isOver ? 'text-status-warn' : 'text-status-danger'
        }`}
      >
        {isOver ? '+' : ''}
        {formatEurCents(varianceCents, locale)} ({isOver ? t.cash.varianceOver : t.cash.varianceShort})
      </span>
    );
  };

  const columns: Array<DataTableColumn<CashShiftRecord>> = [
    {
      key: 'code',
      header: t.cash.colShiftCode,
      sortValue: (s) => s.shiftCode,
      render: (s) => <span className="font-mono text-xs font-semibold text-ink">{s.shiftCode}</span>,
    },
    {
      key: 'terminal',
      header: t.cash.colTerminal,
      sortValue: (s) => s.terminalCodeSnapshot,
      render: (s) => <span className="font-mono text-xs text-ink-muted">{s.terminalCodeSnapshot}</span>,
    },
    {
      key: 'cashier',
      header: t.cash.colCashier,
      sortValue: (s) => s.openedByName,
      render: (s) => <span className="text-ink">{s.openedByName}</span>,
    },
    {
      key: 'opened',
      header: t.cash.colOpened,
      sortValue: (s) => s.openedAt,
      render: (s) => (
        <div className="font-mono text-[11px] text-ink-muted rf-tabular">
          <p>{formatDateTime(s.openedAt, locale)}</p>
          {s.closedAt ? <p>{formatDateTime(s.closedAt, locale)}</p> : null}
        </div>
      ),
    },
    {
      key: 'opening',
      header: t.cash.colOpening,
      align: 'right',
      sortValue: (s) => s.openingBalanceCents,
      render: (s) => (
        <span className="font-mono rf-tabular text-ink-muted">
          {formatEurCents(s.openingBalanceCents, locale)}
        </span>
      ),
    },
    {
      key: 'expected',
      header: t.cash.colExpected,
      align: 'right',
      sortValue: (s) => s.expectedClosingCents,
      render: (s) => (
        <span className="font-mono rf-tabular font-semibold text-ink">
          {formatEurCents(s.expectedClosingCents, locale)}
        </span>
      ),
    },
    {
      key: 'actual',
      header: t.cash.colActual,
      align: 'right',
      sortValue: (s) => s.actualCashCountCents ?? -1,
      render: (s) => (
        <span className="font-mono rf-tabular text-ink">
          {s.actualCashCountCents !== null ? formatEurCents(s.actualCashCountCents, locale) : '—'}
        </span>
      ),
    },
    {
      key: 'variance',
      header: t.cash.colVariance,
      align: 'right',
      sortValue: (s) => s.varianceCents ?? 0,
      render: (s) => renderVariance(s.varianceCents),
    },
    {
      key: 'status',
      header: t.cash.colStatus,
      sortValue: (s) => s.status,
      render: (s) => (
        <span
          className={`text-xs font-semibold ${
            s.status === 'open' ? 'text-status-ok' : 'text-ink-muted'
          }`}
        >
          {s.status === 'open' ? t.cash.statusOpen : t.cash.statusClosed}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (s) => (
        <Button
          size="sm"
          variant="ghost"
          icon={<Eye className="w-3.5 h-3.5" />}
          onClick={() => setInspectShift(s)}
        >
          {t.cash.viewShiftDetail}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-brand tracking-tight leading-tight">
            {t.cash.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.cash.subtitle}</p>
        </div>
        {isAuthenticated ? (
          <div className="flex flex-wrap items-center gap-2">
            {canExport ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Download className="w-4 h-4" />}
                onClick={() => void handleExportCsv()}
              >
                {t.cash.exportCsv}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadShifts()}
              disabled={loading}
            >
              {t.staff.activityRefresh}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="w-4 h-4" />}
              onClick={() => setOpenModal(true)}
            >
              {t.cash.openShiftCta}
            </Button>
          </div>
        ) : null}
      </div>

      {!isAuthenticated ? <ToastNotice tone="info" message={t.cash.signInRequired} /> : null}
      {isAuthenticated && scope === 'own' ? (
        <div className="rounded-[12px] bg-highlight-soft border border-highlight-border px-4 py-2.5 text-xs text-highlight-ink">
          {t.cash.scopeOwnNotice}
        </div>
      ) : null}
      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label={t.cash.breakdownExpected}
          value={formatEurCents(summaryKpis.totalExpectedOpen, locale)}
          meta={`${summaryKpis.openCount} ${t.cash.statusOpen.toLowerCase()}`}
          icon={<Wallet className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={t.cash.breakdownCashSales}
          value={formatEurCents(summaryKpis.totalCashSalesOpen, locale)}
          icon={<Calculator className="w-5 h-5" />}
          tone="accent"
        />
        <KpiCard
          label={t.cash.historyTitle}
          value={String(summaryKpis.closedCount)}
          meta={t.cash.statusClosed}
          icon={<CheckCircle2 className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.cash.breakdownVariance}
          value={`${summaryKpis.netVarianceClosed > 0 ? '+' : ''}${formatEurCents(
            summaryKpis.netVarianceClosed,
            locale
          )}`}
          icon={<Lock className="w-5 h-5" />}
          tone={summaryKpis.netVarianceClosed === 0 ? 'neutral' : 'warn'}
        />
      </div>

      {/* Active Open Cash Shift Panel */}
      {primaryOpenShift ? (
        <Card
          title={`${t.cash.activeShiftTitle} · ${primaryOpenShift.shiftCode}`}
          subtitle={`${primaryOpenShift.terminalCodeSnapshot} · ${t.cash.openedByLabel}: ${primaryOpenShift.openedByName} · ${formatDateTime(primaryOpenShift.openedAt, locale)}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<ArrowDownLeft className="w-4 h-4 text-brand" />}
                onClick={() =>
                  setMovementModal({ shift: primaryOpenShift, type: 'deposit' })
                }
              >
                {t.cash.recordDepositCta}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<ArrowUpRight className="w-4 h-4 text-brand" />}
                onClick={() =>
                  setMovementModal({ shift: primaryOpenShift, type: 'withdrawal' })
                }
              >
                {t.cash.recordWithdrawalCta}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<Lock className="w-4 h-4" />}
                onClick={() => {
                  setCloseShiftTarget(primaryOpenShift);
                  setActualCountRaw((primaryOpenShift.expectedClosingCents / 100).toFixed(2));
                  setClosingNotes('');
                }}
              >
                {t.cash.closeShiftCta}
              </Button>
            </div>
          }
        >
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <div className="rounded-[10px] border border-line bg-surface-subtle/75 p-3.5">
              <p className="text-xs font-medium text-ink-muted">{t.cash.breakdownOpening}</p>
              <p className="mt-1 text-lg font-bold rf-tabular text-ink">
                {formatEurCents(primaryOpenShift.openingBalanceCents, locale)}
              </p>
            </div>
            <div className="rounded-[10px] border border-highlight-border bg-highlight-soft p-3.5">
              <p className="text-xs font-semibold text-brand">{t.cash.breakdownCashSales}</p>
              <p className="mt-1 text-lg font-bold rf-tabular text-brand">
                +{formatEurCents(primaryOpenShift.cashSalesCents, locale)}
              </p>
            </div>
            <div className="rounded-[10px] border border-line bg-surface-subtle/75 p-3.5">
              <p className="text-xs font-medium text-ink-muted">{t.cash.breakdownDeposits}</p>
              <p className="mt-1 text-lg font-bold rf-tabular text-brand">
                +{formatEurCents(primaryOpenShift.cashDepositsCents, locale)}
              </p>
            </div>
            <div className="rounded-[10px] border border-line bg-surface-subtle/75 p-3.5">
              <p className="text-xs font-medium text-ink-muted">
                {t.cash.breakdownWithdrawals}
              </p>
              <p className="mt-1 text-lg font-bold rf-tabular text-status-warn">
                −{formatEurCents(primaryOpenShift.cashWithdrawalsCents, locale)}
              </p>
            </div>
            <div className="rounded-[10px] border border-line bg-surface-subtle/75 p-3.5">
              <p className="text-xs font-medium text-ink-muted">
                {t.cash.breakdownCashRefunds}
              </p>
              <p className="mt-1 text-lg font-bold rf-tabular text-status-danger">
                −{formatEurCents(primaryOpenShift.cashRefundsCents, locale)}
              </p>
            </div>
            <div className="rounded-[10px] border border-brand-deep bg-brand text-highlight p-3.5 rf-brand-shadow">
              <p className="text-xs font-semibold text-highlight/85">{t.cash.breakdownExpected}</p>
              <p className="mt-1 text-lg font-bold rf-tabular text-highlight">
                {formatEurCents(primaryOpenShift.expectedClosingCents, locale)}
              </p>
            </div>
          </div>

          <div className="mt-5">
            <h3 className="text-[13px] font-semibold text-ink mb-2">
              {t.cash.movementsTitle}
            </h3>
            {primaryOpenShift.movements.length === 0 ? (
              <p className="text-xs text-ink-muted">{t.cash.movementsEmpty}</p>
            ) : (
              <div className="border border-line rounded-[10px] divide-y divide-line">
                {primaryOpenShift.movements.map((mov) => {
                  const isInflow = mov.movementType === 'deposit';
                  const typeLabel =
                    mov.movementType === 'deposit'
                      ? t.cash.movementTypeDeposit
                      : mov.movementType === 'withdrawal'
                        ? t.cash.movementTypeWithdrawal
                        : t.cash.movementTypeRefund;
                  return (
                    <div
                      key={mov.id}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-ink">{typeLabel}</span>
                        <span className="ml-2 text-ink-muted">{mov.reason}</span>
                        {mov.referenceCode ? (
                          <span className="ml-2 font-mono text-[11px] text-ink-muted">
                            ({mov.referenceCode})
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-[11px] text-ink-muted">
                          {mov.actorName} ·{' '}
                          <span className="font-mono rf-tabular">
                            {formatDateTime(mov.createdAt, locale)}
                          </span>
                        </span>
                        <span
                          className={`font-mono rf-tabular font-semibold ${
                            isInflow ? 'text-status-ok' : 'text-status-danger'
                          }`}
                        >
                          {isInflow ? '+' : '−'}
                          {formatEurCents(mov.amountCents, locale)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      ) : isAuthenticated ? (
        <Card>
          <EmptyState
            icon={<Wallet className="w-5 h-5" />}
            title={t.cash.noOpenShiftTitle}
            description={t.cash.noOpenShiftBody}
            action={
              <Button
                variant="primary"
                icon={<Plus className="w-4 h-4" />}
                onClick={() => setOpenModal(true)}
              >
                {t.cash.openShiftCta}
              </Button>
            }
          />
        </Card>
      ) : null}

      {/* Shift History Table */}
      <Card title={t.cash.historyTitle}>
        <DataTable
          rows={shifts}
          columns={columns}
          rowKey={(s) => s.id}
          caption={t.cash.historyTitle}
          emptyState={
            <EmptyState
              icon={<Wallet className="w-5 h-5" />}
              title={t.cash.historyEmptyTitle}
              description={t.cash.historyEmptyBody}
            />
          }
        />
      </Card>

      {/* Open Shift Modal */}
      <Modal
        open={openModal}
        title={t.cash.openShiftCta}
        onClose={() => setOpenModal(false)}
        closeLabel={t.catalog.cancel}
      >
        <form onSubmit={(e) => void handleOpenShift(e)} className="space-y-4">
          {activeTerminals.length > 0 ? (
            <SelectField
              id="rf-cash-terminal"
              label={t.cash.terminalLabel}
              value={selectedTerminalId}
              onChange={(e) => setSelectedTerminalId(e.target.value)}
              options={activeTerminals.map((term) => ({
                value: String(term.id),
                label: `${term.name} (${term.code})`,
              }))}
            />
          ) : null}
          <TextField
            id="rf-cash-opening-balance"
            label={t.cash.openingBalanceLabel}
            value={openingBalanceRaw}
            onChange={(e) => setOpeningBalanceRaw(e.target.value)}
            required
          />
          <TextField
            id="rf-cash-opening-notes"
            label={t.cash.openingNotesLabel}
            value={openingNotes}
            onChange={(e) => setOpeningNotes(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setOpenModal(false)}>
              {t.catalog.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={savingOpen}>
              {t.cash.openShiftCta}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Deposit / Withdrawal Modal */}
      <Modal
        open={movementModal !== null}
        title={
          movementModal?.type === 'deposit'
            ? t.cash.recordDepositCta
            : t.cash.recordWithdrawalCta
        }
        onClose={() => setMovementModal(null)}
        closeLabel={t.catalog.cancel}
      >
        <form onSubmit={(e) => void handleRecordMovement(e)} className="space-y-4">
          <TextField
            id="rf-cash-mov-amount"
            label={t.cash.movementAmountLabel}
            placeholder="50.00"
            value={movementAmountRaw}
            onChange={(e) => setMovementAmountRaw(e.target.value)}
            required
          />
          <TextField
            id="rf-cash-mov-reason"
            label={t.cash.movementReasonLabel}
            placeholder={t.cash.movementReasonPlaceholder}
            value={movementReason}
            onChange={(e) => setMovementReason(e.target.value)}
            required
          />
          <TextField
            id="rf-cash-mov-ref"
            label={t.cash.movementRefLabel}
            value={movementRef}
            onChange={(e) => setMovementRef(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setMovementModal(null)}>
              {t.catalog.cancel}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={savingMovement || !movementReason.trim()}
            >
              {movementModal?.type === 'deposit'
                ? t.cash.recordDepositCta
                : t.cash.recordWithdrawalCta}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Close Shift & Cash Count Modal */}
      <Modal
        open={closeShiftTarget !== null}
        title={t.cash.closeModalTitle}
        onClose={() => setCloseShiftTarget(null)}
        closeLabel={t.catalog.cancel}
      >
        {closeShiftTarget ? (
          <form onSubmit={(e) => void handleCloseShift(e)} className="space-y-4">
            <div className="rounded-[10px] bg-surface-subtle border border-line p-3.5 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-ink-muted">{t.cash.breakdownOpening}</span>
                <span className="font-mono rf-tabular text-ink">
                  {formatEurCents(closeShiftTarget.openingBalanceCents, locale)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">{t.cash.breakdownCashSales}</span>
                <span className="font-mono rf-tabular text-status-ok">
                  +{formatEurCents(closeShiftTarget.cashSalesCents, locale)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">{t.cash.breakdownDeposits}</span>
                <span className="font-mono rf-tabular text-status-ok">
                  +{formatEurCents(closeShiftTarget.cashDepositsCents, locale)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">{t.cash.breakdownWithdrawals}</span>
                <span className="font-mono rf-tabular text-status-warn">
                  −{formatEurCents(closeShiftTarget.cashWithdrawalsCents, locale)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted">{t.cash.breakdownCashRefunds}</span>
                <span className="font-mono rf-tabular text-status-danger">
                  −{formatEurCents(closeShiftTarget.cashRefundsCents, locale)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-line font-semibold">
                <span className="text-ink">{t.cash.breakdownExpected}</span>
                <span className="font-mono rf-tabular text-ink">
                  {formatEurCents(closeShiftTarget.expectedClosingCents, locale)}
                </span>
              </div>
            </div>

            <TextField
              id="rf-cash-actual-count"
              label={t.cash.actualCountLabel}
              value={actualCountRaw}
              onChange={(e) => setActualCountRaw(e.target.value)}
              required
            />

            <div className="rounded-[10px] border border-line px-3.5 py-2.5 flex items-center justify-between text-xs">
              <span className="font-medium text-ink-muted">{t.cash.breakdownVariance}</span>
              {renderVariance(liveCloseVarianceCents)}
            </div>

            <TextField
              id="rf-cash-closing-notes"
              label={t.cash.closingNotesLabel}
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setCloseShiftTarget(null)}
              >
                {t.catalog.cancel}
              </Button>
              <Button type="submit" variant="primary" disabled={savingClose}>
                {t.cash.confirmCloseCta}
              </Button>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Inspect Shift Modal */}
      <Modal
        open={inspectShift !== null}
        title={
          inspectShift ? `${inspectShift.shiftCode} · ${inspectShift.terminalCodeSnapshot}` : ''
        }
        onClose={() => setInspectShift(null)}
        closeLabel={t.designSystem.close}
        size="lg"
      >
        {inspectShift ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-[10px] bg-surface-subtle border border-line p-3.5">
              <div>
                <p className="text-ink-muted">{t.cash.openedByLabel}</p>
                <p className="font-medium text-ink mt-0.5">{inspectShift.openedByName}</p>
              </div>
              <div>
                <p className="text-ink-muted">{t.cash.closedByLabel}</p>
                <p className="font-medium text-ink mt-0.5">{inspectShift.closedByName || '—'}</p>
              </div>
              <div>
                <p className="text-ink-muted">{t.cash.breakdownExpected}</p>
                <p className="font-mono rf-tabular font-semibold text-ink mt-0.5">
                  {formatEurCents(inspectShift.expectedClosingCents, locale)}
                </p>
              </div>
              <div>
                <p className="text-ink-muted">{t.cash.breakdownVariance}</p>
                <div className="mt-0.5">{renderVariance(inspectShift.varianceCents)}</div>
              </div>
            </div>

            <div>
              <h3 className="text-[13px] font-semibold text-ink mb-2">
                {t.cash.movementsTitle}
              </h3>
              {inspectShift.movements.length === 0 ? (
                <p className="text-ink-muted">{t.cash.movementsEmpty}</p>
              ) : (
                <ul className="divide-y divide-line border border-line rounded-[10px]">
                  {inspectShift.movements.map((mov) => (
                    <li
                      key={mov.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-semibold text-ink">
                          {mov.movementType === 'deposit'
                            ? t.cash.movementTypeDeposit
                            : mov.movementType === 'withdrawal'
                              ? t.cash.movementTypeWithdrawal
                              : t.cash.movementTypeRefund}
                        </span>
                        <span className="ml-2 text-ink-muted">{mov.reason}</span>
                      </div>
                      <span
                        className={`font-mono rf-tabular font-semibold ${
                          mov.movementType === 'deposit' ? 'text-status-ok' : 'text-status-danger'
                        }`}
                      >
                        {mov.movementType === 'deposit' ? '+' : '−'}
                        {formatEurCents(mov.amountCents, locale)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {inspectShift.status === 'open' ? (
              <div className="flex justify-end gap-2 pt-2 border-t border-line">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const target = inspectShift;
                    setInspectShift(null);
                    setMovementModal({ shift: target, type: 'deposit' });
                  }}
                >
                  {t.cash.recordDepositCta}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const target = inspectShift;
                    setInspectShift(null);
                    setMovementModal({ shift: target, type: 'withdrawal' });
                  }}
                >
                  {t.cash.recordWithdrawalCta}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const target = inspectShift;
                    setInspectShift(null);
                    setCloseShiftTarget(target);
                    setActualCountRaw((target.expectedClosingCents / 100).toFixed(2));
                  }}
                >
                  {t.cash.closeShiftCta}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

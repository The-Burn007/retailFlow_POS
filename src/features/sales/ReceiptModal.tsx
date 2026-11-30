import { useEffect, useState } from 'react';
import { Archive, Printer, ReceiptText } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient, ApiError } from '../../lib/api.ts';
import { BrowserPrintPreviewAdapter } from '../../lib/hardware/printer.ts';
import type { PrinterAvailabilityCheck, ReceiptDocument } from '../../shared/hardware/types.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import type { SaleRecord, ShopProfile } from '../../shared/types.ts';
import { Modal } from '../../components/ui/Modal.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { ToastNotice } from '../../components/ui/Toast.tsx';

export interface ReceiptPreviewData {
  saleNumber: string;
  occurredAt: string;
  terminalCode: string;
  cashierName: string;
  status: SaleRecord['status'] | 'preview';
  subtotalCents: number;
  totalCents: number;
  paidCents: number;
  changeDueCents: number | null;
  cancellationReason?: string;
  items: Array<{
    key: string;
    name: string;
    sku: string;
    variationName?: string;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
  }>;
  payments: Array<{
    key: string;
    method: 'cash' | 'card';
    status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'unknown';
    amountCents: number;
    tenderedCents: number | null;
    changeDueCents: number | null;
    providerReference: string;
    isSimulated: boolean;
  }>;
}

export function saleRecordToReceiptData(sale: SaleRecord): ReceiptPreviewData {
  return {
    saleNumber: sale.saleNumber,
    occurredAt: sale.completedAt ?? sale.occurredAt,
    terminalCode: sale.terminalCodeSnapshot,
    cashierName: sale.cashierNameSnapshot,
    status: sale.status,
    subtotalCents: sale.subtotalCents,
    totalCents: sale.totalCents,
    paidCents: sale.paidCents,
    changeDueCents: sale.changeDueCents,
    cancellationReason: sale.cancellationReason || undefined,
    items: sale.items.map((item) => ({
      key: String(item.id),
      name: item.productNameSnapshot,
      sku: item.skuSnapshot,
      variationName: item.variationNameSnapshot || undefined,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineTotalCents: item.lineTotalCents,
    })),
    payments: sale.payments.map((p) => ({
      key: String(p.id),
      method: p.method,
      status: p.status,
      amountCents: p.amountCents,
      tenderedCents: p.tenderedCents,
      changeDueCents: p.changeDueCents,
      providerReference: p.providerReference,
      isSimulated: p.isSimulated,
    })),
  };
}

interface ReceiptModalProps {
  open: boolean;
  receipt: ReceiptPreviewData | null;
  shop: ShopProfile | null;
  onClose: () => void;
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
}

export function ReceiptModal({
  open,
  receipt,
  shop,
  onClose,
  primaryActionLabel,
  onPrimaryAction,
}: ReceiptModalProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, getToken, handleApiAuthError } = useAuth();
  const [printerInfo, setPrinterInfo] = useState<PrinterAvailabilityCheck | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      setPrintStatus(null);
      return;
    }
    if (!isAuthenticated) {
      setPrinterInfo(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const token = await getToken();
        if (!token || cancelled) return;
        const checks = await apiClient.checkPrinterAvailability(token);
        if (cancelled) return;
        const list = Array.isArray(checks) ? checks : [checks];
        const ready = list.find((p) => p.available) ?? list[0] ?? null;
        setPrinterInfo(ready);
      } catch {
        // Keep browser fallback available if hardware check fails
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isAuthenticated, getToken]);

  if (!receipt) return null;

  const isPreview = receipt.status === 'preview';

  const buildDocument = (openCashDrawer = false): ReceiptDocument => ({
    saleNumber: receipt.saleNumber,
    occurredAt: receipt.occurredAt,
    shopName: shop?.name || 'RetailFlow Shop',
    shopAddressLine: shop?.addressLine || undefined,
    shopCityPostal: [shop?.postalCode, shop?.city].filter(Boolean).join(' ') || undefined,
    terminalCode: receipt.terminalCode || 'TERM-01',
    cashierName: receipt.cashierName || '—',
    locale,
    paperWidthCols: 48,
    subtotalCents: receipt.subtotalCents,
    totalCents: receipt.totalCents,
    paidCents: receipt.paidCents,
    changeDueCents: receipt.changeDueCents,
    items: receipt.items.map((item) => ({
      name: item.name,
      sku: item.sku,
      variationName: item.variationName,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineTotalCents: item.lineTotalCents,
    })),
    payments: receipt.payments.map((p) => ({
      method: p.method,
      status: p.status,
      amountCents: p.amountCents,
      tenderedCents: p.tenderedCents,
      changeDueCents: p.changeDueCents,
      providerReference: p.providerReference,
      isSimulated: p.isSimulated,
    })),
    footerNote: shop?.receiptFooter || t.pos.receiptFooterDefault,
    openCashDrawer,
  });

  const handleEscPosPrint = async () => {
    if (!isAuthenticated || printing) return;
    setPrinting(true);
    setPrintStatus(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.printHardwareReceipt(token, {
        adapterId: printerInfo?.adapterId,
        receipt: buildDocument(false),
      });
      setPrintStatus({
        tone: 'success',
        message: `${t.sales.printSuccessEscPos} (${result.jobId} · ${result.bytesWritten} B${result.mode === 'simulated' ? ` · ${t.hardware.badgeSimulated}` : ''})`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        const message =
          error instanceof ApiError
            ? `${t.sales.printErrorTitle}: ${error.message}`
            : error instanceof Error
              ? `${t.sales.printErrorTitle}: ${error.message}`
              : t.sales.printErrorTitle;
        setPrintStatus({ tone: 'error', message });
      }
    } finally {
      setPrinting(false);
    }
  };

  const handleBrowserPrint = async () => {
    const adapter = new BrowserPrintPreviewAdapter();
    const result = await adapter.printReceipt(buildDocument(false));
    if (!result.ok) {
      setPrintStatus({
        tone: 'error',
        message: result.errorMessage ?? t.sales.printErrorTitle,
      });
    }
  };

  const handleOpenCashDrawer = async () => {
    if (!isAuthenticated || !printerInfo?.supportsCashDrawerKick || printing) return;
    setPrinting(true);
    setPrintStatus(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.openHardwareCashDrawer(token, {
        adapterId: printerInfo.adapterId,
        reason: `Receipt drawer trigger for ${receipt.saleNumber}`,
        saleNumber: receipt.saleNumber,
      });
      setPrintStatus({ tone: 'success', message: t.pos.cashDrawerOpenedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setPrintStatus({
          tone: 'error',
          message: error instanceof Error ? error.message : t.pos.cashDrawerUnsupported,
        });
      }
    } finally {
      setPrinting(false);
    }
  };

  const statusLabel = (status: ReceiptPreviewData['status']): string => {
    if (status === 'completed') return t.sales.statusCompleted;
    if (status === 'cancelled') return t.sales.statusCancelled;
    if (status === 'pending_payment') return t.sales.statusPending;
    if (status === 'payment_uncertain') return t.sales.statusUncertain;
    if (status === 'failed') return t.sales.statusFailed;
    if (status === 'open') return t.sales.statusOpen;
    return t.pos.receiptPreview;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isPreview ? t.sales.receiptPreviewTitle : t.sales.receiptTitle}
      size="md"
    >
      <div className="space-y-4">
        {/* 80mm-style thermal receipt card */}
        <div className="rounded-[12px] border border-line bg-surface-subtle p-5 font-mono text-xs text-ink space-y-4">
          <div className="text-center border-b border-dashed border-line-strong pb-3 space-y-1">
            <div className="inline-flex items-center justify-center w-8 h-8 rounded-[8px] bg-surface border border-line text-brand mb-1">
              <ReceiptText className="w-4 h-4" aria-hidden="true" />
            </div>
            <p className="text-sm font-bold tracking-tight font-sans">
              {shop?.name || 'RetailFlow Shop'}
            </p>
            {shop?.addressLine ? <p className="text-[11px] text-ink-muted">{shop.addressLine}</p> : null}
            {shop?.postalCode || shop?.city ? (
              <p className="text-[11px] text-ink-muted">
                {[shop.postalCode, shop.city].filter(Boolean).join(' ')}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-y-1 text-[11px] border-b border-dashed border-line-strong pb-3">
            <span className="text-ink-muted">{t.sales.colTicket}:</span>
            <span className="text-right font-semibold">{receipt.saleNumber}</span>
            <span className="text-ink-muted">{t.sales.colDate}:</span>
            <span className="text-right rf-tabular">{formatDateTime(receipt.occurredAt, locale)}</span>
            <span className="text-ink-muted">{t.sales.colTerminal}:</span>
            <span className="text-right">{receipt.terminalCode || 'TERM-01'}</span>
            <span className="text-ink-muted">{t.sales.colCashier}:</span>
            <span className="text-right font-sans">{receipt.cashierName || '—'}</span>
            <span className="text-ink-muted">{t.sales.colStatus}:</span>
            <span className="text-right font-semibold">{statusLabel(receipt.status)}</span>
          </div>

          {/* Line items with frozen historical unit prices */}
          <div className="space-y-2 border-b border-dashed border-line-strong pb-3">
            {receipt.items.map((item) => (
              <div key={item.key} className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-sans font-semibold text-ink truncate">
                    {item.name}
                    {item.variationName ? ` (${item.variationName})` : ''}
                  </p>
                  <p className="text-[11px] text-ink-muted rf-tabular">
                    {item.sku} · {item.quantity} × {formatEurCents(item.unitPriceCents, locale)}
                  </p>
                </div>
                <span className="font-semibold rf-tabular shrink-0">
                  {formatEurCents(item.lineTotalCents, locale)}
                </span>
              </div>
            ))}
          </div>

          {/* Authoritative EUR totals — zero VAT lines in Phase 1 */}
          <div className="space-y-1.5 border-b border-dashed border-line-strong pb-3">
            <div className="flex items-center justify-between text-ink-muted">
              <span>{t.pos.subtotalLabel}</span>
              <span className="rf-tabular">{formatEurCents(receipt.subtotalCents, locale)}</span>
            </div>
            <div className="flex items-center justify-between text-sm font-bold text-ink">
              <span>{t.pos.totalLabel}</span>
              <span className="rf-tabular">{formatEurCents(receipt.totalCents, locale)}</span>
            </div>
            <p className="text-[10px] text-ink-muted font-sans pt-1">{t.pos.noTaxFooter}</p>
          </div>

          {/* Payment Breakdown */}
          {receipt.payments.length > 0 ? (
            <div className="space-y-1.5 border-b border-dashed border-line-strong pb-3">
              <p className="text-[11px] font-semibold font-sans text-ink-muted">
                {t.sales.receiptPaymentsTitle}
              </p>
              {receipt.payments.map((leg) => (
                <div key={leg.key} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      {leg.method === 'cash' ? t.sales.methodCash : t.sales.methodCard}
                      {leg.isSimulated ? ` (${t.sales.receiptSimulatedTag})` : ''} ·{' '}
                      {t.pos[`paymentStatus_${leg.status}`]}
                    </span>
                    <span className="rf-tabular font-semibold shrink-0">
                      {formatEurCents(leg.amountCents, locale)}
                    </span>
                  </div>
                  {leg.providerReference ? (
                    <p className="text-[10px] text-ink-muted">
                      {t.sales.receiptRefLabel}: {leg.providerReference}
                    </p>
                  ) : null}
                  {leg.method === 'cash' &&
                  leg.tenderedCents !== null &&
                  leg.changeDueCents !== null &&
                  leg.changeDueCents > 0 ? (
                    <p className="text-[10px] text-ink-muted rf-tabular">
                      {t.pos.cashTenderedLabel}: {formatEurCents(leg.tenderedCents, locale)} ·{' '}
                      {t.pos.cashChangeLabel}: {formatEurCents(leg.changeDueCents, locale)}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {receipt.cancellationReason ? (
            <div className="rounded-[8px] border border-status-danger/30 bg-status-danger-bg px-3 py-2 text-[11px] text-status-danger font-sans">
              {receipt.cancellationReason}
            </div>
          ) : null}

          <div className="text-center text-[11px] text-ink-muted font-sans space-y-1">
            <p>{shop?.receiptFooter || t.pos.receiptFooterDefault}</p>
            <p className="text-[10px]">{t.sales.receiptHistoricalNote}</p>
          </div>
        </div>

        {printStatus ? (
          <ToastNotice
            tone={printStatus.tone}
            message={printStatus.message}
            onDismiss={() => setPrintStatus(null)}
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {isAuthenticated && printerInfo?.supportsCashDrawerKick ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={printing}
              icon={<Archive className="w-4 h-4" />}
              onClick={() => void handleOpenCashDrawer()}
            >
              {t.sales.openDrawerAction}
            </Button>
          ) : null}
          {isAuthenticated && printerInfo?.available && printerInfo.supportsEscPos ? (
            <Button
              variant="secondary"
              disabled={printing}
              icon={<Printer className="w-4 h-4" />}
              onClick={() => void handleEscPosPrint()}
            >
              {printing ? t.sales.printingLabel : t.sales.printEscPos}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            disabled={printing}
            icon={<Printer className="w-4 h-4" />}
            onClick={() => void handleBrowserPrint()}
          >
            {isAuthenticated && printerInfo?.available && printerInfo.supportsEscPos
              ? t.sales.printBrowser
              : t.sales.printReceipt}
          </Button>
          {primaryActionLabel && onPrimaryAction ? (
            <Button variant="primary" onClick={onPrimaryAction}>
              {primaryActionLabel}
            </Button>
          ) : (
            <Button variant="primary" onClick={onClose}>
              {t.staff.cancel}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Minus, Plus, RotateCcw, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatEurCents } from '../../shared/format.ts';
import type { RefundMethod, RefundRecord, SaleRecord } from '../../shared/types.ts';
import { Modal } from '../../components/ui/Modal.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice } from '../../components/ui/Toast.tsx';

interface RefundModalProps {
  open: boolean;
  sale: SaleRecord | null;
  onClose: () => void;
  onRefundCreated: (result: { refund: RefundRecord; sale: SaleRecord }) => Promise<void> | void;
}

export function RefundModal({ open, sale, onClose, onRefundCreated }: RefundModalProps) {
  const { locale, t } = useI18n();
  const { can, getToken, handleApiAuthError } = useAuth();

  const canRefundDirectly = can('sales:refund');

  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [refundMethod, setRefundMethod] = useState<RefundMethod>('cash');
  const [restockItems, setRestockItems] = useState(true);
  const [reason, setReason] = useState('');
  const [providerReference, setProviderReference] = useState('');
  const [authorizerEmail, setAuthorizerEmail] = useState('');
  const [authorizerPassword, setAuthorizerPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const submissionKeyRef = useRef<string | null>(null);

  const createIdempotencyKey = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `refund-${crypto.randomUUID()}`
      : `refund-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const alreadyRefundedBySaleItem = useMemo(() => {
    const map = new Map<number, number>();
    if (!sale?.refunds) return map;
    for (const ref of sale.refunds) {
      for (const item of ref.items) {
        map.set(item.saleItemId, (map.get(item.saleItemId) ?? 0) + item.quantity);
      }
    }
    return map;
  }, [sale]);

  const refundableLines = useMemo(() => {
    if (!sale) return [];
    return sale.items.map((item) => {
      const refundedQty = alreadyRefundedBySaleItem.get(item.id) ?? 0;
      const remainingQty = Math.max(0, item.quantity - refundedQty);
      return {
        item,
        refundedQty,
        remainingQty,
      };
    });
  }, [alreadyRefundedBySaleItem, sale]);

  useEffect(() => {
    if (!open || !sale) return;
    const initial: Record<number, number> = {};
    for (const line of refundableLines) {
      initial[line.item.id] = 0;
    }
    setQuantities(initial);
    setRefundMethod(sale.paymentMethod === 'external_card_terminal' ? 'card_external' : 'cash');
    setRestockItems(true);
    setReason('');
    setProviderReference('');
    setAuthorizerEmail('');
    setAuthorizerPassword('');
    setErrorMsg(null);
    submissionKeyRef.current = null;
  }, [open, sale, refundableLines]);

  const refundTotalCents = useMemo(() => {
    let total = 0;
    for (const line of refundableLines) {
      const qty = quantities[line.item.id] ?? 0;
      if (qty > 0) {
        total += line.item.unitPriceCents * qty;
      }
    }
    return total;
  }, [quantities, refundableLines]);

  const totalSelectedUnits = useMemo(
    () => Object.values(quantities).reduce((sum, q) => sum + (q > 0 ? q : 0), 0),
    [quantities]
  );

  const handleSelectAll = () => {
    const all: Record<number, number> = {};
    for (const line of refundableLines) {
      all[line.item.id] = line.remainingQty;
    }
    submissionKeyRef.current = null;
    setQuantities(all);
  };

  const adjustQty = (saleItemId: number, maxQty: number, delta: number) => {
    submissionKeyRef.current = null;
    setQuantities((prev) => {
      const current = prev[saleItemId] ?? 0;
      const next = Math.max(0, Math.min(maxQty, current + delta));
      return { ...prev, [saleItemId]: next };
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!sale) return;

    const selectedItems = refundableLines
      .map((line) => ({
        saleItemId: line.item.id,
        quantity: quantities[line.item.id] ?? 0,
      }))
      .filter((entry) => entry.quantity > 0);

    if (selectedItems.length === 0) {
      setErrorMsg(t.sales.refundSelectAtLeastOne);
      return;
    }

    const token = await getToken();
    if (!token) return;

    setSubmitting(true);
    setErrorMsg(null);
    if (!submissionKeyRef.current) {
      submissionKeyRef.current = createIdempotencyKey();
    }
    try {
      const result = await apiClient.createSaleRefund(token, sale.id, {
        items: selectedItems,
        refundMethod,
        reason: reason.trim(),
        restockItems,
        providerReference:
          refundMethod === 'card_external' ? providerReference.trim() || undefined : undefined,
        idempotencyKey: submissionKeyRef.current,
        authorizerEmail: !canRefundDirectly ? authorizerEmail.trim() : undefined,
        authorizerPassword: !canRefundDirectly ? authorizerPassword : undefined,
      });
      submissionKeyRef.current = null;
      await onRefundCreated(result);
      onClose();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setErrorMsg(
          formatUserError(error, locale, {
            es: 'No se pudo procesar la devolución.',
            en: 'Could not process the refund.',
          })
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open && sale !== null}
      title={sale ? `${t.sales.refundModalTitle} · ${sale.saleNumber}` : t.sales.refundModalTitle}
      onClose={onClose}
      closeLabel={t.catalog.cancel}
      size="lg"
    >
      {sale ? (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-muted">{t.sales.refundModalSubtitle}</p>
            <Button type="button" variant="secondary" size="sm" onClick={handleSelectAll}>
              {t.sales.refundSelectAll}
            </Button>
          </div>

          {errorMsg ? <ToastNotice tone="error" message={errorMsg} /> : null}

          <div className="border border-line rounded-[10px] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-line bg-surface-subtle text-ink-muted">
                  <th className="py-2.5 px-3 font-semibold">{t.catalog.colProduct}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{t.catalog.colPrice}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{t.sales.refundAlreadyCol}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{t.sales.refundMaxCol}</th>
                  <th className="py-2.5 px-3 font-semibold text-right">{t.sales.refundQtyCol}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {refundableLines.map(({ item, refundedQty, remainingQty }) => {
                  const selectedQty = quantities[item.id] ?? 0;
                  return (
                    <tr key={item.id}>
                      <td className="py-2.5 px-3">
                        <p className="font-medium text-ink">{item.productNameSnapshot}</p>
                        <p className="font-mono text-[11px] text-ink-muted">{item.skuSnapshot}</p>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono rf-tabular text-ink">
                        {formatEurCents(item.unitPriceCents, locale)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono rf-tabular text-ink-muted">
                        {refundedQty}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono rf-tabular text-ink">
                        {remainingQty}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={selectedQty <= 0}
                            onClick={() => adjustQty(item.id, remainingQty, -1)}
                            aria-label={`Decrease refund quantity for ${item.productNameSnapshot}`}
                            className="min-w-10 min-h-10 rounded-[8px] border border-line bg-surface flex items-center justify-center text-ink hover:bg-surface-subtle disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <span className="w-8 text-center font-mono rf-tabular font-semibold text-ink">
                            {selectedQty}
                          </span>
                          <button
                            type="button"
                            disabled={selectedQty >= remainingQty}
                            onClick={() => adjustQty(item.id, remainingQty, 1)}
                            aria-label={`Increase refund quantity for ${item.productNameSnapshot}`}
                            className="min-w-10 min-h-10 rounded-[8px] border border-line bg-surface flex items-center justify-center text-ink hover:bg-surface-subtle disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <SelectField
              id="rf-refund-method"
              label={t.sales.refundMethodLabel}
              value={refundMethod}
              onChange={(e) => {
                submissionKeyRef.current = null;
                setRefundMethod(e.target.value as RefundMethod);
              }}
              options={[
                { value: 'cash', label: t.sales.refundMethodCash },
                { value: 'card_external', label: t.sales.refundMethodCard },
              ]}
            />
            {refundMethod === 'card_external' ? (
              <TextField
                id="rf-refund-provider-ref"
                label={t.sales.refundRefLabel}
                placeholder="REF-99120"
                value={providerReference}
                onChange={(e) => setProviderReference(e.target.value)}
              />
            ) : (
              <div className="rounded-[10px] bg-surface-subtle border border-line px-3.5 py-2.5 flex flex-col justify-center">
                <span className="text-xs text-ink-muted">{t.sales.refundTotalLabel}</span>
                <span className="text-lg font-semibold font-mono rf-tabular text-brand">
                  {formatEurCents(refundTotalCents, locale)}
                </span>
              </div>
            )}
          </div>

          {refundMethod === 'card_external' ? (
            <div className="rounded-[10px] bg-surface-subtle border border-line px-4 py-3 flex items-center justify-between">
              <span className="text-xs font-medium text-ink-muted">{t.sales.refundTotalLabel}</span>
              <span className="text-lg font-semibold font-mono rf-tabular text-brand">
                {formatEurCents(refundTotalCents, locale)}
              </span>
            </div>
          ) : null}

          <TextField
            id="rf-refund-reason"
            label={t.sales.refundReasonLabel}
            placeholder={t.sales.refundReasonPlaceholder}
            value={reason}
            onChange={(e) => {
              submissionKeyRef.current = null;
              setReason(e.target.value);
            }}
            required
          />

          <label className="flex items-center gap-2.5 text-sm text-ink cursor-pointer select-none">
            <input
              type="checkbox"
              checked={restockItems}
              onChange={(e) => {
                submissionKeyRef.current = null;
                setRestockItems(e.target.checked);
              }}
              className="w-4 h-4 rounded border-line accent-brand"
            />
            <span>{t.sales.refundRestockLabel}</span>
          </label>

          {canRefundDirectly ? (
            <div className="rounded-[10px] bg-surface-subtle border border-line px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-ink-muted">
              <ShieldCheck className="w-4 h-4 text-status-ok shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t.sales.refundAuthDirectBanner}</span>
            </div>
          ) : (
            <div className="rounded-[12px] bg-highlight border border-highlight-border p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-4 h-4 text-highlight-ink shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-xs font-semibold text-highlight-ink">
                    {t.sales.refundAuthOverrideTitle}
                  </p>
                  <p className="text-xs text-highlight-ink/90 mt-0.5">
                    {t.sales.refundAuthOverrideBody}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField
                  id="rf-refund-auth-email"
                  type="email"
                  label={t.sales.refundAuthEmailLabel}
                  value={authorizerEmail}
                  onChange={(e) => setAuthorizerEmail(e.target.value)}
                  required
                />
                <TextField
                  id="rf-refund-auth-password"
                  type="password"
                  label={t.sales.refundAuthPasswordLabel}
                  value={authorizerPassword}
                  onChange={(e) => setAuthorizerPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              {t.catalog.cancel}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || totalSelectedUnits === 0 || !reason.trim()}
              icon={<RotateCcw className="w-4 h-4" />}
            >
              {submitting ? t.sales.refundProcessing : t.sales.refundConfirmCta}
            </Button>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}

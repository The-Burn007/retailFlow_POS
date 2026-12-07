import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FileCheck2, RotateCcw, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import type { FullInvoiceRecord, SaleRecord, ShopTaxConfiguration } from '../../shared/types.ts';
import { Modal } from '../../components/ui/Modal.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface InvoiceModalProps {
  sale: SaleRecord | null;
  onClose: () => void;
}

export function InvoiceModal({ sale, onClose }: InvoiceModalProps) {
  const { locale } = useI18n();
  const { getToken, handleApiAuthError } = useAuth();

  const [taxConfig, setTaxConfig] = useState<ShopTaxConfiguration | null>(null);
  const [saleInvoices, setSaleInvoices] = useState<FullInvoiceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const [customerLegalName, setCustomerLegalName] = useState('');
  const [customerTaxId, setCustomerTaxId] = useState('');
  const [customerBillingAddress, setCustomerBillingAddress] = useState('');
  const [rectifyTargetId, setRectifyTargetId] = useState<number | null>(null);
  const [rectifyReason, setRectifyReason] = useState('');

  const loadInvoiceContext = useCallback(async () => {
    if (!sale) return;
    setLoading(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const [cfg, allInvoices] = await Promise.all([
        apiClient.getTaxConfig(token),
        apiClient.listInvoices(token),
      ]);
      setTaxConfig(cfg);
      setSaleInvoices(allInvoices.filter((inv) => inv.saleId === sale.id));
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar el estado de facturación.',
            en: 'Could not load invoicing status.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [getToken, handleApiAuthError, locale, sale]);

  useEffect(() => {
    if (sale) {
      setCustomerLegalName('');
      setCustomerTaxId('');
      setCustomerBillingAddress('');
      setRectifyTargetId(null);
      setRectifyReason('');
      void loadInvoiceContext();
    }
  }, [loadInvoiceContext, sale]);

  if (!sale) return null;

  const invoicingActive =
    taxConfig !== null &&
    taxConfig.regime !== 'not_confirmed' &&
    taxConfig.invoicingEnabled &&
    taxConfig.sellerLegalName.trim().length > 0 &&
    taxConfig.sellerTaxId.trim().length > 0 &&
    taxConfig.sellerAddressLine.trim().length > 0 &&
    taxConfig.sellerCity.trim().length > 0 &&
    taxConfig.sellerPostalCode.trim().length > 0;

  const handleIssueInvoice = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.issueFullInvoice(token, {
        idempotencyKey: `sale-${sale.id}-inv-${Date.now()}`,
        saleId: sale.id,
        customerLegalName: customerLegalName.trim(),
        customerTaxId: customerTaxId.trim().toUpperCase(),
        customerBillingAddress: customerBillingAddress.trim(),
      });
      await loadInvoiceContext();
      setCustomerLegalName('');
      setCustomerTaxId('');
      setCustomerBillingAddress('');
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? `Factura completa ${result.invoice.invoiceNumber} emitida correctamente.`
            : `Full invoice ${result.invoice.invoiceNumber} issued successfully.`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo emitir la factura completa.',
            en: 'Could not issue full invoice.',
          }),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleIssueRectificative = async (event: FormEvent) => {
    event.preventDefault();
    if (!rectifyTargetId) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const result = await apiClient.issueRectificativeInvoice(token, rectifyTargetId, {
        idempotencyKey: `rect-${rectifyTargetId}-${Date.now()}`,
        correctionReason: rectifyReason.trim(),
      });
      setRectifyTargetId(null);
      setRectifyReason('');
      await loadInvoiceContext();
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? `Factura rectificativa ${result.invoice.invoiceNumber} emitida.`
            : `Rectificative invoice ${result.invoice.invoiceNumber} issued.`,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo emitir la factura rectificativa.',
            en: 'Could not issue rectificative invoice.',
          }),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={Boolean(sale)}
      onClose={onClose}
      title={
        locale === 'es'
          ? `Factura Completa (España) · ${sale.saleNumber}`
          : `Spanish Full Invoice · ${sale.saleNumber}`
      }
      size="lg"
    >
      <div className="space-y-4">
        {notice ? (
          <ToastNotice
            tone={notice.tone}
            message={notice.message}
            onDismiss={() => setNotice(null)}
          />
        ) : null}

        {!loading && !invoicingActive ? (
          <div className="rounded-[10px] border border-highlight-border bg-highlight px-4 py-3 flex items-start gap-3 text-xs text-highlight-ink">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-bold">
                {locale === 'es'
                  ? 'Emisión de facturas completas inactiva'
                  : 'Full invoice issuance is currently inactive'}
              </p>
              <p>
                {locale === 'es'
                  ? 'Para emitir facturas reales, el propietario debe confirmar el régimen de IVA español, activar la facturación y completar los datos fiscales del vendedor (nombre legal, NIF, domicilio, ciudad y código postal) en Ajustes → Fiscalidad.'
                  : 'Before issuing live full invoices, the OWNER must confirm the Spanish VAT regime, enable invoicing, and complete all seller fiscal details (legal name, NIF, street address, city, and postal code) in Settings → Tax.'}
              </p>
            </div>
          </div>
        ) : null}

        {/* Existing invoices for this sale */}
        {saleInvoices.length > 0 ? (
          <div className="space-y-2">
            <div className="text-xs font-bold text-ink uppercase tracking-wide">
              {locale === 'es' ? 'Facturas vinculadas' : 'Linked Invoices'}
            </div>
            {saleInvoices.map((inv) => (
              <div
                key={inv.id}
                className="rounded-[10px] border border-line bg-surface-subtle p-3.5 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-ink">{inv.invoiceNumber}</span>{' '}
                    <span className="text-ink-muted">
                      ({inv.invoiceType === 'rectificative' ? 'Rectificativa' : 'Completa'})
                    </span>
                  </div>
                  <span className="font-mono text-ink-muted">
                    {formatDateTime(inv.invoiceDate, locale)}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-ink-muted">
                  <div>
                    <strong>{locale === 'es' ? 'Emisor:' : 'Seller:'}</strong> {inv.sellerLegalName}{' '}
                    ({inv.sellerTaxId})
                  </div>
                  <div>
                    <strong>{locale === 'es' ? 'Cliente:' : 'Customer:'}</strong>{' '}
                    {inv.customerLegalName} {inv.customerTaxId ? `(${inv.customerTaxId})` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-line font-mono rf-tabular">
                  <span>
                    Base: {formatEurCents(inv.taxableBaseCents, locale)} · IVA:{' '}
                    {formatEurCents(inv.totalVatCents, locale)} ·{' '}
                    <strong>Total: {formatEurCents(inv.totalPayableCents, locale)}</strong>
                  </span>
                  {inv.invoiceType === 'full' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setRectifyTargetId(inv.id)}
                      icon={<RotateCcw className="w-3.5 h-3.5" />}
                    >
                      {locale === 'es' ? 'Rectificar' : 'Rectify'}
                    </Button>
                  ) : null}
                </div>
                {inv.originalInvoiceNumber ? (
                  <p className="text-[11px] text-ink-muted">
                    {locale === 'es' ? 'Corrige factura:' : 'Corrects invoice:'}{' '}
                    <span className="font-mono">{inv.originalInvoiceNumber}</span> —{' '}
                    {inv.correctionReason}
                  </p>
                ) : null}
                <p className="text-[10px] text-ink-muted">
                  VERI*FACTU: {inv.verifactuMetadata.status}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {/* Rectification Form */}
        {rectifyTargetId ? (
          <form
            onSubmit={(e) => void handleIssueRectificative(e)}
            className="rounded-[10px] border border-line bg-surface-subtle p-4 space-y-3"
          >
            <div className="text-xs font-bold text-ink">
              {locale === 'es'
                ? 'Emitir Factura Rectificativa (serie R)'
                : 'Issue Rectificative Invoice (Series R)'}
            </div>
            <TextField
              id="rf-rectify-reason"
              label={locale === 'es' ? 'Motivo de rectificación' : 'Correction Reason'}
              value={rectifyReason}
              onChange={(e) => setRectifyReason(e.target.value)}
              required
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRectifyTargetId(null)}
              >
                {locale === 'es' ? 'Cancelar' : 'Cancel'}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                {locale === 'es' ? 'Emitir rectificativa' : 'Issue Rectificative'}
              </Button>
            </div>
          </form>
        ) : null}

        {/* Issue New Full Invoice Form */}
        {invoicingActive ? (
          <form onSubmit={(e) => void handleIssueInvoice(e)} className="space-y-3 pt-2 border-t border-line">
            <div className="text-xs font-bold text-ink uppercase tracking-wide">
              {locale === 'es' ? 'Datos del cliente para Factura Completa' : 'Customer Details for Full Invoice'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <TextField
                id="rf-inv-cust-name"
                label={locale === 'es' ? 'Nombre / Razón social del cliente' : 'Customer Legal Name'}
                value={customerLegalName}
                onChange={(e) => setCustomerLegalName(e.target.value)}
                required
              />
              <TextField
                id="rf-inv-cust-nif"
                label={locale === 'es' ? 'NIF / NIE / CIF (opcional B2C)' : 'Customer NIF / CIF'}
                value={customerTaxId}
                onChange={(e) => setCustomerTaxId(e.target.value.toUpperCase())}
              />
            </div>
            <TextField
              id="rf-inv-cust-addr"
              label={locale === 'es' ? 'Dirección de facturación' : 'Billing Address'}
              value={customerBillingAddress}
              onChange={(e) => setCustomerBillingAddress(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={onClose}>
                {locale === 'es' ? 'Cerrar' : 'Close'}
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={submitting}
                icon={<FileCheck2 className="w-4 h-4" />}
              >
                {locale === 'es' ? 'Emitir Factura Completa' : 'Issue Full Invoice'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex justify-end pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {locale === 'es' ? 'Cerrar' : 'Close'}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

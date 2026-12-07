import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import { calculateSupplierPurchaseLine } from '../../shared/tax-engine.ts';
import type {
  SupplierPurchasePaymentStatus,
  SupplierPurchaseRecord,
  SupplierVatDeductibilityStatus,
} from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface DraftPurchaseLine {
  key: string;
  description: string;
  sku: string;
  quantity: string;
  unitCostEur: string;
  vatRatePct: string;
  recargoApplicable: boolean;
  recargoRatePct: string;
}

function emptyLine(): DraftPurchaseLine {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    description: '',
    sku: '',
    quantity: '1',
    unitCostEur: '0.00',
    vatRatePct: '10',
    recargoApplicable: false,
    recargoRatePct: '1.4',
  };
}

function eurToCents(raw: string): number {
  const normalized = raw.replace(',', '.').trim();
  const num = Number.parseFloat(normalized);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

function pctToBps(raw: string): number {
  const normalized = raw.replace(',', '.').trim();
  const num = Number.parseFloat(normalized);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(10000, Math.round(num * 100));
}

export function SpanishSupplierPurchasesPanel() {
  const { locale } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();
  const canManage = isAuthenticated && can('supplier_purchases:manage');

  const [purchases, setPurchases] = useState<SupplierPurchaseRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const [supplierName, setSupplierName] = useState('');
  const [supplierTaxId, setSupplierTaxId] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentStatus, setPaymentStatus] = useState<SupplierPurchasePaymentStatus>('unpaid');
  const [vatDeductibleStatus, setVatDeductibleStatus] =
    useState<SupplierVatDeductibilityStatus>('pending_review');
  const [documentReference, setDocumentReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftPurchaseLine[]>([emptyLine()]);

  const loadPurchases = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const rows = await apiClient.listSupplierPurchases(token);
      setPurchases(rows);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudieron cargar las facturas de proveedores españoles.',
            en: 'Could not load domestic Spanish supplier purchases.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [canManage, getToken, handleApiAuthError, locale]);

  useEffect(() => {
    void loadPurchases();
  }, [loadPurchases]);

  if (!canManage) return null;

  const previewTotals = lines.reduce(
    (acc, line) => {
      const qty = Math.max(1, Number.parseInt(line.quantity, 10) || 1);
      const calc = calculateSupplierPurchaseLine({
        quantity: qty,
        unitCostCents: eurToCents(line.unitCostEur),
        vatRateBps: pctToBps(line.vatRatePct),
        recargoApplicable: line.recargoApplicable,
        recargoRateBps: line.recargoApplicable ? pctToBps(line.recargoRatePct) : 0,
      });
      acc.base += calc.taxableBaseCents;
      acc.vat += calc.vatCents;
      acc.recargo += calc.recargoCents;
      acc.total += calc.lineTotalCents;
      return acc;
    },
    { base: 0, vat: 0, recargo: 0, total: 0 }
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const payloadLines = lines
        .filter((l) => l.description.trim().length > 0)
        .map((l) => ({
          description: l.description.trim(),
          sku: l.sku.trim(),
          quantity: Math.max(1, Number.parseInt(l.quantity, 10) || 1),
          unitCostCents: eurToCents(l.unitCostEur),
          vatRateBps: pctToBps(l.vatRatePct),
          recargoApplicable: l.recargoApplicable,
          recargoRateBps: l.recargoApplicable ? pctToBps(l.recargoRatePct) : 0,
        }));

      if (payloadLines.length === 0) {
        setNotice({
          tone: 'error',
          message:
            locale === 'es'
              ? 'Añade al menos una línea de compra con descripción.'
              : 'Add at least one purchase line with a description.',
        });
        setSaving(false);
        return;
      }

      await apiClient.createSupplierPurchase(token, {
        supplierName: supplierName.trim(),
        supplierTaxId: supplierTaxId.trim().toUpperCase(),
        supplierAddress: supplierAddress.trim(),
        supplierInvoiceNumber: supplierInvoiceNumber.trim().toUpperCase(),
        invoiceDate: new Date(`${invoiceDate}T00:00:00.000Z`).toISOString(),
        paymentStatus,
        vatDeductibleStatus,
        documentReference: documentReference.trim(),
        notes: notes.trim(),
        lines: payloadLines,
      });

      setSupplierName('');
      setSupplierTaxId('');
      setSupplierAddress('');
      setSupplierInvoiceNumber('');
      setDocumentReference('');
      setNotes('');
      setLines([emptyLine()]);
      setShowForm(false);
      await loadPurchases();
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? 'Factura de proveedor nacional registrada correctamente (IVA y recargo separados).'
            : 'Domestic Spanish supplier invoice recorded (VAT and recargo separated).',
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo registrar la factura del proveedor.',
            en: 'Could not record domestic supplier purchase.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (
    purchaseId: number,
    patch: {
      paymentStatus?: SupplierPurchasePaymentStatus;
      vatDeductibleStatus?: SupplierVatDeductibilityStatus;
    }
  ) => {
    try {
      const token = await getToken();
      if (!token) return;
      const updated = await apiClient.updateSupplierPurchaseStatus(token, purchaseId, patch);
      setPurchases((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo actualizar el estado de la factura.',
            en: 'Could not update supplier purchase status.',
          }),
        });
      }
    }
  };

  return (
    <div className="space-y-4">
      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      <Card
        title={
          locale === 'es'
            ? 'Compras a Proveedores Nacionales (España — IVA y Recargo de Equivalencia)'
            : 'Domestic Spanish Supplier Purchases (VAT & Recargo de Equivalencia)'
        }
        subtitle={
          locale === 'es'
            ? 'Exclusivamente proveedores en España (EUR). El IVA soportado y el recargo de equivalencia se registran por separado y no se deducen automáticamente hasta confirmar el régimen.'
            : 'Strictly domestic Spanish suppliers (EUR). Supplier VAT and recargo de equivalencia are tracked separately and never automatically treated as deductible.'
        }
        action={
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void loadPurchases()}
              disabled={loading}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              {locale === 'es' ? 'Actualizar' : 'Refresh'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setShowForm((v) => !v)}
              icon={<Plus className="w-3.5 h-3.5" />}
            >
              {showForm
                ? locale === 'es'
                  ? 'Cerrar formulario'
                  : 'Close Form'
                : locale === 'es'
                  ? 'Registrar factura'
                  : 'Record Purchase'}
            </Button>
          </div>
        }
      >
        {showForm ? (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="mb-6 pb-6 border-b border-line space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <TextField
                id="rf-sp-name"
                label={locale === 'es' ? 'Proveedor (España)' : 'Spanish Supplier Name'}
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                required
              />
              <TextField
                id="rf-sp-nif"
                label={locale === 'es' ? 'NIF / CIF del proveedor' : 'Supplier NIF / CIF'}
                value={supplierTaxId}
                onChange={(e) => setSupplierTaxId(e.target.value.toUpperCase())}
                required
              />
              <TextField
                id="rf-sp-invno"
                label={locale === 'es' ? 'Nº factura proveedor' : 'Supplier Invoice #'}
                value={supplierInvoiceNumber}
                onChange={(e) => setSupplierInvoiceNumber(e.target.value.toUpperCase())}
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              <TextField
                id="rf-sp-date"
                type="date"
                label={locale === 'es' ? 'Fecha factura' : 'Invoice Date'}
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                required
              />
              <SelectField
                id="rf-sp-payment"
                label={locale === 'es' ? 'Estado de pago' : 'Payment Status'}
                value={paymentStatus}
                onChange={(e) =>
                  setPaymentStatus(e.target.value as SupplierPurchasePaymentStatus)
                }
                options={[
                  { value: 'unpaid', label: locale === 'es' ? 'Pendiente' : 'Unpaid' },
                  { value: 'partial', label: locale === 'es' ? 'Parcial' : 'Partial' },
                  { value: 'paid', label: locale === 'es' ? 'Pagada' : 'Paid' },
                ]}
              />
              <SelectField
                id="rf-sp-deductible"
                label={locale === 'es' ? 'Deducibilidad IVA' : 'VAT Deductibility'}
                value={vatDeductibleStatus}
                onChange={(e) =>
                  setVatDeductibleStatus(e.target.value as SupplierVatDeductibilityStatus)
                }
                options={[
                  {
                    value: 'pending_review',
                    label:
                      locale === 'es' ? 'Pendiente de revisión' : 'Pending advisor review',
                  },
                  {
                    value: 'deductible',
                    label:
                      locale === 'es'
                        ? 'Potencialmente deducible (General)'
                        : 'Potentially deductible (General)',
                  },
                  {
                    value: 'non_deductible',
                    label:
                      locale === 'es'
                        ? 'No deducible (Recargo Eq. / otro)'
                        : 'Non-deductible (Recargo Eq. / other)',
                  },
                ]}
              />
              <TextField
                id="rf-sp-docref"
                label={locale === 'es' ? 'Ref. documento' : 'Document Ref.'}
                value={documentReference}
                onChange={(e) => setDocumentReference(e.target.value)}
                placeholder="PDF / carpeta"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-ink uppercase tracking-wide">
                  {locale === 'es' ? 'Líneas de compra (EUR sin IVA)' : 'Purchase Lines (EUR Net)'}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setLines((prev) => [...prev, emptyLine()])}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  {locale === 'es' ? 'Añadir línea' : 'Add Line'}
                </Button>
              </div>

              <div className="space-y-2">
                {lines.map((line, idx) => (
                  <div
                    key={line.key}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end p-3 rounded-[10px] border border-line bg-surface-subtle"
                  >
                    <div className="sm:col-span-3">
                      <TextField
                        id={`rf-sp-desc-${idx}`}
                        label={locale === 'es' ? 'Concepto' : 'Description'}
                        value={line.description}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, description: e.target.value } : l
                            )
                          )
                        }
                        required
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <TextField
                        id={`rf-sp-qty-${idx}`}
                        type="number"
                        min={1}
                        label={locale === 'es' ? 'Ud.' : 'Qty'}
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, quantity: e.target.value } : l
                            )
                          )
                        }
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <TextField
                        id={`rf-sp-cost-${idx}`}
                        label={locale === 'es' ? 'Coste ud. (€)' : 'Unit Net (€)'}
                        value={line.unitCostEur}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, unitCostEur: e.target.value } : l
                            )
                          )
                        }
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <TextField
                        id={`rf-sp-vat-${idx}`}
                        label={locale === 'es' ? 'IVA %' : 'VAT %'}
                        value={line.vatRatePct}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, vatRatePct: e.target.value } : l
                            )
                          )
                        }
                      />
                    </div>
                    <div className="sm:col-span-3 flex items-center gap-2 pb-2">
                      <label className="inline-flex items-center gap-1.5 text-xs text-ink whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={line.recargoApplicable}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? { ...l, recargoApplicable: e.target.checked }
                                  : l
                              )
                            )
                          }
                          className="accent-brand"
                        />
                        RE %
                      </label>
                      <input
                        type="text"
                        disabled={!line.recargoApplicable}
                        value={line.recargoRatePct}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, recargoRatePct: e.target.value } : l
                            )
                          )
                        }
                        aria-label="Recargo rate percent"
                        className="w-20 min-h-9 px-2.5 rounded-[8px] border border-line bg-surface text-xs font-mono text-ink disabled:opacity-50"
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end pb-1">
                      {lines.length > 1 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setLines((prev) => prev.filter((l) => l.key !== line.key))
                          }
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          aria-label="Remove line"
                        />
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] bg-surface-subtle border border-line px-4 py-3 text-xs">
              <div className="flex flex-wrap gap-5 font-mono rf-tabular">
                <span>
                  {locale === 'es' ? 'Base:' : 'Base:'}{' '}
                  <strong>{formatEurCents(previewTotals.base, locale)}</strong>
                </span>
                <span>
                  {locale === 'es' ? 'IVA proveedor:' : 'Supplier VAT:'}{' '}
                  <strong>{formatEurCents(previewTotals.vat, locale)}</strong>
                </span>
                <span>
                  {locale === 'es' ? 'Recargo Eq.:' : 'Recargo Eq.:'}{' '}
                  <strong>{formatEurCents(previewTotals.recargo, locale)}</strong>
                </span>
                <span>
                  Total: <strong className="text-brand">{formatEurCents(previewTotals.total, locale)}</strong>
                </span>
              </div>
              <Button type="submit" variant="primary" disabled={saving}>
                {locale === 'es' ? 'Guardar compra' : 'Save Purchase'}
              </Button>
            </div>
          </form>
        ) : null}

        {purchases.length === 0 ? (
          <p className="text-xs text-ink-muted">
            {locale === 'es'
              ? 'No hay facturas de proveedores nacionales registradas todavía.'
              : 'No domestic Spanish supplier purchases recorded yet.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-ink-muted">
                  <th className="py-2 pr-3 font-semibold">
                    {locale === 'es' ? 'Factura / Fecha' : 'Invoice / Date'}
                  </th>
                  <th className="py-2 pr-3 font-semibold">
                    {locale === 'es' ? 'Proveedor (NIF)' : 'Supplier (NIF)'}
                  </th>
                  <th className="py-2 pr-3 font-semibold text-right">Base</th>
                  <th className="py-2 pr-3 font-semibold text-right">
                    {locale === 'es' ? 'IVA' : 'VAT'}
                  </th>
                  <th className="py-2 pr-3 font-semibold text-right">RE</th>
                  <th className="py-2 pr-3 font-semibold text-right">Total</th>
                  <th className="py-2 pr-3 font-semibold">
                    {locale === 'es' ? 'Deducibilidad' : 'Deductibility'}
                  </th>
                  <th className="py-2 font-semibold">{locale === 'es' ? 'Pago' : 'Payment'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {purchases.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-mono font-semibold text-ink">
                        {p.supplierInvoiceNumber}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {formatDateTime(p.invoiceDate, locale)}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-ink">{p.supplierName}</div>
                      <div className="font-mono text-[11px] text-ink-muted">
                        {p.supplierTaxId}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono rf-tabular">
                      {formatEurCents(p.taxableBaseCents, locale)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono rf-tabular">
                      {formatEurCents(p.totalVatCents, locale)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono rf-tabular">
                      {formatEurCents(p.totalRecargoCents, locale)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono rf-tabular font-semibold text-ink">
                      {formatEurCents(p.totalCostCents, locale)}
                    </td>
                    <td className="py-2.5 pr-3">
                      <select
                        value={p.vatDeductibleStatus}
                        onChange={(e) =>
                          void handleStatusChange(p.id, {
                            vatDeductibleStatus: e.target
                              .value as SupplierVatDeductibilityStatus,
                          })
                        }
                        aria-label={`VAT deductibility for ${p.supplierInvoiceNumber}`}
                        className="rounded-[8px] border border-line bg-surface-subtle px-2 py-1 text-[11px] text-ink"
                      >
                        <option value="pending_review">
                          {locale === 'es' ? 'Pendiente revisión' : 'Pending review'}
                        </option>
                        <option value="deductible">
                          {locale === 'es' ? 'Potencialmente deducible' : 'Potentially deductible'}
                        </option>
                        <option value="non_deductible">
                          {locale === 'es' ? 'No deducible' : 'Non-deductible'}
                        </option>
                      </select>
                    </td>
                    <td className="py-2.5">
                      <select
                        value={p.paymentStatus}
                        onChange={(e) =>
                          void handleStatusChange(p.id, {
                            paymentStatus: e.target.value as SupplierPurchasePaymentStatus,
                          })
                        }
                        aria-label={`Payment status for ${p.supplierInvoiceNumber}`}
                        className="rounded-[8px] border border-line bg-surface-subtle px-2 py-1 text-[11px] text-ink"
                      >
                        <option value="unpaid">{locale === 'es' ? 'Pendiente' : 'Unpaid'}</option>
                        <option value="partial">{locale === 'es' ? 'Parcial' : 'Partial'}</option>
                        <option value="paid">{locale === 'es' ? 'Pagada' : 'Paid'}</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

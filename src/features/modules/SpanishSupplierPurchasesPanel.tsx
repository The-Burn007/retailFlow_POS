import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import {
  calculateSupplierPurchaseLine,
  TaxCalculationError,
} from '../../shared/tax-engine.ts';
import {
  SUPPLIER_RECONCILIATION_TOLERANCE_CENTS,
  type SupplierPurchasePaymentStatus,
  type SupplierPurchaseRecord,
  type SupplierVatDeductibilityStatus,
} from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

type RecargoSelection = '' | 'yes' | 'no';

interface DraftPurchaseLine {
  key: string;
  description: string;
  sku: string;
  quantity: string;
  unitCostEur: string;
  vatRatePct: string;
  recargoSelection: RecargoSelection;
  recargoRatePct: string;
  printedTaxableBaseEur: string;
  printedVatEur: string;
  printedRecargoEur: string;
  printedLineTotalEur: string;
}

function emptyLine(): DraftPurchaseLine {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    description: '',
    sku: '',
    quantity: '1',
    unitCostEur: '',
    vatRatePct: '',
    recargoSelection: '',
    recargoRatePct: '',
    printedTaxableBaseEur: '',
    printedVatEur: '',
    printedRecargoEur: '',
    printedLineTotalEur: '',
  };
}

function parseOptionalEurToCents(raw: string): number | null {
  const normalized = raw.replace(',', '.').trim();
  if (!normalized) return null;
  const num = Number.parseFloat(normalized);
  if (!Number.isFinite(num) || num < 0) return Number.NaN;
  return Math.round(num * 100);
}

function parseOptionalPctToBps(raw: string): number | null {
  const normalized = raw.replace(',', '.').trim();
  if (!normalized) return null;
  const num = Number.parseFloat(normalized);
  if (!Number.isFinite(num) || num < 0 || num > 100) return Number.NaN;
  return Math.round(num * 100);
}

interface LineEvaluation {
  calc: ReturnType<typeof calculateSupplierPurchaseLine> | null;
  error: string | null;
  incomplete: boolean;
}

function evaluateDraftLine(line: DraftPurchaseLine, locale: 'es' | 'en'): LineEvaluation {
  const qty = Number.parseInt(line.quantity, 10);
  const unitCostCents = parseOptionalEurToCents(line.unitCostEur);
  const vatRateBps = parseOptionalPctToBps(line.vatRatePct);
  const recargoRateBps = parseOptionalPctToBps(line.recargoRatePct);
  const printedTaxableBaseCents = parseOptionalEurToCents(line.printedTaxableBaseEur);
  const printedVatCents = parseOptionalEurToCents(line.printedVatEur);
  const printedRecargoCents = parseOptionalEurToCents(line.printedRecargoEur);
  const printedLineTotalCents = parseOptionalEurToCents(line.printedLineTotalEur);

  if (
    unitCostCents === null ||
    vatRateBps === null ||
    line.recargoSelection === '' ||
    (line.recargoSelection === 'yes' && recargoRateBps === null)
  ) {
    return { calc: null, error: null, incomplete: true };
  }

  if (!Number.isInteger(qty) || qty <= 0) {
    return {
      calc: null,
      error:
        locale === 'es'
          ? 'La cantidad debe ser un entero mayor que 0.'
          : 'Quantity must be a whole number greater than 0.',
      incomplete: false,
    };
  }

  if (
    Number.isNaN(unitCostCents) ||
    Number.isNaN(vatRateBps) ||
    (recargoRateBps !== null && Number.isNaN(recargoRateBps)) ||
    (printedTaxableBaseCents !== null && Number.isNaN(printedTaxableBaseCents)) ||
    (printedVatCents !== null && Number.isNaN(printedVatCents)) ||
    (printedRecargoCents !== null && Number.isNaN(printedRecargoCents)) ||
    (printedLineTotalCents !== null && Number.isNaN(printedLineTotalCents))
  ) {
    return {
      calc: null,
      error:
        locale === 'es'
          ? 'Introduce importes y porcentajes numéricos válidos (sin valores negativos).'
          : 'Enter valid non-negative numbers for amounts and percentages.',
      incomplete: false,
    };
  }

  const recargoApplicable = line.recargoSelection === 'yes';

  try {
    const calc = calculateSupplierPurchaseLine({
      quantity: qty,
      unitCostCents,
      vatRateBps,
      recargoApplicable,
      recargoRateBps: recargoApplicable ? (recargoRateBps ?? 0) : 0,
      printedTaxableBaseCents,
      printedVatCents,
      printedRecargoCents,
      printedLineTotalCents,
    });
    return { calc, error: null, incomplete: false };
  } catch (err) {
    return {
      calc: null,
      error:
        err instanceof TaxCalculationError
          ? err.message
          : locale === 'es'
            ? 'Error al conciliar los importes de la línea.'
            : 'Could not reconcile supplier invoice line amounts.',
      incomplete: false,
    };
  }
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

  const lineEvaluations = lines.map((line) => evaluateDraftLine(line, locale));

  const previewTotals = lineEvaluations.reduce(
    (acc, ev) => {
      if (ev.calc) {
        acc.base += ev.calc.taxableBaseCents;
        acc.vat += ev.calc.vatCents;
        acc.recargo += ev.calc.recargoCents;
        acc.total += ev.calc.lineTotalCents;
        acc.variance += ev.calc.reconciliationVarianceCents;
      }
      if (ev.incomplete) acc.incompleteCount += 1;
      if (ev.error) acc.errorCount += 1;
      return acc;
    },
    { base: 0, vat: 0, recargo: 0, total: 0, variance: 0, incompleteCount: 0, errorCount: 0 }
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setNotice(null);

    const activeLines = lines.filter((l) => l.description.trim().length > 0);
    if (activeLines.length === 0) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Añade al menos una línea de compra con descripción.'
            : 'Add at least one purchase line with a description.',
      });
      return;
    }

    const payloadLines: Array<{
      description: string;
      sku: string;
      quantity: number;
      unitCostCents: number;
      vatRateBps: number;
      recargoApplicable: boolean;
      recargoRateBps: number;
      printedTaxableBaseCents?: number | null;
      printedVatCents?: number | null;
      printedRecargoCents?: number | null;
      printedLineTotalCents?: number | null;
    }> = [];

    for (let idx = 0; idx < activeLines.length; idx += 1) {
      const l = activeLines[idx];
      const lineNum = idx + 1;
      const unitCostCents = parseOptionalEurToCents(l.unitCostEur);
      const vatRateBps = parseOptionalPctToBps(l.vatRatePct);
      const recargoRateBps = parseOptionalPctToBps(l.recargoRatePct);
      const printedTaxableBaseCents = parseOptionalEurToCents(l.printedTaxableBaseEur);
      const printedVatCents = parseOptionalEurToCents(l.printedVatEur);
      const printedRecargoCents = parseOptionalEurToCents(l.printedRecargoEur);
      const printedLineTotalCents = parseOptionalEurToCents(l.printedLineTotalEur);

      if (unitCostCents === null || Number.isNaN(unitCostCents)) {
        setNotice({
          tone: 'error',
          message:
            locale === 'es'
              ? `Línea ${lineNum}: introduce el coste unitario neto mostrado en la factura del proveedor.`
              : `Line ${lineNum}: enter the unit net cost shown on the supplier invoice.`,
        });
        return;
      }

      if (vatRateBps === null || Number.isNaN(vatRateBps)) {
        setNotice({
          tone: 'error',
          message:
            locale === 'es'
              ? `Línea ${lineNum}: introduce explícitamente el % de IVA impreso en la factura (no se asume ningún tipo por defecto).`
              : `Line ${lineNum}: explicitly enter the VAT % printed on the supplier invoice (no default rate is assumed).`,
        });
        return;
      }

      if (l.recargoSelection === '') {
        setNotice({
          tone: 'error',
          message:
            locale === 'es'
              ? `Línea ${lineNum}: selecciona explícitamente Sí o No en Recargo de Equivalencia según la factura.`
              : `Line ${lineNum}: explicitly select Yes or No for Recargo de Equivalencia based on the invoice.`,
        });
        return;
      }

      const recargoApplicable = l.recargoSelection === 'yes';
      if (recargoApplicable && (recargoRateBps === null || Number.isNaN(recargoRateBps) || recargoRateBps <= 0)) {
        setNotice({
          tone: 'error',
          message:
            locale === 'es'
              ? `Línea ${lineNum}: introduce el % de Recargo de Equivalencia impreso en la factura (mayor que 0%).`
              : `Line ${lineNum}: enter the Recargo de Equivalencia % printed on the supplier invoice (greater than 0%).`,
        });
        return;
      }

      const evaluation = evaluateDraftLine(l, locale);
      if (evaluation.error || !evaluation.calc) {
        setNotice({
          tone: 'error',
          message:
            evaluation.error ??
            (locale === 'es'
              ? `Línea ${lineNum}: revisa los importes e impuestos de la factura.`
              : `Line ${lineNum}: check the supplier invoice amounts and tax fields.`),
        });
        return;
      }

      payloadLines.push({
        description: l.description.trim(),
        sku: l.sku.trim(),
        quantity: Number.parseInt(l.quantity, 10),
        unitCostCents,
        vatRateBps,
        recargoApplicable,
        recargoRateBps: recargoApplicable ? (recargoRateBps ?? 0) : 0,
        printedTaxableBaseCents,
        printedVatCents,
        printedRecargoCents,
        printedLineTotalCents,
      });
    }

    setSaving(true);
    try {
      const token = await getToken();
      if (!token) return;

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
            ? 'Factura de proveedor nacional registrada y conciliada (IVA y recargo separados).'
            : 'Domestic Spanish supplier invoice recorded and reconciled (VAT and recargo separated).',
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
            ? 'Exclusivamente proveedores en España (EUR). Introduce los tipos e importes exactos de la factura (sin IVA ni recargo asumidos). Se admite tolerancia de redondeo de ±0,02 € guardando importe impreso y calculado.'
            : 'Strictly domestic Spanish suppliers (EUR). Enter the exact tax rates and amounts shown on the supplier invoice (no assumed VAT or recargo). ±€0.02 rounding tolerance is reconciled and audited.'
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
                    label: locale === 'es' ? 'Pendiente de revisión' : 'Pending review',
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
                  {locale === 'es'
                    ? 'Líneas de compra — Datos fiscales según factura del proveedor (EUR)'
                    : 'Purchase Lines — Tax Details From Spanish Supplier Invoice (EUR)'}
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

              <div className="space-y-3">
                {lines.map((line, idx) => {
                  const evaluation = lineEvaluations[idx];
                  return (
                    <div
                      key={line.key}
                      className="p-3 rounded-[10px] border border-line bg-surface-subtle space-y-2.5"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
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
                            required
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <TextField
                            id={`rf-sp-cost-${idx}`}
                            label={locale === 'es' ? 'Coste ud. (€)' : 'Unit Net (€)'}
                            value={line.unitCostEur}
                            placeholder="0.00"
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, unitCostEur: e.target.value } : l
                                )
                              )
                            }
                            required
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <TextField
                            id={`rf-sp-vat-${idx}`}
                            label={locale === 'es' ? 'IVA factura %' : 'Invoice VAT %'}
                            value={line.vatRatePct}
                            placeholder={locale === 'es' ? 'Ej. 4, 10, 21' : 'e.g. 4, 10, 21'}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, vatRatePct: e.target.value } : l
                                )
                              )
                            }
                            required
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <SelectField
                            id={`rf-sp-re-select-${idx}`}
                            label={locale === 'es' ? '¿Incluye RE?' : 'Includes RE?'}
                            value={line.recargoSelection}
                            onChange={(e) => {
                              const nextSel = e.target.value as RecargoSelection;
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? {
                                        ...l,
                                        recargoSelection: nextSel,
                                        recargoRatePct: nextSel === 'yes' ? l.recargoRatePct : '',
                                        printedRecargoEur:
                                          nextSel === 'yes' ? l.printedRecargoEur : '',
                                      }
                                    : l
                                )
                              );
                            }}
                            options={[
                              {
                                value: '',
                                label: locale === 'es' ? 'Seleccionar Sí / No' : 'Select Yes / No',
                              },
                              {
                                value: 'yes',
                                label: locale === 'es' ? 'Sí — incluye RE' : 'Yes — includes RE',
                              },
                              {
                                value: 'no',
                                label: locale === 'es' ? 'No — sin RE' : 'No — no RE',
                              },
                            ]}
                          />
                        </div>
                        <div className="sm:col-span-1">
                          <TextField
                            id={`rf-sp-re-rate-${idx}`}
                            label="RE %"
                            value={line.recargoRatePct}
                            disabled={line.recargoSelection !== 'yes'}
                            placeholder={line.recargoSelection === 'yes' ? '1.4' : '—'}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key ? { ...l, recargoRatePct: e.target.value } : l
                                )
                              )
                            }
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

                      {/* Optional exact printed supplier invoice amounts for ±€0.02 reconciliation */}
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-line/70">
                        <TextField
                          id={`rf-sp-pbase-${idx}`}
                          label={
                            locale === 'es' ? 'Base impresa (€ opc.)' : 'Printed Base (€ opt.)'
                          }
                          value={line.printedTaxableBaseEur}
                          placeholder={
                            evaluation.calc
                              ? (evaluation.calc.taxableBaseCents / 100).toFixed(2)
                              : '—'
                          }
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? { ...l, printedTaxableBaseEur: e.target.value }
                                  : l
                              )
                            )
                          }
                        />
                        <TextField
                          id={`rf-sp-pvat-${idx}`}
                          label={locale === 'es' ? 'IVA impreso (€ opc.)' : 'Printed VAT (€ opt.)'}
                          value={line.printedVatEur}
                          placeholder={
                            evaluation.calc
                              ? (evaluation.calc.calculatedVatCents / 100).toFixed(2)
                              : '—'
                          }
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.key === line.key ? { ...l, printedVatEur: e.target.value } : l
                              )
                            )
                          }
                        />
                        <TextField
                          id={`rf-sp-pre-${idx}`}
                          label={locale === 'es' ? 'RE impreso (€ opc.)' : 'Printed RE (€ opt.)'}
                          value={line.printedRecargoEur}
                          disabled={line.recargoSelection !== 'yes'}
                          placeholder={
                            line.recargoSelection === 'yes' && evaluation.calc
                              ? (evaluation.calc.calculatedRecargoCents / 100).toFixed(2)
                              : '—'
                          }
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? { ...l, printedRecargoEur: e.target.value }
                                  : l
                              )
                            )
                          }
                        />
                        <TextField
                          id={`rf-sp-ptotal-${idx}`}
                          label={
                            locale === 'es' ? 'Total impreso (€ opc.)' : 'Printed Total (€ opt.)'
                          }
                          value={line.printedLineTotalEur}
                          placeholder={
                            evaluation.calc
                              ? (evaluation.calc.calculatedLineTotalCents / 100).toFixed(2)
                              : '—'
                          }
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((l) =>
                                l.key === line.key
                                  ? { ...l, printedLineTotalEur: e.target.value }
                                  : l
                              )
                            )
                          }
                        />
                      </div>

                      {evaluation.error ? (
                        <p className="text-[11px] font-medium text-status-err">
                          {evaluation.error}
                        </p>
                      ) : evaluation.incomplete ? (
                        <p className="text-[11px] text-ink-muted">
                          {locale === 'es'
                            ? 'Introduce coste unitario, % de IVA y selecciona Sí/No en Recargo de Equivalencia según la factura (sin valores asumidos).'
                            : 'Enter unit net cost, VAT %, and explicitly choose Yes/No for Recargo de Equivalencia from the invoice (no assumed defaults).'}
                        </p>
                      ) : evaluation.calc ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted font-mono rf-tabular">
                          <span>
                            {locale === 'es' ? 'Calculado:' : 'Calculated:'}{' '}
                            {formatEurCents(evaluation.calc.taxableBaseCents, locale)} + IVA{' '}
                            {formatEurCents(evaluation.calc.calculatedVatCents, locale)} + RE{' '}
                            {formatEurCents(evaluation.calc.calculatedRecargoCents, locale)} ={' '}
                            {formatEurCents(evaluation.calc.calculatedLineTotalCents, locale)}
                          </span>
                          {evaluation.calc.reconciliationVarianceCents !== 0 ? (
                            <span className="text-status-warn font-semibold">
                              {locale === 'es'
                                ? `Ajuste redondeo factura: ${evaluation.calc.reconciliationVarianceCents > 0 ? '+' : ''}${formatEurCents(evaluation.calc.reconciliationVarianceCents, locale)} (máx. ±${(SUPPLIER_RECONCILIATION_TOLERANCE_CENTS / 100).toFixed(2)} €)`
                                : `Invoice rounding variance: ${evaluation.calc.reconciliationVarianceCents > 0 ? '+' : ''}${formatEurCents(evaluation.calc.reconciliationVarianceCents, locale)} (max ±€${(SUPPLIER_RECONCILIATION_TOLERANCE_CENTS / 100).toFixed(2)})`}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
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
                  Total:{' '}
                  <strong className="text-brand">
                    {formatEurCents(previewTotals.total, locale)}
                  </strong>
                </span>
                {previewTotals.variance !== 0 ? (
                  <span className="text-status-warn">
                    {locale === 'es' ? 'Dif. redondeo:' : 'Rounding adj.:'}{' '}
                    <strong>
                      {previewTotals.variance > 0 ? '+' : ''}
                      {formatEurCents(previewTotals.variance, locale)}
                    </strong>
                  </span>
                ) : null}
              </div>
              <Button
                type="submit"
                variant="primary"
                disabled={saving || previewTotals.errorCount > 0}
              >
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
                {purchases.map((p) => {
                  const totalVariance = p.lines.reduce(
                    (sum, item) => sum + (item.reconciliationVarianceCents ?? 0),
                    0
                  );
                  return (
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
                        <div>{formatEurCents(p.totalCostCents, locale)}</div>
                        {totalVariance !== 0 ? (
                          <div className="text-[10px] font-normal text-ink-muted">
                            {totalVariance > 0 ? '+' : ''}
                            {formatEurCents(totalVariance, locale)}{' '}
                            {locale === 'es' ? 'redondeo' : 'rounding'}
                          </div>
                        ) : null}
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
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

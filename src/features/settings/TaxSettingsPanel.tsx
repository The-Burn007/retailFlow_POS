import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  History,
  RefreshCw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime } from '../../shared/format.ts';
import type {
  PriceInputMode,
  ShopTaxConfiguration,
  SpanishVatRegime,
  TaxConfigurationHistoryRecord,
} from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

const REGIME_OPTIONS: Array<{
  value: SpanishVatRegime;
  titleEs: string;
  titleEn: string;
  descEs: string;
  descEn: string;
}> = [
  {
    value: 'not_confirmed',
    titleEs: 'A. No confirmado (estado inicial seguro)',
    titleEn: 'A. Not confirmed (safe initial state)',
    descEs:
      'El cálculo de IVA en caja y la emisión de facturas completas permanecen desactivados hasta confirmar de forma fiable el régimen legal aplicable (fuentes oficiales AEAT / Hacienda o asesoramiento profesional si lo deseas).',
    descEn:
      'Live checkout VAT calculation and full invoice issuance remain inactive until you reliably confirm the applicable legal regime (via official AEAT / Hacienda guidance, or optional professional review).',
  },
  {
    value: 'general_vat',
    titleEs: 'B. Régimen General del IVA',
    titleEn: 'B. General VAT Regime (Régimen General)',
    descEs:
      'IVA repercutido en ventas, IVA soportado en compras a proveedores españoles potencialmente deducible y declaraciones periódicas.',
    descEn:
      'Output VAT on sales, potentially deductible input VAT on Spanish supplier invoices, and periodic VAT reporting.',
  },
  {
    value: 'recargo_de_equivalencia',
    titleEs: 'C. Recargo de Equivalencia',
    titleEn: 'C. Recargo de Equivalencia (Retail Surcharge)',
    descEs:
      'Régimen minorista de autónomo en España: los proveedores repercuten IVA + recargo de equivalencia (no deducible como IVA soportado general).',
    descEn:
      'Spanish sole-trader retail surcharge regime: domestic suppliers charge VAT + recargo de equivalencia separately (not deducted as standard input VAT).',
  },
  {
    value: 'other_special',
    titleEs: 'D. Mixto / Especial',
    titleEn: 'D. Mixed / Special Regime',
    descEs:
      'Para negocios con sectores diferenciados o tratamiento especial verificado conforme a la normativa fiscal española.',
    descEn:
      'For businesses with differentiated sectors or special VAT treatment verified under Spanish tax rules.',
  },
];

export function TaxSettingsPanel() {
  const { locale } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();
  const canManageTax = isAuthenticated && can('tax:manage');

  const [config, setConfig] = useState<ShopTaxConfiguration | null>(null);
  const [history, setHistory] = useState<TaxConfigurationHistoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  // Editable form state
  const [regime, setRegime] = useState<SpanishVatRegime>('not_confirmed');
  const [priceInputMode, setPriceInputMode] = useState<PriceInputMode>('vat_inclusive');
  const [liveCheckoutTaxEnabled, setLiveCheckoutTaxEnabled] = useState(false);
  const [invoicingEnabled, setInvoicingEnabled] = useState(false);
  const [sellerLegalName, setSellerLegalName] = useState('');
  const [sellerTaxId, setSellerTaxId] = useState('');
  const [sellerAddressLine, setSellerAddressLine] = useState('');
  const [sellerCity, setSellerCity] = useState('');
  const [sellerPostalCode, setSellerPostalCode] = useState('');
  const [defaultInvoiceSeries, setDefaultInvoiceSeries] = useState('F');
  const [rectificativeInvoiceSeries, setRectificativeInvoiceSeries] = useState('R');
  const [effectiveDate, setEffectiveDate] = useState('');
  const [confirmFutureTransactions, setConfirmFutureTransactions] = useState(false);
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');

  const loadData = useCallback(async () => {
    if (!canManageTax) return;
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const [cfg, hist] = await Promise.all([
        apiClient.getTaxConfig(token),
        apiClient.listTaxHistory(token, 25),
      ]);
      setConfig(cfg);
      setHistory(hist);
      setRegime(cfg.regime);
      setPriceInputMode(cfg.priceInputMode);
      setLiveCheckoutTaxEnabled(cfg.liveCheckoutTaxEnabled);
      setInvoicingEnabled(cfg.invoicingEnabled);
      setSellerLegalName(cfg.sellerLegalName);
      setSellerTaxId(cfg.sellerTaxId);
      setSellerAddressLine(cfg.sellerAddressLine);
      setSellerCity(cfg.sellerCity);
      setSellerPostalCode(cfg.sellerPostalCode);
      setDefaultInvoiceSeries(cfg.defaultInvoiceSeries || 'F');
      setRectificativeInvoiceSeries(cfg.rectificativeInvoiceSeries || 'R');
      setEffectiveDate(cfg.regimeEffectiveDate ? cfg.regimeEffectiveDate.slice(0, 10) : '');
      setNotes(cfg.notes);
      setConfirmFutureTransactions(false);
      setReason('');
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar la configuración fiscal española.',
            en: 'Could not load Spanish VAT configuration.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [canManageTax, getToken, handleApiAuthError, locale]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const regimeChangingToConfirmed =
    config !== null && regime !== config.regime && regime !== 'not_confirmed';
  const activatingLiveTax =
    config !== null &&
    !config.liveCheckoutTaxEnabled &&
    regime !== 'not_confirmed' &&
    liveCheckoutTaxEnabled;
  const activatingInvoicing =
    config !== null && !config.invoicingEnabled && regime !== 'not_confirmed' && invoicingEnabled;
  const requiresExplicitConfirmation =
    regimeChangingToConfirmed || activatingLiveTax || activatingInvoicing;

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManageTax) return;
    if (requiresExplicitConfirmation && !confirmFutureTransactions) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Debes marcar la casilla de confirmación antes de confirmar el régimen o activar el IVA / facturación para operaciones futuras.'
            : 'Please check the explicit confirmation box before confirming the VAT regime or enabling live VAT / invoicing for future transactions.',
      });
      return;
    }

    if (
      regime !== 'not_confirmed' &&
      invoicingEnabled &&
      (!sellerLegalName.trim() ||
        !sellerTaxId.trim() ||
        !sellerAddressLine.trim() ||
        !sellerCity.trim() ||
        !sellerPostalCode.trim())
    ) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Completa todos los datos fiscales del emisor (nombre legal, NIF/CIF, domicilio, ciudad y código postal) antes de activar la facturación.'
            : 'Complete all seller legal details (legal name, Spanish NIF/CIF, street address, city, and postal code) before enabling invoicing.',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const updated = await apiClient.updateTaxConfig(token, {
        regime,
        priceInputMode,
        liveCheckoutTaxEnabled: regime === 'not_confirmed' ? false : liveCheckoutTaxEnabled,
        invoicingEnabled: regime === 'not_confirmed' ? false : invoicingEnabled,
        sellerLegalName: sellerLegalName.trim(),
        sellerTaxId: sellerTaxId.trim().toUpperCase(),
        sellerAddressLine: sellerAddressLine.trim(),
        sellerCity: sellerCity.trim(),
        sellerPostalCode: sellerPostalCode.trim(),
        defaultInvoiceSeries: defaultInvoiceSeries.trim().toUpperCase() || 'F',
        rectificativeInvoiceSeries: rectificativeInvoiceSeries.trim().toUpperCase() || 'R',
        effectiveDate: effectiveDate
          ? new Date(`${effectiveDate}T00:00:00.000Z`).toISOString()
          : null,
        confirmFutureTransactions,
        reason: reason.trim() || undefined,
        notes: notes.trim(),
      });
      setConfig(updated);
      setConfirmFutureTransactions(false);
      setReason('');
      const hist = await apiClient.listTaxHistory(token, 25);
      setHistory(hist);
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? 'Configuración de IVA guardada y registrada en el historial de auditoría.'
            : 'Spanish VAT configuration saved and recorded in the audit history.',
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo actualizar la configuración de IVA.',
            en: 'Could not update Spanish VAT configuration.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  if (!canManageTax) {
    return (
      <Card
        title={locale === 'es' ? 'IVA y Fiscalidad (España)' : 'Spanish VAT & Tax Configuration'}
      >
        <div className="rounded-[10px] bg-highlight border border-highlight-border px-4 py-3 text-xs text-highlight-ink">
          {locale === 'es'
            ? 'Solo el propietario (OWNER) puede ver y modificar la configuración fiscal y de IVA.'
            : 'Only the shop OWNER can view and modify Spanish VAT and invoicing settings.'}
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {/* Prominent Unconfirmed Warning Banner */}
      {config && config.regime === 'not_confirmed' ? (
        <div className="rounded-[12px] border border-highlight-border bg-highlight px-4 py-3.5 flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-highlight-ink shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 text-xs text-highlight-ink">
            <p className="font-bold text-sm">
              {locale === 'es'
                ? 'Régimen de IVA aún NO CONFIRMADO — Impuestos en caja y facturación desactivados'
                : 'Spanish VAT Regime NOT CONFIRMED — Live checkout tax & invoicing remain inactive'}
            </p>
            <p className="leading-relaxed">
              {locale === 'es'
                ? 'Territorio: España peninsular · Estructura: Autónomo · Moneda: EUR · Proveedores exclusivamente nacionales (sin importaciones). No se requiere cuenta de gestoría de pago en la app: verifica mediante fuentes oficiales de la AEAT / Hacienda (o asesoramiento profesional si lo prefieres) si corresponde Régimen General o Recargo de Equivalencia y verifica las categorías antes de activar el IVA en caja.'
                : 'Territory: Mainland Spain · Structure: Autónomo · Currency: EUR · Domestic Spanish suppliers only (no imports). No paid accountant account is required in the app: verify via official AEAT / Hacienda guidance (or optional professional advice) whether General VAT or Recargo de Equivalencia applies, and verify product categories before enabling live checkout tax.'}
            </p>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-6">
          <Card
            title={
              locale === 'es'
                ? 'Régimen de IVA y Activación (España Peninsular)'
                : 'Spanish VAT Regime & Activation Controls'
            }
            subtitle={
              locale === 'es'
                ? 'Los cambios de régimen solo afectan a operaciones futuras y nunca recalculan ventas históricas.'
                : 'Regime updates apply strictly to future transactions and never mutate historical sales.'
            }
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void loadData()}
                disabled={loading}
                icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              >
                {locale === 'es' ? 'Actualizar' : 'Refresh'}
              </Button>
            }
          >
            <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
              {/* Regime Options */}
              <div className="space-y-2.5">
                <span className="block text-sm font-semibold text-ink">
                  {locale === 'es' ? 'Régimen fiscal de IVA' : 'Spanish VAT Regime'}
                </span>
                <div className="grid grid-cols-1 gap-2.5">
                  {REGIME_OPTIONS.map((opt) => {
                    const checked = regime === opt.value;
                    return (
                      <label
                        key={opt.value}
                        className={`flex items-start gap-3 p-3.5 rounded-[10px] border cursor-pointer transition-colors ${
                          checked
                            ? 'border-brand bg-surface-subtle'
                            : 'border-line bg-surface hover:border-brand/50'
                        }`}
                      >
                        <input
                          type="radio"
                          name="rf-spanish-vat-regime"
                          value={opt.value}
                          checked={checked}
                          onChange={() => {
                            setRegime(opt.value);
                            if (opt.value === 'not_confirmed') {
                              setLiveCheckoutTaxEnabled(false);
                              setInvoicingEnabled(false);
                            }
                          }}
                          className="mt-1 accent-brand"
                        />
                        <div className="space-y-0.5">
                          <div className="text-xs font-bold text-ink">
                            {locale === 'es' ? opt.titleEs : opt.titleEn}
                          </div>
                          <p className="text-xs text-ink-muted leading-snug">
                            {locale === 'es' ? opt.descEs : opt.descEn}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Pricing Mode & Activation Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <SelectField
                  id="rf-tax-price-mode"
                  label={
                    locale === 'es' ? 'Modo de precios de catálogo' : 'Catalog Price Input Mode'
                  }
                  value={priceInputMode}
                  onChange={(e) => setPriceInputMode(e.target.value as PriceInputMode)}
                  options={[
                    {
                      value: 'vat_inclusive',
                      label:
                        locale === 'es'
                          ? 'PVP con IVA incluido (recomendado B2C)'
                          : 'VAT-inclusive retail prices (B2C default)',
                    },
                    {
                      value: 'vat_exclusive',
                      label:
                        locale === 'es'
                          ? 'Base imponible sin IVA'
                          : 'VAT-exclusive net prices',
                    },
                  ]}
                />
                <TextField
                  id="rf-tax-effective-date"
                  type="date"
                  label={
                    locale === 'es' ? 'Fecha efectiva del cambio' : 'Effective Date (Future Only)'
                  }
                  value={effectiveDate}
                  onChange={(e) => setEffectiveDate(e.target.value)}
                />
              </div>

              <div className="rounded-[10px] border border-line bg-surface-subtle p-4 space-y-3">
                <div className="text-xs font-bold text-ink uppercase tracking-wide">
                  {locale === 'es'
                    ? 'Controles de activación segura'
                    : 'Safe Activation Switches'}
                </div>

                <label className="flex items-start gap-3 text-xs text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={liveCheckoutTaxEnabled}
                    disabled={regime === 'not_confirmed'}
                    onChange={(e) => setLiveCheckoutTaxEnabled(e.target.checked)}
                    className="mt-0.5 accent-brand"
                  />
                  <span>
                    <strong className="block">
                      {locale === 'es'
                        ? 'Activar cálculo de IVA en caja (POS)'
                        : 'Enable live Spanish VAT calculation at POS checkout'}
                    </strong>
                    <span className="text-ink-muted">
                      {locale === 'es'
                        ? 'Requiere régimen confirmado y productos con categoría/excepción verificada. Los productos sin verificar serán bloqueados.'
                        : 'Requires confirmed regime and verified category/product tax classifications. Unverified products are rejected rather than defaulted to 21%.'}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-3 text-xs text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={invoicingEnabled}
                    disabled={regime === 'not_confirmed'}
                    onChange={(e) => setInvoicingEnabled(e.target.checked)}
                    className="mt-0.5 accent-brand"
                  />
                  <span>
                    <strong className="block">
                      {locale === 'es'
                        ? 'Activar emisión de facturas completas y rectificativas'
                        : 'Enable full & rectificative invoice issuance'}
                    </strong>
                    <span className="text-ink-muted">
                      {locale === 'es'
                        ? 'Requiere régimen confirmado y datos fiscales completos del vendedor (nombre legal, NIF, domicilio, ciudad y código postal).'
                        : 'Requires confirmed regime and complete seller legal profile (legal name, Spanish NIF, street address, city, and postal code).'}
                    </span>
                  </span>
                </label>
              </div>

              {/* Seller Legal Profile (Full Invoices) */}
              <div className="space-y-3 pt-2 border-t border-line">
                <div className="text-sm font-semibold text-ink">
                  {locale === 'es'
                    ? 'Datos fiscales del emisor (para Facturas Completas)'
                    : 'Seller Fiscal Profile (for Full Invoices)'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <TextField
                    id="rf-tax-seller-name"
                    label={locale === 'es' ? 'Nombre legal / Autónomo' : 'Seller Legal Name'}
                    value={sellerLegalName}
                    onChange={(e) => setSellerLegalName(e.target.value)}
                    placeholder="Ej. Nombre Apellidos (Autónomo)"
                  />
                  <TextField
                    id="rf-tax-seller-nif"
                    label={locale === 'es' ? 'NIF / NIE / CIF' : 'Spanish NIF / NIE / CIF'}
                    value={sellerTaxId}
                    onChange={(e) => setSellerTaxId(e.target.value.toUpperCase())}
                    placeholder="Ej. 12345678Z"
                  />
                </div>
                <TextField
                  id="rf-tax-seller-address"
                  label={locale === 'es' ? 'Domicilio fiscal' : 'Fiscal Street Address'}
                  value={sellerAddressLine}
                  onChange={(e) => setSellerAddressLine(e.target.value)}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <TextField
                    id="rf-tax-seller-city"
                    label={locale === 'es' ? 'Ciudad' : 'City'}
                    value={sellerCity}
                    onChange={(e) => setSellerCity(e.target.value)}
                  />
                  <TextField
                    id="rf-tax-seller-postal"
                    label={locale === 'es' ? 'Código postal' : 'Postal Code'}
                    value={sellerPostalCode}
                    onChange={(e) => setSellerPostalCode(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <TextField
                    id="rf-tax-series-full"
                    label={locale === 'es' ? 'Serie facturas completas' : 'Full Invoice Series'}
                    value={defaultInvoiceSeries}
                    onChange={(e) => setDefaultInvoiceSeries(e.target.value.toUpperCase())}
                  />
                  <TextField
                    id="rf-tax-series-rect"
                    label={
                      locale === 'es' ? 'Serie facturas rectificativas' : 'Rectificative Series'
                    }
                    value={rectificativeInvoiceSeries}
                    onChange={(e) => setRectificativeInvoiceSeries(e.target.value.toUpperCase())}
                  />
                </div>
              </div>

              {/* Explicit Confirmation Gate when Changing Regime or Activating Live Tax / Invoicing */}
              {requiresExplicitConfirmation ? (
                <div className="rounded-[10px] border border-status-warn/40 bg-highlight p-3.5 space-y-2">
                  <label className="flex items-start gap-2.5 text-xs text-highlight-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmFutureTransactions}
                      onChange={(e) => setConfirmFutureTransactions(e.target.checked)}
                      className="mt-0.5 accent-brand"
                      required
                    />
                    <span>
                      <strong>
                        {locale === 'es'
                          ? 'Confirmación explícita obligatoria: '
                          : 'Mandatory explicit confirmation: '}
                      </strong>
                      {locale === 'es'
                        ? 'Confirmo que el régimen fiscal y el tratamiento de productos han sido verificados y que esta activación solo aplicará a operaciones futuras, manteniendo intactas las ventas históricas.'
                        : 'I confirm that the Spanish VAT regime and product tax treatment have been verified and that this change applies strictly to future transactions without altering historical sales.'}
                    </span>
                  </label>
                </div>
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <TextField
                  id="rf-tax-reason"
                  label={locale === 'es' ? 'Motivo del cambio (auditoría)' : 'Audit Reason'}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    locale === 'es'
                      ? 'Ej. Confirmado con alta censal AEAT (Modelo 036/037)'
                      : 'e.g. Confirmed against AEAT registration (Modelo 036/037)'
                  }
                />
                <TextField
                  id="rf-tax-notes"
                  label={locale === 'es' ? 'Notas internas' : 'Internal Notes'}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <div className="flex justify-end pt-2">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={saving || loading}
                  icon={<Save className="w-4 h-4" />}
                >
                  {locale === 'es' ? 'Guardar configuración fiscal' : 'Save Tax Configuration'}
                </Button>
              </div>
            </form>
          </Card>
        </div>

        {/* Right Column: Status Summary + Veri*Factu Readiness + Audit Log */}
        <div className="lg:col-span-5 space-y-6">
          <Card
            title={locale === 'es' ? 'Estado Fiscal & Veri*Factu' : 'Fiscal Status & Veri*Factu'}
            subtitle={
              locale === 'es'
                ? 'Fase 01 — Preparación modular sin transmisión a la AEAT'
                : 'Phase 01 — Modular readiness without live AEAT transmission'
            }
          >
            <dl className="divide-y divide-line text-xs">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{locale === 'es' ? 'Territorio' : 'Territory'}</dt>
                <dd className="font-semibold text-ink">
                  {locale === 'es' ? 'España peninsular (EUR)' : 'Mainland Spain (EUR)'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{locale === 'es' ? 'Estructura' : 'Structure'}</dt>
                <dd className="font-semibold text-ink">Autónomo</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">
                  {locale === 'es' ? 'Versión de config.' : 'Config Version'}
                </dt>
                <dd className="font-mono font-semibold text-ink">
                  v{config?.configVersion ?? 1}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">
                  {locale === 'es' ? 'IVA en caja (POS)' : 'Live Checkout VAT'}
                </dt>
                <dd className="inline-flex items-center gap-1.5 font-semibold">
                  {config?.liveCheckoutTaxEnabled ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-status-ok" aria-hidden="true" />
                      <span className="text-status-ok">
                        {locale === 'es' ? 'Activo' : 'Active'}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-status-warn" aria-hidden="true" />
                      <span className="text-ink-muted">
                        {locale === 'es' ? 'Inactivo' : 'Inactive'}
                      </span>
                    </>
                  )}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">
                  {locale === 'es' ? 'Facturación completa' : 'Full Invoicing'}
                </dt>
                <dd className="inline-flex items-center gap-1.5 font-semibold">
                  {config?.invoicingEnabled ? (
                    <>
                      <FileCheck2 className="w-3.5 h-3.5 text-status-ok" aria-hidden="true" />
                      <span className="text-status-ok">
                        {locale === 'es' ? 'Activa' : 'Active'}
                      </span>
                    </>
                  ) : (
                    <span className="text-ink-muted">
                      {locale === 'es' ? 'Inactiva' : 'Inactive'}
                    </span>
                  )}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">VERI*FACTU / AEAT</dt>
                <dd className="font-semibold text-ink-muted">
                  {locale === 'es' ? 'Desactivado (Fase 01)' : 'Disabled (Phase 01)'}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-[11px] text-ink-muted leading-relaxed">
              {locale === 'es'
                ? 'La firma electrónica, encadenamiento de hashes, códigos QR de factura y el envío a la AEAT están desactivados intencionadamente en Fase 01. Consulta docs/VERIFACTU-READINESS.md.'
                : 'Electronic signing, hash chaining, invoice QR codes, and AEAT transmission are deliberately disabled in Phase 01. See docs/VERIFACTU-READINESS.md.'}
            </p>
          </Card>

          <Card
            title={locale === 'es' ? 'Historial de Cambios Fiscales' : 'Tax Configuration Audit Trail'}
            subtitle={
              locale === 'es'
                ? 'Registro inmutable de cambios en régimen, categorías y excepciones'
                : 'Immutable log of regime, category, and product tax override changes'
            }
          >
            {history.length === 0 ? (
              <p className="text-xs text-ink-muted flex items-center gap-2">
                <History className="w-4 h-4" aria-hidden="true" />
                {locale === 'es'
                  ? 'Todavía no se han registrado cambios fiscales.'
                  : 'No tax configuration changes recorded yet.'}
              </p>
            ) : (
              <ul className="divide-y divide-line max-h-80 overflow-y-auto pr-1 text-xs">
                {history.map((item) => (
                  <li key={item.id} className="py-2.5 first:pt-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink">{item.changeType}</span>
                      <span className="font-mono text-[11px] text-ink-muted">
                        {formatDateTime(item.createdAt, locale)}
                      </span>
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      {item.actorEmail || 'system'} ({item.actorRole || 'owner'})
                    </div>
                    {item.reason ? (
                      <p className="text-[11px] text-ink leading-snug">{item.reason}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

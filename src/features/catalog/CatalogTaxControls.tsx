import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Scale,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime } from '../../shared/format.ts';
import type {
  CategoryTaxSummaryRecord,
  ProductTaxOverrideRecord,
  TaxTreatment,
  TaxVerificationStatus,
} from '../../shared/types.ts';
import { Button } from '../../components/ui/Button.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return '—';
  return `${(bps / 100).toFixed(2).replace(/\.00$/, '')}%`;
}

function parsePctToBps(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const num = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  return Math.round(num * 100);
}

function treatmentLabel(treatment: TaxTreatment, locale: 'es' | 'en'): string {
  switch (treatment) {
    case 'standard':
      return locale === 'es' ? 'General (21%)' : 'Standard';
    case 'reduced':
      return locale === 'es' ? 'Reducido (10%)' : 'Reduced';
    case 'super_reduced':
      return locale === 'es' ? 'Superreducido (4%)' : 'Super-reduced';
    case 'other_rate':
      return locale === 'es' ? 'Otro tipo legal' : 'Other legal rate';
    case 'zero_rated':
      return locale === 'es' ? 'Tipo 0%' : 'Zero-rated (0%)';
    case 'exempt':
      return locale === 'es' ? 'Exento' : 'Exempt';
    default:
      return locale === 'es' ? 'Sin clasificar' : 'Unclassified';
  }
}

function isRatedTreatment(treatment: TaxTreatment): boolean {
  return (
    treatment === 'standard' ||
    treatment === 'reduced' ||
    treatment === 'super_reduced' ||
    treatment === 'other_rate'
  );
}

interface CategoryTaxSectionProps {
  onCategoriesUpdated: () => Promise<void>;
}

export function CategoryTaxSection({ onCategoriesUpdated }: CategoryTaxSectionProps) {
  const { locale } = useI18n();
  const { getToken, handleApiAuthError } = useAuth();

  const [rows, setRows] = useState<CategoryTaxSummaryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const [taxTreatment, setTaxTreatment] = useState<TaxTreatment>('standard');
  const [vatRatePct, setVatRatePct] = useState('');
  const [recargoRatePct, setRecargoRatePct] = useState('');
  const [taxVerificationStatus, setTaxVerificationStatus] =
    useState<TaxVerificationStatus>('unverified');
  const [reason, setReason] = useState('');

  const loadSummaries = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const list = await apiClient.listTaxCategories(token);
      setRows(list);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar la configuración fiscal de categorías.',
            en: 'Could not load category tax configuration.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [getToken, handleApiAuthError, locale]);

  useEffect(() => {
    void loadSummaries();
  }, [loadSummaries]);

  const startEdit = (row: CategoryTaxSummaryRecord) => {
    setEditingId(row.id);
    setTaxTreatment(row.taxTreatment);
    setVatRatePct(row.vatRateBps !== null ? String(row.vatRateBps / 100) : '');
    setRecargoRatePct(row.recargoRateBps !== null ? String(row.recargoRateBps / 100) : '');
    setTaxVerificationStatus(row.taxVerificationStatus);
    setReason('');
    setNotice(null);
  };

  const handleSeedDefaults = async () => {
    setSeeding(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await apiClient.seedInitialSpanishCategories(token);
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? `Categorías iniciales creadas: ${res.createdCount} (todas sin verificar hasta confirmación del gestor).`
            : `Initial categories created: ${res.createdCount} (all unverified pending advisor confirmation).`,
      });
      await loadSummaries();
      await onCategoriesUpdated();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudieron crear las categorías iniciales.',
            en: 'Could not seed initial categories.',
          }),
        });
      }
    } finally {
      setSeeding(false);
    }
  };

  const handleSave = async (categoryId: number) => {
    const parsedVat = isRatedTreatment(taxTreatment)
      ? parsePctToBps(vatRatePct)
      : taxTreatment === 'zero_rated' || taxTreatment === 'exempt'
        ? 0
        : null;
    const parsedRecargo = parsePctToBps(recargoRatePct);

    if (isRatedTreatment(taxTreatment) && parsedVat === null) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Introduce un tipo de IVA válido (0–100%, p. ej. 4, 10 o 21).'
            : 'Enter a valid VAT rate (0–100%, e.g., 4, 10, or 21).',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.updateCategoryTaxConfig(token, categoryId, {
        taxTreatment,
        vatRateBps: parsedVat,
        recargoRateBps: parsedRecargo,
        taxVerificationStatus,
        reason: reason.trim() || undefined,
      });
      setEditingId(null);
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? 'Clasificación fiscal de la categoría actualizada.'
            : 'Category tax classification updated.',
      });
      await loadSummaries();
      await onCategoriesUpdated();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo actualizar el IVA de la categoría.',
            en: 'Could not update category VAT.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border-t border-line pt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-brand" />
          <h4 className="text-xs font-semibold text-ink uppercase tracking-wide">
            {locale === 'es'
              ? 'IVA y Recargo de Equivalencia por Categoría (España)'
              : 'Spanish Category-Level VAT & Recargo de Equivalencia'}
          </h4>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={<Sparkles className="w-3.5 h-3.5" />}
          disabled={seeding}
          onClick={() => void handleSeedDefaults()}
        >
          {locale === 'es'
            ? 'Crear 7 categorías iniciales (sin verificar)'
            : 'Seed 7 initial Spanish categories'}
        </Button>
      </div>

      <p className="text-[11px] text-ink-muted">
        {locale === 'es'
          ? 'Los productos heredan el IVA de su categoría salvo que tengan una excepción individual. Las categorías sin verificar nunca aplican 21% automáticamente.'
          : 'Products inherit VAT from their category unless an individual product override exists. Unverified categories never default to 21%.'}
      </p>

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {loading && rows.length === 0 ? (
        <p className="text-xs text-ink-muted">
          {locale === 'es' ? 'Cargando resumen fiscal...' : 'Loading tax summary...'}
        </p>
      ) : (
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {rows.map((row) => {
            const isEditing = editingId === row.id;
            return (
              <div
                key={row.id}
                className="rounded-[10px] border border-line bg-surface-subtle p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-ink">{row.name}</span>
                      {row.taxVerificationStatus === 'verified' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-status-ok">
                          <CheckCircle2 className="w-3 h-3" />
                          {locale === 'es' ? 'Verificada' : 'Verified'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-status-warn">
                          <AlertTriangle className="w-3 h-3" />
                          {locale === 'es' ? 'Sin verificar' : 'Unverified'}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-ink-muted mt-0.5 font-mono rf-tabular">
                      {treatmentLabel(row.taxTreatment, locale)} · IVA {formatBps(row.vatRateBps)} ·
                      RE {formatBps(row.recargoRateBps)} · {row.productCount} prod.
                      {row.overrideProductCount > 0
                        ? ` (${row.overrideProductCount} ${locale === 'es' ? 'excepciones' : 'overrides'})`
                        : ''}
                    </p>
                    {row.taxUpdatedAt ? (
                      <p className="text-[10px] text-ink-muted">
                        {locale === 'es' ? 'Actualizado:' : 'Updated:'}{' '}
                        {formatDateTime(row.taxUpdatedAt, locale)}
                        {row.taxUpdatedByEmail ? ` · ${row.taxUpdatedByEmail}` : ''}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<Edit3 className="w-3.5 h-3.5" />}
                    onClick={() => (isEditing ? setEditingId(null) : startEdit(row))}
                  >
                    {isEditing
                      ? locale === 'es'
                        ? 'Cerrar'
                        : 'Close'
                      : locale === 'es'
                        ? 'Configurar IVA'
                        : 'Configure VAT'}
                  </Button>
                </div>

                {isEditing ? (
                  <div className="pt-2 border-t border-line space-y-2.5 bg-surface rounded-[8px] p-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <label className="space-y-1 text-[11px] font-medium text-ink-muted">
                        <span>{locale === 'es' ? 'Tratamiento' : 'Treatment'}</span>
                        <select
                          value={taxTreatment}
                          onChange={(e) => setTaxTreatment(e.target.value as TaxTreatment)}
                          className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
                        >
                          <option value="unclassified">
                            {locale === 'es' ? 'Sin clasificar' : 'Unclassified'}
                          </option>
                          <option value="standard">
                            {locale === 'es' ? 'General (21%)' : 'Standard'}
                          </option>
                          <option value="reduced">
                            {locale === 'es' ? 'Reducido (10%)' : 'Reduced'}
                          </option>
                          <option value="super_reduced">
                            {locale === 'es' ? 'Superreducido (4%)' : 'Super-reduced'}
                          </option>
                          <option value="other_rate">
                            {locale === 'es' ? 'Otro tipo legal' : 'Other legal rate'}
                          </option>
                          <option value="zero_rated">
                            {locale === 'es' ? 'Tipo 0%' : 'Zero-rated'}
                          </option>
                          <option value="exempt">{locale === 'es' ? 'Exento' : 'Exempt'}</option>
                        </select>
                      </label>
                      <label className="space-y-1 text-[11px] font-medium text-ink-muted">
                        <span>{locale === 'es' ? 'IVA (%)' : 'VAT (%)'}</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="4 / 10 / 21"
                          value={vatRatePct}
                          onChange={(e) => setVatRatePct(e.target.value)}
                          disabled={!isRatedTreatment(taxTreatment)}
                          className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink disabled:opacity-50"
                        />
                      </label>
                      <label className="space-y-1 text-[11px] font-medium text-ink-muted">
                        <span>{locale === 'es' ? 'Recargo Eq. (%)' : 'Recargo (%)'}</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="0.5 / 1.4 / 5.2"
                          value={recargoRatePct}
                          onChange={(e) => setRecargoRatePct(e.target.value)}
                          className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1 text-[11px] font-medium text-ink-muted">
                        <span>{locale === 'es' ? 'Verificación' : 'Verification status'}</span>
                        <select
                          value={taxVerificationStatus}
                          onChange={(e) =>
                            setTaxVerificationStatus(e.target.value as TaxVerificationStatus)
                          }
                          className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
                        >
                          <option value="unverified">
                            {locale === 'es' ? 'Sin verificar' : 'Unverified'}
                          </option>
                          <option value="verified">
                            {locale === 'es'
                              ? 'Verificada (confirmada con gestor)'
                              : 'Verified (advisor confirmed)'}
                          </option>
                        </select>
                      </label>
                      <label className="space-y-1 text-[11px] font-medium text-ink-muted">
                        <span>{locale === 'es' ? 'Motivo del cambio' : 'Audit reason'}</span>
                        <input
                          type="text"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          placeholder={
                            locale === 'es'
                              ? 'Ej. Confirmado por gestoría'
                              : 'e.g. Confirmed by Spanish gestoría'
                          }
                          className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
                        />
                      </label>
                    </div>

                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditingId(null)}
                      >
                        {locale === 'es' ? 'Cancelar' : 'Cancel'}
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={saving}
                        onClick={() => void handleSave(row.id)}
                      >
                        {locale === 'es' ? 'Guardar IVA de categoría' : 'Save category VAT'}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ProductTaxOverrideSectionProps {
  productId: number;
  categoryName: string;
}

export function ProductTaxOverrideSection({
  productId,
  categoryName,
}: ProductTaxOverrideSectionProps) {
  const { locale } = useI18n();
  const { getToken, handleApiAuthError } = useAuth();

  const [override, setOverride] = useState<ProductTaxOverrideRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const [taxTreatment, setTaxTreatment] = useState<TaxTreatment>('standard');
  const [vatRatePct, setVatRatePct] = useState('');
  const [recargoRatePct, setRecargoRatePct] = useState('');
  const [verificationStatus, setVerificationStatus] =
    useState<TaxVerificationStatus>('unverified');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [reason, setReason] = useState('');

  const loadOverride = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const list = await apiClient.listProductTaxOverrides(token);
      const found = list.find((o) => o.productId === productId) ?? null;
      setOverride(found);
      if (found) {
        setTaxTreatment(found.taxTreatment);
        setVatRatePct(found.vatRateBps !== null ? String(found.vatRateBps / 100) : '');
        setRecargoRatePct(found.recargoRateBps !== null ? String(found.recargoRateBps / 100) : '');
        setVerificationStatus(found.verificationStatus);
        setEffectiveFrom(found.effectiveFrom ? found.effectiveFrom.slice(0, 10) : '');
        setEffectiveTo(found.effectiveTo ? found.effectiveTo.slice(0, 10) : '');
        setReason(found.reason ?? '');
      }
    } catch (error) {
      handleApiAuthError(error);
    } finally {
      setLoading(false);
    }
  }, [getToken, handleApiAuthError, productId]);

  useEffect(() => {
    void loadOverride();
  }, [loadOverride]);

  const handleSaveOverride = async () => {
    const parsedVat = isRatedTreatment(taxTreatment)
      ? parsePctToBps(vatRatePct)
      : taxTreatment === 'zero_rated' || taxTreatment === 'exempt'
        ? 0
        : null;
    const parsedRecargo = parsePctToBps(recargoRatePct);

    if (isRatedTreatment(taxTreatment) && parsedVat === null) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? 'Introduce un IVA válido (0–100%).'
            : 'Enter a valid VAT rate (0–100%).',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      const saved = await apiClient.upsertProductTaxOverride(token, productId, {
        taxTreatment,
        vatRateBps: parsedVat,
        recargoRateBps: parsedRecargo,
        verificationStatus,
        effectiveFrom: effectiveFrom ? new Date(`${effectiveFrom}T00:00:00.000Z`).toISOString() : null,
        effectiveTo: effectiveTo ? new Date(`${effectiveTo}T23:59:59.999Z`).toISOString() : null,
        reason: reason.trim() || 'Product-level Spanish VAT exception',
      });
      setOverride(saved);
      setExpanded(false);
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? 'Excepción fiscal del producto guardada.'
            : 'Product tax override saved.',
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo guardar la excepción fiscal.',
            en: 'Could not save product tax override.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveOverride = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.deleteProductTaxOverride(token, productId);
      setOverride(null);
      setExpanded(false);
      setNotice({
        tone: 'success',
        message:
          locale === 'es'
            ? 'Excepción eliminada. El producto hereda el IVA de su categoría.'
            : 'Override removed. Product now inherits its category VAT.',
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo eliminar la excepción fiscal.',
            en: 'Could not remove product tax override.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-[12px] border border-line bg-surface-subtle p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="w-4 h-4 text-brand" />
          <div>
            <p className="text-xs font-semibold text-ink">
              {locale === 'es'
                ? 'Clasificación IVA del Producto (España)'
                : 'Product Spanish VAT Classification'}
            </p>
            <p className="text-[11px] text-ink-muted">
              {loading
                ? locale === 'es'
                  ? 'Consultando...'
                  : 'Loading...'
                : override
                  ? `${locale === 'es' ? 'Excepción individual:' : 'Individual override:'} ${treatmentLabel(override.taxTreatment, locale)} · IVA ${formatBps(override.vatRateBps)} · RE ${formatBps(override.recargoRateBps)} (${override.verificationStatus === 'verified' ? (locale === 'es' ? 'Verificado' : 'Verified') : locale === 'es' ? 'Sin verificar' : 'Unverified'})`
                  : locale === 'es'
                    ? `Hereda la clasificación IVA de la categoría "${categoryName || '—'}".`
                    : `Inherits VAT classification from category "${categoryName || '—'}".`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {override ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              icon={<Trash2 className="w-3.5 h-3.5 text-status-danger" />}
              onClick={() => void handleRemoveOverride()}
            >
              {locale === 'es' ? 'Quitar excepción' : 'Remove override'}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded
              ? locale === 'es'
                ? 'Ocultar'
                : 'Hide'
              : override
                ? locale === 'es'
                  ? 'Editar excepción'
                  : 'Edit override'
                : locale === 'es'
                  ? 'Añadir excepción IVA'
                  : 'Add VAT override'}
          </Button>
        </div>
      </div>

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {expanded ? (
        <div className="rounded-[10px] border border-line bg-surface p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'Tratamiento' : 'Treatment'}</span>
              <select
                value={taxTreatment}
                onChange={(e) => setTaxTreatment(e.target.value as TaxTreatment)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
              >
                <option value="standard">{locale === 'es' ? 'General (21%)' : 'Standard'}</option>
                <option value="reduced">{locale === 'es' ? 'Reducido (10%)' : 'Reduced'}</option>
                <option value="super_reduced">
                  {locale === 'es' ? 'Superreducido (4%)' : 'Super-reduced'}
                </option>
                <option value="other_rate">
                  {locale === 'es' ? 'Otro tipo legal' : 'Other legal rate'}
                </option>
                <option value="zero_rated">{locale === 'es' ? 'Tipo 0%' : 'Zero-rated'}</option>
                <option value="exempt">{locale === 'es' ? 'Exento' : 'Exempt'}</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'IVA (%)' : 'VAT (%)'}</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="4 / 10 / 21"
                value={vatRatePct}
                onChange={(e) => setVatRatePct(e.target.value)}
                disabled={!isRatedTreatment(taxTreatment)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink disabled:opacity-50"
              />
            </label>
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'Recargo Eq. (%)' : 'Recargo (%)'}</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="0.5 / 1.4 / 5.2"
                value={recargoRatePct}
                onChange={(e) => setRecargoRatePct(e.target.value)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'Verificación' : 'Verification'}</span>
              <select
                value={verificationStatus}
                onChange={(e) => setVerificationStatus(e.target.value as TaxVerificationStatus)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
              >
                <option value="unverified">
                  {locale === 'es' ? 'Sin verificar' : 'Unverified'}
                </option>
                <option value="verified">{locale === 'es' ? 'Verificado' : 'Verified'}</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'Vigente desde (opc.)' : 'Effective from (opt.)'}</span>
              <input
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink"
              />
            </label>
            <label className="space-y-1 text-[11px] font-medium text-ink-muted">
              <span>{locale === 'es' ? 'Vigente hasta (opc.)' : 'Effective to (opt.)'}</span>
              <input
                type="date"
                value={effectiveTo}
                onChange={(e) => setEffectiveTo(e.target.value)}
                className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs font-mono text-ink"
              />
            </label>
          </div>

          <label className="block space-y-1 text-[11px] font-medium text-ink-muted">
            <span>{locale === 'es' ? 'Motivo de la excepción' : 'Override reason'}</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                locale === 'es'
                  ? 'Ej. Bebida azucarada al 21% dentro de categoría 10%'
                  : 'e.g. Sugary beverage at 21% inside a 10% category'
              }
              className="w-full min-h-9 rounded-[8px] border border-line bg-surface-subtle px-2.5 text-xs text-ink"
            />
          </label>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpanded(false)}
            >
              {locale === 'es' ? 'Cancelar' : 'Cancel'}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={saving}
              onClick={() => void handleSaveOverride()}
            >
              {locale === 'es' ? 'Guardar excepción' : 'Save override'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Banknote, Percent, Receipt, RefreshCw, Scale, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatEurCents } from '../../shared/format.ts';
import type { SpanishTaxReportResponse } from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';

interface TaxReportPanelProps {
  dateFrom?: string;
  dateTo?: string;
}

export function TaxReportPanel({ dateFrom, dateTo }: TaxReportPanelProps) {
  const { locale } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();
  const canView = isAuthenticated && can('tax:reports');

  const [report, setReport] = useState<SpanishTaxReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const loadReport = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const data = await apiClient.getSpanishTaxReport(token, { dateFrom, dateTo });
      setReport(data);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar el informe fiscal de IVA.',
            en: 'Could not load Spanish VAT report.',
          }),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [canView, dateFrom, dateTo, getToken, handleApiAuthError, locale]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  if (!canView) {
    return (
      <Card title={locale === 'es' ? 'Informe Fiscal de IVA (España)' : 'Spanish VAT Report'}>
        <div className="rounded-[10px] bg-highlight border border-highlight-border px-4 py-3 text-xs text-highlight-ink">
          {locale === 'es'
            ? 'Solo el propietario (OWNER) puede consultar los informes de IVA.'
            : 'Only the shop OWNER can access Spanish VAT tax reports.'}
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

      {report ? (
        <>
          {/* Statutory Disclaimer Banner */}
          <div className="rounded-[12px] border border-highlight-border bg-highlight px-4 py-3 flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-highlight-ink shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 text-xs text-highlight-ink">
              <div className="font-bold">
                {locale === 'es'
                  ? `Régimen actual: ${report.regime} · IVA en caja: ${report.liveCheckoutTaxEnabled ? 'ACTIVO' : 'INACTIVO'} · Modelos AEAT automáticos: DESACTIVADOS`
                  : `Current regime: ${report.regime} · Live checkout VAT: ${report.liveCheckoutTaxEnabled ? 'ACTIVE' : 'INACTIVE'} · Automated Modelo filing: DISABLED`}
              </div>
              <p className="leading-relaxed">{report.statutoryDisclaimer}</p>
            </div>
          </div>

          {/* KPI Summary Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <KpiCard
              label={locale === 'es' ? 'Base imponible ventas' : 'Sales Taxable Base'}
              value={formatEurCents(report.summary.salesTaxableBaseCents, locale)}
              icon={<Banknote className="w-5 h-5" />}
              tone="brand"
              meta={
                locale === 'es'
                  ? `Base devoluciones: -${formatEurCents(report.summary.refundTaxableBaseCents, locale)}`
                  : `Refunded base: -${formatEurCents(report.summary.refundTaxableBaseCents, locale)}`
              }
            />
            <KpiCard
              label={locale === 'es' ? 'IVA repercutido (neto)' : 'Net Output VAT'}
              value={formatEurCents(report.summary.netOutputVatCents, locale)}
              icon={<Percent className="w-5 h-5" />}
              tone="accent"
              meta={
                locale === 'es'
                  ? `Devoluciones: -${formatEurCents(report.summary.refundOutputVatCents, locale)}`
                  : `Refund reversals: -${formatEurCents(report.summary.refundOutputVatCents, locale)}`
              }
            />
            <KpiCard
              label={locale === 'es' ? 'IVA compras proveedores' : 'Supplier VAT Paid'}
              value={formatEurCents(report.summary.supplierVatPaidCents, locale)}
              icon={<Receipt className="w-5 h-5" />}
              tone="neutral"
              meta={
                locale === 'es'
                  ? `Potencialmente deducible: ${formatEurCents(report.summary.potentiallyDeductibleInputVatCents, locale)}`
                  : `Potentially deductible: ${formatEurCents(report.summary.potentiallyDeductibleInputVatCents, locale)}`
              }
            />
            <KpiCard
              label={locale === 'es' ? 'Recargo de Equivalencia' : 'Recargo de Equivalencia'}
              value={formatEurCents(report.summary.supplierRecargoDeEquivalenciaCents, locale)}
              icon={<Scale className="w-5 h-5" />}
              tone={report.summary.unclassifiedProductsCount > 0 ? 'warn' : 'highlight'}
              meta={
                locale === 'es'
                  ? `${report.summary.unclassifiedProductsCount} productos sin clasificar`
                  : `${report.summary.unclassifiedProductsCount} unclassified products`
              }
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Breakdown by VAT Rate */}
            <Card
              title={locale === 'es' ? 'Desglose por tipo de IVA' : 'Breakdown by VAT Rate'}
              action={
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void loadReport()}
                  disabled={loading}
                  icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
                >
                  {locale === 'es' ? 'Actualizar' : 'Refresh'}
                </Button>
              }
            >
              {report.byVatRate.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  {locale === 'es'
                    ? 'No hay operaciones con desglose de IVA en este periodo.'
                    : 'No VAT-calculated operations in this period.'}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-line text-ink-muted">
                        <th className="py-2 pr-3 font-semibold">
                          {locale === 'es' ? 'Tratamiento / Tipo' : 'Treatment / Rate'}
                        </th>
                        <th className="py-2 pr-3 font-semibold text-right">
                          {locale === 'es' ? 'Base neta' : 'Net Base'}
                        </th>
                        <th className="py-2 pr-3 font-semibold text-right">
                          {locale === 'es' ? 'IVA Rep.' : 'Out VAT'}
                        </th>
                        <th className="py-2 font-semibold text-right">
                          {locale === 'es' ? 'IVA Prov.' : 'Sup VAT'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {report.byVatRate.map((bucket) => (
                        <tr key={`${bucket.taxTreatment}-${bucket.vatRateBps}`}>
                          <td className="py-2 pr-3 font-medium text-ink">
                            {bucket.taxTreatment} ({(bucket.vatRateBps / 100).toFixed(2)}%)
                          </td>
                          <td className="py-2 pr-3 text-right font-mono rf-tabular">
                            {formatEurCents(bucket.netTaxableBaseCents, locale)}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono rf-tabular">
                            {formatEurCents(bucket.netOutputVatCents, locale)}
                          </td>
                          <td className="py-2 text-right font-mono rf-tabular font-semibold">
                            {formatEurCents(bucket.supplierPurchaseVatCents, locale)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Quarterly Summary */}
            <Card
              title={
                locale === 'es' ? 'Resumen Trimestral y Mensual' : 'Quarterly & Monthly Summary'
              }
            >
              {report.quarterlySummaries.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  {locale === 'es'
                    ? 'Sin movimientos fiscales registrados en trimestres del rango.'
                    : 'No fiscal periods recorded in the selected date range.'}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-line text-ink-muted">
                        <th className="py-2 pr-3 font-semibold">
                          {locale === 'es' ? 'Periodo' : 'Period'}
                        </th>
                        <th className="py-2 pr-3 font-semibold text-right">
                          {locale === 'es' ? 'IVA Rep.' : 'Out VAT'}
                        </th>
                        <th className="py-2 pr-3 font-semibold text-right">
                          {locale === 'es' ? 'IVA Dev.' : 'Ref VAT'}
                        </th>
                        <th className="py-2 pr-3 font-semibold text-right">
                          {locale === 'es' ? 'IVA Prov.' : 'Sup VAT'}
                        </th>
                        <th className="py-2 font-semibold text-right">RE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {report.quarterlySummaries.map((q) => (
                        <tr key={q.periodKey}>
                          <td className="py-2 pr-3 font-mono font-semibold text-ink">
                            {q.periodKey}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono rf-tabular">
                            {formatEurCents(q.outputVatCents, locale)}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono rf-tabular">
                            {formatEurCents(q.refundVatCents, locale)}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono rf-tabular">
                            {formatEurCents(q.supplierPurchaseVatCents, locale)}
                          </td>
                          <td className="py-2 text-right font-mono rf-tabular">
                            {formatEurCents(q.recargoCents, locale)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          {/* Unclassified Products & Unverified Categories Audit */}
          <Card
            title={
              locale === 'es'
                ? `Control de Clasificación Fiscal (${report.unclassifiedProducts.length} productos sin verificar · ${report.unverifiedCategories.length} categorías pendientes)`
                : `Tax Classification Audit (${report.unclassifiedProducts.length} unverified products · ${report.unverifiedCategories.length} unverified categories)`
            }
          >
            {report.unclassifiedProducts.length === 0 &&
            report.unverifiedCategories.length === 0 ? (
              <p className="text-xs text-status-ok font-medium">
                {locale === 'es'
                  ? 'Todas las categorías y productos activos tienen clasificación fiscal verificada.'
                  : 'All active categories and products have verified Spanish VAT classifications.'}
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-2">
                  <div className="font-semibold text-ink flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-status-warn" aria-hidden="true" />
                    {locale === 'es' ? 'Categorías sin verificar' : 'Unverified Categories'}
                  </div>
                  {report.unverifiedCategories.length === 0 ? (
                    <p className="text-ink-muted">—</p>
                  ) : (
                    <ul className="divide-y divide-line border border-line rounded-[8px] px-3 py-1 max-h-48 overflow-y-auto">
                      {report.unverifiedCategories.map((c) => (
                        <li key={c.id} className="py-1.5 flex items-center justify-between">
                          <span className="font-medium text-ink">{c.name}</span>
                          <span className="font-mono text-[11px] text-ink-muted">
                            {c.productCount} {locale === 'es' ? 'prod.' : 'prod.'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-ink flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-status-warn" aria-hidden="true" />
                    {locale === 'es' ? 'Productos sin clasificar' : 'Unclassified Products'}
                  </div>
                  {report.unclassifiedProducts.length === 0 ? (
                    <p className="text-ink-muted">—</p>
                  ) : (
                    <ul className="divide-y divide-line border border-line rounded-[8px] px-3 py-1 max-h-48 overflow-y-auto">
                      {report.unclassifiedProducts.slice(0, 20).map((p) => (
                        <li
                          key={p.productId}
                          className="py-1.5 flex items-center justify-between gap-2"
                        >
                          <span className="font-medium text-ink truncate">
                            {p.name}{' '}
                            <span className="font-mono text-[11px] text-ink-muted">({p.sku})</span>
                          </span>
                          <span className="text-[11px] text-ink-muted shrink-0">{p.category}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </Card>
        </>
      ) : (
        <Card title={locale === 'es' ? 'Informe Fiscal de IVA' : 'Spanish VAT Report'}>
          <p className="text-xs text-ink-muted">
            {loading
              ? locale === 'es'
                ? 'Cargando informe fiscal...'
                : 'Loading Spanish VAT report...'
              : locale === 'es'
                ? 'Sin datos fiscales disponibles.'
                : 'No tax report data available.'}
          </p>
        </Card>
      )}
    </div>
  );
}

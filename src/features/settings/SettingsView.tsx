import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  KeyRound,
  Palette,
  Receipt,
  RefreshCw,
  Save,
  ShieldCheck,
  Store,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatDateTime, formatEurCents } from '../../shared/format.ts';
import type { SupportedLocale } from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';
import { DesignSystemView } from '../design-system/DesignSystemView.tsx';
import { HardwareDevicesPanel } from './HardwareDevicesPanel.tsx';
import { TaxSettingsPanel } from './TaxSettingsPanel.tsx';

export type SettingsTab = 'general' | 'tax' | 'hardware' | 'design-system';

interface SettingsViewProps {
  cachedProductsCount: number;
  initialTab?: SettingsTab;
  onSyncCompleted: () => Promise<void>;
  onCacheCleared: () => void;
}

export function SettingsView({
  cachedProductsCount,
  initialTab = 'general',
  onSyncCompleted,
  onCacheCleared,
}: SettingsViewProps) {
  const { locale, setLocale, t } = useI18n();
  const {
    isAuthenticated,
    staff,
    shop,
    can,
    getToken,
    refreshProfile,
    handleApiAuthError,
    setShopLocal,
  } = useAuth();
  const {
    isOnline,
    driverName,
    syncStatus,
    lastSyncedAt,
    deviceIdentity,
    queue,
    offlineCashSales,
    conflicts,
    recoveredInFlightCount,
    isSyncing,
    flushQueue,
    retryQueueItem,
    discardDeadLetterItem,
    resolveConflict,
    clearCache,
  } = useOffline();

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);
  const [name, setName] = useState(shop?.name ?? 'RetailFlow Shop');
  const [addressLine, setAddressLine] = useState(shop?.addressLine ?? '');
  const [city, setCity] = useState(shop?.city ?? '');
  const [postalCode, setPostalCode] = useState(shop?.postalCode ?? '');
  const [defaultLocale, setDefaultLocale] = useState<SupportedLocale>(
    shop?.defaultLocale ?? locale
  );
  const [receiptFooter, setReceiptFooter] = useState(shop?.receiptFooter ?? '');
  const [saving, setSaving] = useState(false);

  // Authenticated password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const canUpdateShop = !isAuthenticated || can('shop:update');

  useEffect(() => {
    if (!shop) return;
    setName(shop.name);
    setAddressLine(shop.addressLine);
    setCity(shop.city);
    setPostalCode(shop.postalCode);
    setDefaultLocale(shop.defaultLocale);
    setReceiptFooter(shop.receiptFooter);
  }, [shop]);

  const handleSaveShop = async (event: FormEvent) => {
    event.preventDefault();
    if (!canUpdateShop) return;
    setSaving(true);
    try {
      const token = isAuthenticated && isOnline ? await getToken() : null;
      if (token) {
        const updated = await apiClient.updateShop(token, {
          name: name.trim(),
          addressLine: addressLine.trim(),
          city: city.trim(),
          postalCode: postalCode.trim(),
          defaultLocale,
          receiptFooter: receiptFooter.trim(),
        });
        setShopLocal(updated);
      } else {
        const now = new Date().toISOString();
        setShopLocal({
          id: shop?.id ?? 1,
          name: name.trim(),
          addressLine: addressLine.trim(),
          city: city.trim(),
          postalCode: postalCode.trim(),
          countryCode: 'ES',
          currencyCode: 'EUR',
          defaultLocale,
          receiptFooter: receiptFooter.trim(),
          fiscalConfigReserved: null,
          createdAt: shop?.createdAt ?? now,
          updatedAt: now,
        });
      }
      setLocale(defaultLocale);
      setNotice({ tone: 'success', message: t.settings.savedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudieron guardar los ajustes de la tienda.',
            en: 'Could not save shop settings.',
          }),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setNotice(null);
    if (newPassword !== confirmNewPassword) {
      setNotice({ tone: 'error', message: t.login.passwordMismatch });
      return;
    }
    const token = await getToken();
    if (!token) return;
    setSavingPassword(true);
    try {
      await apiClient.changePassword(token, {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      await refreshProfile();
      setNotice({ tone: 'success', message: t.settings.passwordUpdatedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cambiar la contraseña.',
            en: 'Could not change the password.',
          }),
        });
      }
    } finally {
      setSavingPassword(false);
    }
  };

  const handleSyncNow = async () => {
    if (queue.length === 0) {
      setNotice({ tone: 'info', message: t.settings.syncNothing });
      return;
    }
    const token = isAuthenticated && isOnline ? await getToken() : null;
    if (!token) {
      setNotice({ tone: 'info', message: t.settings.syncRequiresAuth });
      return;
    }
    const result = await flushQueue(token, { forceRetryDue: true });
    await onSyncCompleted();
    if (result.conflicts > 0) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? `${result.synced} sincronizados y ${result.conflicts} con cambios pendientes de revisar.`
            : `${result.synced} synced and ${result.conflicts} need your review.`,
      });
    } else if (result.failed > 0) {
      setNotice({
        tone: 'error',
        message:
          locale === 'es'
            ? `${result.synced} sincronizados y ${result.failed} no se pudieron enviar.`
            : `${result.synced} synced and ${result.failed} could not be sent.`,
      });
    } else {
      setNotice({ tone: 'success', message: t.settings.syncSuccess });
    }
  };

  const handleClearCache = async () => {
    await clearCache();
    onCacheCleared();
    setNotice({ tone: 'info', message: t.settings.cacheCleared });
  };

  const openConflicts = conflicts.filter((c) => c.status === 'open');
  const syncStatusLabel =
    syncStatus === 'syncing'
      ? t.settings.offlineStatusSyncing
      : syncStatus === 'synced'
        ? t.settings.offlineStatusSynced
        : syncStatus === 'offline'
          ? t.settings.offlineStatusOffline
          : syncStatus === 'conflict'
            ? t.settings.offlineStatusConflict
            : syncStatus === 'degraded'
              ? t.settings.offlineStatusDegraded
              : t.settings.offlineStatusIdle;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-ink tracking-tight leading-tight">
            {t.settings.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.settings.subtitle}</p>
        </div>

        <div
          role="tablist"
          aria-label={t.settings.title}
          className="inline-flex items-center p-1 rounded-[10px] bg-surface border border-line rf-card-shadow"
        >
          {(
            [
              { id: 'general' as const, label: t.settings.tabGeneral, icon: Store },
              ...(isAuthenticated && can('tax:manage')
                ? [
                    {
                      id: 'tax' as const,
                      label: locale === 'es' ? 'IVA y Fiscalidad' : 'Tax & VAT',
                      icon: Receipt,
                    },
                  ]
                : []),
              { id: 'hardware' as const, label: t.settings.tabHardware, icon: Cpu },
              { id: 'design-system' as const, label: t.settings.tabDesignSystem, icon: Palette },
            ]
          ).map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`relative min-h-10 px-3.5 rounded-[8px] text-xs font-semibold inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                  selected ? 'text-white' : 'text-ink-muted hover:text-brand'
                }`}
              >
                {selected ? (
                  <motion.span
                    layoutId="rf-settings-tab-pill"
                    transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                    className="absolute inset-0 rounded-[8px] bg-brand rf-brand-shadow"
                    aria-hidden="true"
                  />
                ) : null}
                <Icon className="relative z-10 w-4 h-4" aria-hidden="true" />
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {activeTab === 'design-system' ? (
        <DesignSystemView />
      ) : activeTab === 'tax' ? (
        <TaxSettingsPanel />
      ) : activeTab === 'hardware' ? (
        <HardwareDevicesPanel />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-6">
            <Card title={t.settings.shopProfileTitle}>
              {!canUpdateShop ? (
                <div className="mb-4 rounded-[10px] bg-highlight border border-highlight-border px-4 py-3 text-xs text-highlight-ink">
                  {t.settings.shopOwnerOnlyNote}
                </div>
              ) : null}

              <form onSubmit={(e) => void handleSaveShop(e)} className="space-y-4">
                <TextField
                  id="rf-shop-name"
                  label={t.settings.shopName}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={!canUpdateShop}
                  required
                />

                <TextField
                  id="rf-shop-address"
                  label={t.settings.addressLine}
                  value={addressLine}
                  onChange={(e) => setAddressLine(e.target.value)}
                  disabled={!canUpdateShop}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <TextField
                    id="rf-shop-city"
                    label={t.settings.city}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    disabled={!canUpdateShop}
                  />
                  <TextField
                    id="rf-shop-postal"
                    label={t.settings.postalCode}
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    disabled={!canUpdateShop}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <SelectField
                    id="rf-shop-locale"
                    label={t.settings.defaultLocale}
                    value={defaultLocale}
                    onChange={(e) => setDefaultLocale(e.target.value as SupportedLocale)}
                    disabled={!canUpdateShop}
                    options={[
                      { value: 'es', label: t.settings.localeSpanish },
                      { value: 'en', label: t.settings.localeEnglish },
                    ]}
                  />
                  <div className="space-y-1.5">
                    <span className="block text-sm font-medium text-ink">
                      {t.settings.currencyFixed}
                    </span>
                    <div className="min-h-11 rounded-[10px] border border-line bg-surface-subtle px-3.5 py-2.5 text-sm font-mono text-ink">
                      {t.settings.currencyFixedValue}
                    </div>
                  </div>
                </div>

                <TextField
                  id="rf-shop-footer"
                  label={t.settings.receiptFooter}
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  disabled={!canUpdateShop}
                />

                {canUpdateShop ? (
                  <div className="pt-2 flex justify-end">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={saving}
                      icon={<Save className="w-4 h-4" />}
                    >
                      {t.settings.saveSettings}
                    </Button>
                  </div>
                ) : null}
              </form>
            </Card>

            {/* Password Security Card */}
            {isAuthenticated ? (
              <Card
                title={t.settings.passwordSectionTitle}
                subtitle={t.settings.passwordSectionSubtitle}
              >
                {staff?.hasPassword ? (
                  <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4">
                    <TextField
                      id="rf-current-password"
                      label={t.settings.currentPasswordLabel}
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      autoComplete="current-password"
                      required
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <TextField
                        id="rf-new-password"
                        label={t.settings.newPasswordLabel}
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        hint={t.login.passwordHint}
                        autoComplete="new-password"
                        required
                      />
                      <TextField
                        id="rf-confirm-new-password"
                        label={t.settings.confirmNewPasswordLabel}
                        type="password"
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                        autoComplete="new-password"
                        required
                      />
                    </div>
                    <div className="pt-1 flex justify-end">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={savingPassword}
                        icon={<KeyRound className="w-4 h-4" />}
                      >
                        {t.settings.updatePasswordButton}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <p className="text-sm text-ink-muted leading-relaxed">
                    {t.settings.passwordUnavailableNote}
                  </p>
                )}
              </Card>
            ) : null}
          </div>

          <div className="lg:col-span-5 space-y-6">
            <Card
              title={t.settings.offlineSectionTitle}
              subtitle={t.settings.offlineSectionBody}
            >
              {recoveredInFlightCount > 0 ? (
                <div className="mb-4 rounded-[10px] bg-highlight border border-highlight-border px-3.5 py-2.5 text-xs text-highlight-ink">
                  {t.settings.offlineCrashRecoveredNote} ({recoveredInFlightCount})
                </div>
              ) : null}

              <dl className="divide-y divide-line text-sm mb-5">
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <dt className="text-ink-muted">{t.settings.offlineDriverLabel}</dt>
                  <dd className="text-xs font-semibold text-ink">
                    {driverName === 'sqlite'
                      ? locale === 'es'
                        ? 'Almacenamiento local'
                        : 'Local desktop storage'
                      : locale === 'es'
                        ? 'Almacenamiento del navegador'
                        : 'Local browser storage'}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <dt className="text-ink-muted">{t.settings.offlineDeviceIdLabel}</dt>
                  <dd className="font-mono text-xs text-ink truncate max-w-[190px]" title={deviceIdentity?.deviceId}>
                    {deviceIdentity?.deviceId ?? '—'}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <dt className="text-ink-muted">{t.settings.offlineSyncStatusLabel}</dt>
                  <dd className="text-xs font-semibold text-ink flex items-center gap-1.5">
                    {syncStatus === 'conflict' || syncStatus === 'degraded' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-status-warn" aria-hidden="true" />
                    ) : syncStatus === 'synced' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-status-ok" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                    )}
                    <span>{syncStatusLabel}</span>
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <dt className="text-ink-muted">{t.settings.offlineLastSyncedLabel}</dt>
                  <dd className="font-mono text-xs text-ink-muted rf-tabular">
                    {lastSyncedAt ? formatDateTime(lastSyncedAt, locale) : t.settings.offlineNeverSynced}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="text-ink-muted">{t.settings.cachedProducts}</dt>
                  <dd className="font-mono rf-tabular font-semibold text-ink">
                    {cachedProductsCount}
                  </dd>
                </div>
                <div className="py-2.5 flex items-center justify-between">
                  <dt className="text-ink-muted">{t.settings.queuedMutations}</dt>
                  <dd className="font-mono rf-tabular font-semibold text-ink">
                    {queue.length}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  disabled={isSyncing || !isOnline}
                  onClick={() => void handleSyncNow()}
                  icon={<RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />}
                >
                  {t.settings.syncNow}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void handleClearCache()}
                  icon={<Trash2 className="w-4 h-4" />}
                >
                  {t.settings.clearCache}
                </Button>
              </div>
            </Card>

            {/* Offline Cash Sales Ledger */}
            <Card title={`${t.settings.offlineSalesTitle} (${offlineCashSales.length})`}>
              {offlineCashSales.length === 0 ? (
                <p className="text-xs text-ink-muted">{t.settings.offlineSalesEmpty}</p>
              ) : (
                <ul className="divide-y divide-line max-h-60 overflow-y-auto pr-1 text-xs">
                  {offlineCashSales.slice(0, 12).map((sale) => (
                    <li key={sale.clientSaleUuid} className="py-2.5 first:pt-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-ink truncate">
                          {sale.serverSaleNumber ?? sale.localReceiptRef}
                        </span>
                        <span className="font-mono rf-tabular font-semibold text-ink">
                          {formatEurCents(sale.totalCents, locale)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span className="font-mono truncate">{sale.localReceiptRef}</span>
                        <span
                          className={`font-semibold ${
                            sale.syncStatus === 'synced'
                              ? 'text-status-ok'
                              : sale.syncStatus === 'conflict' || sale.syncStatus === 'failed'
                                ? 'text-status-warn'
                                : 'text-ink-muted'
                          }`}
                        >
                          {sale.syncStatus === 'synced'
                            ? locale === 'es'
                              ? 'Sincronizada'
                              : 'Synced'
                            : sale.syncStatus === 'conflict'
                              ? locale === 'es'
                                ? 'Revisión pendiente'
                                : 'Needs review'
                              : sale.syncStatus === 'failed'
                                ? locale === 'es'
                                  ? 'Error al sincronizar'
                                  : 'Sync failed'
                                : locale === 'es'
                                  ? 'Pendiente'
                                  : 'Pending'}
                        </span>
                      </div>
                      {sale.conflictWarning ? (
                        <p className="text-[11px] text-status-warn leading-snug">
                          {sale.conflictWarning}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {/* Explicit Sync Conflicts & Reconciliation */}
            {openConflicts.length > 0 ? (
              <Card title={`${t.settings.offlineConflictsTitle} (${openConflicts.length})`}>
                <ul className="divide-y divide-line space-y-3 text-xs">
                  {openConflicts.map((conflict) => (
                    <li key={conflict.id} className="pt-3 first:pt-0 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-status-warn">
                          {conflict.conflictCode === 'OFFLINE_SALE_RECONCILIATION_WARNING'
                            ? locale === 'es'
                              ? 'Diferencia en venta sin conexión'
                              : 'Offline sale difference'
                            : locale === 'es'
                              ? 'Revisión necesaria'
                              : 'Review needed'}
                        </span>
                        <span className="font-mono text-[11px] text-ink-muted">
                          {conflict.resourceRef}
                        </span>
                      </div>
                      <p className="text-ink leading-snug">{conflict.reason}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {conflict.conflictCode === 'OFFLINE_SALE_RECONCILIATION_WARNING' ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              void resolveConflict(
                                conflict.id,
                                'resolved_acknowledged',
                                'Operator acknowledged stock/price variance.'
                              )
                            }
                          >
                            {t.settings.offlineConflictAcknowledge}
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void resolveConflict(
                                  conflict.id,
                                  'resolved_keep_server',
                                  'Operator kept authoritative server record.'
                                )
                              }
                            >
                              {t.settings.offlineConflictKeepServer}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                void resolveConflict(
                                  conflict.id,
                                  'resolved_retried',
                                  'Operator queued manual retry.'
                                )
                              }
                            >
                              {t.settings.offlineConflictRetry}
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            {/* Durable Sync Queue Inspection (with backoff/dead-letter controls) */}
            {queue.length > 0 ? (
              <Card title={`${t.settings.offlineQueueDetailsTitle} (${queue.length})`}>
                <ul className="divide-y divide-line max-h-64 overflow-y-auto pr-1 text-xs">
                  {queue.map((item) => (
                    <li key={item.id} className="py-2.5 first:pt-0 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {item.entity === 'sale'
                            ? locale === 'es'
                              ? 'Venta'
                              : 'Sale'
                            : item.entity === 'product'
                              ? locale === 'es'
                                ? 'Producto'
                                : 'Product'
                              : locale === 'es'
                                ? 'Cambio pendiente'
                                : 'Pending change'}
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${
                            item.status === 'dead_letter'
                              ? 'text-status-danger'
                              : item.status === 'failed' || item.status === 'conflict'
                                ? 'text-status-warn'
                                : 'text-ink-muted'
                          }`}
                        >
                          {item.status === 'dead_letter'
                            ? locale === 'es'
                              ? 'Requiere atención'
                              : 'Needs attention'
                            : item.status === 'failed'
                              ? locale === 'es'
                                ? 'Reintentando'
                                : 'Retrying'
                              : item.status === 'conflict'
                                ? t.settings.offlineStatusConflict
                                : locale === 'es'
                                  ? 'En espera'
                                  : 'Waiting'}
                        </span>
                      </div>
                      {item.lastError ? (
                        <p className="text-[11px] text-ink-muted leading-snug">
                          {formatUserError(new Error(item.lastError), locale, {
                            es: 'Pendiente de reintento al recuperar la conexión.',
                            en: 'Will retry once connection is available.',
                          })}
                        </p>
                      ) : null}
                      {item.nextRetryAt ? (
                        <p className="text-[11px] text-ink-muted">
                          {locale === 'es' ? 'Próximo intento: ' : 'Next try: '}
                          <span className="font-mono rf-tabular">
                            {formatDateTime(item.nextRetryAt, locale)}
                          </span>
                        </p>
                      ) : null}
                      {item.status === 'failed' || item.status === 'dead_letter' ? (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void retryQueueItem(item.id)}
                          >
                            {t.settings.offlineQueueRetry}
                          </Button>
                          {item.status === 'dead_letter' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void discardDeadLetterItem(item.id)}
                            >
                              {t.settings.offlineQueueDiscard}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

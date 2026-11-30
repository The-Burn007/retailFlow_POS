import { AlertTriangle, LogIn, LogOut, Menu, Plus, RefreshCw, ScanBarcode, WifiOff } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import type { StaffRole } from '../../shared/types.ts';
import { Button } from '../ui/Button.tsx';
import type { NavSection } from './Sidebar.tsx';

interface TopBarProps {
  activeSection: NavSection;
  onOpenMobileMenu: () => void;
  onQuickAddProduct: () => void;
  onOpenPos: () => void;
  onOpenLoginScreen: () => void;
  onOpenOfflineSettings?: () => void;
}

export function TopBar({
  activeSection,
  onOpenMobileMenu,
  onQuickAddProduct,
  onOpenPos,
  onOpenLoginScreen,
  onOpenOfflineSettings,
}: TopBarProps) {
  const { locale, setLocale, t } = useI18n();
  const { isAuthenticated, firebaseUser, staff, sessionInfo, can, logout } = useAuth();
  const { isOnline, isSyncing, pendingCount, failedCount, deadLetterCount, conflictCount } =
    useOffline();
  const totalQueued = pendingCount + failedCount + deadLetterCount;

  const sectionLabels: Record<NavSection, string> = {
    dashboard: t.nav.dashboard,
    pos: t.nav.pos,
    products: t.nav.products,
    inventory: t.nav.inventory,
    sales: t.nav.sales,
    customers: t.nav.customers,
    suppliers: t.nav.suppliers,
    staff: t.nav.staff,
    cash: t.nav.cash,
    reports: t.nav.reports,
    settings: t.nav.settings,
  };

  const roleLabels: Record<StaffRole, string> = {
    owner: t.auth.roleOwner,
    manager: t.auth.roleManager,
    cashier: t.auth.roleCashier,
  };

  const canQuickAddProduct = !isAuthenticated || can('products:write');

  const formattedExpiry = sessionInfo?.expiresAt
    ? new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(sessionInfo.expiresAt))
    : null;

  return (
    <header className="h-16 bg-surface border-b border-line px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-20">
      {/* Left: Mobile Drawer Toggle + Breadcrumb */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label={t.nav.openMenu}
          className="md:hidden min-w-11 min-h-11 rounded-[10px] flex items-center justify-center text-ink hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <p className="font-heading text-sm sm:text-base font-semibold text-ink truncate">
            {sectionLabels[activeSection]}
          </p>
        </div>
      </div>

      {/* Right: Offline state (only when relevant), ES/EN switch, Login/Account, Primary Action */}
      <div className="flex items-center gap-2 shrink-0">
        {(!isOnline || isSyncing || totalQueued > 0 || conflictCount > 0) && (
          <button
            type="button"
            onClick={onOpenOfflineSettings}
            className="hidden xl:flex items-center gap-1.5 text-xs font-medium text-highlight-ink bg-highlight border border-highlight-border px-3 min-h-9 rounded-[10px] whitespace-nowrap hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {!isOnline ? (
              <WifiOff className="w-3.5 h-3.5" aria-hidden="true" />
            ) : isSyncing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : conflictCount > 0 ? (
              <AlertTriangle className="w-3.5 h-3.5 text-status-warn" aria-hidden="true" />
            ) : null}
            <span>
              {!isOnline ? t.topbar.offlineMode : isSyncing ? t.settings.offlineStatusSyncing : ''}
              {(!isOnline || isSyncing) && (totalQueued > 0 || conflictCount > 0) ? ' · ' : ''}
              {totalQueued > 0 ? `${totalQueued} ${t.topbar.pendingSync}` : ''}
              {totalQueued > 0 && conflictCount > 0 ? ' · ' : ''}
              {conflictCount > 0 ? `${conflictCount} ${t.settings.offlineStatusConflict}` : ''}
            </span>
          </button>
        )}

        {/* Bilingual ES / EN segmented toggle */}
        <div
          role="group"
          aria-label="Language"
          className="inline-flex items-center p-0.5 rounded-[10px] bg-surface-subtle border border-line"
        >
          <button
            type="button"
            onClick={() => setLocale('es')}
            aria-pressed={locale === 'es'}
            className={`min-h-10 min-w-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              locale === 'es'
                ? 'bg-surface text-ink border border-line'
                : 'text-ink-muted hover:text-ink border border-transparent'
            }`}
          >
            ES
          </button>
          <button
            type="button"
            onClick={() => setLocale('en')}
            aria-pressed={locale === 'en'}
            className={`min-h-10 min-w-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              locale === 'en'
                ? 'bg-surface text-ink border border-line'
                : 'text-ink-muted hover:text-ink border border-transparent'
            }`}
          >
            EN
          </button>
        </div>

        {/* Account / Login Screen */}
        {isAuthenticated && staff ? (
          <div className="flex items-center gap-2">
            <div className="hidden lg:flex flex-col items-end leading-tight max-w-[170px]">
              <span className="text-xs font-semibold text-ink truncate max-w-full">
                {staff.displayName ?? firebaseUser?.email}
              </span>
              <span className="text-[11px] text-ink-muted truncate max-w-full rf-tabular">
                {roleLabels[staff.role]}
                {formattedExpiry ? ` · ${t.topbar.sessionActiveUntil} ${formattedExpiry}` : ''}
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void logout();
                onOpenLoginScreen();
              }}
              aria-label={t.topbar.signOut}
              icon={<LogOut className="w-4 h-4" />}
            >
              <span className="hidden sm:inline">{t.topbar.signOut}</span>
            </Button>
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={onOpenLoginScreen}
            aria-label={t.topbar.loginScreen}
            icon={<LogIn className="w-4 h-4" />}
          >
            <span className="hidden sm:inline">{t.topbar.loginScreen}</span>
          </Button>
        )}

        {/* Primary Contextual Action */}
        {activeSection === 'products' && canQuickAddProduct ? (
          <Button
            variant="primary"
            size="sm"
            onClick={onQuickAddProduct}
            aria-label={t.topbar.newProduct}
            icon={<Plus className="w-4 h-4" />}
          >
            <span className="hidden sm:inline">{t.topbar.newProduct}</span>
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            onClick={onOpenPos}
            aria-label={t.topbar.openPos}
            icon={<ScanBarcode className="w-4 h-4" />}
          >
            <span className="hidden sm:inline">{t.topbar.openPos}</span>
          </Button>
        )}
      </div>
    </header>
  );
}

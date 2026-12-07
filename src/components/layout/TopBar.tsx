import { motion } from 'motion/react';
import {
  AlertTriangle,
  ChevronRight,
  LogIn,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  ScanBarcode,
  WifiOff,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import type { StaffRole } from '../../shared/types.ts';
import { Button } from '../ui/Button.tsx';
import type { NavSection } from './Sidebar.tsx';

interface TopBarProps {
  activeSection: NavSection;
  shopName: string;
  onOpenMobileMenu: () => void;
  onQuickAddProduct: () => void;
  onOpenPos: () => void;
  onOpenLoginScreen: () => void;
  onOpenOfflineSettings?: () => void;
}

export function TopBar({
  activeSection,
  shopName,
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

  const staffLabel = staff?.displayName ?? firebaseUser?.email ?? '';
  const staffInitials =
    staffLabel
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'RF';

  return (
    <header className="h-[68px] bg-canvas/90 backdrop-blur-md border-b border-line/85 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-20">
      {/* Left: Mobile Drawer Toggle + Contextual Breadcrumb */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label={t.nav.openMenu}
          className="md:hidden min-w-11 min-h-11 rounded-[10px] flex items-center justify-center text-ink hover:text-brand hover:bg-highlight/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Menu className="w-5 h-5" />
        </button>

        {activeSection === 'dashboard' ? (
          <div className="flex items-center gap-2 min-w-0 text-[13px]">
            <span className="font-semibold text-ink truncate">{shopName}</span>
            <span className="text-ink-muted/50 hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="text-ink-muted hidden sm:inline rf-tabular">
              {locale === 'es' ? 'España · EUR' : 'Spain · EUR'}
            </span>
          </div>
        ) : (
          <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 min-w-0 text-[13px]">
            <span className="text-ink-muted truncate hidden sm:inline">{shopName}</span>
            <ChevronRight
              className="w-3.5 h-3.5 text-ink-muted/60 shrink-0 hidden sm:inline"
              aria-hidden="true"
            />
            <span className="font-semibold text-brand truncate">
              {sectionLabels[activeSection]}
            </span>
          </nav>
        )}
      </div>

      {/* Right: Offline state (only when relevant), ES/EN switch, Account/Sign In, Primary Action */}
      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        {(!isOnline || isSyncing || totalQueued > 0 || conflictCount > 0) && (
          <button
            type="button"
            onClick={onOpenOfflineSettings}
            className="hidden xl:flex items-center gap-1.5 text-xs font-semibold text-brand bg-highlight border border-highlight-border px-3 min-h-10 rounded-[10px] whitespace-nowrap hover:bg-highlight-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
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

        {/* Animated ES / EN segmented toggle */}
        <div
          role="group"
          aria-label="Language"
          className="inline-flex items-center p-0.5 rounded-[10px] bg-surface border border-line rf-card-shadow"
        >
          {(['es', 'en'] as const).map((code) => {
            const isSelected = locale === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => setLocale(code)}
                aria-pressed={isSelected}
                className={`relative min-h-10 min-w-10 px-2.5 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                  isSelected ? 'text-brand font-bold' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {isSelected ? (
                  <motion.span
                    layoutId="rf-topbar-locale-pill"
                    transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                    className="absolute inset-0 rounded-[8px] bg-highlight border border-highlight-border/80"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="relative z-10 uppercase">{code}</span>
              </button>
            );
          })}
        </div>

        {/* Account / Login Screen */}
        {isAuthenticated && staff ? (
          <div className="flex items-center gap-2.5">
            <div className="hidden lg:flex items-center gap-2.5 pl-1">
              <div
                aria-hidden="true"
                className="w-9 h-9 rounded-[10px] bg-highlight text-brand border border-highlight-border flex items-center justify-center text-xs font-bold shrink-0"
              >
                {staffInitials}
              </div>
              <div className="flex flex-col items-start leading-tight max-w-[165px]">
                <span className="text-xs font-semibold text-ink truncate max-w-full">
                  {staffLabel}
                </span>
                <span className="text-[11px] text-ink-muted truncate max-w-full rf-tabular">
                  {roleLabels[staff.role]}
                  {formattedExpiry ? ` · ${t.topbar.sessionActiveUntil} ${formattedExpiry}` : ''}
                </span>
              </div>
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

        {/* Primary Contextual Action — Clay Brown */}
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

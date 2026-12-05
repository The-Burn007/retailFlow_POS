import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Contact,
  LayoutGrid,
  Package,
  ReceiptText,
  ScanBarcode,
  Settings,
  Store,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { RF_EASE } from '../ui/MotionPrimitives.tsx';

export type NavSection =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'inventory'
  | 'sales'
  | 'customers'
  | 'suppliers'
  | 'staff'
  | 'cash'
  | 'reports'
  | 'settings';

interface SidebarProps {
  active: NavSection;
  onSelect: (next: NavSection) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  shopName: string;
}

export function Sidebar({
  active,
  onSelect,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  shopName,
}: SidebarProps) {
  const { locale, t } = useI18n();

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const groups: Array<{
    id: string;
    label: string;
    items: Array<{ id: NavSection; label: string; icon: typeof LayoutGrid }>;
  }> = [
    {
      id: 'core',
      label: locale === 'es' ? 'Principal' : 'Core',
      items: [
        { id: 'dashboard', label: t.nav.dashboard, icon: LayoutGrid },
        { id: 'pos', label: t.nav.pos, icon: ScanBarcode },
      ],
    },
    {
      id: 'catalogue',
      label: locale === 'es' ? 'Catálogo' : 'Catalogue',
      items: [
        { id: 'products', label: t.nav.products, icon: Package },
        { id: 'inventory', label: t.nav.inventory, icon: Boxes },
        { id: 'suppliers', label: t.nav.suppliers, icon: Truck },
      ],
    },
    {
      id: 'operations',
      label: locale === 'es' ? 'Operaciones' : 'Operations',
      items: [
        { id: 'sales', label: t.nav.sales, icon: ReceiptText },
        { id: 'cash', label: t.nav.cash, icon: Wallet },
        { id: 'customers', label: t.nav.customers, icon: Contact },
        { id: 'reports', label: t.nav.reports, icon: BarChart3 },
      ],
    },
    {
      id: 'system',
      label: locale === 'es' ? 'Sistema' : 'System',
      items: [
        { id: 'staff', label: t.nav.staff, icon: Users },
        { id: 'settings', label: t.nav.settings, icon: Settings },
      ],
    },
  ];

  const handleSelect = (id: NavSection) => {
    onSelect(id);
    onCloseMobile();
  };

  const renderRail = (isCompact: boolean, isMobileDrawer: boolean) => {
    const indicatorLayoutId = isMobileDrawer
      ? 'rf-sidebar-active-mobile'
      : 'rf-sidebar-active-desktop';

    return (
      <div
        className={`flex flex-col h-full bg-surface text-ink border-r border-line/90 shrink-0 select-none transition-[width] duration-200 ease-out ${
          isCompact ? 'w-[76px]' : 'w-[252px]'
        }`}
      >
        {/* Brand Lockup — Clay Brown emblem with Soft Butter mark */}
        <div
          className={`flex items-center h-[68px] ${
            isCompact ? 'justify-center px-2' : 'justify-between gap-2 px-5'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[10px] bg-brand flex items-center justify-center shrink-0 text-highlight rf-brand-shadow">
              <Store className="w-[18px] h-[18px]" aria-hidden="true" />
            </div>
            {!isCompact && (
              <span className="font-heading text-[18px] font-bold tracking-tight text-ink truncate">
                {t.brand}
              </span>
            )}
          </div>

          {isMobileDrawer ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label={t.nav.closeMenu}
              className="min-w-11 min-h-11 rounded-[10px] flex items-center justify-center text-ink-muted hover:text-brand hover:bg-brand-soft/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <X className="w-4 h-4" />
            </button>
          ) : null}
        </div>

        {/* Grouped Primary Navigation with smooth gliding active pill */}
        <nav
          aria-label="RetailFlow navigation"
          className="flex-1 px-3 py-3 space-y-5 overflow-y-auto"
        >
          {groups.map((group, groupIdx) => (
            <div key={group.id} className="space-y-1">
              {!isCompact ? (
                <p className="px-3 pb-1 text-[11px] font-semibold text-ink-muted/75 tracking-wide">
                  {group.label}
                </p>
              ) : groupIdx > 0 ? (
                <div className="mx-3 my-2 h-px bg-line/80" aria-hidden="true" />
              ) : null}

              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    title={isCompact ? item.label : undefined}
                    aria-label={item.label}
                    className={`group relative w-full min-h-11 flex items-center rounded-[10px] text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      isCompact ? 'justify-center px-0' : 'gap-3 px-3 text-left'
                    } ${
                      isActive
                        ? 'text-brand font-semibold'
                        : 'text-ink-muted font-medium hover:text-ink hover:bg-surface-subtle/90'
                    }`}
                  >
                    {isActive ? (
                      <motion.span
                        layoutId={indicatorLayoutId}
                        transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                        className="absolute inset-0 rounded-[10px] bg-highlight border border-highlight-border shadow-[0_1px_4px_rgba(107,53,42,0.08)]"
                        aria-hidden="true"
                      />
                    ) : null}

                    {isActive && !isCompact ? (
                      <motion.span
                        layoutId={`${indicatorLayoutId}-bar`}
                        transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                        className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-5 rounded-r-full bg-brand z-10"
                        aria-hidden="true"
                      />
                    ) : null}

                    <Icon
                      className={`relative z-10 w-[18px] h-[18px] shrink-0 transition-transform duration-150 ${
                        isActive
                          ? 'text-brand'
                          : 'text-ink-muted group-hover:text-brand group-hover:translate-x-0.5'
                      }`}
                      aria-hidden="true"
                    />
                    {!isCompact && <span className="relative z-10 truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Bottom Store Context Card */}
        <div className="p-3 border-t border-line/70">
          {isCompact && !isMobileDrawer ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={t.nav.expandSidebar}
              title={t.nav.expandSidebar}
              className="w-full min-h-11 rounded-[10px] bg-surface-subtle border border-line flex items-center justify-center text-ink-muted hover:text-brand hover:bg-highlight/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          ) : (
            <div className="rounded-[12px] bg-surface-subtle border border-line/80 p-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-8 h-8 rounded-[8px] bg-highlight text-brand border border-highlight-border flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  <Store className="w-4 h-4" />
                </div>
                <div className="min-w-0 leading-tight">
                  <p className="text-xs font-semibold text-ink truncate">{shopName}</p>
                  <p className="mt-0.5 text-[11px] text-ink-muted rf-tabular truncate">
                    {locale === 'es' ? 'España · EUR' : 'Spain · EUR'}
                  </p>
                </div>
              </div>
              {!isMobileDrawer ? (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  aria-label={t.nav.collapseSidebar}
                  title={t.nav.collapseSidebar}
                  className="min-w-9 min-h-9 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-brand hover:bg-surface transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <ChevronLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Adaptive Tablet & Desktop Sidebar */}
      <aside className="hidden md:flex shrink-0 sticky top-0 h-screen">
        {renderRail(collapsed, false)}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      <AnimatePresence>
        {mobileOpen ? (
          <motion.div
            key="rf-mobile-drawer-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: RF_EASE }}
            className="fixed inset-0 z-40 md:hidden flex bg-ink/45 backdrop-blur-[4px]"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                onCloseMobile();
              }
            }}
          >
            <motion.aside
              initial={{ x: -260 }}
              animate={{ x: 0 }}
              exit={{ x: -260 }}
              transition={{ duration: 0.24, ease: RF_EASE }}
              className="flex h-full"
            >
              {renderRail(false, true)}
            </motion.aside>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}

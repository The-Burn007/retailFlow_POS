import { useEffect } from 'react';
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
  const { t } = useI18n();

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

  const items: Array<{ id: NavSection; label: string; icon: typeof LayoutGrid }> = [
    { id: 'dashboard', label: t.nav.dashboard, icon: LayoutGrid },
    { id: 'pos', label: t.nav.pos, icon: ScanBarcode },
    { id: 'products', label: t.nav.products, icon: Package },
    { id: 'inventory', label: t.nav.inventory, icon: Boxes },
    { id: 'sales', label: t.nav.sales, icon: ReceiptText },
    { id: 'customers', label: t.nav.customers, icon: Contact },
    { id: 'suppliers', label: t.nav.suppliers, icon: Truck },
    { id: 'staff', label: t.nav.staff, icon: Users },
    { id: 'cash', label: t.nav.cash, icon: Wallet },
    { id: 'reports', label: t.nav.reports, icon: BarChart3 },
    { id: 'settings', label: t.nav.settings, icon: Settings },
  ];

  const handleSelect = (id: NavSection) => {
    onSelect(id);
    onCloseMobile();
  };

  const renderRail = (isCompact: boolean, isMobileDrawer: boolean) => (
    <div
      className={`flex flex-col h-full bg-sidebar text-[#e5eaee] shrink-0 select-none transition-[width] duration-150 ${
        isCompact ? 'w-[72px]' : 'w-[236px]'
      }`}
    >
      {/* Brand Header */}
      <div
        className={`flex items-center h-16 border-b border-sidebar-border ${
          isCompact ? 'justify-center px-2' : 'justify-between gap-2 px-4'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-[10px] bg-brand flex items-center justify-center shrink-0 text-white">
            <Store className="w-4 h-4" aria-hidden="true" />
          </div>
          {!isCompact && (
            <span className="font-heading text-base font-semibold tracking-tight text-white truncate">
              {t.brand}
            </span>
          )}
        </div>

        {isMobileDrawer ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t.nav.closeMenu}
            className="min-w-11 min-h-11 rounded-[10px] flex items-center justify-center text-[#b7c2c9] hover:text-white hover:bg-sidebar-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-highlight-strong"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {/* 11 Primary Navigation Items */}
      <nav
        aria-label="RetailFlow navigation"
        className="flex-1 px-2.5 py-3 space-y-1 overflow-y-auto"
      >
        {items.map((item) => {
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
              className={`w-full min-h-11 flex items-center rounded-[10px] text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-highlight-strong ${
                isCompact ? 'justify-center px-0' : 'gap-3 px-3 text-left'
              } ${
                isActive
                  ? 'bg-brand text-white'
                  : 'text-[#c2ccd2] hover:text-white hover:bg-sidebar-hover'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              {!isCompact && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Footer: Collapse control (desktop/tablet) + Shop Context */}
      <div className="p-2.5 border-t border-sidebar-border space-y-2">
        {!isMobileDrawer && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={isCompact ? t.nav.expandSidebar : t.nav.collapseSidebar}
            title={isCompact ? t.nav.expandSidebar : t.nav.collapseSidebar}
            className={`w-full min-h-11 flex items-center rounded-[10px] text-xs font-medium text-[#b7c2c9] hover:text-white hover:bg-sidebar-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-highlight-strong ${
              isCompact ? 'justify-center px-0' : 'justify-between px-3'
            }`}
          >
            {!isCompact && <span className="truncate">{shopName}</span>}
            {isCompact ? (
              <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
          </button>
        )}
        {isMobileDrawer && (
          <div className="px-2 py-1 text-xs text-[#9aa7b0]">
            <p className="font-medium text-[#dce3e8] truncate">{shopName}</p>
            <p className="mt-0.5 rf-tabular">España · EUR</p>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Adaptive Tablet & Desktop Sidebar */}
      <aside className="hidden md:flex shrink-0 sticky top-0 h-screen">
        {renderRail(collapsed, false)}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="fixed inset-0 z-40 md:hidden flex bg-[#182024]/55"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onCloseMobile();
            }
          }}
        >
          <aside className="flex h-full">{renderRail(false, true)}</aside>
        </div>
      )}
    </>
  );
}

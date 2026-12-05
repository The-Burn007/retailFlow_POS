import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig } from 'motion/react';
import { I18nProvider, useI18n } from './lib/i18n/I18nContext.tsx';
import { AuthProvider, useAuth } from './lib/auth/AuthContext.tsx';
import { OfflineProvider, useOffline } from './lib/offline/OfflineContext.tsx';
import { apiClient } from './lib/api.ts';
import { formatUserError } from './lib/errors.ts';
import { indexedDbStorageAdapter } from './lib/offline/indexeddb-adapter.ts';
import type { Permission } from './shared/permissions.ts';
import type {
  CategoryRecord,
  DashboardSummary,
  ProductRecord,
  StaffMember,
  SupplierRecord,
  TerminalRecord,
} from './shared/types.ts';
import { Sidebar, type NavSection } from './components/layout/Sidebar.tsx';
import { TopBar } from './components/layout/TopBar.tsx';
import { ToastNotice } from './components/ui/Toast.tsx';
import { PermissionDeniedState } from './components/ui/PermissionDeniedState.tsx';
import { PageTransition } from './components/ui/MotionPrimitives.tsx';
import { LoginView } from './features/auth/LoginView.tsx';
import { DashboardView } from './features/dashboard/DashboardView.tsx';
import { CatalogView } from './features/catalog/CatalogView.tsx';
import { PosFoundationView } from './features/pos/PosFoundationView.tsx';
import { InventoryView } from './features/inventory/InventoryView.tsx';
import { SalesView } from './features/sales/SalesView.tsx';
import { StaffTerminalsView } from './features/staff/StaffTerminalsView.tsx';
import { CashManagementView } from './features/cash/CashManagementView.tsx';
import { ReportsView } from './features/reports/ReportsView.tsx';
import { ModuleOverviewView } from './features/modules/ModuleOverviewView.tsx';
import { SettingsView, type SettingsTab } from './features/settings/SettingsView.tsx';

function getInitialSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth >= 768 && window.innerWidth < 1180;
}

const SECTION_REQUIRED_PERMISSION: Partial<Record<NavSection, Permission>> = {
  dashboard: 'dashboard:view',
  pos: 'pos:operate',
  products: 'products:read',
  inventory: 'inventory:manage',
  sales: 'sales:view',
  customers: 'customers:view',
  suppliers: 'suppliers:view',
  staff: 'staff:view',
  cash: 'shifts:own',
  reports: 'reports:view',
};

function RetailFlowShell() {
  const { locale, t } = useI18n();
  const {
    isAuthenticated,
    staff,
    shop,
    authError,
    sessionNotice,
    can,
    getToken,
    handleApiAuthError,
  } = useAuth();
  const passwordChangeRequired = Boolean(isAuthenticated && staff?.mustChangePassword);
  const { isOnline, pendingCount, failedCount, flushQueue } = useOffline();

  const [showLoginScreen, setShowLoginScreen] = useState(false);
  const [hasVisitedWorkspace, setHasVisitedWorkspace] = useState(true);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('general');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(getInitialSidebarCollapsed);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary | null>(null);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [terminals, setTerminals] = useState<TerminalRecord[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [createProductTrigger, setCreateProductTrigger] = useState(0);

  // Automatically close Login screen once authentication succeeds; route temporary-password staff to Settings and Cashiers to POS
  useEffect(() => {
    if (isAuthenticated && showLoginScreen) {
      setShowLoginScreen(false);
      setHasVisitedWorkspace(true);
      if (passwordChangeRequired) {
        setSettingsInitialTab('general');
        setActiveSection('settings');
      } else if (staff?.role === 'cashier') {
        setActiveSection('pos');
      }
    }
  }, [isAuthenticated, passwordChangeRequired, showLoginScreen, staff?.role]);

  // Keep password-change-pending staff on Settings until they rotate their temporary password
  useEffect(() => {
    if (passwordChangeRequired && activeSection !== 'settings') {
      setSettingsInitialTab('general');
      setActiveSection('settings');
    }
  }, [activeSection, passwordChangeRequired]);

  // Open LoginView immediately when a session expires, is revoked, or account is deactivated
  useEffect(() => {
    if (sessionNotice) {
      setShowLoginScreen(true);
    }
  }, [sessionNotice]);

  const loadWorkspaceData = useCallback(async () => {
    setDataError(null);
    try {
      const cached = await indexedDbStorageAdapter.getCachedProducts();
      if (cached.length > 0) {
        setProducts(cached);
      }
    } catch {
      // Ignore IndexedDB unavailability
    }

    if (!isAuthenticated || !isOnline || passwordChangeRequired) {
      return;
    }

    setLoadingData(true);
    try {
      const token = await getToken();
      if (!token) return;

      const [summaryRes, productsRes, categoriesRes, suppliersRes, terminalsRes, staffRes] =
        await Promise.all([
          can('dashboard:view') ? apiClient.getDashboard(token) : Promise.resolve(null),
          can('products:read') ? apiClient.listProducts(token) : Promise.resolve([]),
          can('products:read') ? apiClient.listCategories(token) : Promise.resolve([]),
          can('products:read') ? apiClient.listSuppliers(token) : Promise.resolve([]),
          can('terminals:view') ? apiClient.listTerminals(token) : Promise.resolve([]),
          can('staff:view') ? apiClient.listStaff(token) : Promise.resolve([]),
        ]);

      setDashboardSummary(summaryRes);
      setProducts(productsRes);
      setCategories(categoriesRes);
      setSuppliers(suppliersRes);
      setTerminals(terminalsRes);
      setStaffList(staffRes);
      if (productsRes.length > 0) {
        await indexedDbStorageAdapter.saveCachedProducts(productsRes).catch(() => {});
      }
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setDataError(
          formatUserError(error, locale, {
            es: 'No se pudieron actualizar los datos de la tienda. Inténtalo de nuevo.',
            en: 'Unable to refresh shop data. Please try again.',
          })
        );
      }
    } finally {
      setLoadingData(false);
    }
  }, [can, getToken, handleApiAuthError, isAuthenticated, isOnline, locale, passwordChangeRequired]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Automatic sync when internet connectivity returns or retryable items exist
  useEffect(() => {
    if (
      !isOnline ||
      !isAuthenticated ||
      passwordChangeRequired ||
      (pendingCount === 0 && failedCount === 0)
    ) {
      return;
    }
    let cancelled = false;
    const runAutoSync = async () => {
      try {
        const token = await getToken();
        if (!token || cancelled) return;
        const summary = await flushQueue(token);
        if (!cancelled && summary.synced > 0) {
          await loadWorkspaceData();
        }
      } catch {
        // Backoff state is durably persisted in the offline queue
      }
    };

    void runAutoSync();
    const timer = window.setInterval(() => {
      void runAutoSync();
    }, 15_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    failedCount,
    flushQueue,
    getToken,
    isAuthenticated,
    isOnline,
    loadWorkspaceData,
    passwordChangeRequired,
    pendingCount,
  ]);

  const handleQuickAddProduct = () => {
    setActiveSection('products');
    if (!isAuthenticated || can('products:write')) {
      setCreateProductTrigger((n) => n + 1);
    }
  };

  const handleOpenHardwareDiagnostics = () => {
    setSettingsInitialTab('hardware');
    setActiveSection('settings');
  };

  if (showLoginScreen) {
    return (
      <LoginView
        canReturnToWorkspace={hasVisitedWorkspace}
        onContinuePreview={() => {
          setShowLoginScreen(false);
          setHasVisitedWorkspace(true);
        }}
      />
    );
  }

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

  const requiredPerm = SECTION_REQUIRED_PERMISSION[activeSection];
  const isSectionDenied = Boolean(isAuthenticated && requiredPerm && !can(requiredPerm));

  return (
    <div className="min-h-screen flex bg-canvas text-ink overflow-x-hidden">
      <a
        href="#rf-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2.5 focus:rounded-[10px] focus:bg-brand focus:text-white focus:text-sm focus:font-medium"
      >
        {t.skipToContent}
      </a>

      <Sidebar
        active={activeSection}
        onSelect={(section) => {
          if (section === 'settings') {
            setSettingsInitialTab('general');
          }
          setActiveSection(section);
        }}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        shopName={shop?.name ?? 'RetailFlow Shop'}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeSection={activeSection}
          shopName={shop?.name ?? 'RetailFlow Shop'}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onQuickAddProduct={handleQuickAddProduct}
          onOpenPos={() => setActiveSection('pos')}
          onOpenLoginScreen={() => setShowLoginScreen(true)}
          onOpenOfflineSettings={() => {
            setSettingsInitialTab('general');
            setActiveSection('settings');
          }}
        />

        <main
          id="rf-main-content"
          className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto min-w-0 space-y-6"
        >
          {authError ? (
            <ToastNotice
              tone="error"
              message={
                authError === 'auth_failed'
                  ? t.auth.authError
                  : formatUserError(new Error(authError), locale, {
                      es: t.auth.authError,
                      en: t.auth.authError,
                    })
              }
            />
          ) : null}

          {isAuthenticated && staff?.mustChangePassword && activeSection !== 'settings' ? (
            <ToastNotice tone="info" message={t.auth.mustChangePasswordBanner} />
          ) : null}

          <AnimatePresence mode="wait">
            {isSectionDenied ? (
              <PageTransition key={`denied-${activeSection}`} sectionKey={`denied-${activeSection}`}>
                <PermissionDeniedState
                  sectionTitle={sectionLabels[activeSection]}
                  currentRole={staff?.role}
                  requiredSummary={t.permissionDenied.defaultRequiredSummary}
                  onReturnToAllowed={() => setActiveSection('pos')}
                  returnLabel={t.permissionDenied.returnToPos}
                />
              </PageTransition>
            ) : (
              <PageTransition key={activeSection} sectionKey={activeSection}>
                {activeSection === 'dashboard' && (
                  <DashboardView
                    summary={dashboardSummary}
                    products={products}
                    loading={loadingData}
                    error={dataError}
                    onRetry={() => void loadWorkspaceData()}
                    onNavigate={setActiveSection}
                    onOpenNewProduct={handleQuickAddProduct}
                  />
                )}

                {activeSection === 'pos' && (
                  <PosFoundationView
                    products={products}
                    shop={shop}
                    terminals={terminals}
                    onRefreshWorkspace={loadWorkspaceData}
                    onLocalProductsUpdated={setProducts}
                    onOpenHardwareDiagnostics={handleOpenHardwareDiagnostics}
                  />
                )}

                {activeSection === 'products' && (
                  <CatalogView
                    products={products}
                    categories={categories}
                    suppliers={suppliers}
                    loading={loadingData}
                    error={dataError}
                    onRetry={() => void loadWorkspaceData()}
                    onProductsChange={setProducts}
                    onRefreshWorkspace={loadWorkspaceData}
                    externalCreateTrigger={createProductTrigger}
                    onConsumeCreateTrigger={() => setCreateProductTrigger(0)}
                  />
                )}

                {activeSection === 'inventory' && (
                  <InventoryView
                    products={products}
                    loading={loadingData}
                    onRefreshWorkspace={loadWorkspaceData}
                  />
                )}

                {activeSection === 'sales' && (
                  <SalesView
                    shop={shop}
                    staffList={staffList}
                    onRefreshWorkspace={loadWorkspaceData}
                  />
                )}

                {activeSection === 'customers' && <ModuleOverviewView kind="customers" />}
                {activeSection === 'suppliers' && <ModuleOverviewView kind="suppliers" />}

                {activeSection === 'staff' && (
                  <StaffTerminalsView
                    staffList={staffList}
                    terminals={terminals}
                    onRefresh={loadWorkspaceData}
                    onOpenLoginScreen={() => setShowLoginScreen(true)}
                    onReturnToPos={() => setActiveSection('pos')}
                  />
                )}

                {activeSection === 'cash' && (
                  <CashManagementView
                    terminals={terminals}
                    staffList={staffList}
                    onRefreshWorkspace={loadWorkspaceData}
                  />
                )}

                {activeSection === 'reports' && (
                  <ReportsView staffList={staffList} terminals={terminals} />
                )}

                {activeSection === 'settings' && (
                  <SettingsView
                    cachedProductsCount={products.length}
                    initialTab={settingsInitialTab}
                    onSyncCompleted={loadWorkspaceData}
                    onCacheCleared={() => setProducts([])}
                  />
                )}
              </PageTransition>
            )}
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <I18nProvider>
        <OfflineProvider>
          <AuthProvider>
            <RetailFlowShell />
          </AuthProvider>
        </OfflineProvider>
      </I18nProvider>
    </MotionConfig>
  );
}

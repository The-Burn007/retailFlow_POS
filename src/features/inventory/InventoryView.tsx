import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  ClipboardCheck,
  History,
  PackageCheck,
  PackageX,
  Search,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import { apiClient } from '../../lib/api.ts';
import { DEV_FIXTURE_PRODUCTS } from '../../lib/fixtures/devFixtures.ts';
import { formatUserError } from '../../lib/errors.ts';
import { formatEurCents } from '../../shared/format.ts';
import type {
  ProductRecord,
  StockCountRecord,
  StockMovementRecord,
  StockValuationSummary,
} from '../../shared/types.ts';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';
import { Pagination } from '../../components/ui/Pagination.tsx';

interface InventoryViewProps {
  products: ProductRecord[];
  loading: boolean;
  onRefreshWorkspace: () => Promise<void>;
}

type InventoryTab = 'stock' | 'movements' | 'counts';
type StockFilter = 'all' | 'low' | 'out' | 'damaged';
type MovementActionType = 'addition' | 'reduction' | 'adjustment' | 'damage';

export function InventoryView({
  products,
  loading,
  onRefreshWorkspace,
}: InventoryViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();
  const { isOnline } = useOffline();

  const canManageInventory = isAuthenticated && isOnline && can('inventory:manage');

  const [activeTab, setActiveTab] = useState<InventoryTab>('stock');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState<StockFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Live server data
  const [valuation, setValuation] = useState<StockValuationSummary | null>(null);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [movementsTotal, setMovementsTotal] = useState(0);
  const [movementsPage, setMovementsPage] = useState(1);
  const [movementsTotalPages, setMovementsTotalPages] = useState(1);
  const [movementTypeFilter, setMovementTypeFilter] = useState('');
  const [loadingMovements, setLoadingMovements] = useState(false);
  const [stockCounts, setStockCounts] = useState<StockCountRecord[]>([]);
  const [loadingCounts, setLoadingCounts] = useState(false);

  // Movement modal state
  const [movementModalOpen, setMovementModalOpen] = useState(false);
  const [movProductId, setMovProductId] = useState('');
  const [movType, setMovType] = useState<MovementActionType>('addition');
  const [movQuantity, setMovQuantity] = useState('1');
  const [movTargetQuantity, setMovTargetQuantity] = useState('0');
  const [movReason, setMovReason] = useState('');
  const [movReference, setMovReference] = useState('');
  const [movError, setMovError] = useState<string | null>(null);
  const [movBusy, setMovBusy] = useState(false);

  // Physical stock count modal state
  const [countModalOpen, setCountModalOpen] = useState(false);
  const [countNotes, setCountNotes] = useState('');
  const [countedMap, setCountedMap] = useState<Record<number, string>>({});
  const [countError, setCountError] = useState<string | null>(null);
  const [countBusy, setCountBusy] = useState(false);

  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const hasLiveProducts = products.length > 0;
  const sourceProducts = hasLiveProducts ? products : DEV_FIXTURE_PRODUCTS;

  const loadInventoryMeta = useCallback(async () => {
    if (!canManageInventory) return;
    const token = await getToken();
    if (!token) return;
    try {
      const [valRes, countsRes] = await Promise.all([
        apiClient.getStockValuation(token),
        apiClient.listStockCounts(token),
      ]);
      setValuation(valRes);
      setStockCounts(countsRes);
    } catch (err) {
      handleApiAuthError(err);
    }
  }, [canManageInventory, getToken, handleApiAuthError]);

  const loadMovements = useCallback(async () => {
    if (!canManageInventory) return;
    const token = await getToken();
    if (!token) return;
    setLoadingMovements(true);
    try {
      const res = await apiClient.listStockMovements(token, {
        movementType: movementTypeFilter || undefined,
        page: movementsPage,
        pageSize: 15,
      });
      setMovements(res.items);
      setMovementsTotal(res.total);
      setMovementsTotalPages(res.totalPages);
    } catch (err) {
      handleApiAuthError(err);
    } finally {
      setLoadingMovements(false);
    }
  }, [canManageInventory, getToken, handleApiAuthError, movementTypeFilter, movementsPage]);

  useEffect(() => {
    void loadInventoryMeta();
  }, [loadInventoryMeta, products]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements]);

  const computedValuation: StockValuationSummary = useMemo(() => {
    if (valuation && hasLiveProducts) return valuation;
    let totalUnitsOnHand = 0;
    let totalDamagedUnits = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let costValuationCents = 0;
    let retailValuationCents = 0;
    for (const p of sourceProducts) {
      totalUnitsOnHand += p.stockQuantity;
      totalDamagedUnits += p.damagedQuantity ?? 0;
      if (p.stockQuantity === 0) outOfStockCount += 1;
      else if (p.stockQuantity <= p.lowStockThreshold) lowStockCount += 1;
      costValuationCents += p.stockQuantity * (p.purchasePriceCents ?? 0);
      retailValuationCents += p.stockQuantity * p.unitPriceCents;
    }
    return {
      totalSkus: sourceProducts.length,
      activeSkus: sourceProducts.filter((p) => p.isActive).length,
      totalUnitsOnHand,
      totalDamagedUnits,
      lowStockCount,
      outOfStockCount,
      totalCostValuationCents: costValuationCents,
      totalRetailValuationCents: retailValuationCents,
      potentialGrossMarginCents: retailValuationCents - costValuationCents,
    };
  }, [valuation, hasLiveProducts, sourceProducts]);

  const filteredProducts = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return sourceProducts.filter((p) => {
      const isOut = p.stockQuantity === 0;
      const isLow = p.stockQuantity > 0 && p.stockQuantity <= p.lowStockThreshold;
      const hasDamaged = (p.damagedQuantity ?? 0) > 0;
      if (filter === 'low' && !isLow) return false;
      if (filter === 'out' && !isOut) return false;
      if (filter === 'damaged' && !hasDamaged) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.barcode ?? '').toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [sourceProducts, deferredSearch, filter]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedStock = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredProducts.slice(start, start + pageSize);
  }, [filteredProducts, safePage, pageSize]);

  const openMovementModal = (product?: ProductRecord) => {
    const chosen = product ?? products[0];
    setMovProductId(chosen ? String(chosen.id) : '');
    setMovType('addition');
    setMovQuantity('1');
    setMovTargetQuantity(chosen ? String(chosen.stockQuantity) : '0');
    setMovReason('');
    setMovReference('');
    setMovError(null);
    setMovementModalOpen(true);
  };

  const handleSubmitMovement = async (event: FormEvent) => {
    event.preventDefault();
    setMovError(null);
    if (!canManageInventory) {
      setMovError(t.inventory.signInRequired);
      return;
    }

    const productIdNum = Number.parseInt(movProductId, 10);
    if (!Number.isFinite(productIdNum) || productIdNum <= 0) {
      setMovError(locale === 'es' ? 'Selecciona un producto.' : 'Select a product.');
      return;
    }

    const token = await getToken();
    if (!token) return;

    setMovBusy(true);
    try {
      await apiClient.recordStockMovement(token, {
        productId: productIdNum,
        movementType: movType,
        quantity: movType === 'adjustment' ? undefined : Number.parseInt(movQuantity, 10),
        targetQuantity:
          movType === 'adjustment' ? Number.parseInt(movTargetQuantity, 10) : undefined,
        reason: movReason.trim(),
        reference: movReference.trim(),
      });
      await Promise.all([onRefreshWorkspace(), loadInventoryMeta(), loadMovements()]);
      setNotice({ tone: 'success', message: t.inventory.movementSavedOk });
      setMovementModalOpen(false);
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setMovError(
          formatUserError(err, locale, {
            es: 'No se pudo registrar el movimiento de stock.',
            en: 'Could not record the stock movement.',
          })
        );
      }
    } finally {
      setMovBusy(false);
    }
  };

  const openStockCountModal = () => {
    const initial: Record<number, string> = {};
    for (const p of products) {
      initial[p.id] = String(p.stockQuantity);
    }
    setCountedMap(initial);
    setCountNotes('');
    setCountError(null);
    setCountModalOpen(true);
  };

  const handleSubmitStockCount = async (event: FormEvent) => {
    event.preventDefault();
    setCountError(null);
    if (!canManageInventory) {
      setCountError(t.inventory.signInRequired);
      return;
    }
    const items = products.map((p) => ({
      productId: p.id,
      countedQuantity: Math.max(0, Number.parseInt(countedMap[p.id] ?? String(p.stockQuantity), 10) || 0),
    }));
    if (items.length === 0) {
      setCountError(
        locale === 'es' ? 'No hay productos disponibles para contar.' : 'No products available to count.'
      );
      return;
    }

    const token = await getToken();
    if (!token) return;

    setCountBusy(true);
    setLoadingCounts(true);
    try {
      await apiClient.submitStockCount(token, {
        notes: countNotes.trim(),
        items,
      });
      await Promise.all([onRefreshWorkspace(), loadInventoryMeta(), loadMovements()]);
      setNotice({ tone: 'success', message: t.inventory.countSavedOk });
      setCountModalOpen(false);
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setCountError(
          formatUserError(err, locale, {
            es: 'No se pudo guardar el recuento de inventario.',
            en: 'Could not save the stock count.',
          })
        );
      }
    } finally {
      setCountBusy(false);
      setLoadingCounts(false);
    }
  };

  const movementLabel = (type: StockMovementRecord['movementType']) => {
    switch (type) {
      case 'addition':
        return t.inventory.movementTypeAddition;
      case 'reduction':
        return t.inventory.movementTypeReduction;
      case 'adjustment':
        return t.inventory.movementTypeAdjustment;
      case 'damage':
        return t.inventory.movementTypeDamage;
      case 'stock_count':
        return t.inventory.movementTypeStockCount;
      case 'sale':
        return t.inventory.movementTypeSale;
      case 'return_restock':
        return t.inventory.movementTypeReturnRestock;
      case 'initial':
      default:
        return t.inventory.movementTypeInitial;
    }
  };

  const stockColumns: Array<DataTableColumn<ProductRecord>> = [
    {
      key: 'sku',
      header: t.inventory.colSku,
      sortValue: (p) => p.sku,
      render: (p) => <span className="font-mono text-xs text-ink-muted">{p.sku}</span>,
    },
    {
      key: 'name',
      header: t.inventory.colProduct,
      sortValue: (p) => p.name,
      render: (p) => (
        <div>
          <p className="font-medium text-ink">{p.name}</p>
          <p className="text-xs text-ink-muted">
            {p.category}
            {p.subcategory ? ` · ${p.subcategory}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'unit',
      header: t.inventory.colUnit,
      sortValue: (p) => p.unitOfMeasure ?? 'unit',
      render: (p) => (
        <span className="font-mono text-xs text-ink-muted">{p.unitOfMeasure ?? 'unit'}</span>
      ),
    },
    {
      key: 'stock',
      header: t.inventory.colStock,
      align: 'right',
      sortValue: (p) => p.stockQuantity,
      render: (p) => (
        <span className="font-mono rf-tabular font-semibold text-ink">{p.stockQuantity}</span>
      ),
    },
    {
      key: 'damaged',
      header: t.inventory.colDamaged,
      align: 'right',
      sortValue: (p) => p.damagedQuantity ?? 0,
      render: (p) => (
        <span
          className={`font-mono rf-tabular text-xs ${
            (p.damagedQuantity ?? 0) > 0 ? 'text-status-danger font-semibold' : 'text-ink-muted'
          }`}
        >
          {p.damagedQuantity ?? 0}
        </span>
      ),
    },
    {
      key: 'threshold',
      header: t.inventory.colThreshold,
      align: 'right',
      sortValue: (p) => p.lowStockThreshold,
      render: (p) => (
        <span className="font-mono rf-tabular text-ink-muted">{p.lowStockThreshold}</span>
      ),
    },
    {
      key: 'valuation',
      header: t.inventory.colValuation,
      align: 'right',
      sortValue: (p) => p.stockQuantity * (p.purchasePriceCents ?? 0),
      render: (p) => (
        <span className="font-mono text-xs rf-tabular text-ink">
          {formatEurCents(p.stockQuantity * (p.purchasePriceCents ?? 0), locale)}
        </span>
      ),
    },
    {
      key: 'status',
      header: t.inventory.colStatus,
      render: (p) => {
        const isOut = p.stockQuantity === 0;
        const isLow = p.stockQuantity > 0 && p.stockQuantity <= p.lowStockThreshold;
        return (
          <span
            className={`text-xs font-semibold ${
              isOut ? 'text-status-danger' : isLow ? 'text-status-warn' : 'text-status-ok'
            }`}
          >
            {isOut
              ? t.inventory.statusOut
              : isLow
                ? t.inventory.statusLow
                : t.inventory.statusOptimal}
          </span>
        );
      },
    },
  ];
  if (canManageInventory && hasLiveProducts) {
    stockColumns.push({
      key: 'actions',
      header: t.inventory.colActions,
      align: 'right',
      render: (p: ProductRecord) => (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => openMovementModal(p)}
          icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
        >
          {t.inventory.colActions}
        </Button>
      ),
    });
  }

  const movementColumns: Array<DataTableColumn<StockMovementRecord>> = [
    {
      key: 'date',
      header: t.inventory.movColDate,
      render: (m) => (
        <span className="font-mono text-xs text-ink-muted rf-tabular">
          {new Date(m.createdAt).toLocaleString(locale === 'es' ? 'es-ES' : 'en-GB', {
            dateStyle: 'short',
            timeStyle: 'short',
          })}
        </span>
      ),
    },
    {
      key: 'product',
      header: t.inventory.movColProduct,
      render: (m) => (
        <div>
          <p className="text-sm font-medium text-ink">{m.productName}</p>
          <p className="font-mono text-xs text-ink-muted">{m.productSku}</p>
        </div>
      ),
    },
    {
      key: 'type',
      header: t.inventory.movColType,
      render: (m) => <span className="text-xs font-medium text-ink">{movementLabel(m.movementType)}</span>,
    },
    {
      key: 'delta',
      header: t.inventory.movColDelta,
      align: 'right',
      render: (m) => (
        <span
          className={`font-mono rf-tabular font-semibold ${
            m.quantityDelta > 0
              ? 'text-status-ok'
              : m.quantityDelta < 0
                ? 'text-status-danger'
                : 'text-ink-muted'
          }`}
        >
          {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
        </span>
      ),
    },
    {
      key: 'balance',
      header: t.inventory.movColBalance,
      align: 'right',
      render: (m) => (
        <span className="font-mono text-xs rf-tabular text-ink-muted">
          {m.quantityBefore} → <strong className="text-ink">{m.quantityAfter}</strong>
        </span>
      ),
    },
    {
      key: 'reason',
      header: t.inventory.movColReason,
      render: (m) => (
        <div className="text-xs max-w-[240px]">
          <p className="text-ink truncate">{m.reason}</p>
          {m.reference ? <p className="font-mono text-ink-muted">{m.reference}</p> : null}
        </div>
      ),
    },
    {
      key: 'actor',
      header: t.inventory.movColActor,
      render: (m) => <span className="text-xs text-ink-muted">{m.actorEmail || '—'}</span>,
    },
  ];

  const countColumns: Array<DataTableColumn<StockCountRecord>> = [
    {
      key: 'ref',
      header: t.inventory.countColRef,
      render: (c) => <span className="font-mono text-xs font-semibold text-ink">{c.referenceCode}</span>,
    },
    {
      key: 'date',
      header: t.inventory.countColDate,
      render: (c) => (
        <span className="font-mono text-xs text-ink-muted rf-tabular">
          {new Date(c.countedAt).toLocaleString(locale === 'es' ? 'es-ES' : 'en-GB', {
            dateStyle: 'short',
            timeStyle: 'short',
          })}
        </span>
      ),
    },
    {
      key: 'items',
      header: t.inventory.countColItems,
      align: 'right',
      render: (c) => <span className="font-mono rf-tabular text-ink">{c.totalItemsCounted}</span>,
    },
    {
      key: 'variance',
      header: t.inventory.countColVariance,
      align: 'right',
      render: (c) => (
        <span
          className={`font-mono rf-tabular font-semibold ${
            c.totalVarianceUnits > 0
              ? 'text-status-ok'
              : c.totalVarianceUnits < 0
                ? 'text-status-danger'
                : 'text-ink-muted'
          }`}
        >
          {c.totalVarianceUnits > 0 ? `+${c.totalVarianceUnits}` : c.totalVarianceUnits}
        </span>
      ),
    },
    {
      key: 'actor',
      header: t.inventory.countColActor,
      render: (c) => (
        <div>
          <p className="text-xs text-ink">{c.actorEmail || '—'}</p>
          {c.notes ? <p className="text-xs text-ink-muted">{c.notes}</p> : null}
        </div>
      ),
    },
  ];

  const startIdx = filteredProducts.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(filteredProducts.length, safePage * pageSize);

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-brand tracking-tight leading-tight">
            {t.inventory.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.inventory.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="md"
            disabled={!canManageInventory || products.length === 0}
            onClick={openStockCountModal}
            icon={<ClipboardCheck className="w-4 h-4" />}
          >
            {t.inventory.startStockCount}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!canManageInventory || products.length === 0}
            onClick={() => openMovementModal()}
            icon={<ArrowLeftRight className="w-4 h-4" />}
          >
            {t.inventory.recordMovement}
          </Button>
        </div>
      </div>

      {!canManageInventory ? (
        <ToastNotice tone="info" message={t.inventory.signInRequired} />
      ) : null}

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {!hasLiveProducts && (
        <FixtureNotice
          label={t.common.devDataLabel}
          description={t.common.devDataDescription}
        />
      )}

      {/* Stock Health & EUR Valuation KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label={t.inventory.kpiTotalSkus}
          value={String(computedValuation.totalSkus)}
          meta={`${computedValuation.totalUnitsOnHand} ${t.common.unitsShort}`}
          icon={<Boxes className="w-5 h-5" />}
          tone="accent"
        />
        <KpiCard
          label={t.inventory.kpiLowStock}
          value={String(computedValuation.lowStockCount)}
          meta={`${computedValuation.outOfStockCount} ${t.inventory.kpiOutOfStock.toLowerCase()}`}
          icon={<AlertTriangle className="w-5 h-5" />}
          tone="warn"
        />
        <KpiCard
          label={t.inventory.kpiCostValuation}
          value={formatEurCents(computedValuation.totalCostValuationCents, locale)}
          meta={`${t.inventory.kpiRetailValuation}: ${formatEurCents(
            computedValuation.totalRetailValuationCents,
            locale
          )}`}
          icon={<PackageCheck className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.inventory.kpiPotentialMargin}
          value={formatEurCents(computedValuation.potentialGrossMarginCents, locale)}
          meta={`${t.inventory.kpiDamagedUnits}: ${computedValuation.totalDamagedUnits}`}
          icon={
            computedValuation.totalDamagedUnits > 0 ? (
              <ShieldAlert className="w-5 h-5" />
            ) : (
              <TrendingUp className="w-5 h-5" />
            )
          }
          tone="brand"
        />
      </div>

      {/* Section Tabs */}
      <div
        role="tablist"
        aria-label="Inventory sections"
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-[12px] bg-surface border border-line"
      >
        {(
          [
            { id: 'stock', label: t.inventory.tabStock, icon: Boxes },
            { id: 'movements', label: t.inventory.tabMovements, icon: History },
            { id: 'counts', label: t.inventory.tabCounts, icon: ClipboardCheck },
          ] as const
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
              className={`min-h-11 px-4 rounded-[10px] text-xs font-semibold inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                selected
                  ? 'bg-brand text-highlight font-bold rf-brand-shadow'
                  : 'text-ink-muted hover:text-brand hover:bg-highlight-soft'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Stock & Alerts */}
      {activeTab === 'stock' && (
        <Card padded={false}>
          <div className="p-4 sm:p-5 bg-surface-subtle/75 border-b border-line flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={t.inventory.searchPlaceholder}
                aria-label={t.inventory.searchPlaceholder}
                className="w-full min-h-11 pl-10 pr-3.5 py-2 rounded-[10px] border border-line-strong bg-white text-sm text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </div>

            <div
              role="group"
              aria-label="Filter stock status"
              className="inline-flex flex-wrap items-center p-1 rounded-[10px] bg-white border border-line self-start lg:self-auto"
            >
              {(
                [
                  { id: 'all', label: t.inventory.filterAll },
                  { id: 'low', label: t.inventory.filterLow },
                  { id: 'out', label: t.inventory.filterOut },
                  { id: 'damaged', label: t.inventory.filterDamaged },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilter(tab.id);
                    setPage(1);
                  }}
                  aria-pressed={filter === tab.id}
                  className={`min-h-9 px-3 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    filter === tab.id
                      ? 'bg-brand text-highlight font-bold'
                      : 'text-ink-muted hover:text-brand hover:bg-highlight-soft'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 sm:p-6">
            <DataTable
              rows={paginatedStock}
              columns={stockColumns}
              rowKey={(p) => p.id}
              loading={loading}
              caption={t.inventory.title}
              emptyState={
                <EmptyState
                  icon={<PackageX className="w-5 h-5" />}
                  title={t.inventory.emptyTitle}
                  description={t.inventory.emptyBody}
                />
              }
            />

            <Pagination
              page={safePage}
              totalPages={totalPages}
              totalItems={filteredProducts.length}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
              prevLabel={t.catalog.paginationPrev}
              nextLabel={t.catalog.paginationNext}
              rowsPerPageLabel={t.catalog.paginationRows}
              summaryText={`${startIdx}–${endIdx} / ${filteredProducts.length}`}
            />
          </div>
        </Card>
      )}

      {/* Tab 2: Stock Movement Audit Trail */}
      {activeTab === 'movements' && (
        <Card padded={false}>
          <div className="p-4 sm:p-5 bg-surface-subtle/75 border-b border-line flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[16px] font-bold text-ink">{t.inventory.tabMovements}</h2>
            <select
              aria-label={t.inventory.movementTypeLabel}
              value={movementTypeFilter}
              onChange={(e) => {
                setMovementTypeFilter(e.target.value);
                setMovementsPage(1);
              }}
              className="min-h-11 rounded-[10px] border border-line-strong bg-white px-3 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <option value="">{t.inventory.movementFilterAll}</option>
              <option value="addition">{t.inventory.movementTypeAddition}</option>
              <option value="reduction">{t.inventory.movementTypeReduction}</option>
              <option value="adjustment">{t.inventory.movementTypeAdjustment}</option>
              <option value="damage">{t.inventory.movementTypeDamage}</option>
              <option value="stock_count">{t.inventory.movementTypeStockCount}</option>
              <option value="sale">{t.inventory.movementTypeSale}</option>
              <option value="initial">{t.inventory.movementTypeInitial}</option>
            </select>
          </div>
          <div className="p-4 sm:p-6">
            <DataTable
              rows={movements}
              columns={movementColumns}
              rowKey={(m) => m.id}
              loading={loadingMovements}
              caption={t.inventory.tabMovements}
              emptyState={
                <EmptyState
                  icon={<History className="w-5 h-5" />}
                  title={t.inventory.movEmptyTitle}
                  description={t.inventory.movEmptyBody}
                />
              }
            />
            <Pagination
              page={movementsPage}
              totalPages={movementsTotalPages}
              totalItems={movementsTotal}
              pageSize={15}
              onPageChange={setMovementsPage}
              prevLabel={t.catalog.paginationPrev}
              nextLabel={t.catalog.paginationNext}
              rowsPerPageLabel={t.catalog.paginationRows}
              summaryText={`${movementsTotal}`}
            />
          </div>
        </Card>
      )}

      {/* Tab 3: Physical Stock Counts */}
      {activeTab === 'counts' && (
        <Card padded={false}>
          <div className="p-4 sm:p-5 bg-surface-subtle/75 border-b border-line flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[16px] font-bold text-ink">{t.inventory.tabCounts}</h2>
            <Button
              variant="primary"
              size="sm"
              disabled={!canManageInventory || products.length === 0}
              onClick={openStockCountModal}
              icon={<ClipboardCheck className="w-4 h-4" />}
            >
              {t.inventory.startStockCount}
            </Button>
          </div>
          <div className="p-4 sm:p-6">
            <DataTable
              rows={stockCounts}
              columns={countColumns}
              rowKey={(c) => c.id}
              loading={loadingCounts}
              caption={t.inventory.tabCounts}
              emptyState={
                <EmptyState
                  icon={<ClipboardCheck className="w-5 h-5" />}
                  title={t.inventory.countEmptyTitle}
                  description={t.inventory.countEmptyBody}
                />
              }
            />
          </div>
        </Card>
      )}

      {/* Record Stock Movement Modal */}
      <Modal
        open={movementModalOpen}
        title={t.inventory.movementModalTitle}
        onClose={() => setMovementModalOpen(false)}
        closeLabel={t.catalog.cancel}
      >
        <form onSubmit={(e) => void handleSubmitMovement(e)} className="space-y-4">
          {movError ? <ToastNotice tone="error" message={movError} /> : null}

          <div className="space-y-1.5">
            <label htmlFor="rf-mov-product" className="block text-xs font-medium text-ink">
              {t.inventory.colProduct}
            </label>
            <select
              id="rf-mov-product"
              value={movProductId}
              onChange={(e) => {
                setMovProductId(e.target.value);
                const found = products.find((p) => String(p.id) === e.target.value);
                if (found) setMovTargetQuantity(String(found.stockQuantity));
              }}
              required
              className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name} ({p.stockQuantity} {p.unitOfMeasure})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rf-mov-type" className="block text-xs font-medium text-ink">
              {t.inventory.movementTypeLabel}
            </label>
            <select
              id="rf-mov-type"
              value={movType}
              onChange={(e) => setMovType(e.target.value as MovementActionType)}
              className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <option value="addition">{t.inventory.movementTypeAddition}</option>
              <option value="reduction">{t.inventory.movementTypeReduction}</option>
              <option value="adjustment">{t.inventory.movementTypeAdjustment}</option>
              <option value="damage">{t.inventory.movementTypeDamage}</option>
            </select>
          </div>

          {movType === 'adjustment' ? (
            <TextField
              id="rf-mov-target"
              label={t.inventory.movementTargetLabel}
              type="number"
              min={0}
              value={movTargetQuantity}
              onChange={(e) => setMovTargetQuantity(e.target.value)}
              className="font-mono rf-tabular"
              required
            />
          ) : (
            <TextField
              id="rf-mov-qty"
              label={t.inventory.movementQuantityLabel}
              type="number"
              min={1}
              value={movQuantity}
              onChange={(e) => setMovQuantity(e.target.value)}
              className="font-mono rf-tabular"
              required
            />
          )}

          <TextField
            id="rf-mov-reason"
            label={t.inventory.movementReasonLabel}
            value={movReason}
            onChange={(e) => setMovReason(e.target.value)}
            required
          />

          <TextField
            id="rf-mov-ref"
            label={t.inventory.movementReferenceLabel}
            value={movReference}
            onChange={(e) => setMovReference(e.target.value)}
          />

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setMovementModalOpen(false)}>
              {t.catalog.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={movBusy}>
              {t.inventory.movementSave}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Physical Stock Count Modal */}
      <Modal
        open={countModalOpen}
        title={t.inventory.countModalTitle}
        onClose={() => setCountModalOpen(false)}
        closeLabel={t.catalog.cancel}
        size="xl"
      >
        <form onSubmit={(e) => void handleSubmitStockCount(e)} className="space-y-4">
          {countError ? <ToastNotice tone="error" message={countError} /> : null}

          <TextField
            id="rf-count-notes"
            label={t.inventory.countNotesLabel}
            value={countNotes}
            onChange={(e) => setCountNotes(e.target.value)}
          />

          <div className="overflow-x-auto border border-line rounded-[12px]">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-subtle text-xs font-semibold text-ink-muted">
                  <th className="py-2.5 px-3">{t.inventory.colSku}</th>
                  <th className="py-2.5 px-3">{t.inventory.colProduct}</th>
                  <th className="py-2.5 px-3 text-right">{t.inventory.countExpectedCol}</th>
                  <th className="py-2.5 px-3 text-right">{t.inventory.countCountedCol}</th>
                  <th className="py-2.5 px-3 text-right">{t.inventory.countVarianceCol}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {products.map((p) => {
                  const countedVal = Number.parseInt(
                    countedMap[p.id] ?? String(p.stockQuantity),
                    10
                  );
                  const safeCounted = Number.isFinite(countedVal) ? countedVal : 0;
                  const variance = safeCounted - p.stockQuantity;
                  return (
                    <tr key={p.id}>
                      <td className="py-2 px-3 font-mono text-xs text-ink-muted">{p.sku}</td>
                      <td className="py-2 px-3 text-ink font-medium">{p.name}</td>
                      <td className="py-2 px-3 text-right font-mono rf-tabular text-ink-muted">
                        {p.stockQuantity}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min={0}
                          aria-label={`Counted quantity for ${p.name}`}
                          value={countedMap[p.id] ?? String(p.stockQuantity)}
                          onChange={(e) =>
                            setCountedMap((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          className="w-24 min-h-10 rounded-[8px] border border-line bg-surface px-2.5 text-right font-mono text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        />
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono rf-tabular text-xs font-semibold ${
                          variance > 0
                            ? 'text-status-ok'
                            : variance < 0
                              ? 'text-status-danger'
                              : 'text-ink-muted'
                        }`}
                      >
                        {variance > 0 ? `+${variance}` : variance}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCountModalOpen(false)}>
              {t.catalog.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={countBusy}>
              {t.inventory.countSubmit}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

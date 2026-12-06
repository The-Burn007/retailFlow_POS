import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { RF_EASE } from '../../components/ui/MotionPrimitives.tsx';
import {
  AlertTriangle,
  Archive,
  Banknote,
  CheckCircle2,
  Clock,
  Cpu,
  CreditCard,
  Minus,
  PauseCircle,
  Play,
  Plus,
  ReceiptText,
  RefreshCw,
  ScanBarcode,
  Search,
  ShoppingBag,
  Split,
  Trash2,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import { apiClient, type PaymentAdapterInfo } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import { hasPermission } from '../../shared/permissions.ts';
import type {
  CardAdapterId,
  PaymentAttemptStatus,
  PersistedCardPaymentAttempt,
  ProductRecord,
  SalePaymentRecord,
  SaleRecord,
  ShopProfile,
  SuspendedSaleRecord,
  TerminalRecord,
} from '../../shared/types.ts';
import {
  calculateCashChangeCents,
  formatDateTime,
  formatEurCents,
  normalizeBarcode,
  parseEurToCents,
} from '../../shared/format.ts';
import { calculateCartTotals, calculatePaymentSettlement } from '../../shared/money.ts';
import type { PrinterAvailabilityCheck } from '../../shared/hardware/types.ts';
import {
  attachKeyboardWedgeScanner,
  validateBarcodeFormat,
} from '../../lib/hardware/scanner.ts';
import { defaultClientHardwareRegistry } from '../../lib/hardware/device-registry.ts';
import { defaultCardPaymentAttemptStore } from '../../lib/offline/payment-attempt-store.ts';
import { DEV_FIXTURE_PRODUCTS } from '../../lib/fixtures/devFixtures.ts';
import { Card } from '../../components/ui/Card.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ToastNotice } from '../../components/ui/Toast.tsx';
import {
  ReceiptModal,
  saleRecordToReceiptData,
  type ReceiptPreviewData,
} from '../sales/ReceiptModal.tsx';
import { PosCartThumbnail, PosProductTile } from './PosProductTile.tsx';

interface PosFoundationViewProps {
  products: ProductRecord[];
  shop: ShopProfile | null;
  terminals: TerminalRecord[];
  onRefreshWorkspace: () => Promise<void>;
  onLocalProductsUpdated?: (products: ProductRecord[]) => void;
  onOpenHardwareDiagnostics?: () => void;
}

interface CartLine {
  product: ProductRecord;
  quantity: number;
}

type CheckoutMode = 'cash' | 'card' | 'split';

function generateClientUuid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function PosFoundationView({
  products,
  shop,
  terminals,
  onRefreshWorkspace,
  onLocalProductsUpdated,
  onOpenHardwareDiagnostics,
}: PosFoundationViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, staff, sessionInfo, getToken, handleApiAuthError } = useAuth();
  const {
    isOnline,
    recordOfflineCashSale,
    getCheckoutCheckpoint,
    saveCheckoutCheckpoint,
    clearCheckoutCheckpoint,
  } = useOffline();

  const scannerInputRef = useRef<HTMLInputElement | null>(null);

  const usingFixtures = !isAuthenticated && products.length === 0;
  const catalogSource = useMemo(
    () => (usingFixtures ? DEV_FIXTURE_PRODUCTS : products).filter((p) => p.isActive),
    [usingFixtures, products]
  );

  const categories = useMemo(() => {
    const unique = Array.from(new Set(catalogSource.map((p) => p.category)));
    return ['__all__', ...unique];
  }, [catalogSource]);

  const activeTerminal = useMemo(() => {
    if (sessionInfo?.terminalId) {
      const matched = terminals.find((term) => term.id === sessionInfo.terminalId);
      if (matched) return matched;
    }
    return terminals.find((term) => term.status === 'active') ?? null;
  }, [sessionInfo?.terminalId, terminals]);

  // Catalog browsing & barcode scanning
  const [selectedCategory, setSelectedCategory] = useState('__all__');
  const [scanQuery, setScanQuery] = useState('');
  const deferredQuery = useDeferredValue(scanQuery);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);

  // Active cart & server draft state
  const [cartLines, setCartLines] = useState<CartLine[]>([]);
  const [clientSaleUuid, setClientSaleUuid] = useState<string>(() => generateClientUuid('sale'));
  const [activeDraftSale, setActiveDraftSale] = useState<SaleRecord | null>(null);
  const [justAddedProductId, setJustAddedProductId] = useState<number | null>(null);
  const justAddedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (justAddedTimerRef.current !== null) {
        window.clearTimeout(justAddedTimerRef.current);
      }
    };
  }, []);

  // Payment controls
  const [checkoutMode, setCheckoutMode] = useState<CheckoutMode>('cash');
  const [cashTenderedRaw, setCashTenderedRaw] = useState('');
  const [splitAmountRaw, setSplitAmountRaw] = useState('');
  const [cardReference, setCardReference] = useState('');
  const [adapters, setAdapters] = useState<PaymentAdapterInfo[]>([
    {
      adapterId: 'external_bank_terminal',
      label:
        locale === 'es'
          ? 'Datáfono externo (verificación manual)'
          : 'External card terminal (manual check)',
      isSimulated: false,
      supportsOutcomeSimulation: false,
    },
  ]);
  const [selectedAdapterId, setSelectedAdapterId] =
    useState<Exclude<CardAdapterId, 'cash_drawer'>>('external_bank_terminal');
  const [devSimulatedOutcome, setDevSimulatedOutcome] =
    useState<PaymentAttemptStatus>('approved');
  const [reconcileRefByPayment, setReconcileRefByPayment] = useState<Record<number, string>>({});

  // Suspended carts & modals
  const [suspendedCarts, setSuspendedCarts] = useState<SuspendedSaleRecord[]>([]);
  const [suspendedModalOpen, setSuspendedModalOpen] = useState(false);
  const [suspendPromptOpen, setSuspendPromptOpen] = useState(false);
  const [suspendLabel, setSuspendLabel] = useState('');
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [receiptModalData, setReceiptModalData] = useState<ReceiptPreviewData | null>(null);
  const [isPostCompletionReceipt, setIsPostCompletionReceipt] = useState(false);

  // Status & feedback
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(
    null
  );

  // Stable payment idempotency key for single-click quick cash protection
  const quickCashKeyRef = useRef<string | null>(null);

  // Persisted pre-dispatch card payment attempt (reuses exact idempotencyKey on retry)
  const [persistedCardAttempt, setPersistedCardAttempt] =
    useState<PersistedCardPaymentAttempt | null>(null);

  // Hardware printer/drawer readiness (only enables manual cash drawer button for cash:manage)
  const [activePrinter, setActivePrinter] = useState<PrinterAvailabilityCheck | null>(null);
  const canOpenManualCashDrawer = hasPermission(staff?.role, 'cash:manage');

  // Focus scanner on mount for rapid keyboard-wedge barcode input
  useEffect(() => {
    scannerInputRef.current?.focus();
  }, []);

  // Offline financial safety: card and split-card modes are disabled when offline
  useEffect(() => {
    if (!isOnline && checkoutMode !== 'cash') {
      setCheckoutMode('cash');
    }
  }, [checkoutMode, isOnline]);

  // Crash recovery: restore persisted in-progress checkout cart once catalog loads
  const checkpointRestoredRef = useRef(false);
  useEffect(() => {
    if (checkpointRestoredRef.current || catalogSource.length === 0 || cartLines.length > 0) {
      return;
    }
    checkpointRestoredRef.current = true;
    let cancelled = false;
    void getCheckoutCheckpoint().then((checkpoint) => {
      if (cancelled || !checkpoint || checkpoint.lines.length === 0) return;
      const restoredLines: CartLine[] = [];
      for (const saved of checkpoint.lines) {
        const matched = catalogSource.find((p) => p.id === saved.productId);
        if (matched && saved.quantity > 0) {
          restoredLines.push({ product: matched, quantity: saved.quantity });
        }
      }
      if (restoredLines.length > 0) {
        setCartLines(restoredLines);
        setClientSaleUuid(checkpoint.clientSaleUuid || generateClientUuid('sale'));
        setCashTenderedRaw(checkpoint.cashTenderedRaw || '');
        setToast({ tone: 'info', message: t.pos.recoveredCartNotice });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [catalogSource, cartLines.length, getCheckoutCheckpoint, t.pos.recoveredCartNotice]);

  // Crash recovery: persist in-progress cart state continuously to IndexedDB/SQLite
  useEffect(() => {
    if (activeDraftSale) return;
    if (cartLines.length === 0) {
      void clearCheckoutCheckpoint();
      return;
    }
    void saveCheckoutCheckpoint({
      id: 'active_pos_cart',
      clientSaleUuid,
      terminalCode: activeTerminal?.code ?? 'TERM-01',
      checkoutMode: isOnline ? checkoutMode : 'cash',
      cashTenderedRaw,
      lines: cartLines.map((line) => ({
        productId: line.product.id,
        sku: line.product.sku,
        name: line.product.name,
        unitPriceCents: line.product.unitPriceCents,
        quantity: line.quantity,
      })),
      updatedAt: new Date().toISOString(),
    });
  }, [
    activeDraftSale,
    activeTerminal?.code,
    cartLines,
    cashTenderedRaw,
    checkoutMode,
    clearCheckoutCheckpoint,
    clientSaleUuid,
    isOnline,
    saveCheckoutCheckpoint,
  ]);

  // Priority 4: Mirror server terminals to IndexedDB and hydrate persisted device assignment
  useEffect(() => {
    if (terminals.length > 0) {
      void defaultClientHardwareRegistry.mirrorServerTerminals(terminals);
    }
  }, [terminals]);

  useEffect(() => {
    const code = activeTerminal?.code ?? 'TERM-01';
    let cancelled = false;
    void defaultClientHardwareRegistry.loadPersistedRegistration(code).then((reg) => {
      if (cancelled || !reg) return;
      if (
        reg.selectedCardAdapterId &&
        adapters.some((a) => a.adapterId === reg.selectedCardAdapterId)
      ) {
        setSelectedAdapterId(reg.selectedCardAdapterId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTerminal?.code, adapters]);

  // Hydrate any locally persisted card payment attempt for the active sale UUID
  useEffect(() => {
    let cancelled = false;
    void defaultCardPaymentAttemptStore.getAttempt(clientSaleUuid).then((attempt) => {
      if (!cancelled) {
        setPersistedCardAttempt(attempt);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [clientSaleUuid]);

  const loadPosMetadata = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const token = await getToken();
      if (!token) return;
      const [adapterList, heldList, printerChecks] = await Promise.all([
        apiClient.listPaymentAdapters(token),
        apiClient.listSuspendedSales(token),
        apiClient.checkPrinterAvailability(token).catch(() => []),
      ]);
      if (adapterList.length > 0) {
        setAdapters(adapterList);
      }
      setSuspendedCarts(heldList);
      const list = Array.isArray(printerChecks) ? printerChecks : [printerChecks];
      const persisted = await defaultClientHardwareRegistry.loadPersistedRegistration(
        activeTerminal?.code ?? 'TERM-01'
      );
      const preferred =
        (persisted?.selectedPrinterAdapterId
          ? list.find((p) => p.adapterId === persisted.selectedPrinterAdapterId)
          : null) ??
        list.find((p) => p.available) ??
        list[0] ??
        null;
      setActivePrinter(preferred);
    } catch (error) {
      handleApiAuthError(error);
    }
  }, [activeTerminal?.code, getToken, handleApiAuthError, isAuthenticated]);

  useEffect(() => {
    void loadPosMetadata();
  }, [loadPosMetadata]);

  const visibleProducts = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return catalogSource.filter((item) => {
      if (selectedCategory !== '__all__' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        (item.barcode ?? '').toLowerCase().includes(q)
      );
    });
  }, [catalogSource, selectedCategory, deferredQuery]);

  // Authoritative decimal-safe cart totals (BigInt cents)
  const localTotals = useMemo(
    () =>
      calculateCartTotals(
        cartLines.map((line) => ({
          unitPriceCents: line.product.unitPriceCents,
          quantity: line.quantity,
        }))
      ),
    [cartLines]
  );

  const effectiveTotalCents = activeDraftSale ? activeDraftSale.totalCents : localTotals.totalCents;
  const activePayments: SalePaymentRecord[] = activeDraftSale?.payments ?? [];
  const settlement = useMemo(
    () => calculatePaymentSettlement(effectiveTotalCents, activePayments),
    [effectiveTotalCents, activePayments]
  );

  const isCartLocked = activeDraftSale !== null;
  const remainingDueCents = settlement.remainingDueCents;

  const resetCheckout = useCallback(() => {
    void defaultCardPaymentAttemptStore.clearAttempt(clientSaleUuid);
    void clearCheckoutCheckpoint();
    setPersistedCardAttempt(null);
    setCartLines([]);
    setActiveDraftSale(null);
    setClientSaleUuid(generateClientUuid('sale'));
    quickCashKeyRef.current = null;
    setCashTenderedRaw('');
    setSplitAmountRaw('');
    setCardReference('');
    setReconcileRefByPayment({});
    setScanFeedback(null);
    setTimeout(() => scannerInputRef.current?.focus(), 40);
  }, [clearCheckoutCheckpoint, clientSaleUuid]);

  const addProductToCart = (product: ProductRecord) => {
    if (isCartLocked) {
      setToast({ tone: 'info', message: t.pos.cartLockedNote });
      return;
    }
    setScanFeedback(null);
    setToast(null);

    const existing = cartLines.find((line) => line.product.id === product.id);
    const nextQty = (existing?.quantity ?? 0) + 1;
    if (!usingFixtures && product.stockQuantity <= 0) {
      setScanFeedback(t.pos.scannerOutOfStock);
      return;
    }
    if (!usingFixtures && nextQty > product.stockQuantity) {
      setScanFeedback(
        `${product.name}: ${product.stockQuantity} ${t.common.unitsShort} ${t.pos.stockShort.toLowerCase()}`
      );
      return;
    }

    setCartLines((prev) => {
      if (existing) {
        return prev.map((line) =>
          line.product.id === product.id ? { ...line, quantity: line.quantity + 1 } : line
        );
      }
      return [...prev, { product, quantity: 1 }];
    });

    setJustAddedProductId(product.id);
    if (justAddedTimerRef.current !== null) {
      window.clearTimeout(justAddedTimerRef.current);
    }
    justAddedTimerRef.current = window.setTimeout(() => {
      setJustAddedProductId(null);
      justAddedTimerRef.current = null;
    }, 420);
  };

  const adjustQuantity = (productId: number, delta: number) => {
    if (isCartLocked) return;
    setScanFeedback(null);
    setCartLines((prev) =>
      prev
        .map((line) => {
          if (line.product.id !== productId) return line;
          const nextQty = line.quantity + delta;
          if (!usingFixtures && delta > 0 && nextQty > line.product.stockQuantity) {
            setScanFeedback(
              `${line.product.name}: ${line.product.stockQuantity} ${t.common.unitsShort}`
            );
            return line;
          }
          return { ...line, quantity: nextQty };
        })
        .filter((line) => line.quantity > 0)
    );
  };

  const removeLine = (productId: number) => {
    if (isCartLocked) return;
    setCartLines((prev) => prev.filter((line) => line.product.id !== productId));
  };

  const resolveScannedCode = useCallback(
    (rawCode: string, fromRapidWedge: boolean) => {
      const validation = validateBarcodeFormat(rawCode);
      if (!validation.valid) {
        setScanFeedback(t.pos.scannerInvalidFormat);
        if (fromRapidWedge) setScanQuery('');
        return;
      }

      const cleaned = normalizeBarcode(validation.normalized).toLowerCase();
      const exact = catalogSource.find(
        (p) =>
          (p.barcode && p.barcode.toLowerCase() === cleaned) ||
          p.sku.toLowerCase() === cleaned
      );
      if (exact) {
        addProductToCart(exact);
        setScanQuery('');
      } else if (!fromRapidWedge && visibleProducts.length === 1) {
        addProductToCart(visibleProducts[0]);
        setScanQuery('');
      } else {
        setScanFeedback(`${t.pos.scannerNotFound} (${validation.normalized})`);
        if (fromRapidWedge) setScanQuery('');
      }
    },
    [catalogSource, visibleProducts, t.pos.scannerInvalidFormat, t.pos.scannerNotFound, isCartLocked, cartLines, usingFixtures]
  );

  // Priority 7: Pause global keyboard-wedge listener whenever any checkout modal is open
  const isCheckoutModalOpen =
    Boolean(receiptModalData) || cancelModalOpen || suspendPromptOpen || suspendedModalOpen;

  // Global USB HID keyboard-wedge scanner listener (never interferes with normal text inputs or open modals)
  useEffect(() => {
    if (isCheckoutModalOpen) return;
    const scanner = attachKeyboardWedgeScanner({
      duplicateCooldownMs: 180,
      onScan: (scanEvent) => {
        resolveScannedCode(scanEvent.normalizedValue, true);
      },
      onInvalidScan: () => {
        setScanFeedback(t.pos.scannerInvalidFormat);
        setScanQuery('');
      },
    });
    scanner.start();
    return () => scanner.stop();
  }, [isCheckoutModalOpen, resolveScannedCode, t.pos.scannerInvalidFormat]);

  const handleBarcodeSubmit = (event: FormEvent) => {
    event.preventDefault();
    const raw = scanQuery.trim();
    if (!raw) return;
    resolveScannedCode(raw, false);
  };

  const handleOpenCashDrawer = async () => {
    if (!isAuthenticated || !canOpenManualCashDrawer || !activePrinter?.supportsCashDrawerKick || busy) {
      return;
    }
    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.openHardwareCashDrawer(token, {
        adapterId: activePrinter.adapterId,
        reason: `POS manual drawer trigger (${activeTerminal?.code ?? 'TERM-01'})`,
        saleNumber: activeDraftSale?.saleNumber,
      });
      setToast({ tone: 'success', message: t.pos.cashDrawerOpenedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: t.pos.cashDrawerUnsupported,
            en: t.pos.cashDrawerUnsupported,
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  // Ensure server-side draft sale exists (strictly idempotent by clientSaleUuid)
  const ensureServerDraft = async (token: string): Promise<SaleRecord> => {
    if (activeDraftSale) return activeDraftSale;
    const response = await apiClient.createSaleDraft(token, {
      clientSaleUuid,
      terminalId: activeTerminal?.id ?? null,
      items: cartLines.map((line) => ({
        productId: line.product.id,
        quantity: line.quantity,
      })),
    });
    setActiveDraftSale(response.sale);
    return response.sale;
  };

  const completeOfflineCashTransaction = async (tenderedCents: number) => {
    const { sale: offlineSale, updatedProducts } = await recordOfflineCashSale({
      clientSaleUuid,
      terminalId: activeTerminal?.id ?? null,
      terminalCode: activeTerminal?.code ?? 'TERM-01',
      cashierStaffId: staff?.id ?? null,
      cashierName: staff?.displayName ?? (locale === 'es' ? 'Cajero' : 'Cashier'),
      cashTenderedCents: tenderedCents,
      items: cartLines,
    });
    if (onLocalProductsUpdated && updatedProducts.length > 0) {
      onLocalProductsUpdated(updatedProducts);
    }
    setReceiptModalData({
      saleNumber: offlineSale.localReceiptRef,
      occurredAt: offlineSale.occurredAt,
      terminalCode: offlineSale.terminalCode,
      cashierName: offlineSale.cashierName,
      status: 'completed',
      subtotalCents: offlineSale.subtotalCents,
      totalCents: offlineSale.totalCents,
      paidCents: offlineSale.totalCents,
      changeDueCents: offlineSale.changeDueCents,
      items: offlineSale.items.map((item, idx) => ({
        key: `${item.productId}_${idx}`,
        name: item.name,
        sku: item.sku,
        quantity: item.quantity,
        unitPriceCents: item.unitPriceCents,
        lineTotalCents: item.lineTotalCents,
      })),
      payments: [
        {
          key: offlineSale.operationId,
          method: 'cash',
          status: 'approved',
          amountCents: offlineSale.totalCents,
          tenderedCents: offlineSale.cashTenderedCents,
          changeDueCents: offlineSale.changeDueCents,
          providerReference: offlineSale.localReceiptRef,
          isSimulated: false,
        },
      ],
    });
    setIsPostCompletionReceipt(true);
    setToast({
      tone: 'success',
      message: `${t.pos.offlineCashRecordedOk} (${offlineSale.localReceiptRef})`,
    });
    resetCheckout();
  };

  // Quick 1-click Cash payment + atomic confirmation (with seamless offline cash fallback)
  const handleQuickCashComplete = async () => {
    if (!isAuthenticated || cartLines.length === 0 || busy) return;
    const amountToApply = remainingDueCents;
    if (amountToApply <= 0) {
      await handleConfirmSale();
      return;
    }

    const parsedTendered = parseEurToCents(cashTenderedRaw);
    const tendered = parsedTendered !== null ? parsedTendered : amountToApply;
    if (tendered < amountToApply) {
      setToast({ tone: 'error', message: t.pos.cashInsufficient });
      return;
    }

    setBusy(true);
    setToast(null);
    try {
      // Offline Cash Path: immediately persist locally and queue for idempotent sync
      if (!isOnline && !activeDraftSale) {
        await completeOfflineCashTransaction(tendered);
        return;
      }

      const token = await getToken();
      if (!token) return;

      const draft = await ensureServerDraft(token);
      const idempotencyKey =
        quickCashKeyRef.current ?? `${clientSaleUuid}_cash_${Date.now()}`;
      quickCashKeyRef.current = idempotencyKey;

      const payRes = await apiClient.recordSalePayment(token, draft.id, {
        idempotencyKey,
        method: 'cash',
        amountCents: amountToApply,
        tenderedCents: tendered,
      });
      setActiveDraftSale(payRes.sale);

      const confirmRes = await apiClient.confirmSale(token, draft.id);
      setReceiptModalData(saleRecordToReceiptData(confirmRes.sale));
      setIsPostCompletionReceipt(true);
      setToast({ tone: 'success', message: `${t.pos.saleCompletedOk} (${confirmRes.sale.saleNumber})` });
      resetCheckout();
      await onRefreshWorkspace();
    } catch (error) {
      // Graceful fallback to offline cash sale if internet drops mid-checkout BEFORE a server draft existed
      const isNetworkFailure =
        error instanceof TypeError ||
        (error instanceof Error && /network|failed to fetch|load failed/i.test(error.message));
      if (isNetworkFailure && !activeDraftSale) {
        try {
          await completeOfflineCashTransaction(tendered);
          return;
        } catch (offlineErr) {
          setToast({
            tone: 'error',
            message: formatUserError(offlineErr, locale, {
              es: 'No se pudo guardar la venta en efectivo sin conexión.',
              en: 'Could not save the offline cash sale.',
            }),
          });
          return;
        }
      }

      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo completar la venta en efectivo.',
            en: 'Could not complete the cash sale.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  // Record a partial or full payment leg (cash or card) with durable pre-dispatch idempotency
  const handleRecordPaymentLeg = async (method: 'cash' | 'card') => {
    if (!isAuthenticated || cartLines.length === 0 || busy) return;
    if (method === 'card' && !isOnline) {
      setToast({ tone: 'error', message: t.pos.offlineCardDisabled });
      return;
    }
    if (remainingDueCents <= 0) return;

    const requestedCents =
      checkoutMode === 'split'
        ? parseEurToCents(splitAmountRaw) ?? remainingDueCents
        : remainingDueCents;

    if (!requestedCents || requestedCents <= 0 || requestedCents > remainingDueCents) {
      setToast({
        tone: 'error',
        message: `${t.pos.remainingLabel}: ${formatEurCents(remainingDueCents, locale)}`,
      });
      return;
    }

    let tenderedCents: number | undefined;
    if (method === 'cash') {
      const parsedTendered = parseEurToCents(cashTenderedRaw);
      tenderedCents = parsedTendered !== null ? parsedTendered : requestedCents;
      if (tenderedCents < requestedCents) {
        setToast({ tone: 'error', message: t.pos.cashInsufficient });
        return;
      }
    }

    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;

      const draft = await ensureServerDraft(token);

      let idempotencyKey: string;
      let dispatchAmountCents = requestedCents;
      let dispatchAdapterId = selectedAdapterId;
      let dispatchReference = cardReference.trim();

      if (method === 'card') {
        // Priority 2: Persist stable idempotencyKey BEFORE contacting external terminal / server;
        // retries reuse the exact same key and parameters to prevent duplicate charges.
        const prepared = await defaultCardPaymentAttemptStore.prepareCardAttempt({
          clientSaleUuid,
          saleId: draft.id,
          adapterId: selectedAdapterId,
          amountCents: requestedCents,
          providerReference: dispatchReference,
        });
        setPersistedCardAttempt(prepared.attempt);
        idempotencyKey = prepared.attempt.idempotencyKey;
        dispatchAmountCents = prepared.attempt.amountCents;
        dispatchAdapterId = prepared.attempt.adapterId;
        dispatchReference = prepared.attempt.providerReference || dispatchReference;
      } else {
        idempotencyKey = generateClientUuid('pay_cash');
      }

      const res = await apiClient.recordSalePayment(token, draft.id, {
        idempotencyKey,
        method,
        amountCents: dispatchAmountCents,
        tenderedCents: method === 'cash' ? tenderedCents : null,
        adapterId: method === 'card' ? dispatchAdapterId : undefined,
        providerReference: method === 'card' ? dispatchReference : undefined,
        simulatedOutcome:
          method === 'card' && dispatchAdapterId === 'dev_simulated_card'
            ? devSimulatedOutcome
            : undefined,
      });

      if (method === 'card') {
        const updatedAttempt = await defaultCardPaymentAttemptStore.recordAttemptOutcome(
          clientSaleUuid,
          {
            saleId: res.sale.id,
            status: res.payment.status,
            providerReference: res.payment.providerReference,
            lastError: res.payment.failureReason,
          }
        );
        setPersistedCardAttempt(
          updatedAttempt &&
            (updatedAttempt.status === 'pending' || updatedAttempt.status === 'unknown')
            ? updatedAttempt
            : null
        );
      }

      setActiveDraftSale(res.sale);
      setCashTenderedRaw('');
      setSplitAmountRaw('');
      setCardReference('');

      if (res.payment.status === 'unknown') {
        setToast({ tone: 'error', message: t.pos.reconcileUncertainBanner });
      } else if (res.payment.status === 'declined' || res.payment.status === 'cancelled') {
        setToast({
          tone: 'error',
          message: res.payment.failureReason || t.pos[`paymentStatus_${res.payment.status}`],
        });
      } else if (res.payment.status === 'pending') {
        setToast({ tone: 'info', message: t.pos.reconcilePendingTitle });
      }
    } catch (error) {
      if (method === 'card') {
        const errMessage = formatUserError(error, locale, {
          es: 'Se interrumpió la conexión durante el pago con tarjeta.',
          en: 'Connection interrupted during card payment.',
        });
        const interrupted = await defaultCardPaymentAttemptStore.markTransportInterrupted(
          clientSaleUuid,
          errMessage
        );
        if (interrupted) {
          setPersistedCardAttempt(interrupted);
        }
      }
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo registrar el pago.',
            en: 'Could not record the payment.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  // Explicit operator action to clear a locally persisted unresolved card attempt
  const handleClearPersistedCardAttempt = async () => {
    await defaultCardPaymentAttemptStore.clearAttempt(clientSaleUuid);
    setPersistedCardAttempt(null);
  };

  // Reconcile a pending or uncertain card payment leg without ever creating a duplicate charge
  const handleReconcilePayment = async (
    payment: SalePaymentRecord,
    action: 'query_status' | 'confirm_approved' | 'confirm_declined' | 'confirm_cancelled',
    simulatedResolvedStatus?: PaymentAttemptStatus
  ) => {
    if (!activeDraftSale || busy) return;
    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;

      const res = await apiClient.reconcileSalePayment(token, activeDraftSale.id, payment.id, {
        action,
        providerReference: reconcileRefByPayment[payment.id]?.trim() || payment.providerReference,
        simulatedResolvedStatus,
      });

      const resolvedLeg = res.sale.payments.find((p) => p.id === payment.id);
      if (resolvedLeg) {
        const updatedAttempt = await defaultCardPaymentAttemptStore.recordAttemptOutcome(
          clientSaleUuid,
          {
            saleId: res.sale.id,
            status: resolvedLeg.status,
            providerReference: resolvedLeg.providerReference,
            lastError: resolvedLeg.failureReason,
          }
        );
        setPersistedCardAttempt(
          updatedAttempt &&
            (updatedAttempt.status === 'pending' || updatedAttempt.status === 'unknown')
            ? updatedAttempt
            : null
        );
      }

      setActiveDraftSale(res.sale);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo comprobar el estado del pago.',
            en: 'Could not check the payment status.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSale = async () => {
    if (!activeDraftSale || busy) return;
    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;
      const confirmRes = await apiClient.confirmSale(token, activeDraftSale.id);
      setReceiptModalData(saleRecordToReceiptData(confirmRes.sale));
      setIsPostCompletionReceipt(true);
      setToast({
        tone: 'success',
        message: `${t.pos.saleCompletedOk} (${confirmRes.sale.saleNumber})`,
      });
      resetCheckout();
      await onRefreshWorkspace();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo completar la venta.',
            en: 'Could not complete the sale.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSuspendCart = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAuthenticated || cartLines.length === 0 || isCartLocked || busy) return;
    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.createSuspendedSale(token, {
        label: suspendLabel.trim(),
        terminalId: activeTerminal?.id ?? null,
        items: cartLines.map((line) => ({
          productId: line.product.id,
          quantity: line.quantity,
        })),
      });
      setSuspendPromptOpen(false);
      setSuspendLabel('');
      resetCheckout();
      await loadPosMetadata();
      setToast({ tone: 'success', message: t.pos.cartSuspendedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo aparcar el ticket.',
            en: 'Could not hold the ticket.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResumeSuspended = async (held: SuspendedSaleRecord) => {
    if (isCartLocked || busy) return;
    setBusy(true);
    try {
      const token = await getToken();
      if (!token) return;
      const resumed = await apiClient.resumeSuspendedSale(token, held.id);
      const nextLines: CartLine[] = [];
      for (const snap of resumed.items) {
        const matched = catalogSource.find((p) => p.id === snap.productId);
        if (matched) {
          nextLines.push({ product: matched, quantity: snap.quantity });
        }
      }
      setCartLines(nextLines);
      setClientSaleUuid(generateClientUuid('sale'));
      setActiveDraftSale(null);
      setSuspendedModalOpen(false);
      await loadPosMetadata();
      setToast({ tone: 'success', message: t.pos.cartResumedOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo recuperar el ticket.',
            en: 'Could not resume the ticket.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardSuspended = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.discardSuspendedSale(token, id);
      await loadPosMetadata();
    } catch (error) {
      handleApiAuthError(error);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelSale = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeDraftSale) {
      setCancelModalOpen(false);
      resetCheckout();
      return;
    }
    setBusy(true);
    setToast(null);
    try {
      const token = await getToken();
      if (!token) return;
      await apiClient.cancelSale(
        token,
        activeDraftSale.id,
        cancelReason.trim() || t.pos.cancelReasonDefault
      );
      setCancelModalOpen(false);
      setCancelReason('');
      resetCheckout();
      setToast({ tone: 'info', message: t.pos.saleCancelledOk });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setToast({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cancelar la venta.',
            en: 'Could not cancel the sale.',
          }),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const openCurrentReceiptPreview = () => {
    if (activeDraftSale) {
      setReceiptModalData(saleRecordToReceiptData(activeDraftSale));
      setIsPostCompletionReceipt(false);
      return;
    }
    if (cartLines.length === 0) return;
    setReceiptModalData({
      saleNumber: locale === 'es' ? 'VISTA PREVIA' : 'PREVIEW',
      occurredAt: new Date().toISOString(),
      terminalCode: activeTerminal?.code ?? 'TERM-01',
      cashierName: staff?.displayName ?? '—',
      status: 'preview',
      subtotalCents: localTotals.subtotalCents,
      totalCents: localTotals.totalCents,
      paidCents: 0,
      changeDueCents: null,
      items: cartLines.map((line, idx) => ({
        key: String(line.product.id),
        name: line.product.name,
        sku: line.product.sku,
        quantity: line.quantity,
        unitPriceCents: line.product.unitPriceCents,
        lineTotalCents: localTotals.lines[idx]?.lineTotalCents ?? 0,
      })),
      payments: [],
    });
    setIsPostCompletionReceipt(false);
  };

  const cashTargetCents =
    checkoutMode === 'split'
      ? parseEurToCents(splitAmountRaw) ?? remainingDueCents
      : remainingDueCents;
  const parsedCashTenderedCents = parseEurToCents(cashTenderedRaw);
  const liveChangeCents =
    parsedCashTenderedCents !== null
      ? calculateCashChangeCents(cashTargetCents, parsedCashTenderedCents)
      : null;

  const canCompleteNow =
    Boolean(activeDraftSale) &&
    settlement.isFullySettled &&
    !settlement.hasPendingPayment &&
    !settlement.hasUncertainPayment;

  const isDevSimulatorSelected = selectedAdapterId === 'dev_simulated_card';

  return (
    <div className="space-y-5">
      {/* Header Strip: Title + Live Terminal/Cashier + Suspended Carts Action */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-ink tracking-tight leading-tight">
            {t.pos.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.pos.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAuthenticated ? (
            <div className="text-xs text-ink-muted rf-tabular flex items-center gap-3 bg-surface border border-line rounded-[10px] px-3 py-2">
              <span>
                {t.pos.terminalLabel}:{' '}
                <strong className="font-mono text-ink">{activeTerminal?.code ?? 'TERM-01'}</strong>
              </span>
              <span aria-hidden="true" className="text-line-strong">
                ·
              </span>
              <span>
                {t.pos.cashierLabel}:{' '}
                <strong className="text-ink">{staff?.displayName ?? '—'}</strong>
              </span>
            </div>
          ) : null}

          {isAuthenticated && canOpenManualCashDrawer && activePrinter?.supportsCashDrawerKick ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              icon={<Archive className="w-4 h-4" />}
              onClick={() => void handleOpenCashDrawer()}
            >
              {t.pos.openCashDrawer}
            </Button>
          ) : null}

          {onOpenHardwareDiagnostics ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<Cpu className="w-4 h-4" />}
              onClick={onOpenHardwareDiagnostics}
            >
              {t.pos.hardwareDiagnostics}
            </Button>
          ) : null}

          {isAuthenticated ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<Clock className="w-4 h-4" />}
              onClick={() => {
                void loadPosMetadata();
                setSuspendedModalOpen(true);
              }}
            >
              {t.pos.suspendedButton} ({suspendedCarts.length})
            </Button>
          ) : null}
        </div>
      </div>

      {!isAuthenticated ? (
        <ToastNotice
          tone="info"
          message={`${t.pos.layoutScopeTitle} — ${t.pos.layoutScopeBody}`}
        />
      ) : null}

      {!isOnline ? (
        <div
          role="status"
          className="rounded-[12px] bg-highlight border border-highlight-border px-4 py-3 text-xs font-medium text-highlight-ink flex items-start gap-2.5"
        >
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{t.pos.offlineModeBanner}</span>
        </div>
      ) : null}

      {toast ? <ToastNotice tone={toast.tone} message={toast.message} /> : null}

      {usingFixtures ? (
        <FixtureNotice
          label={t.common.devDataLabel}
          description={t.common.devDataDescription}
        />
      ) : null}

      {/* Dual-Pane Visual POS Workstation: Image-First Gallery + Compact Sticky Cart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Pane (67% desktop): Compact Search/Scanner + Category Tabs + Large Photo Grid */}
        <div className="xl:col-span-8 space-y-4 min-w-0">
          {/* Compact Search, Barcode Scanner & Category Navigation Bar */}
          <div className="rounded-[12px] bg-surface border border-line rf-card-shadow p-3.5 sm:p-4 space-y-3">
            <form onSubmit={handleBarcodeSubmit} className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  ref={scannerInputRef}
                  type="text"
                  data-rf-scanner-input="true"
                  value={scanQuery}
                  onChange={(e) => {
                    setScanQuery(e.target.value);
                    if (scanFeedback) setScanFeedback(null);
                  }}
                  placeholder={t.pos.scannerPlaceholder}
                  aria-label={t.pos.scannerPlaceholder}
                  className="w-full min-h-11 rounded-[10px] border border-line bg-surface-subtle pl-10 pr-10 py-2 text-sm text-ink placeholder:text-ink-muted/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
                {scanQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setScanQuery('');
                      setScanFeedback(null);
                      scannerInputRef.current?.focus();
                    }}
                    aria-label={locale === 'es' ? 'Limpiar búsqueda' : 'Clear search'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : null}
              </div>
              <Button
                type="submit"
                variant="primary"
                icon={<ScanBarcode className="w-4 h-4" />}
                disabled={isCartLocked}
              >
                {t.pos.scannerAction}
              </Button>
            </form>

            {scanFeedback ? (
              <p role="alert" className="text-xs font-medium text-status-warn">
                {scanFeedback}
              </p>
            ) : null}

            {/* Compact Category Filter Strip */}
            <div className="flex items-center justify-between gap-3">
              <div
                role="group"
                aria-label="Categories"
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5 flex-wrap"
              >
                {categories.map((cat) => {
                  const isSelected = selectedCategory === cat;
                  const label = cat === '__all__' ? t.common.allCategories : cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      aria-pressed={isSelected}
                      className={`relative min-h-11 px-3.5 rounded-[10px] text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                        isSelected
                          ? 'text-highlight'
                          : 'bg-surface-subtle text-ink-muted border border-line hover:text-brand hover:bg-highlight-soft/70'
                      }`}
                    >
                      {isSelected ? (
                        <motion.span
                          layoutId="rf-pos-category-pill"
                          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                          className="absolute inset-0 rounded-[10px] bg-brand rf-brand-shadow"
                          aria-hidden="true"
                        />
                      ) : null}
                      <span className="relative z-10">{label}</span>
                    </button>
                  );
                })}
              </div>

              <span className="hidden sm:inline text-xs text-ink-muted rf-tabular whitespace-nowrap shrink-0">
                {visibleProducts.length}
              </span>
            </div>
          </div>

          {/* Spacious Image-First Product Grid */}
          {visibleProducts.length === 0 ? (
            <div className="rounded-[12px] bg-surface border border-line rf-card-shadow p-6">
              <EmptyState
                icon={<Search className="w-5 h-5" />}
                title={locale === 'es' ? 'Sin resultados' : 'No products found'}
                description={
                  locale === 'es'
                    ? 'Prueba con otro nombre, código de barras o categoría.'
                    : 'Try a different name, barcode, or category.'
                }
                action={
                  scanQuery || selectedCategory !== '__all__' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setScanQuery('');
                        setSelectedCategory('__all__');
                        setScanFeedback(null);
                      }}
                    >
                      {locale === 'es' ? 'Mostrar todos' : 'Show all products'}
                    </Button>
                  ) : null
                }
              />
            </div>
          ) : (
            <motion.div
              key={selectedCategory}
              initial={{ opacity: 0.65, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.14, ease: RF_EASE }}
              className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 2xl:grid-cols-4 gap-4"
            >
              {visibleProducts.map((product) => {
                const outOfStock = !usingFixtures && product.stockQuantity <= 0;
                const isLowStock =
                  !usingFixtures &&
                  product.stockQuantity > 0 &&
                  product.stockQuantity <= product.lowStockThreshold;
                const inCartQty =
                  cartLines.find((line) => line.product.id === product.id)?.quantity ?? 0;

                return (
                  <PosProductTile
                    key={product.id}
                    product={product}
                    locale={locale}
                    inCartQty={inCartQty}
                    justAdded={justAddedProductId === product.id}
                    outOfStock={outOfStock}
                    isLowStock={isLowStock}
                    disabled={isCartLocked}
                    outOfStockLabel={t.pos.outOfStockLabel}
                    unitsShortLabel={t.common.unitsShort}
                    onSelect={addProductToCart}
                  />
                );
              })}
            </motion.div>
          )}
        </div>

        {/* Right Pane (33% desktop): Compact Sticky Ticket + Payment Engine */}
        <div className="xl:col-span-4 min-w-0 xl:sticky xl:top-[84px]">
          <Card
            title={
              activeDraftSale
                ? `${t.pos.ticketTitle} · ${activeDraftSale.saleNumber}`
                : t.pos.ticketTitle
            }
            subtitle={
              cartLines.length > 0
                ? `${cartLines.reduce((sum, line) => sum + line.quantity, 0)} ${t.common.unitsShort}`
                : shop?.name ?? 'RetailFlow Shop'
            }
            action={
              cartLines.length > 0 ? (
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={openCurrentReceiptPreview}
                    aria-label={t.pos.receiptPreview}
                    icon={<ReceiptText className="w-4 h-4" />}
                  >
                    <span className="hidden sm:inline xl:hidden 2xl:inline">
                      {t.pos.receiptPreview}
                    </span>
                  </Button>
                  {isAuthenticated && !isCartLocked ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSuspendPromptOpen(true)}
                      aria-label={t.pos.suspendCart}
                      icon={<PauseCircle className="w-4 h-4" />}
                    >
                      <span className="hidden sm:inline xl:hidden 2xl:inline">
                        {t.pos.suspendCart}
                      </span>
                    </Button>
                  ) : null}
                </div>
              ) : null
            }
          >
            {isCartLocked ? (
              <div className="mb-4 rounded-[10px] bg-highlight border border-highlight-border px-3.5 py-2.5 text-xs text-highlight-ink">
                {t.pos.cartLockedNote}
              </div>
            ) : null}

            {/* Compact Cart Items List with Thumbnail Confirmation & Snappy Quantity Updates */}
            {cartLines.length === 0 ? (
              <EmptyState
                icon={<ShoppingBag className="w-5 h-5" />}
                title={t.pos.ticketEmptyTitle}
                description={t.pos.ticketEmptyBody}
              />
            ) : (
              <ul className="divide-y divide-line max-h-[300px] overflow-y-auto pr-1">
                <AnimatePresence initial={false}>
                  {cartLines.map(({ product, quantity }, idx) => (
                    <motion.li
                      key={product.id}
                      layout="position"
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: -12 }}
                      transition={{ duration: 0.15, ease: RF_EASE }}
                      className="py-2.5 first:pt-0 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <PosCartThumbnail imageUrl={product.imageUrl} name={product.name} />
                          <div className="min-w-0 flex-1">
                            <p className="text-[13px] font-semibold text-ink leading-snug line-clamp-1">
                              {product.name}
                            </p>
                            <p className="text-xs rf-tabular text-ink-muted">
                              {formatEurCents(product.unitPriceCents, locale)} × {quantity}
                            </p>
                          </div>
                        </div>

                        <span className="text-right rf-tabular text-sm font-bold text-ink shrink-0 pt-0.5">
                          {formatEurCents(localTotals.lines[idx]?.lineTotalCents ?? 0, locale)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 pl-[50px]">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isCartLocked}
                            onClick={() => adjustQuantity(product.id, -1)}
                            aria-label={`Decrease ${product.name}`}
                            className="min-w-11 min-h-11 rounded-[10px] border border-line bg-surface-subtle hover:bg-highlight-soft hover:border-highlight-border active:scale-95 transition-all duration-100 disabled:opacity-45 flex items-center justify-center text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <motion.span
                            key={`${product.id}-qty-${quantity}`}
                            initial={{ scale: 1.18 }}
                            animate={{ scale: 1 }}
                            transition={{ duration: 0.14, ease: RF_EASE }}
                            className="w-7 text-center rf-tabular text-sm font-bold text-brand"
                          >
                            {quantity}
                          </motion.span>
                          <button
                            type="button"
                            disabled={isCartLocked}
                            onClick={() => adjustQuantity(product.id, 1)}
                            aria-label={`Increase ${product.name}`}
                            className="min-w-11 min-h-11 rounded-[10px] border border-line bg-surface-subtle hover:bg-highlight-soft hover:border-highlight-border active:scale-95 transition-all duration-100 disabled:opacity-45 flex items-center justify-center text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={isCartLocked}
                          onClick={() => removeLine(product.id)}
                          aria-label={`Remove ${product.name}`}
                          className="min-w-11 min-h-11 rounded-[10px] border border-transparent hover:bg-status-danger-bg text-ink-muted hover:text-status-danger active:scale-95 transition-all duration-100 disabled:opacity-45 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}

            {/* Decimal-Safe EUR Totals (Soft Butter Highlighted Summary) */}
            <div className="mt-5 rounded-[12px] bg-highlight-soft border border-highlight-border p-4 space-y-2">
              <div className="flex items-center justify-between text-xs text-highlight-ink/80">
                <span>{t.pos.subtotalLabel}</span>
                <span className="rf-tabular font-medium">
                  {formatEurCents(effectiveTotalCents, locale)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span className="text-base font-bold text-brand">{t.pos.totalLabel}</span>
                <motion.span
                  key={effectiveTotalCents}
                  initial={{ scale: 1.03, opacity: 0.85 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ duration: 0.14, ease: RF_EASE }}
                  className="font-heading text-[26px] sm:text-[28px] font-bold rf-tabular text-brand tracking-tight leading-none"
                >
                  {formatEurCents(effectiveTotalCents, locale)}
                </motion.span>
              </div>

              {settlement.approvedTotalCents > 0 ? (
                <div className="flex items-center justify-between text-xs font-semibold text-status-ok">
                  <span>{t.pos.paidLabel}</span>
                  <span className="rf-tabular">
                    {formatEurCents(settlement.approvedTotalCents, locale)}
                  </span>
                </div>
              ) : null}

              {activeDraftSale && remainingDueCents > 0 ? (
                <div className="flex items-center justify-between text-sm font-bold text-brand">
                  <span>{t.pos.remainingLabel}</span>
                  <span className="rf-tabular">
                    {formatEurCents(remainingDueCents, locale)}
                  </span>
                </div>
              ) : null}

              <p className="text-[11px] text-highlight-ink/75 pt-1">{t.pos.noTaxFooter}</p>
            </div>

            {/* Recorded Payment Legs & Safety Reconciliation */}
            {activePayments.length > 0 ? (
              <div className="mt-4 pt-4 border-t border-line space-y-2.5">
                <p className="text-xs font-semibold text-ink-muted">
                  {t.pos.paymentsRecordedTitle}
                </p>

                {settlement.hasUncertainPayment ? (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-status-warn/40 bg-status-warn-bg p-3 text-xs text-status-warn flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{t.pos.reconcileUncertainBanner}</span>
                  </div>
                ) : null}

                <div className="space-y-2">
                  {activePayments.map((leg) => {
                    const needsResolution = leg.status === 'pending' || leg.status === 'unknown';
                    const statusTone =
                      leg.status === 'approved'
                        ? 'text-status-ok'
                        : leg.status === 'declined' || leg.status === 'cancelled'
                          ? 'text-status-danger'
                          : 'text-status-warn';

                    return (
                      <div
                        key={leg.id}
                        className="rounded-[10px] border border-line bg-surface-subtle p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-semibold text-ink">
                              {leg.method === 'cash' ? t.pos.cashMethod : t.pos.cardMethod}
                            </span>
                            {leg.isSimulated ? (
                              <span className="ml-1.5 text-[11px] text-status-warn font-medium">
                                ({t.sales.receiptSimulatedTag})
                              </span>
                            ) : null}
                            {leg.providerReference ? (
                              <p className="font-mono text-[11px] text-ink-muted truncate">
                                {t.sales.receiptRefLabel}: {leg.providerReference}
                              </p>
                            ) : null}
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-mono rf-tabular font-semibold text-ink">
                              {formatEurCents(leg.amountCents, locale)}
                            </p>
                            <p className={`text-[11px] font-semibold ${statusTone}`}>
                              {t.pos[`paymentStatus_${leg.status}`]}
                            </p>
                          </div>
                        </div>

                        {leg.failureReason ? (
                          <p className="text-[11px] text-ink-muted leading-snug">
                            {leg.failureReason}
                          </p>
                        ) : null}

                        {needsResolution ? (
                          <div className="pt-2 border-t border-line space-y-2">
                            <input
                              type="text"
                              value={reconcileRefByPayment[leg.id] ?? leg.providerReference}
                              onChange={(e) =>
                                setReconcileRefByPayment((prev) => ({
                                  ...prev,
                                  [leg.id]: e.target.value,
                                }))
                              }
                              placeholder={t.pos.cardReferencePlaceholder}
                              aria-label={t.pos.cardReferenceLabel}
                              className="w-full min-h-10 rounded-[8px] border border-line bg-surface px-3 py-1.5 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                            />
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                icon={<RefreshCw className="w-3.5 h-3.5" />}
                                onClick={() =>
                                  void handleReconcilePayment(
                                    leg,
                                    'query_status',
                                    leg.isSimulated ? 'approved' : undefined
                                  )
                                }
                              >
                                {t.pos.actionQueryStatus}
                              </Button>
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                onClick={() =>
                                  void handleReconcilePayment(leg, 'confirm_approved')
                                }
                              >
                                {t.pos.actionConfirmApproved}
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                onClick={() =>
                                  void handleReconcilePayment(leg, 'confirm_declined')
                                }
                              >
                                {t.pos.actionConfirmDeclined}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() =>
                                  void handleReconcilePayment(leg, 'confirm_cancelled')
                                }
                              >
                                {t.pos.actionConfirmCancelled}
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Payment Method Controls */}
            {cartLines.length > 0 ? (
              <div className="mt-5 pt-4 border-t border-line space-y-4">
                <p className="text-xs font-semibold text-ink-muted">{t.pos.paymentMethodLabel}</p>

                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'cash', label: t.pos.cashMethod, icon: Banknote },
                      { id: 'card', label: t.pos.cardMethod, icon: CreditCard },
                      { id: 'split', label: t.pos.splitMethod, icon: Split },
                    ] as const
                  ).map((mode) => {
                    const Icon = mode.icon;
                    const active = checkoutMode === mode.id;
                    const disabledOffline = !isOnline && mode.id !== 'cash';
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        disabled={disabledOffline}
                        title={disabledOffline ? t.pos.offlineCardDisabled : undefined}
                        onClick={() => {
                          if (!disabledOffline) setCheckoutMode(mode.id);
                        }}
                        aria-pressed={active}
                        className={`min-h-11 px-2.5 py-2 rounded-[10px] border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                          disabledOffline
                            ? 'bg-surface-subtle text-ink-muted/60 border-line opacity-55 cursor-not-allowed'
                            : active
                              ? 'bg-brand text-white border-brand'
                              : 'bg-surface-subtle text-ink border-line hover:bg-surface'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{mode.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Cash Input Block */}
                {(checkoutMode === 'cash' || checkoutMode === 'split') && remainingDueCents > 0 ? (
                  <div className="space-y-3 rounded-[12px] bg-surface-subtle border border-line p-4">
                    {checkoutMode === 'split' ? (
                      <TextField
                        id="rf-pos-split-amount"
                        label={t.pos.cashAmountLabel}
                        inputMode="decimal"
                        placeholder={(remainingDueCents / 100).toFixed(2).replace('.', ',')}
                        value={splitAmountRaw}
                        onChange={(e) => setSplitAmountRaw(e.target.value)}
                        className="font-mono rf-tabular"
                      />
                    ) : null}

                    <TextField
                      id="rf-pos-cash-tendered"
                      label={t.pos.cashTenderedLabel}
                      inputMode="decimal"
                      placeholder={(cashTargetCents / 100).toFixed(2).replace('.', ',')}
                      value={cashTenderedRaw}
                      onChange={(e) => setCashTenderedRaw(e.target.value)}
                      className="font-mono rf-tabular"
                    />

                    {/* Quick EUR tender presets */}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setCashTenderedRaw((cashTargetCents / 100).toFixed(2).replace('.', ','))
                        }
                        className="min-h-9 px-3 rounded-[8px] border border-line bg-surface text-xs font-semibold text-ink hover:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        {t.pos.exactAmount}
                      </button>
                      {[500, 1000, 2000, 5000].map((presetCents) => (
                        <button
                          key={presetCents}
                          type="button"
                          onClick={() =>
                            setCashTenderedRaw((presetCents / 100).toFixed(2).replace('.', ','))
                          }
                          className="min-h-9 px-3 rounded-[8px] border border-line bg-surface font-mono rf-tabular text-xs font-medium text-ink hover:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          {formatEurCents(presetCents, locale)}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center justify-between text-sm">
                      <span className="text-ink-muted">{t.pos.cashChangeLabel}</span>
                      <span className="font-mono rf-tabular font-semibold text-ink">
                        {parsedCashTenderedCents === null
                          ? '—'
                          : liveChangeCents === null
                            ? t.pos.cashInsufficient
                            : formatEurCents(liveChangeCents, locale)}
                      </span>
                    </div>

                    {checkoutMode === 'split' && isAuthenticated ? (
                      <Button
                        variant="secondary"
                        className="w-full"
                        disabled={busy || settlement.hasUncertainPayment}
                        icon={<Banknote className="w-4 h-4" />}
                        onClick={() => void handleRecordPaymentLeg('cash')}
                      >
                        {t.pos.addCashPayment}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {/* Card Terminal Adapter Block */}
                {(checkoutMode === 'card' || checkoutMode === 'split') && remainingDueCents > 0 ? (
                  <div className="space-y-3 rounded-[12px] bg-surface-subtle border border-line p-4">
                    {checkoutMode === 'split' ? (
                      <TextField
                        id="rf-pos-split-card-amount"
                        label={t.pos.cardAmountLabel}
                        inputMode="decimal"
                        placeholder={(remainingDueCents / 100).toFixed(2).replace('.', ',')}
                        value={splitAmountRaw}
                        onChange={(e) => setSplitAmountRaw(e.target.value)}
                        className="font-mono rf-tabular"
                      />
                    ) : null}

                    <div>
                      <label
                        htmlFor="rf-pos-card-adapter"
                        className="block text-xs font-semibold text-ink mb-1.5"
                      >
                        {t.pos.cardAdapterLabel}
                      </label>
                      <select
                        id="rf-pos-card-adapter"
                        value={selectedAdapterId}
                        onChange={(e) => {
                          const nextAdapter = e.target.value as Exclude<CardAdapterId, 'cash_drawer'>;
                          setSelectedAdapterId(nextAdapter);
                          const code = activeTerminal?.code ?? 'TERM-01';
                          void defaultClientHardwareRegistry
                            .loadPersistedRegistration(code)
                            .then((existing) =>
                              defaultClientHardwareRegistry.savePersistedRegistration({
                                terminalCode: code,
                                terminalId: activeTerminal?.id ?? existing?.terminalId ?? null,
                                selectedPrinterAdapterId:
                                  existing?.selectedPrinterAdapterId ?? null,
                                assignedPrinterName: existing?.assignedPrinterName ?? null,
                                printerManufacturer: existing?.printerManufacturer ?? null,
                                printerModel: existing?.printerModel ?? null,
                                barcodeInputMode: existing?.barcodeInputMode ?? 'keyboard_wedge',
                                scannerManufacturer: existing?.scannerManufacturer ?? null,
                                scannerModel: existing?.scannerModel ?? null,
                                cashDrawerAdapterId: existing?.cashDrawerAdapterId ?? null,
                                cashDrawerEnabled: existing?.cashDrawerEnabled ?? false,
                                selectedCardAdapterId: nextAdapter,
                                cardTerminalManufacturer:
                                  existing?.cardTerminalManufacturer ?? null,
                                cardTerminalModel: existing?.cardTerminalModel ?? null,
                                updatedAt: new Date().toISOString(),
                              })
                            );
                        }}
                        className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        {adapters.map((adapter) => (
                          <option key={adapter.adapterId} value={adapter.adapterId}>
                            {adapter.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {isDevSimulatorSelected ? (
                      <div className="space-y-2 rounded-[10px] bg-highlight border border-highlight-border p-3">
                        <p className="text-[11px] font-medium text-highlight-ink">
                          {t.pos.devSimulatorNotice}
                        </p>
                        <label
                          htmlFor="rf-pos-dev-outcome"
                          className="block text-xs font-semibold text-highlight-ink"
                        >
                          {t.pos.devOutcomeLabel}
                        </label>
                        <select
                          id="rf-pos-dev-outcome"
                          value={devSimulatedOutcome}
                          onChange={(e) =>
                            setDevSimulatedOutcome(e.target.value as PaymentAttemptStatus)
                          }
                          className="w-full min-h-10 rounded-[8px] border border-highlight-border bg-surface px-2.5 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          <option value="approved">{t.pos.devOutcomeApproved}</option>
                          <option value="pending">{t.pos.devOutcomePending}</option>
                          <option value="declined">{t.pos.devOutcomeDeclined}</option>
                          <option value="cancelled">{t.pos.devOutcomeCancelled}</option>
                          <option value="unknown">{t.pos.devOutcomeUnknown}</option>
                        </select>
                      </div>
                    ) : (
                      <p className="text-xs text-ink-muted leading-relaxed">
                        {t.pos.cardProcedureNote}
                      </p>
                    )}

                    <TextField
                      id="rf-pos-card-ref"
                      label={t.pos.cardReferenceLabel}
                      placeholder={t.pos.cardReferencePlaceholder}
                      value={cardReference}
                      onChange={(e) => setCardReference(e.target.value)}
                      className="font-mono"
                    />

                    {persistedCardAttempt &&
                    !settlement.hasPendingPayment &&
                    !settlement.hasUncertainPayment ? (
                      <div
                        role="alert"
                        className="rounded-[10px] border border-status-warn/40 bg-status-warn-bg p-3 text-xs text-status-warn space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="space-y-1">
                            <p className="font-semibold">{t.pos.cardAttemptPendingBanner}</p>
                            <p className="font-mono text-[11px] rf-tabular">
                              {formatEurCents(persistedCardAttempt.amountCents, locale)}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy}
                            icon={<RefreshCw className="w-3.5 h-3.5" />}
                            onClick={() => void handleRecordPaymentLeg('card')}
                          >
                            {t.pos.cardAttemptRetrySameKey}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void handleClearPersistedCardAttempt()}
                          >
                            {t.pos.cardAttemptResetAction}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {isAuthenticated ? (
                      <Button
                        variant={checkoutMode === 'card' ? 'primary' : 'secondary'}
                        className="w-full"
                        disabled={
                          busy ||
                          settlement.hasUncertainPayment ||
                          settlement.hasPendingPayment ||
                          Boolean(persistedCardAttempt)
                        }
                        icon={<CreditCard className="w-4 h-4" />}
                        onClick={() => void handleRecordPaymentLeg('card')}
                      >
                        {busy ? t.pos.processingSale : t.pos.sendCardPayment}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {/* Primary Completion & Cancellation Actions */}
                {isAuthenticated ? (
                  <div className="space-y-2 pt-1">
                    {canCompleteNow ? (
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        disabled={busy}
                        icon={<CheckCircle2 className="w-4 h-4" />}
                        onClick={() => void handleConfirmSale()}
                      >
                        {busy ? t.pos.processingSale : t.pos.confirmSaleCta}
                      </Button>
                    ) : checkoutMode === 'cash' &&
                      remainingDueCents > 0 &&
                      !settlement.hasPendingPayment &&
                      !settlement.hasUncertainPayment ? (
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        disabled={
                          busy ||
                          (parsedCashTenderedCents !== null && liveChangeCents === null)
                        }
                        icon={<CheckCircle2 className="w-4 h-4" />}
                        onClick={() => void handleQuickCashComplete()}
                      >
                        {busy
                          ? t.pos.processingSale
                          : !isOnline
                            ? t.pos.offlineCashCta
                            : t.pos.quickCashCompleteCta}
                      </Button>
                    ) : null}

                    <div className="flex items-center justify-between gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-status-danger hover:bg-status-danger-bg"
                        disabled={busy}
                        icon={<XCircle className="w-4 h-4" />}
                        onClick={() => {
                          if (activeDraftSale) {
                            setCancelReason(t.pos.cancelReasonDefault);
                            setCancelModalOpen(true);
                          } else {
                            resetCheckout();
                          }
                        }}
                      >
                        {activeDraftSale ? t.pos.cancelSale : t.pos.clearTicket}
                      </Button>
                    </div>
                  </div>
                ) : null}

                <p className="text-[11px] text-ink-muted text-center">
                  {shop?.receiptFooter || t.pos.receiptFooterDefault}
                </p>
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      {/* Suspend Cart Modal */}
      <Modal
        open={suspendPromptOpen}
        onClose={() => setSuspendPromptOpen(false)}
        title={t.pos.suspendCart}
        size="md"
      >
        <form onSubmit={handleSuspendCart} className="space-y-4">
          <TextField
            id="rf-suspend-label"
            label={t.pos.suspendCart}
            placeholder={t.pos.suspendLabelPlaceholder}
            value={suspendLabel}
            onChange={(e) => setSuspendLabel(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setSuspendPromptOpen(false)}
            >
              {t.staff.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {t.pos.suspendConfirm}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Suspended Carts Drawer Modal */}
      <Modal
        open={suspendedModalOpen}
        onClose={() => setSuspendedModalOpen(false)}
        title={t.pos.suspendedDrawerTitle}
        size="md"
      >
        {suspendedCarts.length === 0 ? (
          <EmptyState
            icon={<Clock className="w-5 h-5" />}
            title={t.pos.suspendedDrawerTitle}
            description={t.pos.suspendedEmpty}
          />
        ) : (
          <ul className="divide-y divide-line">
            {suspendedCarts.map((held) => (
              <li
                key={held.id}
                className="py-3 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink truncate">
                    {held.label}{' '}
                    <span className="font-mono text-xs font-normal text-ink-muted">
                      ({held.referenceCode})
                    </span>
                  </p>
                  <p className="text-xs text-ink-muted font-mono rf-tabular">
                    {formatDateTime(held.createdAt, locale)} · {held.items.length} ·{' '}
                    {formatEurCents(held.subtotalCents, locale)}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || isCartLocked}
                    icon={<Play className="w-3.5 h-3.5" />}
                    onClick={() => void handleResumeSuspended(held)}
                  >
                    {t.pos.resumeCart}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleDiscardSuspended(held.id)}
                  >
                    {t.pos.discardCart}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      {/* Cancel Sale Before Completion Modal */}
      <Modal
        open={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        title={t.pos.cancelSaleModalTitle}
        size="md"
      >
        <form onSubmit={handleConfirmCancelSale} className="space-y-4">
          <TextField
            id="rf-cancel-reason"
            label={t.pos.cancelReasonLabel}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCancelModalOpen(false)}>
              {t.staff.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {t.pos.cancelConfirm}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Receipt Preview & Post-Sale Receipt Modal */}
      <ReceiptModal
        open={receiptModalData !== null}
        receipt={receiptModalData}
        shop={shop}
        onClose={() => {
          setReceiptModalData(null);
          setIsPostCompletionReceipt(false);
        }}
        primaryActionLabel={isPostCompletionReceipt ? t.pos.newSaleButton : undefined}
        onPrimaryAction={
          isPostCompletionReceipt
            ? () => {
                setReceiptModalData(null);
                setIsPostCompletionReceipt(false);
                scannerInputRef.current?.focus();
              }
            : undefined
        }
      />
    </div>
  );
}

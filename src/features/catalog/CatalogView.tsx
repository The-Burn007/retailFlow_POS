import {
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Boxes,
  Download,
  Euro,
  FolderTree,
  ImagePlus,
  Layers,
  LayoutGrid,
  List,
  Package,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { useOffline } from '../../lib/offline/OfflineContext.tsx';
import {
  apiClient,
  type ProductMutationPayload,
  type ProductVariationMutationPayload,
} from '../../lib/api.ts';
import { indexedDbStorageAdapter } from '../../lib/offline/indexeddb-adapter.ts';
import { DEV_FIXTURE_PRODUCTS } from '../../lib/fixtures/devFixtures.ts';
import { formatUserError } from '../../lib/errors.ts';
import { serializeProductsToCsv } from '../../shared/csv.ts';
import type {
  CategoryRecord,
  CsvImportResult,
  ProductRecord,
  SupplierRecord,
  UnitOfMeasure,
} from '../../shared/types.ts';
import {
  formatEurCents,
  normalizeBarcode,
  normalizeSku,
  parseEurToCents,
} from '../../shared/format.ts';
import { Card } from '../../components/ui/Card.tsx';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { TextField } from '../../components/ui/Input.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';
import { DataTable, type DataTableColumn } from '../../components/ui/DataTable.tsx';
import { FixtureNotice } from '../../components/ui/FixtureNotice.tsx';
import { ErrorState } from '../../components/ui/ErrorState.tsx';
import { Pagination } from '../../components/ui/Pagination.tsx';
import { RF_EASE } from '../../components/ui/MotionPrimitives.tsx';
import { CategoryTaxSection, ProductTaxOverrideSection } from './CatalogTaxControls.tsx';

interface CatalogViewProps {
  products: ProductRecord[];
  categories: CategoryRecord[];
  suppliers: SupplierRecord[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onProductsChange: (next: ProductRecord[]) => void;
  onRefreshWorkspace: () => Promise<void>;
  externalCreateTrigger: number;
  onConsumeCreateTrigger: () => void;
}

type CatalogFilter = 'all' | 'active' | 'inactive' | 'low-stock';

const UNIT_OPTIONS: UnitOfMeasure[] = ['unit', 'kg', 'g', 'l', 'ml', 'm', 'pack', 'box'];

interface VariationFormRow {
  localKey: string;
  id?: number;
  name: string;
  sku: string;
  barcode: string;
  purchasePriceEur: string;
  sellingPriceEur: string;
  stockQuantity: string;
  lowStockThreshold: string;
  isActive: boolean;
}

interface ProductFormState {
  name: string;
  description: string;
  sku: string;
  barcode: string;
  category: string;
  subcategory: string;
  supplierId: string;
  supplierName: string;
  unitOfMeasure: UnitOfMeasure;
  purchasePriceEur: string;
  priceEur: string;
  stockQuantity: string;
  lowStockThreshold: string;
  imageUrl: string | null;
  isActive: boolean;
  variations: VariationFormRow[];
}

const emptyForm: ProductFormState = {
  name: '',
  description: '',
  sku: '',
  barcode: '',
  category: '',
  subcategory: '',
  supplierId: '',
  supplierName: '',
  unitOfMeasure: 'unit',
  purchasePriceEur: '0.00',
  priceEur: '',
  stockQuantity: '0',
  lowStockThreshold: '5',
  imageUrl: null,
  isActive: true,
  variations: [],
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Unable to read image file.'));
    reader.readAsDataURL(file);
  });
}

function triggerCsvDownload(csvText: string, filename: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function CatalogView({
  products,
  categories,
  suppliers,
  loading,
  error,
  onRetry,
  onProductsChange,
  onRefreshWorkspace,
  externalCreateTrigger,
  onConsumeCreateTrigger,
}: CatalogViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, can, getToken, handleApiAuthError } = useAuth();
  const { isOnline, enqueueMutation } = useOffline();

  const canWriteProducts = !isAuthenticated || can('products:write');

  // Filtering & pagination state
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Product modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRecord | null>(null);
  const [form, setForm] = useState<ProductFormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // Category modal state
  const [categoriesModalOpen, setCategoriesModalOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catParentId, setCatParentId] = useState('');
  const [catDescription, setCatDescription] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);

  // CSV modal state
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvUpdateExisting, setCsvUpdateExisting] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null);

  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  if (externalCreateTrigger > 0 && !modalOpen) {
    if (canWriteProducts) {
      setEditingProduct(null);
      setForm(emptyForm);
      setFormError(null);
      setModalOpen(true);
    }
    onConsumeCreateTrigger();
  }

  const usingFixtures = products.length === 0;
  const sourceRows = products.length > 0 ? products : DEV_FIXTURE_PRODUCTS;

  const topLevelCategories = useMemo(
    () => categories.filter((c) => c.parentId === null),
    [categories]
  );

  const categoryFilterOptions = useMemo(() => {
    const names = new Set<string>();
    for (const c of topLevelCategories) names.add(c.name);
    for (const p of sourceRows) {
      if (p.category) names.add(p.category);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [topLevelCategories, sourceRows]);

  const subcategoriesForSelectedFormCategory = useMemo(() => {
    const matchedParent = topLevelCategories.find(
      (c) => c.name.toLowerCase() === form.category.trim().toLowerCase()
    );
    if (!matchedParent) return [];
    return categories.filter((c) => c.parentId === matchedParent.id);
  }, [categories, topLevelCategories, form.category]);

  const filteredProducts = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return sourceRows.filter((item) => {
      if (filter === 'active' && !item.isActive) return false;
      if (filter === 'inactive' && item.isActive) return false;
      if (filter === 'low-stock' && item.stockQuantity > item.lowStockThreshold) return false;
      if (selectedCategory && item.category.toLowerCase() !== selectedCategory.toLowerCase()) {
        return false;
      }
      if (selectedSupplierId) {
        const supId = Number.parseInt(selectedSupplierId, 10);
        if (item.supplierId !== supId) return false;
      }
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        item.sku.toLowerCase().includes(query) ||
        (item.barcode ?? '').toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query) ||
        (item.subcategory ?? '').toLowerCase().includes(query) ||
        (item.supplierName ?? '').toLowerCase().includes(query) ||
        (item.description ?? '').toLowerCase().includes(query)
      );
    });
  }, [sourceRows, deferredSearch, filter, selectedCategory, selectedSupplierId]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedProducts = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredProducts.slice(start, start + pageSize);
  }, [filteredProducts, safePage, pageSize]);

  const openCreateModal = () => {
    setEditingProduct(null);
    setForm(emptyForm);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (product: ProductRecord) => {
    setEditingProduct(product);
    setForm({
      name: product.name,
      description: product.description ?? '',
      sku: product.sku,
      barcode: product.barcode ?? '',
      category: product.category,
      subcategory: product.subcategory ?? '',
      supplierId: product.supplierId ? String(product.supplierId) : '',
      supplierName: product.supplierName ?? '',
      unitOfMeasure: product.unitOfMeasure ?? 'unit',
      purchasePriceEur: ((product.purchasePriceCents ?? 0) / 100).toFixed(2),
      priceEur: (product.unitPriceCents / 100).toFixed(2),
      stockQuantity: String(product.stockQuantity),
      lowStockThreshold: String(product.lowStockThreshold),
      imageUrl: product.imageUrl ?? null,
      isActive: product.isActive,
      variations: (product.variations ?? []).map((v) => ({
        localKey: `var-${v.id}`,
        id: v.id,
        name: v.name,
        sku: v.sku,
        barcode: v.barcode ?? '',
        purchasePriceEur: (v.purchasePriceCents / 100).toFixed(2),
        sellingPriceEur: (v.sellingPriceCents / 100).toFixed(2),
        stockQuantity: String(v.stockQuantity),
        lowStockThreshold: String(v.lowStockThreshold),
        isActive: v.isActive,
      })),
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleImageFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFormError(null);

    if (file.size > 2 * 1024 * 1024) {
      setFormError(
        locale === 'es'
          ? 'La imagen supera el tamaño máximo de 2 MB.'
          : 'Image exceeds the 2 MB maximum size limit.'
      );
      return;
    }

    setUploadingImage(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const token = isAuthenticated && isOnline ? await getToken() : null;
      if (token) {
        const uploaded = await apiClient.uploadProductImage(token, dataUrl);
        setForm((prev) => ({ ...prev, imageUrl: uploaded.imageUrl }));
      } else {
        setFormError(
          locale === 'es'
            ? 'Inicia sesión con conexión para subir imágenes de productos.'
            : 'Sign in while online to upload product images.'
        );
      }
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setFormError(
          formatUserError(err, locale, {
            es: 'No se pudo subir la imagen.',
            en: 'Could not upload the image.',
          })
        );
      }
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) {
        imageInputRef.current.value = '';
      }
    }
  };

  const addVariationRow = () => {
    setForm((prev) => ({
      ...prev,
      variations: [
        ...prev.variations,
        {
          localKey: `new-${Date.now()}-${prev.variations.length}`,
          name: '',
          sku: prev.sku ? `${normalizeSku(prev.sku)}-V${prev.variations.length + 1}` : '',
          barcode: '',
          purchasePriceEur: prev.purchasePriceEur || '0.00',
          sellingPriceEur: prev.priceEur || '0.00',
          stockQuantity: '0',
          lowStockThreshold: prev.lowStockThreshold || '5',
          isActive: true,
        },
      ],
    }));
  };

  const updateVariationRow = (localKey: string, patch: Partial<VariationFormRow>) => {
    setForm((prev) => ({
      ...prev,
      variations: prev.variations.map((v) => (v.localKey === localKey ? { ...v, ...patch } : v)),
    }));
  };

  const removeVariationRow = (localKey: string) => {
    setForm((prev) => ({
      ...prev,
      variations: prev.variations.filter((v) => v.localKey !== localKey),
    }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const sellingCents = parseEurToCents(form.priceEur);
    const purchaseCents = form.purchasePriceEur.trim()
      ? parseEurToCents(form.purchasePriceEur)
      : 0;
    if (sellingCents === null || purchaseCents === null) {
      setFormError(t.catalog.invalidPrice);
      return;
    }

    const parsedVariations: ProductVariationMutationPayload[] = [];
    for (const v of form.variations) {
      if (!v.name.trim() || !v.sku.trim()) {
        setFormError(
          locale === 'es'
            ? 'Cada variante debe incluir un nombre y un SKU.'
            : 'Every variation must include a name and SKU.'
        );
        return;
      }
      const vPurchase = parseEurToCents(v.purchasePriceEur || '0');
      const vSelling = parseEurToCents(v.sellingPriceEur || '0');
      if (vPurchase === null || vSelling === null) {
        setFormError(t.catalog.invalidPrice);
        return;
      }
      parsedVariations.push({
        id: v.id,
        name: v.name.trim(),
        sku: normalizeSku(v.sku),
        barcode: v.barcode.trim() ? normalizeBarcode(v.barcode) : null,
        attributes: {},
        purchasePriceCents: vPurchase,
        sellingPriceCents: vSelling,
        stockQuantity: Math.max(0, Number.parseInt(v.stockQuantity, 10) || 0),
        lowStockThreshold: Math.max(0, Number.parseInt(v.lowStockThreshold, 10) || 0),
        isActive: v.isActive,
      });
    }

    const matchedCategory = topLevelCategories.find(
      (c) => c.name.toLowerCase() === form.category.trim().toLowerCase()
    );
    const matchedSubcategory = subcategoriesForSelectedFormCategory.find(
      (c) => c.name.toLowerCase() === form.subcategory.trim().toLowerCase()
    );
    const supplierIdNum = form.supplierId ? Number.parseInt(form.supplierId, 10) : null;
    const matchedSupplier = supplierIdNum
      ? suppliers.find((s) => s.id === supplierIdNum)
      : null;

    const payload: ProductMutationPayload = {
      name: form.name.trim(),
      description: form.description.trim(),
      sku: normalizeSku(form.sku),
      barcode: form.barcode.trim() ? normalizeBarcode(form.barcode) : null,
      category: form.category.trim(),
      categoryId: matchedCategory?.id ?? null,
      subcategory: form.subcategory.trim(),
      subcategoryId: matchedSubcategory?.id ?? null,
      supplierId: supplierIdNum,
      supplierName: matchedSupplier?.name ?? form.supplierName.trim(),
      purchasePriceCents: purchaseCents,
      unitPriceCents: sellingCents,
      unitOfMeasure: form.unitOfMeasure,
      imageUrl: form.imageUrl,
      stockQuantity: Math.max(0, Number.parseInt(form.stockQuantity, 10) || 0),
      lowStockThreshold: Math.max(0, Number.parseInt(form.lowStockThreshold, 10) || 0),
      isActive: form.isActive,
      variations: parsedVariations,
    };

    if (!payload.name || !payload.sku || !payload.category) {
      setFormError(
        locale === 'es'
          ? 'El nombre, el SKU y la categoría son obligatorios.'
          : 'Name, SKU, and category are required.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const token = isAuthenticated && isOnline ? await getToken() : null;

      if (token) {
        if (editingProduct && editingProduct.id > 0 && !usingFixtures) {
          const updated = await apiClient.updateProduct(token, editingProduct.id, payload);
          const nextList = products.map((p) => (p.id === updated.id ? updated : p));
          onProductsChange(nextList);
          await indexedDbStorageAdapter.upsertCachedProduct(updated).catch(() => {});
        } else {
          const created = await apiClient.createProduct(token, payload);
          const nextList = [created, ...products];
          onProductsChange(nextList);
          await indexedDbStorageAdapter.upsertCachedProduct(created).catch(() => {});
        }
        await onRefreshWorkspace();
        setNotice({ tone: 'success', message: t.catalog.savedServer });
        setModalOpen(false);
      } else {
        const now = new Date().toISOString();
        const localRecord: ProductRecord = {
          id: editingProduct && !usingFixtures ? editingProduct.id : -Date.now(),
          stableUid: editingProduct?.stableUid ?? `local-${Date.now()}`,
          shopId: 1,
          sku: payload.sku,
          barcode: payload.barcode,
          name: payload.name,
          description: payload.description ?? '',
          category: payload.category,
          categoryId: payload.categoryId ?? null,
          subcategory: payload.subcategory ?? '',
          subcategoryId: payload.subcategoryId ?? null,
          supplierId: payload.supplierId ?? null,
          supplierName: payload.supplierName ?? '',
          purchasePriceCents: payload.purchasePriceCents ?? 0,
          unitPriceCents: payload.unitPriceCents,
          unitOfMeasure: payload.unitOfMeasure ?? 'unit',
          imageUrl: payload.imageUrl ?? null,
          stockQuantity: payload.stockQuantity,
          damagedQuantity: editingProduct?.damagedQuantity ?? 0,
          lowStockThreshold: payload.lowStockThreshold,
          isActive: payload.isActive,
          taxProfileRef: null,
          variations: [],
          createdAt: editingProduct?.createdAt ?? now,
          updatedAt: now,
          pendingSync: true,
        };
        const nextList =
          editingProduct && !usingFixtures
            ? products.map((p) => (p.id === editingProduct.id ? localRecord : p))
            : [localRecord, ...products];

        onProductsChange(nextList);
        await indexedDbStorageAdapter.upsertCachedProduct(localRecord);
        if (!editingProduct || usingFixtures) {
          await enqueueMutation({
            entity: 'product',
            operation: 'create',
            payload: payload as unknown as Record<string, unknown>,
          });
        }
        setNotice({ tone: 'info', message: t.catalog.savedOffline });
        setModalOpen(false);
      }
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setFormError(
          formatUserError(err, locale, {
            es: 'No se pudo guardar el producto.',
            en: 'Could not save the product.',
          })
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (product: ProductRecord) => {
    try {
      const token = isAuthenticated && isOnline ? await getToken() : null;
      if (token && product.id > 0) {
        await apiClient.deleteProduct(token, product.id);
      }
      await indexedDbStorageAdapter.deleteCachedProduct(product.id).catch(() => {});
      onProductsChange(products.filter((p) => p.id !== product.id));
      await onRefreshWorkspace();
      setNotice({ tone: 'success', message: t.catalog.deletedOk });
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setNotice({
          tone: 'error',
          message: formatUserError(err, locale, {
            es: 'No se pudo eliminar el producto.',
            en: 'Could not delete the product.',
          }),
        });
      }
    }
  };

  const handleExportCsv = async () => {
    try {
      const token = isAuthenticated && isOnline ? await getToken() : null;
      const csv = token
        ? await apiClient.exportProductsCsv(token)
        : serializeProductsToCsv(sourceRows);
      triggerCsvDownload(csv, 'retailflow-products.csv');
      setNotice({ tone: 'success', message: t.catalog.csvExportedOk });
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setNotice({
          tone: 'error',
          message: formatUserError(err, locale, {
            es: 'No se pudo exportar el archivo CSV.',
            en: 'Could not export the CSV file.',
          }),
        });
      }
    }
  };

  const handleCsvFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setCsvError(null);
    setCsvResult(null);
  };

  const handleRunCsvImport = async (event: FormEvent) => {
    event.preventDefault();
    setCsvError(null);
    setCsvResult(null);
    if (!csvText.trim()) {
      setCsvError(
        locale === 'es'
          ? 'Sube un archivo CSV o pega los datos.'
          : 'Upload a CSV file or paste CSV data.'
      );
      return;
    }

    const token = isAuthenticated && isOnline ? await getToken() : null;
    if (!token) {
      setCsvError(
        locale === 'es'
          ? 'Inicia sesión con conexión como Propietario o Encargado para importar productos.'
          : 'Sign in while online as an Owner or Manager to import products.'
      );
      return;
    }

    setCsvBusy(true);
    try {
      const result = await apiClient.importProductsCsv(token, csvText, csvUpdateExisting);
      setCsvResult(result);
      await onRefreshWorkspace();
      setNotice({
        tone: result.errors.length > 0 ? 'info' : 'success',
        message:
          locale === 'es'
            ? `${t.catalog.csvImportDone}: ${result.importedCount} nuevos, ${result.updatedCount} actualizados, ${result.skippedCount} omitidos.`
            : `${t.catalog.csvImportDone}: ${result.importedCount} added, ${result.updatedCount} updated, ${result.skippedCount} skipped.`,
      });
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setCsvError(
          formatUserError(err, locale, {
            es: 'No se pudo completar la importación CSV.',
            en: 'Could not complete the CSV import.',
          })
        );
      }
    } finally {
      setCsvBusy(false);
    }
  };

  const handleCreateCategory = async (event: FormEvent) => {
    event.preventDefault();
    setCatError(null);
    if (!catName.trim()) return;

    const token = isAuthenticated && isOnline ? await getToken() : null;
    if (!token) {
      setCatError(
        locale === 'es'
          ? 'Inicia sesión con conexión como Propietario o Encargado para gestionar categorías.'
          : 'Sign in while online as an Owner or Manager to manage categories.'
      );
      return;
    }

    setCatBusy(true);
    try {
      await apiClient.createCategory(token, {
        name: catName.trim(),
        parentId: catParentId ? Number.parseInt(catParentId, 10) : null,
        description: catDescription.trim(),
        isActive: true,
      });
      setCatName('');
      setCatParentId('');
      setCatDescription('');
      await onRefreshWorkspace();
      setNotice({ tone: 'success', message: t.catalog.categoryCreated });
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setCatError(
          formatUserError(err, locale, {
            es: 'No se pudo crear la categoría.',
            en: 'Could not create the category.',
          })
        );
      }
    } finally {
      setCatBusy(false);
    }
  };

  const handleDeleteCategory = async (categoryId: number) => {
    const token = isAuthenticated && isOnline ? await getToken() : null;
    if (!token) return;
    setCatError(null);
    try {
      await apiClient.deleteCategory(token, categoryId);
      await onRefreshWorkspace();
      setNotice({ tone: 'success', message: t.catalog.categoryDeleted });
    } catch (err) {
      if (!handleApiAuthError(err)) {
        setCatError(
          formatUserError(err, locale, {
            es: 'No se pudo eliminar la categoría.',
            en: 'Could not delete the category.',
          })
        );
      }
    }
  };

  const columns: Array<DataTableColumn<ProductRecord>> = [
    {
      key: 'name',
      header: t.catalog.colProduct,
      sortValue: (p) => p.name,
      render: (p) => (
        <div className="flex items-center gap-3 min-w-[180px]">
          <div className="w-10 h-10 rounded-[10px] border border-line bg-surface-subtle shrink-0 overflow-hidden flex items-center justify-center">
            {p.imageUrl ? (
              <img
                src={p.imageUrl}
                alt={p.name}
                className="w-full h-full object-cover"
                loading="lazy"
              />
            ) : (
              <Package className="w-4 h-4 text-ink-muted" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <p className="font-medium text-ink truncate max-w-[240px]">{p.name}</p>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              {p.description ? (
                <span className="truncate max-w-[200px]">{p.description}</span>
              ) : null}
              {p.variations && p.variations.length > 0 ? (
                <span className="inline-flex items-center gap-1 font-medium text-ink">
                  <Layers className="w-3 h-3 text-brand" aria-hidden="true" />
                  {p.variations.length}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'sku',
      header: t.catalog.colSkuBarcode,
      sortValue: (p) => p.sku,
      render: (p) => (
        <div className="font-mono text-xs text-ink-muted rf-tabular">
          <p className="text-ink font-medium">{p.sku}</p>
          {p.barcode ? <p>{p.barcode}</p> : <p className="opacity-60">—</p>}
        </div>
      ),
    },
    {
      key: 'category',
      header: t.catalog.colCategory,
      sortValue: (p) => p.category,
      render: (p) => (
        <div className="text-xs">
          <p className="text-ink font-medium">{p.category}</p>
          {p.subcategory ? <p className="text-ink-muted">{p.subcategory}</p> : null}
        </div>
      ),
    },
    {
      key: 'supplier',
      header: t.catalog.colSupplier,
      sortValue: (p) => p.supplierName ?? '',
      render: (p) => (
        <span className="text-xs text-ink-muted">{p.supplierName || '—'}</span>
      ),
    },
    {
      key: 'purchasePrice',
      header: t.catalog.colPurchasePrice,
      align: 'right',
      sortValue: (p) => p.purchasePriceCents ?? 0,
      render: (p) => (
        <span className="font-mono text-xs rf-tabular text-ink-muted">
          {formatEurCents(p.purchasePriceCents ?? 0, locale)}
        </span>
      ),
    },
    {
      key: 'price',
      header: t.catalog.colPrice,
      align: 'right',
      sortValue: (p) => p.unitPriceCents,
      render: (p) => (
        <span className="font-mono rf-tabular font-medium text-ink">
          {formatEurCents(p.unitPriceCents, locale)}
        </span>
      ),
    },
    {
      key: 'stock',
      header: t.catalog.colStock,
      align: 'right',
      sortValue: (p) => p.stockQuantity,
      render: (p) => {
        const isLow = p.stockQuantity <= p.lowStockThreshold;
        return (
          <div className="text-right font-mono rf-tabular">
            <span
              className={`font-semibold ${
                p.stockQuantity === 0
                  ? 'text-status-danger'
                  : isLow
                    ? 'text-status-warn'
                    : 'text-ink'
              }`}
            >
              {p.stockQuantity}
            </span>
            <span className="ml-1 text-[11px] text-ink-muted">{p.unitOfMeasure}</span>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t.catalog.colStatus,
      render: (p) => (
        <span
          className={`text-xs font-medium ${
            !p.isActive ? 'text-ink-muted' : 'text-status-ok'
          }`}
        >
          {usingFixtures
            ? t.catalog.statusFixture
            : p.pendingSync
              ? t.catalog.statusPendingSync
              : p.isActive
                ? t.catalog.statusActive
                : t.catalog.statusInactive}
        </span>
      ),
    },
    ...(canWriteProducts
      ? [
          {
            key: 'actions',
            header: t.catalog.colActions,
            align: 'right' as const,
            render: (p: ProductRecord) =>
              usingFixtures ? (
                <Button variant="secondary" size="sm" onClick={() => openEditModal(p)}>
                  {t.catalog.addProduct}
                </Button>
              ) : (
                <div className="inline-flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openEditModal(p)}
                    icon={<Pencil className="w-3.5 h-3.5" />}
                  >
                    {t.catalog.editProduct}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleDelete(p)}
                    aria-label={`${t.catalog.deleteProduct} ${p.name}`}
                    icon={<Trash2 className="w-4 h-4 text-status-danger" />}
                  />
                </div>
              ),
          },
        ]
      : []),
  ];

  const startIdx = filteredProducts.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(filteredProducts.length, safePage * pageSize);

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-ink tracking-tight leading-tight">
            {t.catalog.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.catalog.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="md"
            onClick={() => void handleExportCsv()}
            icon={<Download className="w-4 h-4" />}
          >
            {t.catalog.exportCsv}
          </Button>
          {canWriteProducts ? (
            <>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setCsvError(null);
                  setCsvResult(null);
                  setCsvModalOpen(true);
                }}
                icon={<Upload className="w-4 h-4" />}
              >
                {t.catalog.importCsv}
              </Button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setCatError(null);
                  setCategoriesModalOpen(true);
                }}
                icon={<FolderTree className="w-4 h-4" />}
              >
                {t.catalog.manageCategories}
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={openCreateModal}
                icon={<Plus className="w-4 h-4" />}
              >
                {t.catalog.addProduct}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {!canWriteProducts ? (
        <div className="rounded-[12px] bg-highlight border border-highlight-border px-4 py-3 text-xs text-highlight-ink">
          {t.catalog.readOnlyNotice}
        </div>
      ) : null}

      {error ? (
        <ErrorState
          title={t.common.errorTitle}
          message={error}
          retryLabel={t.common.retry}
          onRetry={onRetry}
        />
      ) : null}

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {products.length === 0 && (
        <FixtureNotice
          label={t.common.devDataLabel}
          description={t.common.devDataDescription}
        />
      )}

      {/* Compact 3-Metric Catalog Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <KpiCard
          label={locale === 'es' ? 'Artículos (SKUs)' : 'Products (SKUs)'}
          value={String(sourceRows.length)}
          meta={
            locale === 'es'
              ? `${sourceRows.filter((p) => p.isActive).length} activos`
              : `${sourceRows.filter((p) => p.isActive).length} active`
          }
          icon={<Package className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={locale === 'es' ? 'Unidades en stock' : 'Units on hand'}
          value={String(sourceRows.reduce((sum, p) => sum + p.stockQuantity, 0))}
          meta={
            locale === 'es'
              ? `${sourceRows.filter((p) => p.stockQuantity <= p.lowStockThreshold).length} con stock bajo`
              : `${sourceRows.filter((p) => p.stockQuantity <= p.lowStockThreshold).length} low stock`
          }
          icon={<Boxes className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={locale === 'es' ? 'Valor de venta' : 'Retail value'}
          value={formatEurCents(
            sourceRows.reduce((sum, p) => sum + p.unitPriceCents * p.stockQuantity, 0),
            locale
          )}
          meta={
            locale === 'es'
              ? `${categoryFilterOptions.length} categorías`
              : `${categoryFilterOptions.length} categories`
          }
          icon={<Euro className="w-5 h-5" />}
          tone="accent"
        />
      </div>

      <Card padded={false}>
        <div className="p-4 sm:p-5 border-b border-line space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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
                placeholder={t.catalog.searchPlaceholder}
                aria-label={t.catalog.searchPlaceholder}
                className="w-full min-h-11 pl-10 pr-3.5 py-2 rounded-[10px] border border-line bg-surface-subtle text-sm text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t.catalog.colCategory}
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value);
                  setPage(1);
                }}
                className="min-h-11 rounded-[10px] border border-line bg-surface px-3 text-xs font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <option value="">{t.catalog.filterCategoryAll}</option>
                {categoryFilterOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              {suppliers.length > 0 ? (
                <select
                  aria-label={t.catalog.colSupplier}
                  value={selectedSupplierId}
                  onChange={(e) => {
                    setSelectedSupplierId(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-11 rounded-[10px] border border-line bg-surface px-3 text-xs font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <option value="">{t.catalog.filterSupplierAll}</option>
                  {suppliers.map((sup) => (
                    <option key={sup.id} value={sup.id}>
                      {sup.name}
                    </option>
                  ))}
                </select>
              ) : null}

              <div
                role="group"
                aria-label="Filter catalog status"
                className="inline-flex items-center p-1 rounded-[10px] bg-surface-subtle border border-line"
              >
                {(
                  [
                    { id: 'all', label: t.catalog.filterAll },
                    { id: 'active', label: t.catalog.filterActive },
                    { id: 'inactive', label: t.catalog.filterInactive },
                    { id: 'low-stock', label: t.catalog.filterLowStock },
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
                    className={`min-h-9 px-2.5 text-xs font-semibold rounded-[8px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                      filter === tab.id
                        ? 'bg-highlight text-brand border border-highlight-border'
                        : 'text-ink-muted hover:text-ink border border-transparent'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Grid / List View Switch */}
              <div
                role="group"
                aria-label={locale === 'es' ? 'Vista del catálogo' : 'Catalog view'}
                className="inline-flex items-center p-1 rounded-[10px] bg-surface-subtle border border-line"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-pressed={viewMode === 'grid'}
                  aria-label={locale === 'es' ? 'Vista en tarjetas' : 'Card grid view'}
                  className={`min-h-9 min-w-9 px-2.5 rounded-[8px] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    viewMode === 'grid'
                      ? 'bg-brand text-white'
                      : 'text-ink-muted hover:text-brand'
                  }`}
                >
                  <LayoutGrid className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-pressed={viewMode === 'list'}
                  aria-label={locale === 'es' ? 'Vista en tabla' : 'Table list view'}
                  className={`min-h-9 min-w-9 px-2.5 rounded-[8px] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                    viewMode === 'list'
                      ? 'bg-brand text-white'
                      : 'text-ink-muted hover:text-brand'
                  }`}
                >
                  <List className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          <AnimatePresence mode="wait">
            {viewMode === 'grid' ? (
              <motion.div
                key="catalog-grid"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: RF_EASE }}
              >
                {paginatedProducts.length === 0 ? (
                  sourceRows.length === 0 ? (
                    <EmptyState
                      icon={<Package className="w-5 h-5" />}
                      title={t.catalog.emptyTitle}
                      description={t.catalog.emptyBody}
                      action={
                        canWriteProducts ? (
                          <Button
                            variant="primary"
                            size="md"
                            onClick={openCreateModal}
                            icon={<Plus className="w-4 h-4" />}
                          >
                            {t.catalog.addProduct}
                          </Button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <EmptyState
                      icon={<Search className="w-5 h-5" />}
                      title={t.catalog.noMatchesTitle}
                      description={t.catalog.noMatchesBody}
                    />
                  )
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                    {paginatedProducts.map((p, idx) => {
                      const isLow = p.stockQuantity <= p.lowStockThreshold;
                      const outOfStock = p.stockQuantity === 0;
                      return (
                        <motion.article
                          key={p.id}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{
                            duration: 0.24,
                            delay: Math.min(idx * 0.03, 0.22),
                            ease: RF_EASE,
                          }}
                          whileHover={{ y: -2 }}
                          className="group rounded-[14px] border border-line bg-surface rf-card-shadow hover:rf-card-shadow-hover hover:border-brand/35 overflow-hidden flex flex-col justify-between transition-colors duration-180"
                        >
                          <div>
                            <div className="relative h-36 bg-surface-subtle border-b border-line/70 flex items-center justify-center overflow-hidden">
                              {p.imageUrl ? (
                                <img
                                  src={p.imageUrl}
                                  alt={p.name}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                                  loading="lazy"
                                />
                              ) : (
                                <div className="w-12 h-12 rounded-[12px] bg-highlight text-brand border border-highlight-border flex items-center justify-center">
                                  <Package className="w-5 h-5" aria-hidden="true" />
                                </div>
                              )}

                              <span
                                className={`absolute top-2.5 right-2.5 text-[11px] font-semibold rf-tabular px-2 py-0.5 rounded-[8px] border ${
                                  outOfStock
                                    ? 'bg-status-danger-bg text-status-danger border-status-danger-border'
                                    : isLow
                                      ? 'bg-status-warn-bg text-status-warn border-status-warn-border'
                                      : 'bg-highlight text-brand border-highlight-border'
                                }`}
                              >
                                {p.stockQuantity} {p.unitOfMeasure}
                              </span>
                            </div>

                            <div className="p-4 space-y-1.5">
                              <p className="text-xs text-ink-muted truncate">
                                {p.category}
                                {p.subcategory ? ` · ${p.subcategory}` : ''}
                              </p>
                              <h3 className="text-[15px] font-semibold text-ink leading-snug line-clamp-2 min-h-[2.5rem]">
                                {p.name}
                              </h3>
                              <p className="font-mono text-[11px] text-ink-muted rf-tabular truncate">
                                {p.sku}
                                {p.barcode ? ` · ${p.barcode}` : ''}
                              </p>
                            </div>
                          </div>

                          <div className="px-4 py-3 border-t border-line/70 flex items-center justify-between gap-2 bg-surface-subtle/35">
                            <span className="font-heading text-lg font-bold text-brand rf-tabular">
                              {formatEurCents(p.unitPriceCents, locale)}
                            </span>

                            {canWriteProducts ? (
                              usingFixtures ? (
                                <Button
                                  variant="highlight"
                                  size="sm"
                                  onClick={() => openEditModal(p)}
                                >
                                  {t.catalog.addProduct}
                                </Button>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => openEditModal(p)}
                                    aria-label={`${t.catalog.editProduct} ${p.name}`}
                                    icon={<Pencil className="w-3.5 h-3.5" />}
                                  >
                                    {t.catalog.editProduct}
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => void handleDelete(p)}
                                    aria-label={`${t.catalog.deleteProduct} ${p.name}`}
                                    icon={<Trash2 className="w-4 h-4 text-status-danger" />}
                                  />
                                </div>
                              )
                            ) : null}
                          </div>
                        </motion.article>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="catalog-list"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.2, ease: RF_EASE }}
              >
                <DataTable
                  rows={paginatedProducts}
                  columns={columns}
                  rowKey={(p) => p.id}
                  loading={loading}
                  caption={t.catalog.title}
                  emptyState={
                    sourceRows.length === 0 ? (
                      <EmptyState
                        icon={<Package className="w-5 h-5" />}
                        title={t.catalog.emptyTitle}
                        description={t.catalog.emptyBody}
                        action={
                          canWriteProducts ? (
                            <Button
                              variant="primary"
                              size="md"
                              onClick={openCreateModal}
                              icon={<Plus className="w-4 h-4" />}
                            >
                              {t.catalog.addProduct}
                            </Button>
                          ) : undefined
                        }
                      />
                    ) : (
                      <EmptyState
                        icon={<Search className="w-5 h-5" />}
                        title={t.catalog.noMatchesTitle}
                        description={t.catalog.noMatchesBody}
                      />
                    )
                  }
                />
              </motion.div>
            )}
          </AnimatePresence>

          <Pagination
            page={safePage}
            totalPages={totalPages}
            totalItems={filteredProducts.length}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
            }}
            prevLabel={t.catalog.paginationPrev}
            nextLabel={t.catalog.paginationNext}
            rowsPerPageLabel={t.catalog.paginationRows}
            summaryText={`${startIdx}–${endIdx} / ${filteredProducts.length}`}
          />
        </div>
      </Card>

      {/* Create / Edit Product Modal */}
      <Modal
        open={modalOpen}
        title={editingProduct && !usingFixtures ? t.catalog.editProduct : t.catalog.addProduct}
        onClose={() => setModalOpen(false)}
        closeLabel={t.catalog.cancel}
        size="lg"
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {formError ? <ToastNotice tone="error" message={formError} /> : null}

          {/* Product Image Upload */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3.5 rounded-[12px] border border-line bg-surface-subtle">
            <div className="w-16 h-16 rounded-[12px] border border-line bg-surface shrink-0 overflow-hidden flex items-center justify-center">
              {form.imageUrl ? (
                <img
                  src={form.imageUrl}
                  alt={form.name || 'Product preview'}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Package className="w-6 h-6 text-ink-muted" aria-hidden="true" />
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-2">
              <p className="text-xs font-medium text-ink">{t.catalog.fieldImage}</p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handleImageFileSelected(e)}
                  className="hidden"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={uploadingImage}
                  onClick={() => imageInputRef.current?.click()}
                  icon={<ImagePlus className="w-4 h-4" />}
                >
                  {uploadingImage ? t.catalog.uploadingImage : t.catalog.uploadImage}
                </Button>
                {form.imageUrl ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setForm((f) => ({ ...f, imageUrl: null }))}
                    icon={<X className="w-4 h-4" />}
                  >
                    {t.catalog.removeImage}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          <TextField
            id="rf-product-name"
            label={t.catalog.fieldName}
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            required
          />

          <div className="space-y-1.5">
            <label
              htmlFor="rf-product-description"
              className="block text-xs font-medium text-ink"
            >
              {t.catalog.fieldDescription}
            </label>
            <textarea
              id="rf-product-description"
              rows={2}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              className="w-full rounded-[10px] border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TextField
              id="rf-product-sku"
              label={t.catalog.fieldSku}
              value={form.sku}
              onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
              required
            />
            <TextField
              id="rf-product-barcode"
              label={t.catalog.fieldBarcode}
              value={form.barcode}
              onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value }))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="rf-product-category" className="block text-xs font-medium text-ink">
                {t.catalog.fieldCategory}
              </label>
              <input
                id="rf-product-category"
                list="rf-category-datalist"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                required
                className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <datalist id="rf-category-datalist">
                {categoryFilterOptions.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="rf-product-subcategory"
                className="block text-xs font-medium text-ink"
              >
                {t.catalog.fieldSubcategory}
              </label>
              <input
                id="rf-product-subcategory"
                list="rf-subcategory-datalist"
                value={form.subcategory}
                onChange={(e) => setForm((f) => ({ ...f, subcategory: e.target.value }))}
                className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <datalist id="rf-subcategory-datalist">
                {subcategoriesForSelectedFormCategory.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="rf-product-supplier" className="block text-xs font-medium text-ink">
                {t.catalog.fieldSupplier}
              </label>
              {suppliers.length > 0 ? (
                <select
                  id="rf-product-supplier"
                  value={form.supplierId}
                  onChange={(e) => {
                    const id = e.target.value;
                    const found = suppliers.find((s) => String(s.id) === id);
                    setForm((f) => ({
                      ...f,
                      supplierId: id,
                      supplierName: found?.name ?? '',
                    }));
                  }}
                  className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <option value="">—</option>
                  {suppliers.map((sup) => (
                    <option key={sup.id} value={sup.id}>
                      {sup.name} ({sup.code})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="rf-product-supplier"
                  value={form.supplierName}
                  onChange={(e) => setForm((f) => ({ ...f, supplierName: e.target.value }))}
                  className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="rf-product-unit" className="block text-xs font-medium text-ink">
                {t.catalog.fieldUnit}
              </label>
              <select
                id="rf-product-unit"
                value={form.unitOfMeasure}
                onChange={(e) =>
                  setForm((f) => ({ ...f, unitOfMeasure: e.target.value as UnitOfMeasure }))
                }
                className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                {UNIT_OPTIONS.map((unit) => (
                  <option key={unit} value={unit}>
                    {t.catalog[`unit_${unit}`]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <TextField
              id="rf-product-purchase-price"
              label={t.catalog.fieldPurchasePrice}
              inputMode="decimal"
              placeholder="0,00"
              value={form.purchasePriceEur}
              onChange={(e) => setForm((f) => ({ ...f, purchasePriceEur: e.target.value }))}
              className="font-mono rf-tabular"
            />
            <TextField
              id="rf-product-price"
              label={t.catalog.fieldPrice}
              inputMode="decimal"
              placeholder="0,00"
              value={form.priceEur}
              onChange={(e) => setForm((f) => ({ ...f, priceEur: e.target.value }))}
              className="font-mono rf-tabular"
              required
            />
            <TextField
              id="rf-product-stock"
              label={t.catalog.fieldStock}
              type="number"
              min={0}
              value={form.stockQuantity}
              onChange={(e) => setForm((f) => ({ ...f, stockQuantity: e.target.value }))}
              className="font-mono rf-tabular"
              required
            />
            <TextField
              id="rf-product-threshold"
              label={t.catalog.fieldLowStock}
              type="number"
              min={0}
              value={form.lowStockThreshold}
              onChange={(e) => setForm((f) => ({ ...f, lowStockThreshold: e.target.value }))}
              className="font-mono rf-tabular"
              required
            />
          </div>

          {/* Product Variations Editor */}
          <div className="rounded-[12px] border border-line p-4 space-y-3 bg-surface-subtle">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">
                {t.catalog.variationsTitle}
              </h3>
              <Button
                variant="secondary"
                size="sm"
                onClick={addVariationRow}
                icon={<Plus className="w-3.5 h-3.5" />}
              >
                {t.catalog.addVariation}
              </Button>
            </div>

            {form.variations.length === 0 ? (
              <p className="text-xs text-ink-muted">{t.catalog.variationsEmpty}</p>
            ) : (
              <div className="space-y-3">
                {form.variations.map((v) => (
                  <div
                    key={v.localKey}
                    className="p-3 rounded-[10px] border border-line bg-surface space-y-2.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        placeholder={t.catalog.variationName}
                        value={v.name}
                        onChange={(e) => updateVariationRow(v.localKey, { name: e.target.value })}
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                      <input
                        type="text"
                        placeholder={t.catalog.variationSku}
                        value={v.sku}
                        onChange={(e) => updateVariationRow(v.localKey, { sku: e.target.value })}
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                      <input
                        type="text"
                        placeholder={t.catalog.variationBarcode}
                        value={v.barcode}
                        onChange={(e) =>
                          updateVariationRow(v.localKey, { barcode: e.target.value })
                        }
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-center">
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder={t.catalog.colPurchasePrice}
                        value={v.purchasePriceEur}
                        onChange={(e) =>
                          updateVariationRow(v.localKey, { purchasePriceEur: e.target.value })
                        }
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder={t.catalog.colPrice}
                        value={v.sellingPriceEur}
                        onChange={(e) =>
                          updateVariationRow(v.localKey, { sellingPriceEur: e.target.value })
                        }
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                      <input
                        type="number"
                        min={0}
                        placeholder={t.catalog.variationStock}
                        value={v.stockQuantity}
                        onChange={(e) =>
                          updateVariationRow(v.localKey, { stockQuantity: e.target.value })
                        }
                        className="min-h-10 rounded-[8px] border border-line bg-surface px-3 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => removeVariationRow(v.localKey)}
                        icon={<Trash2 className="w-3.5 h-3.5 text-status-danger" />}
                      >
                        {t.catalog.removeVariation}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2.5 text-sm text-ink pt-1 min-h-11">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
              className="w-4 h-4 accent-brand rounded"
            />
            <span>{t.catalog.fieldActive}</span>
          </label>

          {isAuthenticated && can('tax:manage') && editingProduct ? (
            <ProductTaxOverrideSection
              productId={editingProduct.id}
              categoryName={form.category || editingProduct.category}
            />
          ) : (
            <p className="text-xs text-ink-muted bg-surface-subtle border border-line rounded-[10px] px-3.5 py-2.5">
              {t.catalog.taxReservedNote}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t.catalog.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {t.catalog.saveProduct}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Category & Subcategory Management Modal */}
      <Modal
        open={categoriesModalOpen}
        title={t.catalog.categoriesModalTitle}
        onClose={() => setCategoriesModalOpen(false)}
        closeLabel={t.catalog.cancel}
        size="lg"
      >
        <div className="space-y-5">
          {catError ? <ToastNotice tone="error" message={catError} /> : null}

          <form onSubmit={(e) => void handleCreateCategory(e)} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <TextField
                id="rf-cat-name"
                label={t.catalog.categoryNameLabel}
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                required
              />
              <div className="space-y-1.5">
                <label htmlFor="rf-cat-parent" className="block text-xs font-medium text-ink">
                  {t.catalog.categoryParentLabel}
                </label>
                <select
                  id="rf-cat-parent"
                  value={catParentId}
                  onChange={(e) => setCatParentId(e.target.value)}
                  className="w-full min-h-11 rounded-[10px] border border-line bg-surface px-3.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <option value="">{t.catalog.categoryParentNone}</option>
                  {topLevelCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <TextField
              id="rf-cat-desc"
              label={t.catalog.categoryDescLabel}
              value={catDescription}
              onChange={(e) => setCatDescription(e.target.value)}
            />
            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={catBusy}>
                {t.catalog.addCategory}
              </Button>
            </div>
          </form>

          <div className="border-t border-line pt-4 space-y-2 max-h-64 overflow-y-auto">
            {categories.length === 0 ? (
              <p className="text-xs text-ink-muted">
                {locale === 'es' ? 'Aún no hay categorías creadas.' : 'No categories created yet.'}
              </p>
            ) : (
              categories.map((cat) => {
                const parent = cat.parentId
                  ? categories.find((p) => p.id === cat.parentId)
                  : null;
                return (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] border border-line bg-surface-subtle"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">
                        {parent ? `${parent.name} → ${cat.name}` : cat.name}
                      </p>
                      {cat.description ? (
                        <p className="text-xs text-ink-muted truncate">{cat.description}</p>
                      ) : null}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete ${cat.name}`}
                      onClick={() => void handleDeleteCategory(cat.id)}
                      icon={<Trash2 className="w-4 h-4 text-status-danger" />}
                    />
                  </div>
                );
              })
            )}
          </div>

          {isAuthenticated && can('tax:manage') ? (
            <CategoryTaxSection onCategoriesUpdated={onRefreshWorkspace} />
          ) : null}
        </div>
      </Modal>

      {/* CSV Import Modal */}
      <Modal
        open={csvModalOpen}
        title={t.catalog.csvModalTitle}
        onClose={() => setCsvModalOpen(false)}
        closeLabel={t.catalog.cancel}
        size="lg"
      >
        <form onSubmit={(e) => void handleRunCsvImport(e)} className="space-y-4">
          <p className="text-xs text-ink-muted bg-surface-subtle border border-line rounded-[10px] p-3 font-mono">
            {t.catalog.csvModalHint}
          </p>

          {csvError ? <ToastNotice tone="error" message={csvError} /> : null}

          <div className="space-y-1.5">
            <label htmlFor="rf-csv-file" className="block text-xs font-medium text-ink">
              {t.catalog.csvFileLabel}
            </label>
            <input
              id="rf-csv-file"
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void handleCsvFileUpload(e)}
              className="block w-full text-xs text-ink file:mr-3 file:min-h-11 file:px-4 file:rounded-[10px] file:border file:border-line file:bg-surface-subtle file:text-xs file:font-semibold file:text-ink"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rf-csv-text" className="block text-xs font-medium text-ink">
              {t.catalog.csvPasteLabel}
            </label>
            <textarea
              id="rf-csv-text"
              rows={6}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder="sku,barcode,name,category,purchase_price_eur,selling_price_eur,stock_quantity,low_stock_threshold"
              className="w-full rounded-[10px] border border-line bg-surface px-3.5 py-2.5 text-xs font-mono text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            />
          </div>

          <label className="flex items-center gap-2.5 text-sm text-ink min-h-11">
            <input
              type="checkbox"
              checked={csvUpdateExisting}
              onChange={(e) => setCsvUpdateExisting(e.target.checked)}
              className="w-4 h-4 accent-brand rounded"
            />
            <span>{t.catalog.csvUpdateExisting}</span>
          </label>

          {csvResult ? (
            <div className="rounded-[10px] border border-line bg-surface-subtle p-3.5 space-y-2 text-xs">
              <p className="font-semibold text-ink">
                {locale === 'es'
                  ? `Importados: ${csvResult.importedCount} · Actualizados: ${csvResult.updatedCount} · Omitidos: ${csvResult.skippedCount}`
                  : `Imported: ${csvResult.importedCount} · Updated: ${csvResult.updatedCount} · Skipped: ${csvResult.skippedCount}`}
              </p>
              {csvResult.errors.length > 0 ? (
                <ul className="space-y-1 max-h-32 overflow-y-auto text-status-danger font-mono">
                  {csvResult.errors.map((err, idx) => (
                    <li key={`${err.rowNumber}-${idx}`}>
                      {locale === 'es' ? 'Fila' : 'Row'} {err.rowNumber}
                      {err.sku ? ` (${err.sku})` : ''}: {err.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCsvModalOpen(false)}>
              {t.catalog.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={csvBusy}>
              {t.catalog.csvRunImport}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

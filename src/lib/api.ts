import type { Permission } from '../shared/permissions.ts';
import type {
  ActivityLogRecord,
  CardAdapterId,
  CashShiftMovementRecord,
  CashShiftRecord,
  CategoryRecord,
  CategoryTaxSummaryRecord,
  CsvImportResult,
  DashboardSummary,
  FullInvoiceRecord,
  PaginatedResult,
  PaymentAttemptStatus,
  PaymentLegMethod,
  PriceInputMode,
  ProductRecord,
  ProductTaxOverrideRecord,
  RefundMethod,
  RefundRecord,
  ReportCsvDataset,
  ReportGranularity,
  ReportsOverviewResponse,
  SalePaymentRecord,
  SaleRecord,
  SaleTaxSnapshot,
  SessionInfo,
  ShopProfile,
  ShopTaxConfiguration,
  SpanishTaxReportResponse,
  SpanishVatRegime,
  StaffMember,
  StaffRole,
  StockCountRecord,
  StockMovementRecord,
  StockValuationSummary,
  SupplierPurchasePaymentStatus,
  SupplierPurchaseRecord,
  SupplierRecord,
  SupplierVatDeductibilityStatus,
  SupportedLocale,
  SuspendedSaleRecord,
  SyncOperationAck,
  TaxConfigurationHistoryRecord,
  TaxTreatment,
  TaxVerificationStatus,
  TerminalRecord,
  TerminalStatus,
  UnitOfMeasure,
} from '../shared/types.ts';
import type {
  CashDrawerCommandRecord,
  CashDrawerCommandType,
  CashDrawerKickResult,
  CashDrawerStatusCheck,
  HardwareSystemSnapshot,
  PaymentSimulationScenario,
  PaymentTerminalProviderDiagnostics,
  PaymentTerminalSimulationResult,
  PrinterAvailabilityCheck,
  PrintJobResult,
  ReceiptDocument,
} from '../shared/hardware/types.ts';
import { getTrustedClientIdentifier } from './hardware/desktop-bridge.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requiredPermission?: string;
  readonly currentRole?: string;

  constructor(
    message: string,
    status: number,
    meta?: { code?: string; requiredPermission?: string; currentRole?: string }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = meta?.code;
    this.requiredPermission = meta?.requiredPermission;
    this.currentRole = meta?.currentRole;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    const message =
      record && typeof record.error === 'string'
        ? record.error
        : `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status, {
      code: record && typeof record.code === 'string' ? record.code : undefined,
      requiredPermission:
        record && typeof record.requiredPermission === 'string'
          ? record.requiredPermission
          : undefined,
      currentRole:
        record && typeof record.currentRole === 'string' ? record.currentRole : undefined,
    });
  }

  return data as T;
}

async function requestPublicJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, {
    ...init,
    headers,
  });
  return parseResponse<T>(response);
}

async function requestJson<T>(
  path: string,
  token: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('X-RetailFlow-Client', getTrustedClientIdentifier());
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    headers,
  });

  return parseResponse<T>(response);
}

export interface AuthSessionResponse {
  token: string;
  session: SessionInfo;
  staff: StaffMember;
  shop: ShopProfile;
  permissions: Permission[];
}

export interface OwnerSetupPayload {
  displayName: string;
  email: string;
  password: string;
  shopName: string;
  preferredLocale: SupportedLocale;
}

export interface StaffLoginPayload {
  email: string;
  password: string;
  terminalCode?: string;
}

export interface StaffCreatePayload {
  displayName: string;
  email: string;
  role: StaffRole;
  preferredLocale: SupportedLocale;
  temporaryPassword: string;
}

export interface PasswordResetConfirmPayload {
  token: string;
  newPassword: string;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

export interface IssuedResetTokenResponse {
  staffId: number;
  email: string;
  resetToken: string;
  expiresAt: string;
}

export interface ActivityLogsResponse {
  scope: 'all' | 'self';
  items: ActivityLogRecord[];
}

export interface ProductVariationMutationPayload {
  id?: number;
  name: string;
  sku: string;
  barcode: string | null;
  attributes: Record<string, string>;
  purchasePriceCents: number;
  sellingPriceCents: number;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
}

export interface ProductMutationPayload {
  sku: string;
  barcode: string | null;
  name: string;
  description?: string;
  category: string;
  categoryId?: number | null;
  subcategory?: string;
  subcategoryId?: number | null;
  supplierId?: number | null;
  supplierName?: string;
  purchasePriceCents?: number;
  unitPriceCents: number;
  unitOfMeasure?: UnitOfMeasure;
  imageUrl?: string | null;
  stockQuantity: number;
  lowStockThreshold: number;
  isActive: boolean;
  variations?: ProductVariationMutationPayload[];
}

export interface CategoryMutationPayload {
  name: string;
  parentId?: number | null;
  description?: string;
  isActive?: boolean;
}

export interface SupplierMutationPayload {
  code: string;
  name: string;
  contactName?: string;
  email?: string;
  phone?: string;
  city?: string;
  notes?: string;
  leadTimeDays?: number;
  isActive?: boolean;
}

export interface StockMovementMutationPayload {
  productId: number;
  variationId?: number | null;
  movementType: 'addition' | 'reduction' | 'adjustment' | 'damage';
  quantity?: number;
  targetQuantity?: number;
  reason: string;
  reference?: string;
}

export interface StockCountMutationPayload {
  notes?: string;
  items: Array<{
    productId: number;
    countedQuantity: number;
    notes?: string;
  }>;
}

export interface ShopUpdatePayload {
  name: string;
  addressLine: string;
  city: string;
  postalCode: string;
  defaultLocale: SupportedLocale;
  receiptFooter: string;
}

export interface TerminalCreatePayload {
  code: string;
  name: string;
  barcodeInputMode: 'keyboard_wedge' | 'manual';
  receiptPrinterProfile: 'escpos_80mm_unconfigured' | 'browser_print_preview';
}

export interface PaymentAdapterInfo {
  adapterId: Exclude<CardAdapterId, 'cash_drawer'>;
  label: string;
  isSimulated: boolean;
  testedOnPhysicalHardware?: boolean;
  requiresProviderSdk?: boolean;
  supportsOutcomeSimulation: boolean;
}

export interface SaleLineInputPayload {
  productId: number;
  variationId?: number | null;
  quantity: number;
}

export interface CreateSaleDraftPayload {
  clientSaleUuid: string;
  terminalId?: number | null;
  items: SaleLineInputPayload[];
}

export interface AddSalePaymentPayload {
  idempotencyKey: string;
  method: PaymentLegMethod;
  amountCents: number;
  tenderedCents?: number | null;
  adapterId?: Exclude<CardAdapterId, 'cash_drawer'>;
  providerReference?: string;
  simulatedOutcome?: PaymentAttemptStatus;
}

export interface ReconcileSalePaymentPayload {
  action: 'query_status' | 'confirm_approved' | 'confirm_declined' | 'confirm_cancelled';
  providerReference?: string;
  failureReason?: string;
  simulatedResolvedStatus?: PaymentAttemptStatus;
}

export interface SuspendSalePayload {
  label: string;
  terminalId?: number | null;
  items: SaleLineInputPayload[];
}

export interface CreateSaleRefundPayload {
  items: Array<{
    saleItemId: number;
    quantity: number;
  }>;
  refundMethod: RefundMethod;
  reason: string;
  restockItems?: boolean;
  providerReference?: string;
  idempotencyKey?: string;
  authorizerEmail?: string;
  authorizerPassword?: string;
}

export interface OpenCashShiftPayload {
  terminalId?: number | null;
  openingBalanceCents: number;
  openingNotes?: string;
}

export interface CashShiftMovementPayload {
  movementType: 'deposit' | 'withdrawal';
  amountCents: number;
  reason: string;
  referenceCode?: string;
}

export interface CloseCashShiftPayload {
  actualCashCountCents: number;
  closingNotes?: string;
}

export interface ReportsFilterParams {
  granularity?: ReportGranularity;
  dateFrom?: string;
  dateTo?: string;
  staffUserId?: number;
  paymentMethod?: string;
  terminalId?: number;
}

export const apiClient = {
  getSetupStatus() {
    return requestPublicJson<{ requiresOwnerSetup: boolean }>('/api/auth/setup-status');
  },

  setupOwner(payload: OwnerSetupPayload) {
    return requestPublicJson<AuthSessionResponse>('/api/auth/setup-owner', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(payload: StaffLoginPayload) {
    return requestPublicJson<AuthSessionResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  logout(token: string) {
    return requestJson<{ ok: boolean }>('/api/auth/logout', token, {
      method: 'POST',
    });
  },

  requestPasswordReset(email: string) {
    return requestPublicJson<{ accepted: boolean; message: string }>(
      '/api/auth/password-reset/request',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    );
  },

  confirmPasswordReset(payload: PasswordResetConfirmPayload) {
    return requestPublicJson<{ ok: boolean }>('/api/auth/password-reset/confirm', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  changePassword(token: string, payload: ChangePasswordPayload) {
    return requestJson<{ ok: boolean }>('/api/auth/change-password', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getMe(token: string) {
    return requestJson<{
      staff: StaffMember;
      shop: ShopProfile;
      session: SessionInfo | null;
      permissions: Permission[];
    }>('/api/me', token);
  },

  getDashboard(token: string) {
    return requestJson<DashboardSummary>('/api/dashboard', token);
  },

  getShop(token: string) {
    return requestJson<ShopProfile>('/api/shop', token);
  },

  updateShop(token: string, payload: ShopUpdatePayload) {
    return requestJson<ShopProfile>('/api/shop', token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  listTerminals(token: string) {
    return requestJson<TerminalRecord[]>('/api/terminals', token);
  },

  createTerminal(token: string, payload: TerminalCreatePayload) {
    return requestJson<TerminalRecord>('/api/terminals', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTerminalStatus(token: string, id: number, status: TerminalStatus) {
    return requestJson<TerminalRecord>(`/api/terminals/${id}/status`, token, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  updateTerminalDevices(
    token: string,
    id: number,
    payload: {
      barcodeInputMode?: 'keyboard_wedge' | 'manual';
      receiptPrinterProfile?: 'escpos_80mm_unconfigured' | 'browser_print_preview';
      assignedPrinterAdapterId?: string | null;
      assignedPrinterName?: string | null;
      printerManufacturer?: string | null;
      printerModel?: string | null;
      scannerManufacturer?: string | null;
      scannerModel?: string | null;
      cashDrawerAdapterId?: string | null;
      cashDrawerEnabled?: boolean;
      cardAdapterId?: 'external_bank_terminal' | 'dev_simulated_card';
      cardTerminalManufacturer?: string | null;
      cardTerminalModel?: string | null;
    }
  ) {
    return requestJson<TerminalRecord>(`/api/terminals/${id}/devices`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  listStaff(token: string) {
    return requestJson<StaffMember[]>('/api/staff', token);
  },

  createStaff(token: string, payload: StaffCreatePayload) {
    return requestJson<StaffMember>('/api/staff', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateStaffRole(token: string, id: number, role: StaffRole) {
    return requestJson<StaffMember>(`/api/staff/${id}/role`, token, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  },

  updateStaffStatus(token: string, id: number, isActive: boolean) {
    return requestJson<StaffMember>(`/api/staff/${id}/status`, token, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
  },

  issueStaffResetToken(token: string, id: number) {
    return requestJson<IssuedResetTokenResponse>(`/api/staff/${id}/reset-token`, token, {
      method: 'POST',
    });
  },

  listActivityLogs(token: string, limit = 50) {
    return requestJson<ActivityLogsResponse>(`/api/activity-logs?limit=${limit}`, token);
  },

  listProducts(token: string) {
    return requestJson<ProductRecord[]>('/api/products', token);
  },

  listProductsPaginated(
    token: string,
    params: {
      search?: string;
      category?: string;
      subcategory?: string;
      supplierId?: number;
      status?: 'all' | 'active' | 'inactive';
      stockFilter?: 'all' | 'low' | 'out' | 'damaged';
      page?: number;
      pageSize?: number;
    }
  ) {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.category) qs.set('category', params.category);
    if (params.subcategory) qs.set('subcategory', params.subcategory);
    if (params.supplierId) qs.set('supplierId', String(params.supplierId));
    if (params.status) qs.set('status', params.status);
    if (params.stockFilter) qs.set('stockFilter', params.stockFilter);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<PaginatedResult<ProductRecord>>(
      `/api/products/paginated?${qs.toString()}`,
      token
    );
  },

  async exportProductsCsv(token: string): Promise<string> {
    const response = await fetch('/api/products/export', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      throw new ApiError('Unable to export CSV.', response.status);
    }
    return response.text();
  },

  importProductsCsv(token: string, csvText: string, updateExistingBySku = false) {
    return requestJson<CsvImportResult>('/api/products/import', token, {
      method: 'POST',
      body: JSON.stringify({ csvText, updateExistingBySku }),
    });
  },

  uploadProductImage(token: string, imageData: string) {
    return requestJson<{
      filename: string;
      imageUrl: string;
      mimeType: string;
      sizeBytes: number;
    }>('/api/uploads/product-images', token, {
      method: 'POST',
      body: JSON.stringify({ imageData }),
    });
  },

  createProduct(token: string, payload: ProductMutationPayload) {
    return requestJson<ProductRecord>('/api/products', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateProduct(token: string, id: number, payload: ProductMutationPayload) {
    return requestJson<ProductRecord>(`/api/products/${id}`, token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteProduct(token: string, id: number) {
    return requestJson<void>(`/api/products/${id}`, token, {
      method: 'DELETE',
    });
  },

  listCategories(token: string) {
    return requestJson<CategoryRecord[]>('/api/categories', token);
  },

  createCategory(token: string, payload: CategoryMutationPayload) {
    return requestJson<CategoryRecord>('/api/categories', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateCategory(token: string, id: number, payload: CategoryMutationPayload) {
    return requestJson<CategoryRecord>(`/api/categories/${id}`, token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteCategory(token: string, id: number) {
    return requestJson<void>(`/api/categories/${id}`, token, {
      method: 'DELETE',
    });
  },

  listSuppliers(token: string) {
    return requestJson<SupplierRecord[]>('/api/suppliers', token);
  },

  createSupplier(token: string, payload: SupplierMutationPayload) {
    return requestJson<SupplierRecord>('/api/suppliers', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateSupplier(token: string, id: number, payload: SupplierMutationPayload) {
    return requestJson<SupplierRecord>(`/api/suppliers/${id}`, token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteSupplier(token: string, id: number) {
    return requestJson<void>(`/api/suppliers/${id}`, token, {
      method: 'DELETE',
    });
  },

  getStockValuation(token: string) {
    return requestJson<StockValuationSummary>('/api/inventory/valuation', token);
  },

  listStockMovements(
    token: string,
    params: { productId?: number; movementType?: string; page?: number; pageSize?: number } = {}
  ) {
    const qs = new URLSearchParams();
    if (params.productId) qs.set('productId', String(params.productId));
    if (params.movementType) qs.set('movementType', params.movementType);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<PaginatedResult<StockMovementRecord>>(
      `/api/inventory/movements?${qs.toString()}`,
      token
    );
  },

  recordStockMovement(token: string, payload: StockMovementMutationPayload) {
    return requestJson<{ product: ProductRecord; movement: StockMovementRecord }>(
      '/api/inventory/movements',
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  listStockCounts(token: string) {
    return requestJson<StockCountRecord[]>('/api/inventory/counts', token);
  },

  submitStockCount(token: string, payload: StockCountMutationPayload) {
    return requestJson<StockCountRecord>('/api/inventory/counts', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listPaymentAdapters(token: string) {
    return requestJson<PaymentAdapterInfo[]>('/api/pos/adapters', token);
  },

  createSaleDraft(token: string, payload: CreateSaleDraftPayload) {
    return requestJson<{ sale: SaleRecord; idempotentReplay: boolean }>('/api/sales', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  recordSalePayment(token: string, saleId: number, payload: AddSalePaymentPayload) {
    return requestJson<{
      sale: SaleRecord;
      payment: SalePaymentRecord;
      idempotentReplay: boolean;
    }>(`/api/sales/${saleId}/payments`, token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reconcileSalePayment(
    token: string,
    saleId: number,
    paymentId: number,
    payload: ReconcileSalePaymentPayload
  ) {
    return requestJson<{
      sale: SaleRecord;
      payment: SalePaymentRecord;
      unchanged: boolean;
    }>(`/api/sales/${saleId}/payments/${paymentId}/reconcile`, token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  confirmSale(token: string, saleId: number) {
    return requestJson<{ sale: SaleRecord; idempotentReplay: boolean }>(
      `/api/sales/${saleId}/confirm`,
      token,
      {
        method: 'POST',
      }
    );
  },

  cancelSale(token: string, saleId: number, reason: string) {
    return requestJson<{ sale: SaleRecord; idempotentReplay: boolean }>(
      `/api/sales/${saleId}/cancel`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },

  listSales(
    token: string,
    params: {
      search?: string;
      status?: string;
      paymentMethod?: string;
      terminalId?: number;
      staffUserId?: number;
      dateFrom?: string;
      dateTo?: string;
      page?: number;
      pageSize?: number;
    } = {}
  ) {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status) qs.set('status', params.status);
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.terminalId) qs.set('terminalId', String(params.terminalId));
    if (params.staffUserId) qs.set('staffUserId', String(params.staffUserId));
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<PaginatedResult<SaleRecord>>(`/api/sales?${qs.toString()}`, token);
  },

  getSaleById(token: string, saleId: number) {
    return requestJson<SaleRecord>(`/api/sales/${saleId}`, token);
  },

  createSaleRefund(token: string, saleId: number, payload: CreateSaleRefundPayload) {
    return requestJson<{ refund: RefundRecord; sale: SaleRecord }>(
      `/api/sales/${saleId}/refunds`,
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  listRefunds(
    token: string,
    params: {
      saleId?: number;
      staffUserId?: number;
      refundMethod?: RefundMethod;
      dateFrom?: string;
      dateTo?: string;
    } = {}
  ) {
    const qs = new URLSearchParams();
    if (params.saleId) qs.set('saleId', String(params.saleId));
    if (params.staffUserId) qs.set('staffUserId', String(params.staffUserId));
    if (params.refundMethod) qs.set('refundMethod', params.refundMethod);
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<RefundRecord[]>(`/api/refunds${suffix}`, token);
  },

  listCashShifts(
    token: string,
    params: {
      status?: 'open' | 'closed';
      terminalId?: number;
      staffUserId?: number;
      dateFrom?: string;
      dateTo?: string;
    } = {}
  ) {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.terminalId) qs.set('terminalId', String(params.terminalId));
    if (params.staffUserId) qs.set('staffUserId', String(params.staffUserId));
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ scope: 'all' | 'own'; items: CashShiftRecord[] }>(
      `/api/cash-shifts${suffix}`,
      token
    );
  },

  openCashShift(token: string, payload: OpenCashShiftPayload) {
    return requestJson<CashShiftRecord>('/api/cash-shifts/open', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  recordCashShiftMovement(token: string, shiftId: number, payload: CashShiftMovementPayload) {
    return requestJson<{ shift: CashShiftRecord; movement: CashShiftMovementRecord }>(
      `/api/cash-shifts/${shiftId}/movements`,
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  closeCashShift(token: string, shiftId: number, payload: CloseCashShiftPayload) {
    return requestJson<CashShiftRecord>(`/api/cash-shifts/${shiftId}/close`, token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getReportsOverview(token: string, params: ReportsFilterParams = {}) {
    const qs = new URLSearchParams();
    if (params.granularity) qs.set('granularity', params.granularity);
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.staffUserId) qs.set('staffUserId', String(params.staffUserId));
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.terminalId) qs.set('terminalId', String(params.terminalId));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<ReportsOverviewResponse>(`/api/reports/overview${suffix}`, token);
  },

  async exportReportCsv(
    token: string,
    dataset: ReportCsvDataset,
    params: ReportsFilterParams = {}
  ): Promise<{ filename: string; csv: string }> {
    const qs = new URLSearchParams();
    qs.set('dataset', dataset);
    if (params.granularity) qs.set('granularity', params.granularity);
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    if (params.staffUserId) qs.set('staffUserId', String(params.staffUserId));
    if (params.paymentMethod) qs.set('paymentMethod', params.paymentMethod);
    if (params.terminalId) qs.set('terminalId', String(params.terminalId));

    const response = await fetch(`/api/reports/export?${qs.toString()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-RetailFlow-Client': getTrustedClientIdentifier(),
      },
    });
    if (!response.ok) {
      const contentType = response.headers.get('content-type') ?? '';
      const data = contentType.includes('application/json') ? await response.json() : null;
      const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
      throw new ApiError(
        record && typeof record.error === 'string'
          ? record.error
          : `Unable to export report (${response.status})`,
        response.status,
        { code: record && typeof record.code === 'string' ? record.code : undefined }
      );
    }
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match?.[1] ?? `retailflow-${dataset}.csv`;
    const csv = await response.text();
    return { filename, csv };
  },

  listSuspendedSales(token: string) {
    return requestJson<SuspendedSaleRecord[]>('/api/sales/suspended', token);
  },

  createSuspendedSale(token: string, payload: SuspendSalePayload) {
    return requestJson<SuspendedSaleRecord>('/api/sales/suspended', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  resumeSuspendedSale(token: string, id: number) {
    return requestJson<SuspendedSaleRecord>(`/api/sales/suspended/${id}/resume`, token, {
      method: 'POST',
    });
  },

  discardSuspendedSale(token: string, id: number) {
    return requestJson<void>(`/api/sales/suspended/${id}`, token, {
      method: 'DELETE',
    });
  },

  getHardwareStatus(token: string) {
    return requestJson<HardwareSystemSnapshot>('/api/hardware/status', token);
  },

  checkPrinterAvailability(token: string, adapterId?: string) {
    const qs = adapterId ? `?adapterId=${encodeURIComponent(adapterId)}` : '';
    return requestJson<PrinterAvailabilityCheck | PrinterAvailabilityCheck[]>(
      `/api/hardware/printer/availability${qs}`,
      token
    );
  },

  printHardwareReceipt(
    token: string,
    payload: {
      adapterId?: string;
      receipt: ReceiptDocument;
      simulateFault?: 'ready' | 'paper_out' | 'offline' | 'driver_error';
    }
  ) {
    return requestJson<PrintJobResult>('/api/hardware/printer/print', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  testHardwarePrinter(
    token: string,
    payload: {
      adapterId?: string;
      locale?: 'es' | 'en';
      terminalCode?: string;
      openCashDrawer?: boolean;
      simulateFault?: 'ready' | 'paper_out' | 'offline' | 'driver_error';
    } = {}
  ) {
    return requestJson<PrintJobResult>('/api/hardware/printer/test', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getCashDrawerStatus(token: string) {
    return requestJson<{
      drawers: CashDrawerStatusCheck[];
      history: CashDrawerCommandRecord[];
    }>('/api/hardware/cash-drawer/status', token);
  },

  executeCashDrawerCommand(
    token: string,
    payload: {
      adapterId?: string;
      command: CashDrawerCommandType;
      reason?: string;
      saleNumber?: string;
    }
  ) {
    return requestJson<CashDrawerKickResult>('/api/hardware/cash-drawer/command', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  openHardwareCashDrawer(
    token: string,
    payload: {
      adapterId?: string;
      reason?: string;
      saleNumber?: string;
    } = {}
  ) {
    return requestJson<CashDrawerKickResult>('/api/hardware/cash-drawer/open', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getPaymentTerminalHealth(token: string) {
    return requestJson<{
      provider: PaymentTerminalProviderDiagnostics;
      adapters: PaymentAdapterInfo[];
    }>('/api/hardware/payment-terminal/health', token);
  },

  simulatePaymentTerminal(
    token: string,
    payload: {
      action: 'initiate' | 'query_status' | 'cancel';
      idempotencyKey: string;
      amountCents?: number;
      scenario?: PaymentSimulationScenario;
      providerReference?: string;
      resolvedStatus?: PaymentAttemptStatus;
      terminalCode?: string;
    }
  ) {
    return requestJson<PaymentTerminalSimulationResult>(
      '/api/hardware/payment-terminal/simulate',
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  async submitSyncOperation(
    token: string,
    payload: {
      operationId: string;
      deviceId: string;
      entity: string;
      operation: string;
      payload: Record<string, unknown>;
    }
  ): Promise<SyncOperationAck> {
    const headers = new Headers();
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('X-RetailFlow-Client', getTrustedClientIdentifier());
    headers.set('X-RetailFlow-Device-Id', payload.deviceId);
    headers.set('Content-Type', 'application/json');

    const response = await fetch('/api/sync/operations', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const contentType = response.headers.get('content-type') ?? '';
    const data = contentType.includes('application/json') ? await response.json() : null;

    // 409 with a structured SyncOperationAck (`status: 'conflict'`) is an explicit
    // conflict acknowledgement returned cleanly to the sync engine rather than a transport crash.
    if (
      response.status === 409 &&
      data &&
      typeof data === 'object' &&
      (data as Record<string, unknown>).status === 'conflict' &&
      typeof (data as Record<string, unknown>).operationId === 'string'
    ) {
      return data as SyncOperationAck;
    }

    if (!response.ok) {
      const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
      const message =
        record && typeof record.error === 'string'
          ? record.error
          : `Sync request failed with status ${response.status}`;
      throw new ApiError(message, response.status, {
        code: record && typeof record.code === 'string' ? record.code : undefined,
        requiredPermission:
          record && typeof record.requiredPermission === 'string'
            ? record.requiredPermission
            : undefined,
        currentRole:
          record && typeof record.currentRole === 'string' ? record.currentRole : undefined,
      });
    }

    return data as SyncOperationAck;
  },

  async getSyncOperationAck(
    token: string,
    operationId: string,
    deviceId?: string
  ): Promise<SyncOperationAck | null> {
    const headers = new Headers();
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('X-RetailFlow-Client', getTrustedClientIdentifier());
    if (deviceId) {
      headers.set('X-RetailFlow-Device-Id', deviceId);
    }

    const response = await fetch(`/api/sync/operations/${encodeURIComponent(operationId)}`, {
      method: 'GET',
      headers,
    });

    if (response.status === 404) {
      return null;
    }
    return parseResponse<SyncOperationAck>(response);
  },

  // ===========================================================================
  // Phase 01: Spanish VAT Configuration, Category/Product Tax, Domestic
  // Supplier Purchases, Full Invoicing & Spanish Tax Reporting (OWNER ONLY)
  // ===========================================================================

  getTaxConfig(token: string) {
    return requestJson<ShopTaxConfiguration>('/api/tax/config', token);
  },

  updateTaxConfig(
    token: string,
    payload: {
      regime?: SpanishVatRegime;
      priceInputMode?: PriceInputMode;
      liveCheckoutTaxEnabled?: boolean;
      invoicingEnabled?: boolean;
      sellerLegalName?: string;
      sellerTaxId?: string;
      sellerAddressLine?: string;
      sellerCity?: string;
      sellerPostalCode?: string;
      defaultInvoiceSeries?: string;
      rectificativeInvoiceSeries?: string;
      effectiveDate?: string | null;
      confirmFutureTransactions?: boolean;
      reason?: string;
      notes?: string;
    }
  ) {
    return requestJson<ShopTaxConfiguration>('/api/tax/config', token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  seedInitialSpanishCategories(token: string) {
    return requestJson<{ createdCount: number; categories: CategoryTaxSummaryRecord[] }>(
      '/api/tax/categories/seed-defaults',
      token,
      { method: 'POST' }
    );
  },

  listTaxCategories(token: string) {
    return requestJson<CategoryTaxSummaryRecord[]>('/api/tax/categories', token);
  },

  updateCategoryTaxConfig(
    token: string,
    categoryId: number,
    payload: {
      name?: string;
      description?: string;
      isActive?: boolean;
      taxTreatment: TaxTreatment;
      vatRateBps: number | null;
      recargoRateBps?: number | null;
      taxEffectiveFrom?: string | null;
      taxEffectiveTo?: string | null;
      taxVerificationStatus: TaxVerificationStatus;
      reason?: string;
    }
  ) {
    return requestJson<CategoryRecord>(`/api/tax/categories/${categoryId}`, token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  listProductTaxOverrides(token: string) {
    return requestJson<ProductTaxOverrideRecord[]>('/api/tax/product-overrides', token);
  },

  upsertProductTaxOverride(
    token: string,
    productId: number,
    payload: {
      taxTreatment: TaxTreatment;
      vatRateBps: number | null;
      recargoRateBps?: number | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      isActive?: boolean;
      verificationStatus: TaxVerificationStatus;
      reason?: string;
    }
  ) {
    return requestJson<ProductTaxOverrideRecord>(
      `/api/tax/product-overrides/${productId}`,
      token,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteProductTaxOverride(token: string, productId: number) {
    return requestJson<void>(`/api/tax/product-overrides/${productId}`, token, {
      method: 'DELETE',
    });
  },

  listTaxHistory(token: string, limit = 50) {
    return requestJson<TaxConfigurationHistoryRecord[]>(
      `/api/tax/history?limit=${limit}`,
      token
    );
  },

  previewSaleTax(
    token: string,
    payload: {
      priceInputMode?: PriceInputMode;
      cartDiscountCents?: number;
      includeRecargo?: boolean;
      asOfDate?: string | null;
      lines: Array<{
        productId: number;
        quantity: number;
        unitPriceCents?: number;
        lineDiscountCents?: number;
      }>;
    }
  ) {
    return requestJson<SaleTaxSnapshot>('/api/tax/preview', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listSupplierPurchases(token: string) {
    return requestJson<SupplierPurchaseRecord[]>('/api/supplier-purchases', token);
  },

  createSupplierPurchase(
    token: string,
    payload: {
      idempotencyKey?: string;
      supplierId?: number | null;
      supplierName: string;
      supplierTaxId: string;
      supplierAddress?: string;
      supplierInvoiceNumber: string;
      invoiceDate: string;
      vatDeductibleStatus?: SupplierVatDeductibilityStatus;
      paymentStatus?: SupplierPurchasePaymentStatus;
      documentReference?: string;
      notes?: string;
      lines: Array<{
        productId?: number | null;
        description: string;
        sku?: string;
        quantity: number;
        unitCostCents: number;
        vatRateBps: number;
        recargoApplicable: boolean;
        recargoRateBps?: number | null;
        printedTaxableBaseCents?: number | null;
        printedVatCents?: number | null;
        printedRecargoCents?: number | null;
        printedLineTotalCents?: number | null;
      }>;
    }
  ) {
    return requestJson<{ purchase: SupplierPurchaseRecord; idempotentReplay: boolean }>(
      '/api/supplier-purchases',
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  updateSupplierPurchaseStatus(
    token: string,
    purchaseId: number,
    payload: {
      paymentStatus?: SupplierPurchasePaymentStatus;
      vatDeductibleStatus?: SupplierVatDeductibilityStatus;
    }
  ) {
    return requestJson<SupplierPurchaseRecord>(`/api/supplier-purchases/${purchaseId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  listInvoices(token: string) {
    return requestJson<FullInvoiceRecord[]>('/api/invoices', token);
  },

  getInvoiceById(token: string, invoiceId: number) {
    return requestJson<FullInvoiceRecord>(`/api/invoices/${invoiceId}`, token);
  },

  issueFullInvoice(
    token: string,
    payload: {
      idempotencyKey?: string;
      saleId?: number | null;
      invoiceSeries?: string;
      invoiceDate?: string;
      customerLegalName: string;
      customerTaxId?: string;
      customerBillingAddress?: string;
      cartDiscountCents?: number;
      includeRecargo?: boolean;
      lines?: Array<{
        productId: number;
        description?: string;
        quantity: number;
        unitPriceCents?: number;
        lineDiscountCents?: number;
      }>;
    }
  ) {
    return requestJson<{ invoice: FullInvoiceRecord; idempotentReplay: boolean }>(
      '/api/invoices',
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  issueRectificativeInvoice(
    token: string,
    originalInvoiceId: number,
    payload: {
      idempotencyKey?: string;
      refundId?: number | null;
      invoiceSeries?: string;
      invoiceDate?: string;
      correctionReason: string;
    }
  ) {
    return requestJson<{ invoice: FullInvoiceRecord; idempotentReplay: boolean }>(
      `/api/invoices/${originalInvoiceId}/rectify`,
      token,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  getSpanishTaxReport(token: string, params: { dateFrom?: string; dateTo?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<SpanishTaxReportResponse>(`/api/reports/tax${suffix}`, token);
  },
};


import { z } from 'zod';
import { normalizeBarcode, normalizeSku } from '../shared/format.ts';

export const strongPasswordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long')
  .max(128, 'Password is too long')
  .refine((val) => /[a-z]/.test(val), 'Password must include a lowercase letter')
  .refine((val) => /[A-Z]/.test(val), 'Password must include an uppercase letter')
  .refine((val) => /\d/.test(val), 'Password must include a number');

export const ownerSetupSchema = z.object({
  displayName: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(160).transform((v) => v.toLowerCase()),
  password: strongPasswordSchema,
  shopName: z.string().trim().min(1).max(120).optional(),
  preferredLocale: z.enum(['es', 'en']).default('es'),
});

export const staffLoginSchema = z.object({
  email: z.string().trim().email().max(160).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(128),
  terminalCode: z.string().trim().max(32).optional(),
});

export const createStaffSchema = z.object({
  displayName: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(160).transform((v) => v.toLowerCase()),
  role: z.enum(['owner', 'manager', 'cashier']),
  preferredLocale: z.enum(['es', 'en']).default('es'),
  temporaryPassword: strongPasswordSchema,
});

export const staffStatusSchema = z.object({
  isActive: z.boolean(),
});

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().email().max(160).transform((v) => v.toLowerCase()),
});

export const passwordResetConfirmSchema = z.object({
  token: z.string().trim().min(16).max(128),
  newPassword: strongPasswordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: strongPasswordSchema,
});

export const shopUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  addressLine: z.string().trim().max(180).default(''),
  city: z.string().trim().max(100).default(''),
  postalCode: z.string().trim().max(16).default(''),
  defaultLocale: z.enum(['es', 'en']),
  receiptFooter: z.string().trim().max(240).default(''),
});

export const terminalCreateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((v) => v.toUpperCase().replace(/\s+/g, '-')),
  name: z.string().trim().min(1).max(80),
  barcodeInputMode: z.enum(['keyboard_wedge', 'manual']).default('keyboard_wedge'),
  receiptPrinterProfile: z
    .enum(['escpos_80mm_unconfigured', 'browser_print_preview'])
    .default('escpos_80mm_unconfigured'),
});

export const terminalStatusSchema = z.object({
  status: z.enum(['active', 'inactive']),
});

const nullableShortLabel = z
  .string()
  .trim()
  .max(120)
  .nullable()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null));

export const terminalDevicesUpdateSchema = z.object({
  barcodeInputMode: z.enum(['keyboard_wedge', 'manual']).optional(),
  receiptPrinterProfile: z
    .enum(['escpos_80mm_unconfigured', 'browser_print_preview'])
    .optional(),
  assignedPrinterAdapterId: nullableShortLabel,
  assignedPrinterName: nullableShortLabel,
  printerManufacturer: nullableShortLabel,
  printerModel: nullableShortLabel,
  scannerManufacturer: nullableShortLabel,
  scannerModel: nullableShortLabel,
  cashDrawerAdapterId: nullableShortLabel,
  cashDrawerEnabled: z.boolean().optional(),
  cardAdapterId: z.enum(['external_bank_terminal', 'dev_simulated_card']).optional(),
  cardTerminalManufacturer: nullableShortLabel,
  cardTerminalModel: nullableShortLabel,
});

export const staffRoleSchema = z.object({
  role: z.enum(['owner', 'manager', 'cashier']),
});

export const unitOfMeasureSchema = z.enum([
  'unit',
  'kg',
  'g',
  'l',
  'ml',
  'm',
  'pack',
  'box',
]);

const optionalBarcodeSchema = z
  .string()
  .trim()
  .max(64)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = normalizeBarcode(v);
    return cleaned.length > 0 ? cleaned : null;
  });

const safeImageUrlSchema = z
  .string()
  .trim()
  .max(512)
  .optional()
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null))
  .refine((v) => {
    if (!v) return true;
    if (v.startsWith('/api/uploads/product-images/')) return true;
    try {
      const parsed = new URL(v);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Image URL must be an uploaded product image path or a valid https:// URL.');

export const productVariationInputSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(100),
  sku: z.string().trim().min(1).max(48).transform(normalizeSku),
  barcode: optionalBarcodeSchema,
  attributes: z.record(z.string().trim().max(40), z.string().trim().max(60)).default({}),
  purchasePriceCents: z.number().int().min(0).max(100_000_000).default(0),
  sellingPriceCents: z.number().int().min(0).max(100_000_000).default(0),
  stockQuantity: z.number().int().min(0).max(1_000_000).default(0),
  lowStockThreshold: z.number().int().min(0).max(100_000).default(5),
  isActive: z.boolean().default(true),
});

export const productInputSchema = z.object({
  sku: z.string().trim().min(1).max(48).transform(normalizeSku),
  barcode: optionalBarcodeSchema,
  name: z.string().trim().min(1).max(140),
  description: z.string().trim().max(600).default(''),
  category: z.string().trim().min(1).max(80),
  categoryId: z.number().int().positive().nullable().optional(),
  subcategory: z.string().trim().max(80).default(''),
  subcategoryId: z.number().int().positive().nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  supplierName: z.string().trim().max(120).default(''),
  purchasePriceCents: z.number().int().min(0).max(100_000_000).default(0),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
  unitOfMeasure: unitOfMeasureSchema.default('unit'),
  imageUrl: safeImageUrlSchema,
  stockQuantity: z.number().int().min(0).max(1_000_000),
  lowStockThreshold: z.number().int().min(0).max(100_000).default(5),
  isActive: z.boolean().default(true),
  variations: z.array(productVariationInputSchema).max(50).default([]),
});

export const categoryInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.number().int().positive().nullable().optional(),
  description: z.string().trim().max(240).default(''),
  isActive: z.boolean().default(true),
});

export const supplierInputSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((v) => v.toUpperCase().replace(/\s+/g, '-')),
  name: z.string().trim().min(1).max(120),
  contactName: z.string().trim().max(100).default(''),
  email: z
    .string()
    .trim()
    .max(160)
    .default('')
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Invalid supplier email'),
  phone: z.string().trim().max(40).default(''),
  city: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(300).default(''),
  leadTimeDays: z.number().int().min(0).max(365).default(3),
  isActive: z.boolean().default(true),
});

export const stockMovementInputSchema = z
  .object({
    productId: z.number().int().positive(),
    variationId: z.number().int().positive().nullable().optional(),
    movementType: z.enum(['addition', 'reduction', 'adjustment', 'damage']),
    quantity: z.number().int().optional(),
    targetQuantity: z.number().int().min(0).max(1_000_000).optional(),
    reason: z.string().trim().min(1).max(240),
    reference: z.string().trim().max(80).default(''),
  })
  .superRefine((data, ctx) => {
    if (data.movementType === 'adjustment') {
      if (data.targetQuantity === undefined && data.quantity === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Adjustment requires either targetQuantity or signed quantity delta.',
          path: ['targetQuantity'],
        });
      }
    } else {
      if (data.quantity === undefined || data.quantity <= 0 || data.quantity > 1_000_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Quantity must be a positive integer.',
          path: ['quantity'],
        });
      }
    }
  });

export const stockCountInputSchema = z.object({
  notes: z.string().trim().max(300).default(''),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        countedQuantity: z.number().int().min(0).max(1_000_000),
        notes: z.string().trim().max(180).default(''),
      })
    )
    .min(1)
    .max(500),
});

export const imageUploadSchema = z.object({
  imageData: z.string().min(32).max(3_200_000),
});

export const csvImportSchema = z.object({
  csvText: z.string().min(5).max(2_000_000),
  updateExistingBySku: z.boolean().default(false),
});

export const saleLineInputSchema = z
  .object({
    productId: z.number().int().positive(),
    variationId: z.number().int().positive().nullable().optional(),
    quantity: z.number().int().min(1).max(10_000),
  })
  .strict();

export const createSaleDraftSchema = z
  .object({
    clientSaleUuid: z
      .string()
      .trim()
      .min(8, 'clientSaleUuid must be at least 8 characters')
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/, 'clientSaleUuid contains invalid characters'),
    terminalId: z.number().int().positive().nullable().optional(),
    items: z.array(saleLineInputSchema).min(1, 'Cart must contain at least one item').max(200),
  })
  .strict();

export const addSalePaymentSchema = z
  .object({
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'idempotencyKey must be at least 8 characters')
      .max(100)
      .regex(/^[a-zA-Z0-9_.:-]+$/, 'idempotencyKey contains invalid characters'),
    method: z.enum(['cash', 'card']),
    amountCents: z.number().int().min(1).max(100_000_000),
    tenderedCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    adapterId: z.enum(['external_bank_terminal', 'dev_simulated_card']).optional(),
    providerReference: z.string().trim().max(120).optional().default(''),
    simulatedOutcome: z
      .enum(['pending', 'approved', 'declined', 'cancelled', 'unknown'])
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.method === 'cash') {
      if (
        data.tenderedCents !== undefined &&
        data.tenderedCents !== null &&
        data.tenderedCents < data.amountCents
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Cash tendered must be greater than or equal to the cash payment amount.',
          path: ['tenderedCents'],
        });
      }
    }
  });

export const reconcileSalePaymentSchema = z.object({
  action: z.enum(['query_status', 'confirm_approved', 'confirm_declined', 'confirm_cancelled']),
  providerReference: z.string().trim().max(120).optional(),
  failureReason: z.string().trim().max(240).optional(),
  simulatedResolvedStatus: z
    .enum(['pending', 'approved', 'declined', 'cancelled', 'unknown'])
    .optional(),
});

export const cancelSaleSchema = z.object({
  reason: z.string().trim().max(240).default('Cancelled by cashier before completion'),
});

export const suspendSaleSchema = z.object({
  label: z.string().trim().max(120).default(''),
  terminalId: z.number().int().positive().nullable().optional(),
  items: z.array(saleLineInputSchema).min(1).max(200),
});

export const positiveIntParamSchema = z.coerce.number().int().positive();

export const hardwareReceiptLineSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(64).default(''),
  variationName: z.string().trim().max(100).optional(),
  quantity: z.number().int().min(1).max(10_000),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
  lineTotalCents: z.number().int().min(0).max(100_000_000),
});

export const hardwareReceiptPaymentSchema = z.object({
  method: z.enum(['cash', 'card']),
  status: z.enum(['pending', 'approved', 'declined', 'cancelled', 'unknown']),
  amountCents: z.number().int().min(0).max(100_000_000),
  tenderedCents: z.number().int().min(0).max(100_000_000).nullable(),
  changeDueCents: z.number().int().min(0).max(100_000_000).nullable(),
  providerReference: z.string().trim().max(120).default(''),
  isSimulated: z.boolean().default(false),
});

export const hardwareReceiptDocumentSchema = z.object({
  saleNumber: z.string().trim().min(1).max(64),
  occurredAt: z.string().trim().min(1).max(64),
  shopName: z.string().trim().min(1).max(120),
  shopAddressLine: z.string().trim().max(180).optional(),
  shopCityPostal: z.string().trim().max(140).optional(),
  terminalCode: z.string().trim().min(1).max(32),
  cashierName: z.string().trim().min(1).max(100),
  locale: z.enum(['es', 'en']).default('es'),
  paperWidthCols: z.union([z.literal(32), z.literal(42), z.literal(48)]).optional(),
  subtotalCents: z.number().int().min(0).max(100_000_000),
  totalCents: z.number().int().min(0).max(100_000_000),
  paidCents: z.number().int().min(0).max(100_000_000),
  changeDueCents: z.number().int().min(0).max(100_000_000).nullable(),
  items: z.array(hardwareReceiptLineSchema).min(1).max(200),
  payments: z.array(hardwareReceiptPaymentSchema).max(20).default([]),
  footerNote: z.string().trim().max(240).optional(),
  openCashDrawer: z.boolean().optional().default(false),
});

export const hardwarePrintRequestSchema = z.object({
  adapterId: z.string().trim().min(1).max(64).optional(),
  receipt: hardwareReceiptDocumentSchema,
  /** Development-only simulator fault override (ignored by physical adapters). */
  simulateFault: z.enum(['ready', 'paper_out', 'offline', 'driver_error']).optional(),
});

export const hardwareTestPrintSchema = z.object({
  adapterId: z.string().trim().min(1).max(64).optional(),
  locale: z.enum(['es', 'en']).default('es'),
  terminalCode: z.string().trim().max(32).optional(),
  openCashDrawer: z.boolean().optional().default(false),
  simulateFault: z.enum(['ready', 'paper_out', 'offline', 'driver_error']).optional(),
});

export const hardwareCashDrawerOpenSchema = z.object({
  adapterId: z.string().trim().min(1).max(64).optional(),
  reason: z.string().trim().min(2).max(160).default('Cashier drawer trigger'),
  saleNumber: z.string().trim().max(64).optional(),
});

export const hardwareCashDrawerCommandSchema = z.object({
  adapterId: z.string().trim().min(1).max(64).optional(),
  command: z.enum(['open_pulse', 'status_query', 'close_simulated']).default('open_pulse'),
  reason: z.string().trim().min(2).max(160).default('Diagnostic cash drawer command'),
  saleNumber: z.string().trim().max(64).optional(),
});

export const hardwarePaymentSimulateSchema = z.object({
  action: z.enum(['initiate', 'query_status', 'cancel']).default('initiate'),
  idempotencyKey: z
    .string()
    .trim()
    .min(6)
    .max(100)
    .regex(/^[a-zA-Z0-9_.:-]+$/, 'idempotencyKey contains invalid characters'),
  amountCents: z.number().int().min(1).max(100_000_000).default(1500),
  scenario: z
    .enum(['approved', 'declined', 'cancelled', 'timeout', 'pending'])
    .default('approved'),
  providerReference: z.string().trim().max(120).optional(),
  resolvedStatus: z
    .enum(['pending', 'approved', 'declined', 'cancelled', 'unknown'])
    .optional(),
  terminalCode: z.string().trim().max(32).optional(),
});

export const syncOperationIdSchema = z
  .string()
  .trim()
  .min(8, 'operationId must be at least 8 characters')
  .max(120)
  .regex(/^[a-zA-Z0-9_.:-]+$/, 'operationId contains invalid characters');

export const syncOfflineCashSalePayloadSchema = z
  .object({
    clientSaleUuid: z
      .string()
      .trim()
      .min(8)
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/, 'clientSaleUuid contains invalid characters'),
    localReceiptRef: z.string().trim().min(3).max(80),
    terminalId: z.number().int().positive().nullable().optional(),
    terminalCode: z.string().trim().max(32).optional(),
    paymentMethod: z.string().trim().min(1).max(40),
    cashTenderedCents: z.number().int().min(0).max(100_000_000),
    occurredAt: z.string().trim().min(8).max(64),
    items: z
      .array(
        z
          .object({
            productId: z.number().int().positive(),
            variationId: z.number().int().positive().nullable().optional(),
            sku: z.string().trim().min(1).max(64),
            barcode: optionalBarcodeSchema,
            name: z.string().trim().min(1).max(160),
            unitPriceCents: z.number().int().min(0).max(100_000_000),
            quantity: z.number().int().min(1).max(10_000),
          })
          .strict()
      )
      .min(1)
      .max(200),
    taxConfigVersion: z.number().int().positive().nullable().optional(),
    taxSnapshot: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();

export const syncProductUpdatePayloadSchema = productInputSchema.extend({
  productId: z.number().int().positive(),
  expectedVersion: z.number().int().positive().optional(),
  expectedUpdatedAt: z.string().trim().max(64).optional(),
});

export const syncShopUpdatePayloadSchema = shopUpdateSchema.extend({
  expectedUpdatedAt: z.string().trim().max(64).optional(),
});

export const syncOperationRequestSchema = z.object({
  operationId: syncOperationIdSchema,
  deviceId: z
    .string()
    .trim()
    .min(6)
    .max(120)
    .regex(/^[a-zA-Z0-9_.:-]+$/, 'deviceId contains invalid characters'),
  entity: z.string().trim().min(1).max(60),
  operation: z.string().trim().min(1).max(60),
  payload: z.record(z.string(), z.unknown()),
});

export const createSaleRefundSchema = z
  .object({
    idempotencyKey: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9_.:-]+$/, 'idempotencyKey contains invalid characters')
      .optional(),
    refundMethod: z.enum(['cash', 'card_external']).default('cash'),
    reason: z.string().trim().min(3, 'Refund reason is required').max(240),
    restockItems: z.boolean().default(true),
    providerReference: z.string().trim().max(120).optional().default(''),
    items: z
      .array(
        z
          .object({
            saleItemId: z.number().int().positive(),
            quantity: z.number().int().positive().max(10_000),
          })
          .strict()
      )
      .min(1, 'Select at least one line item to refund')
      .max(200),
    /** Optional manager/owner credential override required when a cashier initiates a refund */
    authorizerEmail: z.string().trim().email().optional(),
    authorizerPassword: z.string().min(1).max(200).optional(),
  })
  .strict();

export const openCashShiftSchema = z.object({
  terminalId: z.number().int().positive().nullable().optional(),
  openingBalanceCents: z.number().int().min(0).max(100_000_000),
  openingNotes: z.string().trim().max(240).optional().default(''),
});

export const cashShiftMovementSchema = z.object({
  movementType: z.enum(['deposit', 'withdrawal']),
  amountCents: z.number().int().positive().max(100_000_000),
  reason: z.string().trim().min(2, 'Reason is required').max(200),
  referenceCode: z.string().trim().max(64).optional().default(''),
});

export const closeCashShiftSchema = z.object({
  actualCashCountCents: z.number().int().min(0).max(100_000_000),
  closingNotes: z.string().trim().max(240).optional().default(''),
});

export const reportCsvDatasetSchema = z.enum([
  'sales_series',
  'product_performance',
  'category_performance',
  'cashier_performance',
  'refunds',
  'low_stock',
  'cash_shifts',
]);

// =============================================================================
// Phase 01: Spanish VAT Configuration, Category/Product Tax, Domestic Supplier
// Purchases & Full Invoicing Validation Schemas (Strictly Domestic — No Imports)
// =============================================================================

export const spanishVatRegimeSchema = z.enum([
  'not_confirmed',
  'general_vat',
  'recargo_de_equivalencia',
  'other_special',
]);

export const taxTreatmentSchema = z.enum([
  'unclassified',
  'standard',
  'reduced',
  'super_reduced',
  'other_rate',
  'zero_rated',
  'exempt',
]);

export const taxVerificationStatusSchema = z.enum(['unverified', 'verified']);

export const priceInputModeSchema = z.enum(['vat_inclusive', 'vat_exclusive']);

const optionalIsoDateSchema = z
  .string()
  .trim()
  .max(64)
  .nullable()
  .optional()
  .refine((v) => !v || !Number.isNaN(Date.parse(v)), 'Must be a valid ISO date string.');

const safeIdempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[a-zA-Z0-9_.:-]+$/, 'idempotencyKey contains invalid characters')
  .nullable()
  .optional();

export const updateShopTaxConfigSchema = z
  .object({
    regime: spanishVatRegimeSchema.optional(),
    priceInputMode: priceInputModeSchema.optional(),
    liveCheckoutTaxEnabled: z.boolean().optional(),
    invoicingEnabled: z.boolean().optional(),
    sellerLegalName: z.string().trim().max(160).optional(),
    sellerTaxId: z.string().trim().max(32).optional(),
    sellerAddressLine: z.string().trim().max(180).optional(),
    sellerCity: z.string().trim().max(100).optional(),
    sellerPostalCode: z.string().trim().max(16).optional(),
    defaultInvoiceSeries: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9-]+$/, 'Invoice series may only contain letters, numbers, and hyphens')
      .optional(),
    rectificativeInvoiceSeries: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9-]+$/, 'Invoice series may only contain letters, numbers, and hyphens')
      .optional(),
    effectiveDate: optionalIsoDateSchema,
    confirmFutureTransactions: z.boolean().optional(),
    reason: z.string().trim().max(240).optional(),
    notes: z.string().trim().max(600).optional(),
  })
  .strict();

export const updateCategoryTaxSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(240).optional(),
    isActive: z.boolean().optional(),
    taxTreatment: taxTreatmentSchema,
    vatRateBps: z.number().int().min(0).max(10000).nullable(),
    recargoRateBps: z.number().int().min(0).max(10000).nullable().default(null),
    taxEffectiveFrom: optionalIsoDateSchema,
    taxEffectiveTo: optionalIsoDateSchema,
    taxVerificationStatus: taxVerificationStatusSchema,
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export const upsertProductTaxOverrideSchema = z
  .object({
    taxTreatment: taxTreatmentSchema,
    vatRateBps: z.number().int().min(0).max(10000).nullable(),
    recargoRateBps: z.number().int().min(0).max(10000).nullable().default(null),
    effectiveFrom: optionalIsoDateSchema,
    effectiveTo: optionalIsoDateSchema,
    isActive: z.boolean().default(true),
    verificationStatus: taxVerificationStatusSchema,
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export const taxPreviewRequestSchema = z
  .object({
    priceInputMode: priceInputModeSchema.optional(),
    cartDiscountCents: z.number().int().min(0).max(100_000_000).default(0),
    includeRecargo: z.boolean().default(false),
    asOfDate: optionalIsoDateSchema,
    lines: z
      .array(
        z.object({
          productId: z.number().int().positive(),
          quantity: z.number().int().min(1).max(10_000),
          unitPriceCents: z.number().int().min(0).max(100_000_000).optional(),
          lineDiscountCents: z.number().int().min(0).max(100_000_000).default(0),
        })
      )
      .min(1)
      .max(200),
  })
  .strict();

export const supplierVatDeductibilityStatusSchema = z.enum([
  'pending_review',
  'deductible',
  'non_deductible',
]);

export const supplierPurchasePaymentStatusSchema = z.enum(['unpaid', 'partial', 'paid']);

export const createSupplierPurchaseSchema = z
  .object({
    idempotencyKey: safeIdempotencyKeySchema,
    supplierId: z.number().int().positive().nullable().optional(),
    supplierName: z.string().trim().min(1).max(140),
    supplierTaxId: z.string().trim().min(4).max(32),
    supplierAddress: z.string().trim().max(240).optional().default(''),
    supplierInvoiceNumber: z.string().trim().min(1).max(64),
    invoiceDate: z
      .string()
      .trim()
      .min(8)
      .max(64)
      .refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid invoiceDate'),
    vatDeductibleStatus: supplierVatDeductibilityStatusSchema.optional(),
    paymentStatus: supplierPurchasePaymentStatusSchema.optional(),
    documentReference: z.string().trim().max(180).optional().default(''),
    notes: z.string().trim().max(400).optional().default(''),
    lines: z
      .array(
        z
          .object({
            productId: z.number().int().positive().nullable().optional(),
            description: z.string().trim().min(1).max(180),
            sku: z.string().trim().max(64).optional().default(''),
            quantity: z.number().int().min(1).max(100_000),
            unitCostCents: z.number().int().min(0).max(100_000_000),
            vatRateBps: z.number().int().min(0).max(10000),
            recargoApplicable: z.boolean(),
            recargoRateBps: z.number().int().min(0).max(10000).nullable().optional(),
            printedTaxableBaseCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
            printedVatCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
            printedRecargoCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
            printedLineTotalCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
          })
          .strict()
          .superRefine((line, ctx) => {
            if (line.recargoApplicable) {
              if (
                line.recargoRateBps === undefined ||
                line.recargoRateBps === null ||
                line.recargoRateBps <= 0
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message:
                    'Recargo de equivalencia rate (> 0%) is required when recargo applies to this line.',
                  path: ['recargoRateBps'],
                });
              }
            } else {
              if (
                line.recargoRateBps !== undefined &&
                line.recargoRateBps !== null &&
                line.recargoRateBps !== 0
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message: 'Recargo rate must be 0 or omitted when recargo does not apply.',
                  path: ['recargoRateBps'],
                });
              }
              if (
                line.printedRecargoCents !== undefined &&
                line.printedRecargoCents !== null &&
                line.printedRecargoCents !== 0
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message: 'Printed recargo amount must be 0 when recargo does not apply.',
                  path: ['printedRecargoCents'],
                });
              }
            }
          })
      )
      .min(1)
      .max(200),
  })
  .strict();

export const updateSupplierPurchaseStatusSchema = z
  .object({
    paymentStatus: supplierPurchasePaymentStatusSchema.optional(),
    vatDeductibleStatus: supplierVatDeductibilityStatusSchema.optional(),
  })
  .strict()
  .refine(
    (d) => d.paymentStatus !== undefined || d.vatDeductibleStatus !== undefined,
    'Provide at least one status field to update.'
  );

export const issueFullInvoiceSchema = z
  .object({
    idempotencyKey: safeIdempotencyKeySchema,
    saleId: z.number().int().positive().nullable().optional(),
    invoiceSeries: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9-]+$/)
      .optional(),
    invoiceDate: optionalIsoDateSchema,
    customerLegalName: z.string().trim().min(1).max(160),
    customerTaxId: z.string().trim().max(32).optional().default(''),
    customerBillingAddress: z.string().trim().max(240).optional().default(''),
    cartDiscountCents: z.number().int().min(0).max(100_000_000).optional().default(0),
    includeRecargo: z.boolean().optional().default(false),
    lines: z
      .array(
        z
          .object({
            productId: z.number().int().positive(),
            description: z.string().trim().max(180).optional(),
            quantity: z.number().int().min(1).max(10_000),
            unitPriceCents: z.number().int().min(0).max(100_000_000).optional(),
            lineDiscountCents: z.number().int().min(0).max(100_000_000).optional().default(0),
          })
          .strict()
      )
      .min(1)
      .max(200)
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.saleId && data.cartDiscountCents > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Cannot apply an ad-hoc cartDiscountCents when invoicing an existing completed sale.',
        path: ['cartDiscountCents'],
      });
    }
    if (data.saleId && data.lines && data.lines.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide either saleId or explicit invoice lines, not both.',
        path: ['lines'],
      });
    }
  });

export const issueRectificativeInvoiceSchema = z
  .object({
    idempotencyKey: safeIdempotencyKeySchema,
    refundId: z.number().int().positive().nullable().optional(),
    invoiceSeries: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9-]+$/)
      .optional(),
    invoiceDate: optionalIsoDateSchema,
    correctionReason: z.string().trim().min(3, 'Correction reason is required').max(240),
  })
  .strict();







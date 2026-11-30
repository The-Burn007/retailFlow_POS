# RetailFlow POS — System Architecture

## 1. Architectural Goals

RetailFlow POS serves a single mixed-retail shop in Spain operating with 1–3 staff members, one initial checkout terminal (extensible to multiple terminals), EUR currency, Spanish/English localization, and resilient offline-first operation.

## 2. High-Level Topology

```text
+-------------------------------------------------------------------+
| Browser / Future Tauri 2 WebView (React 19 + TypeScript + Vite)   |
|  - I18nProvider (ES / EN, EUR Intl formatting)                    |
|  - AuthProvider (Firebase Google Sign-In, in-memory ID tokens)    |
|  - OfflineProvider -> OfflineStorageAdapter                       |
|      * Web runtime: IndexedDB (`idb`)                             |
|      * Future Windows desktop: SQLite (via Tauri 2 Rust bridge)   |
+---------------------------------+---------------------------------+
                                  | HTTPS JSON + Bearer Firebase ID Token
                                  v
+-------------------------------------------------------------------+
| Fastify Server (`server.ts`, Port 3000)                           |
|  - Zod request validation (`src/server/validation.ts`)            |
|  - Firebase Admin token verification & RBAC (`auth-guard.ts`)     |
|  - REST API routes (`src/server/routes/api.ts`)                   |
|  - Dev: Vite middleware (`@fastify/middie`)                       |
|  - Prod: Static bundle (`@fastify/static` -> `dist/`)             |
+---------------------------------+---------------------------------+
                                  | Drizzle ORM + pg.Pool (Object Method)
                                  v
+-------------------------------------------------------------------+
| PostgreSQL (Cloud SQL, region europe-west2)                       |
|  - shops, terminals, staff_users, products, sales, sale_items     |
+-------------------------------------------------------------------+
```

## 3. Folder Structure

- `server.ts` — Fastify HTTP entrypoint serving `/api/*` and Vite/static frontend.
- `src/db/` — Drizzle schema (`schema.ts`), Drizzle Kit config (`drizzle.config.ts`), `pg.Pool` connection (`index.ts`), and parameterized repository layer (`repositories.ts`).
- `src/server/` — Firebase Admin initialization (`firebase-admin.ts`), Fastify Bearer auth & RBAC preHandlers (`auth-guard.ts`), Zod schemas (`validation.ts`), and API route handlers (`routes/api.ts`).
- `src/shared/` — Cross-cutting TypeScript domain contracts (`types.ts`) and exact integer-cent EUR/barcode utilities (`format.ts`).
- `src/lib/` — Frontend Firebase client (`firebase.ts`), typed Bearer API client (`api.ts`), bilingual i18n (`i18n/`), auth context (`auth/`), and offline storage layer (`offline/`).
- `src/components/` — Reusable flat-design UI primitives (`ui/`) and application chrome (`layout/`).
- `src/features/` — Domain feature workspaces (`dashboard/`, `catalog/`, `pos/`, `staff/`, `settings/`, `design-system/`).
- `tests/` — Vitest automated tests.

## 4. Relational Database Schema, Atomic Inventory & Future Fiscal Extensibility

All monetary values are stored as **signed integer EUR cents** (`integer`) to eliminate IEEE-754 floating-point drift.

### Core & Inventory Tables

1. **`shops`** — Single shop profile (`name`, `address_line`, `city`, `postal_code`, `country_code = 'ES'`, `currency_code = 'EUR'`, `default_locale`, `receipt_footer`).
   - *Future fiscal hook:* `fiscal_config_reserved` (`jsonb`, nullable) reserved for future NIF/CIF, invoice series, and Spanish Veri\*Factu settings. Always `null` in Phase 1.
2. **`terminals`** — Checkout workstations (`code`, `name`, `status`, `barcode_input_mode`, `receipt_printer_profile`, `card_terminal_mode = 'external_bank_terminal'`). Supports 1 initial checkout (`TERM-01`) plus additional terminals.
3. **`staff_users`**, **`staff_sessions`**, **`password_reset_tokens`**, **`activity_logs`** — Staff accounts (`owner`, `manager`, `cashier`), expiring session hashes, single-use reset tokens, and immutable audit trails.
4. **`categories`** — Hierarchical product categories and subcategories (`shop_id`, `parent_id` self-FK, `name`, `slug`, `description`, `is_active`) with unique `(shop_id, slug)`.
5. **`suppliers`** — Shop replenishment vendors (`shop_id`, `code`, `name`, `contact_name`, `email`, `phone`, `city`, `notes`, `lead_time_days`, `is_active`) with unique `(shop_id, code)`.
6. **`products`** — Mixed retail items with stable identity (`id` + immutable `stable_uid`), `sku` unique per shop, partial unique `barcode` (`WHERE barcode IS NOT NULL` so multiple barcode-less items are valid), `name`, `description`, `category`/`category_id`, `subcategory`/`subcategory_id`, `supplier_id`/`supplier_name`, `purchase_price_cents`, `unit_price_cents`, `unit_of_measure`, `image_url`, `stock_quantity`, `damaged_quantity`, `low_stock_threshold`, `is_active`, `last_counted_at`.
   - *Constraints:* PostgreSQL `CHECK` constraints enforce `purchase_price_cents >= 0`, `unit_price_cents >= 0`, `stock_quantity >= 0`, `damaged_quantity >= 0`, and `low_stock_threshold >= 0`.
7. **`product_variations`** — Optional product variants (`product_id` FK cascade, `stable_uid`, `name`, `sku`, partial unique `barcode`, `attributes` JSONB, `purchase_price_cents`, `selling_price_cents`, `stock_quantity`, `low_stock_threshold`, `is_active`).
8. **`stock_movements`** — Immutable inventory ledger (`product_id` FK cascade, `variation_id` optional FK, `movement_type` in `initial | addition | reduction | adjustment | damage | stock_count`, `quantity_delta`, `quantity_before`, `quantity_after`, `unit_cost_cents`, `reason`, `reference`, `actor_staff_id`, `actor_email`, `created_at`).
9. **`stock_counts` & `stock_count_items`** — Physical inventory reconciliation headers (`reference_code`, `notes`, `total_items_counted`, `total_variance_units`, `actor_staff_id`, `actor_email`) and per-product expected/counted/variance snapshots.
10. **`sales`, `sale_items`, `sale_payments`, & `suspended_sales`** — Full transactional POS checkout ledger:
   - `sales`: unique `sale_number` (`RF-YYYY-000001`), idempotent `client_sale_uuid`, immutable `terminal_code_snapshot` and `cashier_name_snapshot`, lifecycle status (`open | pending_payment | payment_uncertain | completed | cancelled | failed`), `subtotal_cents`, `total_cents`, `paid_cents`, `payment_method` (`cash | external_card_terminal | split`), `cash_tendered_cents`, `change_due_cents`, `external_card_reference`, `cancellation_reason`, `completed_at`, `cancelled_at`.
   - `sale_items`: immutable product snapshots (`product_stable_uid_snapshot`, `product_name_snapshot`, `sku_snapshot`, `barcode_snapshot`, `unit_of_measure_snapshot`, `variation_id`, `variation_name_snapshot`, `quantity`, historical `unit_price_cents`, `line_total_cents`).
   - `sale_payments`: per-leg payment ledger (`shop_id`, `sale_id`, unique `(shop_id, idempotency_key)`, `method` in `cash | card`, `adapter_id`, `status` in `pending | approved | declined | cancelled | unknown`, `amount_cents`, `tendered_cents`, `change_due_cents`, `provider_reference`, `failure_reason`, `is_simulated`).
   - `suspended_sales`: parked checkout carts (`reference_code`, `label`, `items_snapshot`, `subtotal_cents`, `status` in `suspended | resumed | discarded`).

### Checkout Engine, Decimal-Safe Money & Payment Safety

- **Decimal-Safe Monetary Engine (`src/shared/money.ts`):** All authoritative cart totals, line multiplications, split-payment settlements, and cash change calculations use `BigInt` over validated safe integer EUR cents. JavaScript floating-point arithmetic is never used for authoritative money math.
- **Server-Authoritative Pricing:** Draft creation (`POST /api/sales`) ignores client-submitted prices and reads authoritative product/variation selling prices directly from PostgreSQL, freezing them into `sale_items` snapshots so later catalog edits never mutate historical receipts.
- **Payment Adapter Boundary (`src/server/payment-adapters.ts`):**
  - `CardTerminalAdapter` defines `initiatePayment`, `queryPaymentStatus`, and `cancelPendingPayment`.
  - `ExternalBankTerminalAdapter` (default) NEVER assumes approval on send — every request starts as `pending` until explicitly verified against the physical bank terminal.
  - `SimulatedDevCardTerminalAdapter` is strictly development/test-only (`NODE_ENV !== 'production'`), explicitly flagged `isSimulated: true`, and maintains an idempotent ledger by `idempotencyKey`.
- **Idempotency & Uncertain Payment Lockout:**
  - `clientSaleUuid` deduplicates draft creation; `idempotencyKey` deduplicates every payment leg; `POST /api/sales/:id/confirm` is idempotent on already-completed sales (stock is deducted strictly once).
  - If any card payment returns `unknown`, the sale transitions to `payment_uncertain`, completion is blocked (`409 PAYMENT_STATUS_UNCERTAIN`), and initiating another payment is blocked until the uncertain attempt is reconciled via `POST /api/sales/:id/payments/:paymentId/reconcile` (`query_status` or explicit cashier verification).
- **Atomic Stock Deduction Under Concurrency:** `confirmSale()` locks the `sales` row `FOR UPDATE`, locks all referenced `products` rows in ascending `productId` order (`SELECT ... FOR UPDATE`), verifies available stock (`409 INSUFFICIENT_STOCK` on race underflow), decrements stock, and inserts `stock_movements` (`movement_type = 'sale'`) inside a single PostgreSQL transaction.

### Atomic Concurrency & Security Controls

- **Atomic Stock Updates:** `recordStockMovement()`, `submitStockCount()`, and `confirmSale()` execute inside PostgreSQL transactions (`db.transaction`) using row-level `SELECT ... FOR UPDATE` locks in deterministic ID order to prevent deadlocks and overselling.
- **Product Image Security:** Uploaded product images (`/api/uploads/product-images`) are validated by binary magic bytes (PNG/JPEG/WebP only — SVG/HTML rejected), capped at 2 MB decoded, stored under a confined UUID filename, and served with `X-Content-Type-Options: nosniff`.
- **CSV Safety:** Exports neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`); imports enforce required headers, row limits, EUR cent parsing, and intra-file + database SKU/barcode uniqueness.

### Where Future Tax Associations Can Be Added (Zero Tax Implemented Today)

RetailFlow POS strictly excludes VAT rates, tax calculations, tax categories, tax reports, and fiscalisation in this phase. To guarantee clean future addition without rewriting product or sales schemas:

1. **Stable Product Identifier (`products.stable_uid` & `sale_items.product_stable_uid_snapshot`):** Future `tax_rules` or `product_tax_assignments` tables can join cleanly on `products.id` / `stable_uid` without mutating SKU or barcode identifiers.
2. **Decoupled Product Pricing (`products.purchase_price_cents`, `products.unit_price_cents`):** Prices store pure EUR integer cents with no embedded tax-inclusive/exclusive calculation logic and no invented default VAT rate.
3. **Reserved Tax Reference Slot (`products.tax_profile_ref`):** Nullable `text` column kept strictly `null` today; later phases can reference a tax-profile code (e.g., Spanish IVA regimes) via a dedicated `tax_profiles` table.
4. **Sales Financial & Tax Snapshots (`sales.financial_breakdown_snapshot`, `sales.fiscal_metadata`, `sale_items.tax_allocation_snapshot`):** Nullable `jsonb` columns kept strictly `null` today; later phases can persist immutable per-ticket net/tax/gross breakdowns and AEAT/Veri\*Factu hashes at checkout time without altering historical EUR totals.


## 5. Authentication & Security Architecture

- **Identity Provider:** Staff email/password sessions (scrypt + opaque SHA-256 hashed Bearer tokens with expiry) plus optional Firebase Authentication (`signInWithPopup`).
- **Token Handling:** Tokens are kept strictly in memory and transmitted via `Authorization: Bearer <token>`. Tokens are never stored in `localStorage`.
- **Server Enforcement:** Every `/api/*` data endpoint (except `/api/health` and public auth bootstrap/login endpoints) executes `requireAuth` and `requirePermission` on the server (`OWNER`, `MANAGER`, `CASHIER`). Cashiers are scoped to their own checkout tickets on `/api/sales/*`.
- **Database Access:** Two-layer error handling in `src/db/*-repositories.ts` catches raw driver errors and returns sanitized errors to prevent leaking internal SQL schemas or host details. All queries are parameterized via Drizzle ORM.
- **Database Connections:** Runtime queries use `SQL_USER` / `SQL_PASSWORD` via `pg.Pool` Object Method (lazy connect, no startup probe loops). Migrations use `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` via Drizzle Kit.

## 6. Offline-First & Hardware Device Abstraction Layer

- **Web Offline Layer:** `indexedDbStorageAdapter` (`src/lib/offline/indexeddb-adapter.ts`) stores `products`, `shop`, and `sync_queue` in IndexedDB (`retailflow_pos_offline_v1`). Mutations created offline are queued and replayed against Fastify when connectivity and auth are available.
- **Desktop Runtime Detection (`src/lib/hardware/desktop-bridge.ts`):** Inspects `window.__TAURI_INTERNALS__` at runtime and activates native Tauri 2 IPC calls only when executing inside a genuine Tauri Windows desktop build. Because `rustc`, `cargo`, `@tauri-apps/api`, `src-tauri/`, and Windows WebView2/Print Spooler (`winspool.drv`) are absent in this Linux container, missing desktop dependencies are surfaced explicitly in diagnostics and documented in `docs/HARDWARE-INTEGRATION.md`.
- **Peripheral Device Abstraction Layer (`src/shared/hardware/`, `src/lib/hardware/`, `src/server/hardware/`):**
  - *USB Barcode Scanner (`src/lib/hardware/scanner.ts`):* `KeyboardWedgeScannerEngine` captures rapid HID keyboard-wedge bursts globally without interfering with normal text fields (`<input>`, `<textarea>`, `<select>`, `contentEditable`), supports dedicated scanner inputs (`data-rf-scanner-input="true"`), and validates EAN-13/EAN-8/UPC-A check digits plus Code-128/SKU formats.
  - *Thermal Receipt Printer & Cash Drawer (`src/shared/hardware/escpos.ts`, `src/lib/hardware/printer.ts`, `src/server/hardware/printer-service.ts`):* Generates real WPC1252 ESC/POS binary payloads (with control-byte injection protection and zero VAT lines), checks printer availability, handles faults (`PAPER_OUT`, `PRINTER_OFFLINE`, `DRIVER_UNAVAILABLE`), falls back safely to browser print preview (`window.print()`), and issues RJ11/RJ12 cash drawer pulses (`ESC p`) **only** when the active adapter explicitly declares `supportsCashDrawerKick: true`.
  - *Bank Card Payment Terminal (`src/server/payment-adapters.ts`, `src/server/hardware/payment-provider.ts`):* Generic provider contract supporting payment request, status check, cancellation, and reconciliation. Provider credentials stay strictly server-side in `process.env`. Because the actual Spanish bank acquirer, terminal model, and official SDK have not yet been supplied, real bank integration is explicitly marked pending (`requiresProviderSdk: true`, `testedOnPhysicalHardware: false`); development uses `SimulatedDevCardTerminalAdapter` (blocked in production).
  - *Local Hardware API Security (`src/server/hardware/security.ts`):* All `/api/hardware/*` endpoints enforce Bearer authentication, RBAC (`pos:operate`), trusted client header (`X-RetailFlow-Client`), origin validation, and audit logging. No unrestricted local network ports are exposed.



# RetailFlow POS — Implementation Plan

## Milestone 1: Project Foundation (Completed)

- Initialise React + TypeScript + Vite + Tailwind CSS v4 frontend and Node.js + Fastify backend.
- Provision Cloud SQL PostgreSQL instance and push Drizzle ORM schema (`shops`, `terminals`, `staff_users`, `products`, `sales`, `sale_items`) with nullable future fiscal extensibility hooks.
- Configure Firebase Authentication (Google Sign-In) with server-side Firebase Admin verification and RBAC guards (`owner`, `manager`, `cashier`).
- Execute UI/UX Pro Max design-system workflow and build reusable accessible UI primitives (`Button`, `Card`, `Input`, `KpiCard`, `EmptyState`, `Modal`, `SalesTrendChart`, `Toast`) plus compact dark sidebar workspace.
- Implement bilingual Spanish (`es`) and English (`en`) localization and integer-cent EUR formatting.
- Implement browser `IndexedDB` offline adapter (`OfflineStorageAdapter`) with local cache and mutation sync queue.
- Configure Vitest test suite and write project documentation (`README.md`, `ARCHITECTURE.md`, `DESIGN-SYSTEM.md`, `PROJECT-RULES.md`, `.env.example`).

## Milestone 2: Core POS Checkout & Sales Recording (Next Milestone)

- Build full POS register screen: product grid + barcode wedge auto-capture, active cart state, line quantity editing, and void/clear controls.
- Implement transactional sale settlement (`POST /api/sales`) writing `sales` and `sale_items` atomically and decrementing `products.stock_quantity`.
- Support **Cash (EUR)** with exact integer-cent change calculation and **External Bank Card Terminal** with explicit manual operator confirmation reference (never automated fake approvals).
- Add idempotent offline sale queueing in IndexedDB using `client_sale_uuid` so sales completed during internet outages sync cleanly without duplication.
- Add sales history list and printable 80 mm tax-free receipt view (`window.print()` stylesheet for web).

## Milestone 3: Inventory & Operations Management

- Add stock adjustment ledger (restocks, shrinkage, manual counts) with staff attribution.
- Add low-stock alert filtering and CSV export/import for mixed retail catalog onboarding.
- Add daily cash drawer open/close (shift reconciliation summary without tax figures).
- Expand Vitest coverage to Fastify route integration tests and offline queue conflict resolution tests.

## Milestone 4: Windows Desktop Packaging (Tauri 2 + SQLite + Hardware Bridge)

- Initialise `src-tauri/` on a Windows/Rust build host with Tauri 2.
- Implement `sqliteStorageAdapter` conforming to `OfflineStorageAdapter` using local SQLite for zero-latency desktop offline operation.
- Add native ESC/POS 80 mm thermal receipt printer and cash drawer kick commands via Tauri Rust commands (explicitly configured per terminal; no fabricated hardware drivers).
- Add automated Windows installer build workflow in GitHub Actions (`windows-latest`).

## Milestone 5: Spanish VAT & Fiscalisation (Explicitly Deferred)

- Introduce configurable Spanish VAT profiles (`tax_profile_ref` -> `tax_profiles` table) only when explicitly scheduled and legally specified.
- Populate `shops.fiscal_config_reserved`, `sales.fiscal_metadata`, and `sale_items.tax_allocation_snapshot` according to applicable Spanish fiscal requirements (e.g., Veri\*Factu / AEAT specifications).
- Add dedicated tax breakdown on receipts and fiscal reporting modules with full legal review before claiming compliance.

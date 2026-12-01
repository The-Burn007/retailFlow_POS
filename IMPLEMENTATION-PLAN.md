# RetailFlow POS — Implementation Plan & Current Status

> **Status Disclaimer:** Milestones 1–3 below describe software features implemented and covered by automated unit/integration tests in this repository. The application is **not** declared production-ready until Milestone 4 (Windows native packaging and physical hardware/bank terminal validation) and external Cloud SQL backup/restore verification (`docs/BACKUP-AND-RESTORE.md`) are completed.

## Milestone 1: Project Foundation (Implemented in Repository)

- React 19 + TypeScript + Vite + Tailwind CSS v4 frontend and Node.js + Fastify 5 backend on port `3000`.
- PostgreSQL (Cloud SQL) Drizzle ORM schema (`src/db/schema.ts`) with nullable future fiscal extensibility columns kept strictly `null`.
- Staff authentication (serialized first-owner setup, scrypt password sessions, mandatory server-enforced temporary-password rotation, single-use reset tokens, and owner-provisioned Firebase Google Sign-In) with backend RBAC (`owner`, `manager`, `cashier`).
- UI/UX Pro Max design system primitives, WCAG AA contrast tokens, bilingual Spanish (`es`) and English (`en`) localization, and integer-cent EUR formatting.
- Browser `IndexedDB` offline adapter (`OfflineStorageAdapter`) and Vitest test harness.

## Milestone 2: Core POS Checkout, Sales Engine & Hardware DAL (Implemented in Repository — Simulated Hardware Only)

- POS checkout screen with keyboard-wedge barcode capture, product search, category filters, cart management, suspended transactions, and sale cancellation.
- Transactional sale settlement (`POST /api/sales`, `/payments`, `/confirm`) with server-authoritative price snapshots, `BigInt` integer-cent math, atomic `FOR UPDATE` stock and variation deduction, cash/card/split payment legs, idempotency, and uncertain card payment reconciliation lockout.
- Offline-first sync engine with sealed offline cash sales, offline card payment blocking, exponential backoff with jitter, conflict detection, and dead-letter recovery.
- Modular Device Abstraction Layer and Hardware Diagnostics view for USB HID scanners, ESC/POS thermal receipt generation + browser print preview, cash drawers, and generic bank payment terminal simulation (all simulators blocked in `NODE_ENV=production`).

## Milestone 3: Inventory, Staff, Cash Management & Reporting (Implemented in Repository)

- Full product catalogue CRUD, product variations, hierarchical categories/subcategories, suppliers, validated image uploads, SKU/barcode uniqueness, and formula-safe CSV import/export.
- Immutable stock movement ledger (additions, reductions, adjustments, damage, stock counts, sales, refunds), low-stock alerts, and inventory valuation.
- Full and partial refunds with row-level locking, `idempotencyKey` deduplication, and rate-limited Manager/Owner authorization overrides.
- Cash shift reconciliation (opening balance, cash sales, deposits, withdrawals, cash refunds, expected vs. actual closing count, variance) backed by partial unique open-shift constraint.
- Daily/weekly/monthly operational reports (sales series, product/category/cashier performance, payment breakdown, refunds, low stock) with un-clamped reporting queries and zero-VAT CSV exports.
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) using frozen `bun.lock` installs, type-check, Vitest suite, production web build, and `bun audit` (branch protection must be enabled separately in GitHub settings).

## Milestone 4: Windows Desktop Packaging, Physical Hardware & Operational Readiness (Pending External Work)

- **Not present in this repository:** `src-tauri/`, Rust/Tauri 2 build configuration, native SQLite desktop driver wiring, and native Win32 Print Spooler (`winspool.drv`) commands have **not** been created or compiled.
- Requires a Windows build host with Rust (`x86_64-pc-windows-msvc`), MSVC Build Tools, WebView2 Runtime, and `@tauri-apps/cli` + `@tauri-apps/api`.
- Requires procurement and on-site physical testing of the USB HID barcode scanner, Windows 80mm thermal receipt printer, RJ11/RJ12 cash drawer, and authentic bank-provided payment terminal SDK/credentials (see `docs/HARDWARE-INTEGRATION.md`).
- Requires external Cloud SQL backup/PITR verification and an isolated restore drill (see `docs/BACKUP-AND-RESTORE.md`).

## Milestone 5: Spanish VAT & Fiscalisation (Explicitly Deferred / Excluded)

- Strictly excluded from the current scope: zero VAT/IVA/IGIC calculations, tax settings, tax reports, or Veri\*Factu claims exist in the codebase.
- Reserved nullable columns (`shops.fiscal_config_reserved`, `products.tax_profile_ref`, `sales.financial_breakdown_snapshot`, `sales.fiscal_metadata`, `sale_items.tax_allocation_snapshot`) remain `null` until a future phase is explicitly scheduled and legally specified.

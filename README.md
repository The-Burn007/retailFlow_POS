# RetailFlow POS

RetailFlow POS is an offline-first retail point of sale, inventory, and store management application built for a single mixed-retail shop in Spain operating in EUR with a bilingual Spanish (`es`) and English (`en`) interface.

> **Production Readiness Notice:** RetailFlow POS is **not yet ready for live retail store deployment**. Automated software tests and builds do not replace pending external prerequisites: physical hardware acquisition and validation, authentic bank payment terminal SDK integration, Windows/Tauri native desktop packaging, and independently verified Cloud SQL backup and restore procedures.

## Implemented Application Scope

- **Frontend:** React 19, TypeScript (strict mode), Vite, Tailwind CSS v4, Lucide React icons, WCAG AA contrast tokens, bilingual `es`/`en` localization, and exact integer-cent EUR formatting.
- **Backend:** Node.js + Fastify 5 serving Zod-validated REST endpoints (`/api/*`) alongside Vite middleware (dev) and compiled static assets (production) on port `3000`, with HTTP security headers and centralized HTTP 500 error sanitization.
- **Database:** PostgreSQL (Cloud SQL) via Drizzle ORM (`pg.Pool`) with relational constraints, row-level locking (`SELECT ... FOR UPDATE`), partial unique indexes for refund idempotency and single open cash shifts per terminal, and atomic inventory/sales updates.
- **Authentication & RBAC:** First-owner one-time setup (serialized with PostgreSQL advisory lock), server-managed scrypt password sessions (in-memory Bearer tokens, session expiry, password-change revocation of other sessions, and server-side `403 PASSWORD_CHANGE_REQUIRED` enforcement for temporary passwords), optional Firebase Google Sign-In restricted strictly to owner-provisioned staff accounts, and `OWNER` / `MANAGER` / `CASHIER` permission boundaries.
- **Product & Inventory Management:** Products, variations, hierarchical categories/subcategories, suppliers, SKU/barcode uniqueness, validated product image uploads, CSV import/export (with spreadsheet formula neutralization), stock movements, damage tracking, physical stock counts, low-stock alerts, and inventory valuation.
- **Checkout, Sales, Refunds & Cash Management:** Barcode wedge capture, cart management, cash/card/split payments, payment idempotency, uncertain card payment lockout and reconciliation, suspended carts, full and partial refunds with Manager/Owner authorization override rate limiting, cash shift opening/deposits/withdrawals/closing variance, operational reports, and CSV exports.
- **Offline-First Web Storage & Sync Engine:** Browser `IndexedDB` adapter (`idb`) behind `OfflineStorageAdapter`, offline product lookup, sealed offline cash sales, offline card payment blocking, queue-based synchronization with exponential backoff/jitter, conflict detection, and dead-letter recovery.
- **Hardware Device Abstraction Layer (Simulated Only):** Modular adapters and Hardware Diagnostics view for USB HID keyboard-wedge barcode scanning, ESC/POS receipt generation and browser print preview, cash drawer pulses, and generic bank payment terminal lifecycle (`approved`, `declined`, `cancelled`, `timeout`/`unknown`). All simulators are blocked when `NODE_ENV=production`.
- **Tax / Fiscal Scope (Strictly Excluded):** No VAT/IVA/IGIC calculations, tax rates, tax settings, tax reports, or Veri\*Factu fiscalisation are implemented. Nullable schema columns are reserved solely for future legally specified phases.

## Environment Capabilities & Pending External Work

| Component | Repository Status | Notes / External Prerequisites |
| --- | --- | --- |
| React + TypeScript + Vite + Tailwind + Fastify 5 | Implemented & Verified | Type-checking, 22 Vitest test files, and production web bundle build pass. |
| PostgreSQL + Drizzle ORM Schema | Implemented | Schema and transactional locking implemented in `src/db/`. |
| Cloud SQL Automated Backups, PITR & Restore Drill | **Pending External Action** | No backup IaC exists in this repository. Administrator must independently verify Cloud SQL settings and run an isolated restore drill per `docs/BACKUP-AND-RESTORE.md`. |
| Windows Desktop Packaging (`src-tauri/` + Tauri 2 + Native SQLite) | **Not Present (Pending External Work)** | `src-tauri/`, `rustc`, `cargo`, `@tauri-apps/cli`, and `@tauri-apps/api` are **not** in this repository. Must be initialized, built, and tested on a Windows/Rust host. |
| Physical POS Hardware & Real Bank Payment Terminal SDK | **Not Connected / Untested (Pending External Work)** | Only generic abstractions and development simulators exist (`testedOnPhysicalHardware: false`). Requires physical USB scanner, Windows 80mm thermal printer, RJ11 cash drawer, and authentic bank acquirer SDK/credentials. |

## Scripts (Bun / Node)

This repository tracks `bun.lock` (there is no `package-lock.json`). Use Bun with a frozen lockfile for repeatable installs:

```bash
bun install --frozen-lockfile   # Install exact locked dependencies from bun.lock
bun run dev                     # Start Fastify + Vite development server on port 3000
bun run build                   # Build production frontend bundle to dist/
bun run start                   # Run Fastify production server on port 3000
bun run lint                    # Run TypeScript strict type-check (tsc --noEmit)
bun run test                    # Run Vitest automated test suite
bun audit                       # Audit dependencies against bun.lock
bun run db:generate             # Generate Drizzle SQL migrations from src/db/schema.ts
bun run db:push                 # Push schema to PostgreSQL (admin credentials required)
```

## CI Workflow & GitHub Branch Protection

- **Included Workflow:** `.github/workflows/ci.yml` runs on pull requests targeting `main` and pushes to `main` using `bun install --frozen-lockfile` (no credentials or production secrets):
  - `verify` job: `bun run lint`, `bun run test`, and `bun run build`.
  - `dependency-audit` job: `bun audit`.
- **Important GitHub Settings Requirement:** Committing `.github/workflows/ci.yml` does **not** protect `main` by itself. A repository administrator must enable **Branch protection rules** (or rulesets) for `main` in GitHub Settings (`Settings → Branches`) to require pull requests and mark the `Type-check, Test & Build` and `Dependency Audit (bun.lock)` status checks as required before merging.

## Environment Variables

Copy `.env.example` for local development and supply PostgreSQL `SQL_*` runtime credentials (and server-side payment provider credentials when a real acquirer SDK is later integrated). Never commit `.env` files or secrets to source control.

## Related Documentation

- `ARCHITECTURE.md` — System architecture, data schema, offline sync model, and fiscal extensibility.
- `DESIGN-SYSTEM.md` — UI/UX Pro Max workflow results, design tokens, typography, and accessibility rules.
- `IMPLEMENTATION-PLAN.md` — Current milestone progress and remaining external phases.
- `PROJECT-RULES.md` — Non-negotiable engineering, security, and scope boundaries.
- `docs/HARDWARE-INTEGRATION.md` — Modular hardware abstraction layer, simulator boundaries, and physical hardware prerequisites.
- `docs/BACKUP-AND-RESTORE.md` — Cloud SQL backup verification checklist and safe isolated restore drill runbook.

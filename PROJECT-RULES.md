# RetailFlow POS — Project Rules

These rules govern all development on RetailFlow POS.

## 1. Tax & Fiscalisation Boundary (Phase 1)

- **No tax logic now:** Do NOT implement VAT (`IVA`) calculations, tax rates, tax settings screens, tax reports, or Spanish fiscalisation submissions (`Veri*Factu`, TicketBAI, AEAT) in this phase.
- **No invented VAT defaults:** Never seed or hardcode default VAT percentages (such as `21%`, `10%`, or `4%`).
- **Preserve extensibility:** Keep nullable structural hooks (`shops.fiscal_config_reserved`, `products.tax_profile_ref`, `sales.fiscal_metadata`, `sale_items.tax_allocation_snapshot`) untouched as `null` until the dedicated fiscalisation milestone.
- **No unsupported compliance claims:** Never display or claim AEAT/Veri\*Factu certification or fiscal compliance anywhere in the UI or documentation.

## 2. Data Honesty & Functional Integrity

- **Zero fabricated production data:** Never populate sales figures, revenue charts, top-selling product rankings, or catalog entries with dummy/hardcoded data. Empty tables must render clear, honest empty states with real creation actions.
- **No non-functional buttons:** Every rendered button, tab, search field, and form control must perform a real action.
- **No fake payment confirmations:** Card transactions are executed on the bank-provided external terminal. Never simulate automated card approvals or mock gateway responses.
- **No invented hardware integrations:** Only claim hardware support that actually works in the active runtime (e.g., HID keyboard-wedge barcode input in browser; native ESC/POS thermal printer drivers deferred to Tauri 2 Windows build).

## 3. Security & Credential Discipline

- **No hardcoded secrets:** Database credentials and private secrets come exclusively from server-side environment variables (`SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`). Never use `DATABASE_URL` or expose secrets via `VITE_*`.
- **Server-side authorization:** Every `/api/*` resource route must verify the Firebase ID token (`requireAuth`) and enforce role permissions (`requireRole`).
- **In-memory auth tokens:** Never persist Firebase ID tokens in `localStorage` or `sessionStorage`.
- **Parameterized database queries:** Use Drizzle ORM typed query builders exclusively; wrap repository calls in sanitized error handlers so raw SQL details never leak to clients.
- **UI isolation:** Never expose internal database hosts, SQL query logs, or infrastructure telemetry in the end-user interface.

## 4. Engineering Standards

- **Strict TypeScript:** `tsc --noEmit` must pass with `strict: true` before merging.
- **Exact currency arithmetic:** Store and compute all EUR amounts in integer cents (`unitPriceCents`, `totalCents`); format to localized EUR strings only at the presentation layer.
- **Bilingual parity:** Every user-facing string must exist in both Spanish (`es`) and English (`en`) dictionaries and pass `tests/i18n.test.ts`.
- **Explicit transparency on technology constraints:** Never silently substitute requested technologies; document environment constraints explicitly when a target (such as Tauri 2 Rust compilation) requires an external build host.

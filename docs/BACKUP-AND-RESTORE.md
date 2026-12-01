# RetailFlow POS — Cloud SQL Backup & Restore Readiness Runbook

> **Important Scope & Evidence Boundary:** This repository contains **no** Cloud SQL infrastructure-as-code, automated backup scripts, or executed restore-drill logs. Automated backups, point-in-time recovery (PITR), retention periods, and restore verification **cannot** be confirmed from repository source code alone and remain **pending external infrastructure prerequisites** that a cloud administrator must configure and verify in Google Cloud before live store operation.

---

## 1. Repository Controls vs. External Cloud SQL Prerequisites

| Area | Present in Repository? | Owner / Where Verified |
| --- | --- | --- |
| Drizzle PostgreSQL schema, foreign keys, check constraints, and partial unique indexes (`src/db/schema.ts`) | Yes | Repository + automated tests |
| Transactional row locking (`SELECT ... FOR UPDATE`) for stock, refunds, and cash shifts | Yes | Repository + automated tests |
| Cloud SQL automated daily backup schedule & retention policy | **No (External Prerequisite)** | Google Cloud Console / `gcloud sql instances describe` |
| Cloud SQL Point-in-Time Recovery (PITR) & transaction log retention | **No (External Prerequisite)** | Google Cloud Console / `gcloud sql instances describe` |
| Off-region / cross-region backup replication & deletion protection | **No (External Prerequisite)** | Google Cloud Console / IAM & Cloud SQL settings |
| Executed restore drill into an isolated test instance with recorded RTO/RPO | **No (External Prerequisite)** | Operations runbook log (external to repository) |

---

## 2. Cloud SQL Settings an Administrator Must Independently Verify

Before onboarding live store financial data, a Cloud SQL administrator must inspect the target PostgreSQL instance (for example via Google Cloud Console or read-only `gcloud sql instances describe <INSTANCE_NAME>`) and confirm all items below:

1. **Automated Backups Enabled:**
   - Verify `settings.backupConfiguration.enabled` is `true`.
   - Confirm the daily backup start window is scheduled outside store trading hours (e.g., `03:00–05:00` `Europe/Madrid`).
2. **Point-in-Time Recovery (PITR):**
   - Verify `settings.backupConfiguration.pointInTimeRecoveryEnabled` is `true`.
   - Confirm `transactionLogRetentionDays` is set to the required recovery window (recommended minimum: `7` days).
3. **Backup Retention & Location:**
   - Confirm `backupRetentionSettings.retainedBackups` satisfies operational and bookkeeping recovery requirements (confirm with shop owner / accountant; recommended baseline: at least `30` daily backups plus periodic archived logical exports if multi-year retention is required).
   - Confirm backup storage location (`backupConfiguration.location`) meets EU data-residency expectations (e.g., `eu` multi-region or `europe-west*`).
4. **Instance Protection & Access Separation:**
   - Verify `deletionProtectionEnabled` is `true` on the production instance.
   - Confirm the application runtime credentials (`SQL_USER`) do **not** hold instance deletion, backup deletion, or superuser privileges, and keep `SQL_ADMIN_USER` strictly for controlled migrations.

---

## 3. Safe Restore Drill Procedure (Isolated Test Instance Only)

**Safety Rules (Non-Negotiable):**
- **Never** restore a backup over the live production Cloud SQL instance or database.
- **Never** run `bun run db:push` or `drizzle-kit push` against production as part of a backup/restore verification drill.
- **Never** paste raw production data, customer details, or credentials into repository files, pull requests, or CI logs.

### Step-by-Step Isolated Drill

1. **Record Drill Metadata:** Log the date, operator, target RPO/RTO objective, and chosen recovery timestamp (or automated backup ID) in your external operations log.
2. **Clone or Restore to a Separate Temporary Instance:**
   - Use Google Cloud Console (**Backups → Restore to a new instance**) or `gcloud sql instances clone <PROD_INSTANCE> <ISOLATED_DRILL_INSTANCE> --point-in-time=<RFC3339_TIMESTAMP>` into an isolated non-production test instance/network.
   - Verify the temporary instance has no production traffic routed to it.
3. **Validate Schema & Financial Integrity (Read-Only Queries on the Isolated Instance):**
   - Confirm core tables and constraints exist (`shops`, `terminals`, `staff_users`, `products`, `product_variations`, `stock_movements`, `sales`, `sale_items`, `sale_payments`, `refunds`, `cash_shifts`, `activity_logs`).
   - Confirm partial unique indexes (`refunds_shop_idempotency_uidx`, `cash_shifts_shop_terminal_open_uidx`) and non-negative check constraints are intact.
   - Run read-only reconciliation checks on the isolated copy:
     - Completed `sales.total_cents` matches the sum of associated `sale_items.line_total_cents`.
     - Refund totals per sale never exceed original `sales.total_cents`.
     - Open/closed `cash_shifts` closing balances reconcile cleanly against opening balance, cash sales, deposits, withdrawals, and cash refunds.
     - Zero accidental VAT/tax calculation data exists in Phase 1.
4. **Verify Application Boot Against Isolated Copy (Optional Staging Check):**
   - Point a staging/local non-production server at the isolated test database (using non-production credentials) and confirm `/api/health`, `/api/reports/overview`, and read-only sales history load without errors.
5. **Measure & Record Evidence:**
   - Record elapsed time to restore (**actual RTO**), latest recovered transaction timestamp vs. target (**actual RPO**), and pass/fail verification notes in your external operations log.
6. **Clean Up:**
   - Delete `<ISOLATED_DRILL_INSTANCE>` immediately after verification to avoid unnecessary cost and lingering copies of store data.

---

## 4. Recommended Cadence

- Execute an initial isolated restore drill **before** live store go-live.
- Repeat isolated restore drills at least **quarterly** and after any major PostgreSQL engine upgrade or schema migration.

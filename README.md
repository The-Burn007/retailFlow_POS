# RetailFlow POS

RetailFlow POS is an offline-first retail point of sale and inventory operations application designed for a single mixed-retail shop in Spain operating in EUR with a bilingual Spanish (`es`) and English (`en`) interface.

## Current Phase Scope (Milestone 1 — Foundation)

This repository establishes the core technical and architectural foundation:

- **Frontend:** React 19, TypeScript (strict mode), Vite, Tailwind CSS v4, Lucide React icons.
- **Backend:** Node.js + Fastify serving validated REST endpoints (`/api/*`) alongside Vite middleware (dev) and compiled static assets (production) on port `3000`.
- **Database:** PostgreSQL (Cloud SQL) accessed via Drizzle ORM (`pg.Pool` Object Method) and Drizzle Kit schema configuration.
- **Authentication:** Firebase Authentication (Google Sign-In popup) with server-side Firebase Admin ID token verification and PostgreSQL staff role synchronization (`owner`, `manager`, `cashier`).
- **Offline-First Web Storage:** Browser `IndexedDB` adapter (`idb`) behind a platform-agnostic `OfflineStorageAdapter` contract ready for a future Windows desktop SQLite driver.
- **Testing:** Vitest unit and schema validation test suite.
- **Tax / Fiscal Scope:** Intentionally **excluded** in Phase 1. No VAT calculation, tax rates, tax settings, or fiscalisation reports are implemented; nullable extensibility columns exist in the schema for future Spanish compliance.

## Verified Environment Capabilities & Boundaries

Verified inside the Google AI Studio Build runtime:

| Target Technology | Status in AI Studio Build | Notes |
| --- | --- | --- |
| React + TypeScript + Vite + Tailwind CSS + Lucide | Configured & Running | Full SPA build & strict type-check verified. |
| Node.js (v22) + Fastify | Configured & Running | Mounted on port `3000` with `@fastify/middie` (dev) and `@fastify/static` (prod). |
| PostgreSQL + Drizzle ORM + Drizzle Kit | Provisioned & Verified | Cloud SQL PostgreSQL schema applied and verified via `information_schema.columns`. |
| IndexedDB (`idb`) | Configured & Running | Browser offline cache + mutation sync queue active. |
| Tauri 2 (Windows Desktop) | Deferred (Environment Limitation) | `rustc` and `cargo` are not installed in this Linux container; Windows desktop packaging must be compiled on a Windows/Rust build host. |
| SQLite (Desktop Offline) | Interface Contract Ready | `OfflineStorageAdapter` defines the exact storage boundary for the future Tauri 2 SQLite driver. |

## Scripts

```bash
npm run dev         # Start Fastify + Vite development server on port 3000
npm run build       # Build production frontend bundle to dist/
npm run start       # Run Fastify production server on port 3000
npm run lint        # Run TypeScript strict type-check (tsc --noEmit)
npm run test        # Run Vitest automated test suite
npm run db:generate # Generate Drizzle SQL migrations from src/db/schema.ts
npm run db:push     # Push schema to PostgreSQL (requires admin SQL_* env vars)
```

## Environment Variables

Copy `.env.example` for local development outside Google AI Studio and supply PostgreSQL `SQL_*` runtime and migration credentials. Never commit `.env` files or secrets to source control.

## GitHub Integration Instructions

To connect this project to a GitHub repository:

1. Initialize Git locally if not already tracked:
   ```bash
   git init -b main
   ```
2. Verify `.gitignore` excludes `node_modules/`, `dist/`, `.env*` (keeping `.env.example`), and build artifacts.
3. Create an empty repository on GitHub (e.g., `retailflow-pos`) without adding a conflicting README.
4. Add the remote and push the initial foundation commit:
   ```bash
   git add .
   git commit -m "chore: initialise RetailFlow POS foundation"
   git remote add origin https://github.com/<your-org-or-user>/retailflow-pos.git
   git push -u origin main
   ```
5. Recommended branch protection & CI workflow:
   - Protect `main` and require pull requests.
   - Configure a GitHub Actions workflow running `npm ci`, `npm run lint`, `npm run test`, and `npm run build` on every pull request.
   - Add a separate Windows runner (`windows-latest`) in Milestone 4 for building Tauri 2 desktop installers once `src-tauri/` is introduced.

## Related Documentation

- `ARCHITECTURE.md` — System architecture, data schema, offline sync model, and fiscal extensibility.
- `DESIGN-SYSTEM.md` — UI/UX Pro Max workflow results, design tokens, typography, and accessibility rules.
- `IMPLEMENTATION-PLAN.md` — Phased milestone roadmap from foundation to full POS and Windows desktop.
- `PROJECT-RULES.md` — Non-negotiable engineering, security, and scope boundaries.

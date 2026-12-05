# RetailFlow POS — Design System

## 1. Visual Direction & Design Governance

RetailFlow POS combines a calm, high-clarity commercial retail workspace with contemporary light-surface hierarchy:

- **Typography (`DM Sans Variable` — self-hosted via `@fontsource-variable/dm-sans`):** Applied across headings, greetings, navigation, KPIs, forms, buttons, tables, dialogs, charts, and checkout totals (`400 / 500 / 600 / 700`), ensuring genuine DM Sans rendering both online and offline. Financial figures use tabular numerals (`.rf-tabular` / `font-variant-numeric: tabular-nums`). Monospace fallback is reserved strictly for SKU codes, barcodes, and raw device strings.
- **Iconography (`Lucide React`):** Clean outline icons standardized at `stroke-width: 1.75`. Tinted backgrounds are applied selectively (KPI focal icons and standalone vertical Quick Actions) rather than boxing every inline or navigation icon. Zero emojis.
- **Surfaces & Elevation:** Warm airy off-white canvas (`#F6F5F1`) paired with softly floating white cards (`#FFFFFF`, `box-shadow: var(--shadow-card)`, ultra-subtle `border-ink/[0.06]` boundaries) and consistent `10px / 12px / 14px` radii.
- **Navigation Shell:** Airy white vertical sidebar (`252px` expanded / `76px` collapsed icon rail, slide-over drawer on mobile) with soft active state highlighting, 4 logical retail groups (*Core*, *Catalogue*, *Operations*, *System*), and a bottom Store Context Card.
- **Accessibility & Ergonomics:** WCAG AA contrast across text and buttons, `>= 44px` touch targets (`min-h-11 min-w-11`), visible `focus-visible:ring-2` keyboard focus rings, focus-trapped modals, skip-to-main-content link, and `prefers-reduced-motion` support.

## 2. Colour Tokens (`src/design-system/tokens.ts` & `src/index.css`)

| Role | Token | Value |
| --- | --- | --- |
| Workspace Canvas | `--color-canvas` | `#F6F5F1` |
| Floating Card & Sidebar Surface | `--color-surface` | `#FFFFFF` |
| Subtle Secondary Surface | `--color-surface-subtle` | `#FAF9F6` |
| Neutral Hairline Border | `--color-line` | `#EAE8E2` |
| Primary Ink | `--color-ink` | `#182024` |
| Muted Secondary Ink | `--color-ink-muted` | `#556068` |
| Primary Brand Action (Orange) | `--color-brand` (`brandAction`) | `#C2410C` (brand mark `#D4570D`) |
| Primary Soft Tint | `--color-brand-soft` | `#FFF4ED` |
| Secondary Accent (Forest Green) | `--color-accent` | `#1F6F50` (soft `#EEF7F3`, ink `#144D37`) |
| Soft Highlight (Warm Yellow) | `--color-highlight` | `#FEF5D4` (ink `#6E4B05`) |
| Dark Contrast Accent | `--color-sidebar` | `#182024` |
| Control / Card / Panel Radius | `--radius-control` / `--radius-card` / `--radius-panel` | `10px` / `12px` / `14px` |

## 3. Reusable Components (`src/components/ui/`)

`Button` (`primary`, `secondary`, `accent`, `highlight`, `ghost`, `danger`), `Card`, `TextField`, `SelectField`, `KpiCard` (`brand`, `accent`, `highlight`, `neutral`, `warn`), `DataTable`, `Skeleton` (`TableSkeleton`), `EmptyState`, `ErrorState`, `FixtureNotice`, `Modal` (focus-trapped), `Pagination`, `PermissionDeniedState`, `SalesTrendChart`, and `ToastNotice`.

## 4. Application Shell Navigation (11 Modules)

- **Core:** `Dashboard`, `Point of Sale`
- **Catalogue:** `Products`, `Inventory`, `Suppliers`
- **Operations:** `Sales`, `Cash Management`, `Customers`, `Reports` (operational only — no tax/fiscal pages)
- **System:** `Staff`, `Settings` (includes an interactive Design System tab)

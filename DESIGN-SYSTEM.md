# RetailFlow POS — Design System

## 1. Design Intelligence Execution Record (UI/UX Pro Max)

The official `nextlevelbuilder/ui-ux-pro-max-skill` repository was verified and executed locally (`/tmp/ui-ux-pro-max-skill/src/ui-ux-pro-max/scripts/search.py`, Python 3.11.2) across both foundation and application-shell passes:

- **Design System Query (`--design-system -p "RetailFlow POS"`):**
  - Style: Flat / Data-Dense Dashboard minimalism (clean 1px borders, restrained shadows, fast 150 ms transitions, zero emojis).
  - Font pairing: **Rubik** (headings) + **Nunito Sans** (body) + **JetBrains Mono** (tabular numerals, SKUs, barcodes, EUR amounts).
- **React & Tailwind Stack Queries (`--stack react`, `--stack html-tailwind`):**
  - Controlled inputs (`value` + `onChange`), semantic HTML (`<nav>`, `<main>`, `<button>`), keyboard focus trapping and focus restoration in `Modal`, `focus-visible:ring-2` keyboard focus rings.
- **UX & Style Queries (`--domain ux`, `--domain style`):**
  - Skip-to-main-content link, `≥44px` touch targets (`min-h-11 min-w-11`), responsive workstation/tablet/mobile layouts tested against 375px / 768px / 1024px / 1440px viewports, and zero horizontal overflow.

## 2. Visual Direction (`Dashboard_Design.png`)

- Compact dark vertical left sidebar (`#182024`, `236px` expanded / `72px` compact icon rail on tablet & desktop, slide-over drawer on mobile).
- Warm neutral outer canvas (`#F6F5F1`) with crisp white surfaces (`#FFFFFF`) and subtle warm-neutral secondary surfaces (`#FAF9F5`).
- Warm orange primary actions (`#D4570D`, hover `#B84708`, white text at 4.6:1 contrast).
- Soft yellow secondary highlights (`#FEF5D4` surface, `#F2D675` border, `#6E4B05` ink at >6.8:1 contrast).
- Neutral grey hairline borders (`#E5E3DD`), restrained shadows (`0 1px 2px rgba(24,32,36,0.04)`), and consistent `10px–14px` corner radii (`10px` controls, `12px` KPIs/inner panels, `14px` cards/modals).
- Lucide React icons only.

## 3. Token Source (`src/design-system/tokens.ts` & `src/index.css`)

| Role | Token | Value |
| --- | --- | --- |
| Sidebar Background | `--color-sidebar` | `#182024` |
| Workspace Canvas | `--color-canvas` | `#F6F5F1` |
| Primary Surface | `--color-surface` | `#FFFFFF` |
| Neutral Border | `--color-line` | `#E5E3DD` |
| Primary Ink | `--color-ink` | `#182024` |
| Muted Ink | `--color-ink-muted` | `#525D65` |
| Primary Action (Orange) | `--color-brand` | `#D4570D` |
| Soft Highlight (Yellow) | `--color-highlight` | `#FEF5D4` |
| Control / Card / Panel Radius | `--radius-control` / `--radius-card` / `--radius-panel` | `10px` / `12px` / `14px` |
| Card Shadow | `--shadow-card` | `0 1px 2px rgba(24, 32, 36, 0.04)` |

## 4. Reusable Components (`src/components/ui/`)

`Button`, `Card`, `TextField`, `SelectField`, `KpiCard`, `DataTable`, `Skeleton` (`TableSkeleton`), `EmptyState`, `ErrorState`, `FixtureNotice`, `Modal` (focus-trapped), `SalesTrendChart`, and `ToastNotice`.

## 5. Application Shell Navigation (11 Modules)

`Dashboard`, `Point of Sale`, `Products`, `Inventory`, `Sales`, `Customers`, `Suppliers`, `Staff`, `Cash Management`, `Reports` (operational only — no tax/fiscal pages), and `Settings` (includes an interactive Design System tab).

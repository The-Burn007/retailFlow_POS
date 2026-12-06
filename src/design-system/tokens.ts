/**
 * RetailFlow POS Design System Tokens
 *
 * Balanced commercial brand identity: ~60% warm ivory/white neutral workspace
 * surfaces, ~25% Clay Brown (#6B352A) structural anchor and primary actions,
 * and ~15% Soft Butter (#FFF1A6) highlights and selected states, paired with
 * DM Sans typography, Lucide outline iconography, and hardware-friendly motion.
 */
export const designTokens = {
  colors: {
    sidebar: '#FFF1A6',
    sidebarSurface: '#FFF1A6',
    sidebarHover: '#F7E691',
    sidebarBorder: '#E5D27B',
    canvas: '#FAF7F2',
    surface: '#FFFFFF',
    surfaceSubtle: '#F4EFE7',
    border: '#E8DFD3',
    borderStrong: '#D9CCB9',
    ink: '#2C1A16',
    inkMuted: '#6D564E',
    brand: '#6B352A',
    brandAction: '#6B352A',
    brandHover: '#572A22',
    brandDeep: '#452019',
    brandSoft: '#F5EBE6',
    brandBorder: '#DCC4BB',
    textOnBrand: '#FFF1A6',
    accent: '#89584D',
    accentHover: '#71453B',
    accentSoft: '#F5EBE6',
    accentBorder: '#DCC4BB',
    accentInk: '#6B352A',
    highlight: '#FFF1A6',
    highlightHover: '#F7E691',
    highlightSoft: '#FFF8D6',
    highlightBorder: '#E5D27B',
    highlightAccent: '#D1AC4C',
    highlightInk: '#3D211B',
    statusOk: '#265D3D',
    statusOkBg: '#EEF7F0',
    statusOkBorder: '#B6DBC1',
    statusWarn: '#8C4D0E',
    statusWarnBg: '#FFF6DB',
    statusWarnBorder: '#E3C27A',
    statusDanger: '#B42318',
    statusDangerHover: '#912018',
    statusDangerBg: '#FEF3F2',
    statusDangerBorder: '#FECDCA',
  },
  radii: {
    sm: '10px',
    md: '12px',
    lg: '14px',
  },
  shadows: {
    card: '0 2px 10px rgba(44, 26, 22, 0.045), 0 1px 2px rgba(44, 26, 22, 0.03)',
    cardHover: '0 10px 24px rgba(44, 26, 22, 0.085), 0 2px 6px rgba(44, 26, 22, 0.045)',
    popover: '0 18px 38px rgba(44, 26, 22, 0.16), 0 4px 10px rgba(44, 26, 22, 0.08)',
  },
  typography: {
    heading: '"DM Sans Variable", "DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    body: '"DM Sans Variable", "DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  motion: {
    easeStandard: [0.22, 1, 0.36, 1] as const,
    easeSnap: [0.45, 0, 0.15, 1] as const,
    buttonMs: 140,
    hoverMs: 180,
    panelMs: 240,
    pageMs: 260,
    chartMs: 700,
  },
  layout: {
    sidebarExpandedPx: 252,
    sidebarCollapsedPx: 76,
    topBarHeightPx: 68,
    minTouchTargetPx: 44,
  },
} as const;

export type DesignTokens = typeof designTokens;

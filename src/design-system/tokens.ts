/**
 * RetailFlow POS Design System Tokens
 *
 * Derived from UI/UX Pro Max design-system + React/Tailwind workflows
 * and Dashboard_Design.png visual direction.
 */
export const designTokens = {
  colors: {
    sidebar: '#182024',
    sidebarHover: '#222D33',
    sidebarBorder: '#2A363D',
    canvas: '#F6F5F1',
    surface: '#FFFFFF',
    surfaceSubtle: '#FAF9F5',
    border: '#E5E3DD',
    borderStrong: '#D3CFC6',
    ink: '#182024',
    inkMuted: '#525D65',
    brand: '#D4570D',
    brandHover: '#B84708',
    brandSoft: '#FFF2E8',
    highlight: '#FEF5D4',
    highlightBorder: '#F2D675',
    highlightAccent: '#F4C430',
    highlightInk: '#6E4B05',
    statusOk: '#15803D',
    statusOkBg: '#ECFDF3',
    statusWarn: '#B45309',
    statusWarnBg: '#FFFBEB',
    statusDanger: '#B91C1C',
    statusDangerBg: '#FEF2F2',
  },
  radii: {
    sm: '10px',
    md: '12px',
    lg: '14px',
  },
  shadows: {
    card: '0 1px 2px rgba(24, 32, 36, 0.04)',
    popover: '0 8px 24px rgba(24, 32, 36, 0.08)',
  },
  typography: {
    heading: '"Rubik", system-ui, -apple-system, sans-serif',
    body: '"Nunito Sans", system-ui, -apple-system, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
  },
  layout: {
    sidebarExpandedPx: 236,
    sidebarCollapsedPx: 72,
    topBarHeightPx: 64,
    minTouchTargetPx: 44,
  },
} as const;

export type DesignTokens = typeof designTokens;

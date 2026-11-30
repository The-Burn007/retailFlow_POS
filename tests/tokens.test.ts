import { describe, expect, it } from 'vitest';
import { designTokens } from '../src/design-system/tokens.ts';

describe('RetailFlow POS design system tokens', () => {
  it('enforces consistent 10px to 14px corner radii', () => {
    const radiiValues = Object.values(designTokens.radii).map((v) => Number.parseInt(v, 10));
    for (const px of radiiValues) {
      expect(px).toBeGreaterThanOrEqual(10);
      expect(px).toBeLessThanOrEqual(14);
    }
  });

  it('enforces minimum 44px touch targets for accessibility', () => {
    expect(designTokens.layout.minTouchTargetPx).toBeGreaterThanOrEqual(44);
  });

  it('defines compact dark sidebar, warm neutral canvas, orange brand, and soft yellow highlight', () => {
    expect(designTokens.colors.sidebar).toBe('#182024');
    expect(designTokens.colors.canvas).toBe('#F6F5F1');
    expect(designTokens.colors.brand).toBe('#D4570D');
    expect(designTokens.colors.highlight).toBe('#FEF5D4');
  });
});

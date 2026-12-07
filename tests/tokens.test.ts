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

  it('defines Clay Brown (#6B352A) primary brand, Soft Butter (#FFF1A6) complementary brand, and warm ivory canvas', () => {
    expect(designTokens.colors.brand).toBe('#6B352A');
    expect(designTokens.colors.brandAction).toBe('#6B352A');
    expect(designTokens.colors.highlight).toBe('#FFF1A6');
    expect(designTokens.colors.accentSoft).toBe('#FFF1A6');
    expect(designTokens.colors.canvas).toBe('#FAF8F4');
    expect(designTokens.colors.ink).toBe('#231917');
  });
});

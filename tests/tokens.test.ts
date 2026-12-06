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

  it('enforces exact Clay Brown (#6B352A) and Soft Butter (#FFF1A6) brand tokens with warm neutral workspace surfaces', () => {
    expect(designTokens.colors.brand).toBe('#6B352A');
    expect(designTokens.colors.brandAction).toBe('#6B352A');
    expect(designTokens.colors.sidebar).toBe('#FFF1A6');
    expect(designTokens.colors.brandHover).toBe('#572A22');
    expect(designTokens.colors.accent).toBe('#89584D');
    expect(designTokens.colors.highlight).toBe('#FFF1A6');
    expect(designTokens.colors.canvas).toBe('#FAF7F2');
    expect(designTokens.colors.surface).toBe('#FFFFFF');
    expect(designTokens.colors.surfaceSubtle).toBe('#F4EFE7');
    expect(designTokens.colors.border).toBe('#E8DFD3');
    expect(designTokens.colors.borderStrong).toBe('#D9CCB9');
    expect(designTokens.colors.ink).toBe('#2C1A16');
    expect(designTokens.colors.textOnBrand).toBe('#FFF1A6');
  });
});

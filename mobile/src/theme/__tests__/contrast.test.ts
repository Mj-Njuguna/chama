import { brand, colors } from '../colors';
import { checkPairs, contrastRatio, PAIRS } from '../contrast';

describe('theme contrast (WCAG AA)', () => {
  it.each(checkPairs(colors).map((r) => [r.fg, r.bg, r.kind, r] as const))(
    '%s on %s (%s)',
    (_fg, _bg, _kind, result) => {
      expect(result.pass).toBe(true);
    },
  );

  it('pairs only opaque hex colours', () => {
    for (const { fg, bg } of PAIRS) {
      expect(colors[fg]).toMatch(/^#[0-9A-F]{6}$/i);
      expect(colors[bg]).toMatch(/^#[0-9A-F]{6}$/i);
    }
  });

  it('the checker is right on known values', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
  });

  it('brand white on Signal Red fails text AA, so filled buttons use the deeper ember red', () => {
    expect(contrastRatio(brand.white, brand.signalRed)).toBeLessThan(4.5);
    expect(contrastRatio(brand.graphite, brand.signalRed)).toBeLessThan(4.5);
    expect(contrastRatio(colors.onPrimary, colors.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(brand.white, brand.graphite)).toBeCloseTo(10, 1);
  });
});

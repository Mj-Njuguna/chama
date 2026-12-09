import { colors } from '../../../components/ui';
import { contrastRatio as ratio } from '../../../theme/contrast';
import { c, type ColorToken } from '../theme';

/**
 * The M3 screens' legacy token names, remapped onto the dark theme (src/theme/legacy.ts). Every
 * pairing those screens use is checked here; the design-system pairings are in src/theme.
 */

const TEXT = 4.5;
const MARK = 3;

/** [foreground, background] pairs the screens actually use for text. */
const TEXT_PAIRS: readonly [ColorToken, ColorToken][] = [
  ['ink', 'white'],
  ['ink', 'surface'],
  ['ink', 'selectedBg'],
  ['ink', 'warnBg'],
  ['muted', 'white'],
  ['muted', 'surface'],
  ['muted', 'selectedBg'],
  ['muted', 'warnBg'],
  ['teal', 'white'],
  ['teal', 'surface'],
  ['teal', 'tealSoft'],
  ['white', 'teal'],
  ['alertText', 'white'],
  ['alertText', 'surface'],
  ['alertText', 'redBg'],
  ['green', 'white'],
  ['green', 'surface'],
  ['green', 'greenBg'],
  ['warnText', 'warnBg'],
  ['warnText', 'amberBg'],
  ['amber', 'white'],
  ['tabIdle', 'white'],
];

/** Marks that carry meaning (progress fills, step circles, cover and aging bars, outlines). */
const MARK_PAIRS: readonly [ColorToken, ColorToken][] = [
  ['teal', 'line'],
  ['teal', 'white'],
  ['markIdle', 'white'],
  ['cover1', 'white'],
  ['cover2', 'white'],
  ['cover3', 'white'],
  ['ageCurrent', 'line'],
  ['age1to30', 'line'],
  ['age31to90', 'line'],
  ['age90plus', 'line'],
  ['red', 'white'],
  ['red', 'surface'],
  ['warnBorder', 'warnBg'],
  /** The tick on a rejected (Signal Red) step circle is a mark, not text. */
  ['white', 'red'],
];

describe('legacy tokens on the dark theme meet WCAG AA', () => {
  it.each(TEXT_PAIRS)('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(ratio(c[fg], c[bg])).toBeGreaterThanOrEqual(TEXT);
  });

  it.each(MARK_PAIRS)('mark %s on %s is at least 3:1', (fg, bg) => {
    expect(ratio(c[fg], c[bg])).toBeGreaterThanOrEqual(MARK);
  });

  it('the old primitives pass too', () => {
    expect(ratio(colors.onPrimary, colors.primary)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.text, colors.background)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.muted, colors.background)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.text, colors.segmentOn)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.muted, colors.segmentTrack)).toBeGreaterThanOrEqual(TEXT);
  });

  it('red is never a text colour', () => {
    expect(ratio(c.red, c.white)).toBeLessThan(TEXT);
    expect(c.alertText).not.toBe(c.red);
  });
});

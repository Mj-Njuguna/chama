import { colors } from '../../../components/ui';
import { c, type ColorToken } from '../theme';

/** WCAG 2.x relative luminance of an opaque #RRGGBB colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [16, 8, 0].map((shift) => {
    const v = ((n >> shift) & 255) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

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
  ['red', 'white'],
  ['red', 'redBg'],
  ['green', 'white'],
  ['green', 'greenBg'],
  ['warnText', 'warnBg'],
  ['warnText', 'amberBg'],
  ['amber', 'white'],
  ['tabIdle', 'white'],
  ['toastAction', 'ink'],
];

/** Marks that carry meaning (progress fills, step circles, cover and aging bars, focus rings). */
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
];

describe('theme tokens meet WCAG AA', () => {
  it.each(TEXT_PAIRS)('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(ratio(c[fg], c[bg])).toBeGreaterThanOrEqual(TEXT);
  });

  it.each(MARK_PAIRS)('mark %s on %s is at least 3:1', (fg, bg) => {
    expect(ratio(c[fg], c[bg])).toBeGreaterThanOrEqual(MARK);
  });

  it('shared primitives (buttons, fields, errors) pass too', () => {
    expect(ratio(colors.onPrimary, colors.primary)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.text, colors.background)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.muted, colors.background)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.danger, colors.background)).toBeGreaterThanOrEqual(TEXT);
    expect(ratio(colors.primary, colors.background)).toBeGreaterThanOrEqual(TEXT);
  });

  it('the checker itself is right on known values', () => {
    expect(ratio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(ratio('#94A3B8', '#FFFFFF')).toBeLessThan(TEXT); // the old idle-tab grey failed
  });
});

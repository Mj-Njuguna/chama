import type { ColorName } from './colors';

/**
 * WCAG 2.x contrast. No runtime imports (only a type), so scripts/check-contrast.mjs can run this
 * file with plain Node.
 */

/** Relative luminance of an opaque #RRGGBB colour. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [16, 8, 0].map((shift) => {
    const v = ((n >> shift) & 255) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** text: body text, 4.5:1. large: 24sp+, or 18.66sp+ bold, 3:1. ui: marks, edges, icons, 3:1. */
export type PairKind = 'text' | 'large' | 'ui';

export const MINIMUM: Readonly<Record<PairKind, number>> = { text: 4.5, large: 3, ui: 3 };

export type Pair = {
  readonly fg: ColorName;
  readonly bg: ColorName;
  readonly kind: PairKind;
  /** Where the components use it. */
  readonly use: string;
};

/** Every foreground/background pairing the components use. Add one when a new pairing appears. */
export const PAIRS: readonly Pair[] = [
  { fg: 'textPrimary', bg: 'background', kind: 'text', use: 'Body text, titles' },
  { fg: 'textPrimary', bg: 'backgroundSunken', kind: 'text', use: 'Text on the sunken header and tab bar' },
  { fg: 'textPrimary', bg: 'surface', kind: 'text', use: 'Cards, inputs, banners, dialogs' },
  { fg: 'textPrimary', bg: 'surfaceRaised', kind: 'text', use: 'Keypad keys, pressed rows, avatar' },
  { fg: 'textPrimary', bg: 'border', kind: 'text', use: 'Pressed keypad key' },
  { fg: 'textSecondary', bg: 'background', kind: 'text', use: 'Hints, notes' },
  { fg: 'textSecondary', bg: 'backgroundSunken', kind: 'text', use: 'Idle tab labels, header role' },
  { fg: 'textSecondary', bg: 'surface', kind: 'text', use: 'Secondary lines in cards' },
  { fg: 'textSecondary', bg: 'surfaceRaised', kind: 'text', use: 'Secondary lines on pressed rows' },
  { fg: 'textDisabled', bg: 'surfaceRaised', kind: 'text', use: 'Disabled button label' },
  { fg: 'onPrimary', bg: 'primary', kind: 'text', use: 'Primary button label' },
  { fg: 'onPrimary', bg: 'primaryPressed', kind: 'text', use: 'Primary button label, pressed' },
  { fg: 'accent', bg: 'background', kind: 'large', use: 'Wordmark (24sp+ bold)' },
  { fg: 'accent', bg: 'background', kind: 'ui', use: 'Icons 24dp+' },
  { fg: 'accent', bg: 'backgroundSunken', kind: 'ui', use: 'Pending dot, active tab bar' },
  { fg: 'accent', bg: 'surface', kind: 'ui', use: 'Icons 24dp+ on cards' },
  { fg: 'danger', bg: 'background', kind: 'ui', use: 'Error banner outline, destructive button edge' },
  { fg: 'danger', bg: 'surface', kind: 'ui', use: 'Error input outline, error icon in a banner' },
  { fg: 'success', bg: 'background', kind: 'ui', use: 'Success banner outline' },
  { fg: 'success', bg: 'surface', kind: 'ui', use: 'Success icon in a banner' },
  { fg: 'warning', bg: 'background', kind: 'ui', use: 'Warning banner outline' },
  { fg: 'warning', bg: 'surface', kind: 'ui', use: 'Warning icon in a banner' },
  { fg: 'info', bg: 'background', kind: 'ui', use: 'Info banner outline' },
  { fg: 'info', bg: 'surface', kind: 'ui', use: 'Info icon in a banner' },
  { fg: 'offline', bg: 'background', kind: 'ui', use: 'Offline banner outline' },
  { fg: 'offline', bg: 'surface', kind: 'ui', use: 'Offline icon in a banner' },
  { fg: 'borderStrong', bg: 'background', kind: 'ui', use: 'Input and secondary button edges' },
  { fg: 'borderStrong', bg: 'surface', kind: 'ui', use: 'Edges inside cards, switch track off' },
  { fg: 'borderStrong', bg: 'surfaceRaised', kind: 'ui', use: 'Edges on raised surfaces' },
  { fg: 'focus', bg: 'background', kind: 'ui', use: 'Focus ring' },
  { fg: 'focus', bg: 'surface', kind: 'ui', use: 'Focused input edge, focus ring in cards' },
  { fg: 'textPrimary', bg: 'background', kind: 'ui', use: 'Filled PIN dots, OTP box edge when filled' },
  { fg: 'success', bg: 'surfaceRaised', kind: 'ui', use: 'StatusPill icon (success)' },
  { fg: 'warning', bg: 'surfaceRaised', kind: 'ui', use: 'StatusPill icon (warning)' },
  { fg: 'info', bg: 'surfaceRaised', kind: 'ui', use: 'StatusPill icon (info)' },
  { fg: 'textSecondary', bg: 'surfaceRaised', kind: 'ui', use: 'StatusPill icon (neutral)' },
  { fg: 'textPrimary', bg: 'surfaceRaised', kind: 'ui', use: 'IconWell icon' },
  { fg: 'textSecondary', bg: 'surface', kind: 'ui', use: 'Eye toggle icon on the hero card' },
  { fg: 'background', bg: 'textPrimary', kind: 'text', use: 'CountBadge number on its light pill' },
  { fg: 'surface', bg: 'textPrimary', kind: 'ui', use: 'Timeline check mark on a done step' },
  { fg: 'textPrimary', bg: 'surface', kind: 'ui', use: 'Timeline done dot and current ring, progress fill' },
  { fg: 'textPrimary', bg: 'backgroundSunken', kind: 'ui', use: 'ProgressBar fill on its sunken track' },
  { fg: 'info', bg: 'backgroundSunken', kind: 'ui', use: 'Loan cover bar: the part guarantors cover' },
  { fg: 'background', bg: 'success', kind: 'ui', use: 'SuccessMark check on the green disc' },
  { fg: 'success', bg: 'surface', kind: 'ui', use: 'SuccessMark disc on a sheet' },
];

export type PairResult = Pair & { readonly ratio: number; readonly pass: boolean };

export function checkPairs(colors: Readonly<Record<ColorName, string>>): PairResult[] {
  return PAIRS.map((pair) => {
    const ratio = contrastRatio(colors[pair.fg], colors[pair.bg]);
    return { ...pair, ratio, pass: ratio >= MINIMUM[pair.kind] };
  });
}

import { colors, palette } from './colors';

/**
 * LEGACY token names of the M3 screens (home, contributions, loans, governance), remapped onto the
 * dark theme so those screens match without a rewrite. Do not use in new code: use colors.ts and
 * src/ui. Pairings are checked in src/features/app/__tests__/theme.contrast.test.ts.
 */
export const c = {
  ink: colors.textPrimary,
  muted: colors.textSecondary,
  /** Was the teal brand colour: now emphasis (selected, progress, links) in brand white. */
  teal: palette.white,
  tealSoft: colors.surfaceRaised,
  /** Page background behind cards. */
  surface: colors.background,
  /** Tracks of progress and aging bars, and subtle dividers. */
  line: palette.graphite950,
  border: colors.border,
  borderSoft: colors.border,
  disabled: palette.graphite500,
  /** Was white: now the card surface. Text on teal fills uses it too (8.85:1). */
  white: colors.surface,
  rowOpen: colors.surfaceRaised,
  /** Signal Red: marks, outlines and fills only (3:1+). Never text: use alertText. */
  red: palette.signalRed,
  redBg: colors.surface,
  /** Attention text (late, failed) where the M3 screens used red text: amber, 6:1+. */
  alertText: palette.amber,
  alertDot: palette.signalRed,
  amber: palette.amber,
  amberBg: colors.surface,
  green: palette.green,
  greenBg: colors.surface,
  warnBg: colors.surface,
  warnBorder: palette.amber,
  warnText: colors.textPrimary,
  selectedBg: colors.surfaceRaised,
  toastAction: palette.white,
  backdrop: colors.scrim,
  tabIdle: colors.textSecondary,
  /** Not-yet-reached step marks in a stepper (3:1+ on cards). */
  markIdle: palette.graphite500,
  /** Guarantor segments of a cover bar, after the borrower's own savings (brand white). Each is
   * 3:1+ on the card and every segment also has a labelled row, so colour is never the only cue. */
  cover1: palette.blue,
  cover2: palette.green,
  cover3: palette.amber,
  /** Arrears-by-age bars on the `line` track: current, 1-30, 31-90, 90+ days. */
  ageCurrent: palette.white,
  age1to30: palette.amber,
  age31to90: palette.orange,
  age90plus: palette.signalRed,
} as const;

export type ColorToken = keyof typeof c;

/** Colours of the old shared primitives (components/ui.tsx). */
export const legacyUi = {
  text: colors.textPrimary,
  muted: colors.textSecondary,
  primary: colors.primary,
  onPrimary: colors.onPrimary,
  background: colors.background,
  segmentTrack: colors.surface,
  segmentOn: colors.surfaceRaised,
} as const;

/** Bottom tab bar height. Scrolling screens leave this much room under their content. */
export const BAR_HEIGHT = 64;
export const CONTENT_BOTTOM = BAR_HEIGHT + 16;

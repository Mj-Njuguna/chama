/**
 * LEGACY light palette of the M3 screens (home, contributions, loans, governance), kept as is
 * until those screens move to the semantic tokens in colors.ts. Do not use it in new code.
 * Its pairings are checked in src/features/app/__tests__/theme.contrast.test.ts.
 */
export const c = {
  ink: '#0F172A',
  muted: '#475569',
  teal: '#0F766E',
  tealSoft: '#E6F2F1',
  surface: '#F6F8F7',
  line: '#F1F5F9',
  border: '#E2E8F0',
  borderSoft: '#EEF2F1',
  disabled: '#CBD5E1',
  white: '#FFFFFF',
  rowOpen: '#F8FAFC',
  red: '#B91C1C',
  redBg: '#FEE2E2',
  alertDot: '#EF4444',
  amber: '#B45309',
  amberBg: '#FEF3C7',
  green: '#15803D',
  greenBg: '#DCFCE7',
  warnBg: '#FFFBEB',
  warnBorder: '#FDE68A',
  warnText: '#92400E',
  selectedBg: '#F0FAF8',
  toastAction: '#5EEAD4',
  backdrop: 'rgba(15,23,42,0.45)',
  /** Idle tab labels (4.76:1 on white; the earlier #94A3B8 was 2.56:1 and failed AA). */
  tabIdle: '#64748B',
  /** Not-yet-reached step marks in a stepper. */
  markIdle: '#64748B',
  /** Guarantor segments of a cover bar, after the borrower's own savings (teal). Each is 3:1+ on
   * white, and every segment also has a labelled row, so colour is never the only cue. */
  cover1: '#0B4F4A',
  cover2: '#2B9A8F',
  cover3: '#5B8F8A',
  /** Arrears-by-age bars on the `line` track: current, 1-30, 31-90, 90+ days. */
  ageCurrent: '#0F766E',
  age1to30: '#B45309',
  age31to90: '#92400E',
  age90plus: '#B91C1C',
} as const;

export type ColorToken = keyof typeof c;

/** Colours of the old shared primitives (components/ui.tsx). */
export const legacyUi = {
  text: '#1A1A1A',
  muted: '#555555',
  primary: '#0F766E',
  onPrimary: '#FFFFFF',
  danger: '#A61B1B',
  background: '#FFFFFF',
  segmentTrack: '#F1F5F9',
} as const;

/** Bottom tab bar height. Scrolling screens leave this much room under their content. */
export const BAR_HEIGHT = 64;
export const CONTENT_BOTTOM = BAR_HEIGHT + 16;

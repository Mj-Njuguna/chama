/**
 * Colour tokens: the ONLY file (with legacy.ts) that may contain colour values. Screens and
 * components use the semantic names in `colors`, never `brand` or `palette` directly.
 *
 * The app is dark-first and has one theme. Every text, mark and focus pairing the components use
 * is listed in contrast.ts and checked against WCAG AA by `npm run check:contrast` and the tests.
 *
 * This file has no imports so scripts/check-contrast.mjs can load it with plain Node.
 */

/** The fixed brand palette. Do not change these three. */
export const brand = {
  /** A cool light grey, not pure white. */
  white: '#D0D3DA',
  graphite: '#24272C',
  signalRed: '#E8322A',
} as const;

/** Tints and shades derived from the brand colours, plus functional hues. */
export const palette = {
  graphite950: '#1C1E22',
  graphite900: brand.graphite,
  graphite850: '#2C3036',
  graphite800: '#353940',
  graphite700: '#3E434A',
  graphite500: '#80868F',
  graphite300: '#A8ADB6',
  white: brand.white,
  signalRed: brand.signalRed,
  /** Deeper Signal Red for filled buttons: brand white text on it is 4.8:1. */
  ember: '#A8211B',
  emberPressed: '#8F1C17',
  green: '#4CC38A',
  amber: '#E3A63A',
  /** Between amber and Signal Red (aging bars only). */
  orange: '#F08A3C',
  blue: '#8AAFDB',
} as const;

/** Semantic tokens. Names say what a colour is for, never what it looks like. */
export const colors = {
  /** App background: Graphite. */
  background: palette.graphite900,
  /** Behind the content when something sits above it (a dialog's scrim base, a sunken well). */
  backgroundSunken: palette.graphite950,
  /** Cards, inputs, list groups. */
  surface: palette.graphite850,
  /** Pressed rows, keypad keys, disabled buttons. Never put red marks on it (2.7:1). */
  surfaceRaised: palette.graphite800,
  /** Scrim behind dialogs. */
  scrim: 'rgba(0,0,0,0.6)',

  textPrimary: palette.white,
  textSecondary: palette.graphite300,
  /** Text on disabled controls (exempt from AA, still 4.5:1+ here). */
  textDisabled: palette.graphite300,

  /** Decorative dividers only; never the only edge of a control. */
  border: palette.graphite700,
  /** Edges that identify a control (inputs, secondary buttons, switches off): 3:1+. */
  borderStrong: palette.graphite500,

  /** Filled primary buttons. */
  primary: palette.ember,
  primaryPressed: palette.emberPressed,
  onPrimary: palette.white,

  /** Brand accent: wordmark, the pending dot, the active-tab bar, icons 24dp+. Never small text. */
  accent: palette.signalRed,

  /** Error marks (outline, icon). Error TEXT is always textPrimary; see Banner and TextField. */
  danger: palette.signalRed,
  success: palette.green,
  warning: palette.amber,
  info: palette.blue,
  /** Offline is a neutral state, not an error. */
  offline: palette.graphite300,

  /** Focus ring: brand white, 2dp, around any focused control. */
  focus: palette.white,

  /**
   * A hidden figure (eye toggle) is a placeholder drawn faintly and blurred by a text shadow. The
   * shadow colour must be translucent: Android takes the shadow's alpha from it only then.
   */
  hiddenFigure: 'rgba(208,211,218,0.06)',
  hiddenFigureBlur: 'rgba(208,211,218,0.95)',
  /** Soft ember glow in the corner of the hero card (decorative, behind no text). */
  heroGlow: 'rgba(168,33,27,0.45)',
  /** Pale ring behind the success check mark (decorative). */
  successHalo: 'rgba(76,195,138,0.14)',
} as const;

export type ColorName = keyof typeof colors;

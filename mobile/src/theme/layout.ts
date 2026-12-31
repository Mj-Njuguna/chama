/** Spacing, radii, borders and sizes (dp). Screens use these names, never raw numbers. */

/** 4-point spacing scale. */
export const space = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

/** Dark UI shows depth with lighter surfaces and borders, not shadows. */
export const borderWidth = {
  hairline: 1,
  strong: 2,
} as const;

export const size = {
  /** Minimum touch target (Android guideline, WCAG 2.5.8 enhanced). */
  touch: 48,
  /** Height of buttons and single-line inputs. */
  control: 52,
  /** Keypad keys. */
  key: 60,
  /** Initials avatar in the header. */
  avatar: 40,
  /** The pending dot on the avatar. */
  dot: 12,
  /** PIN dots. */
  pinDot: 16,
  /** Count badge (CountBadge), icon well (IconWell). */
  badge: 28,
  well: 44,
  /** Success check mark (SuccessMark): outer halo and the green disc. */
  mark: 104,
  markDisc: 68,
  /** Focus ring width and the gap between it and the control. */
  focusRing: 2,
  focusGap: 2,
  /** Readable line length on wide screens and tablets. */
  maxContent: 560,
} as const;

export const iconSize = {
  /** Inline with 14-16sp text (neutral colours only: red needs 24+). */
  sm: 20,
  /** Default; the smallest size any red icon may use. */
  md: 24,
  lg: 32,
  /** Hero icon at the top of a screen. */
  xl: 48,
} as const;

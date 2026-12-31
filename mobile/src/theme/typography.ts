import type { TextStyle } from 'react-native';

/**
 * Type scale (sp). The system font (Roboto on Android, San Francisco on iOS): no download, made
 * for small screens, and it follows the phone's font-size setting. Sizes are never below 14 so
 * text stays readable in daylight. Line heights are set so text scaled to 200% does not overlap;
 * never give a text container a fixed height.
 */
export const type = {
  /** Screen titles on first-run screens. */
  display: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  /** Screen titles. */
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  /** Card and section headings, chama names. */
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  /** Body copy. */
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  /** Emphasised body (list titles, field labels). */
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
  /** Button labels. */
  label: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  /** Hints, notes, secondary lines. */
  small: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  /** Small caps-style section labels. */
  overline: { fontSize: 14, lineHeight: 20, fontWeight: '700', letterSpacing: 0.6 },
  /** Typed codes and phone numbers: wide, even digits. */
  entry: { fontSize: 20, lineHeight: 28, fontWeight: '600', fontVariant: ['tabular-nums'] },
  /** Big digits (OTP boxes, money). */
  figure: { fontSize: 24, lineHeight: 32, fontWeight: '700', fontVariant: ['tabular-nums'] },
  /** The one main figure of a screen (MoneyHero): savings, cash on hand, borrow limit. */
  hero: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.3,
  },
} as const satisfies Record<string, TextStyle>;

export type TypeName = keyof typeof type;

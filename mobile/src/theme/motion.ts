/**
 * Motion is minimal: short fades and colour changes only, never anything that delays input.
 * When the phone asks for reduced motion (ThemeProvider's `reducedMotion`), durations are 0.
 */
export const duration = {
  /** Pressed states, focus rings. */
  fast: 100,
  /** Content appearing (banners, skeleton shimmer step). */
  base: 180,
} as const;

export function motionMs(ms: number, reducedMotion: boolean): number {
  return reducedMotion ? 0 : ms;
}

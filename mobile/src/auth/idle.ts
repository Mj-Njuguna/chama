/** Background time after which the app locks again. */
export const IDLE_RELOCK_MS = 5 * 60 * 1000;

/**
 * Tracks time in the background. A cold start always requires unlock (no tracker state
 * survives); this only decides whether returning to the foreground needs it too.
 */
export class IdleTracker {
  private backgroundedAt: number | null = null;

  constructor(private readonly relockAfterMs: number = IDLE_RELOCK_MS) {}

  onBackground(now: number): void {
    this.backgroundedAt ??= now;
  }

  /** True when the app must lock now. */
  onForeground(now: number): boolean {
    const since = this.backgroundedAt;
    this.backgroundedAt = null;
    return since !== null && now - since >= this.relockAfterMs;
  }
}

/** Time without a touch, while the app is open, after which it locks. */
export const TOUCH_IDLE_MS = 5 * 60 * 1000;
/** How often the open app checks for touch idleness. */
export const TOUCH_IDLE_CHECK_MS = 15 * 1000;

/**
 * Tracks the last touch while the app is in the foreground and signed in. Any touch resets it
 * (the root view sees every touch start in its capture phase without taking it).
 */
export class TouchIdleTracker {
  private lastTouch: number | null = null;

  constructor(private readonly idleAfterMs: number = TOUCH_IDLE_MS) {}

  /** A touch, or the start of a signed-in period (unlock, sign-in, back to the foreground). */
  touch(now: number): void {
    this.lastTouch = now;
  }

  /** Not tracking (locked or signed out). */
  stop(): void {
    this.lastTouch = null;
  }

  /** True when the app must lock now. */
  expired(now: number): boolean {
    return this.lastTouch !== null && now - this.lastTouch >= this.idleAfterMs;
  }
}

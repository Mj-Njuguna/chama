import { IDLE_RELOCK_MS, IdleTracker, TOUCH_IDLE_MS, TouchIdleTracker } from '../idle';

describe('IdleTracker', () => {
  it('is 5 minutes', () => {
    expect(IDLE_RELOCK_MS).toBe(300_000);
  });

  it('locks at exactly 5 minutes in the background, not before', () => {
    const tracker = new IdleTracker();
    tracker.onBackground(0);
    expect(tracker.onForeground(IDLE_RELOCK_MS - 1)).toBe(false);
    tracker.onBackground(0);
    expect(tracker.onForeground(IDLE_RELOCK_MS)).toBe(true);
  });

  it('counts from the FIRST background event (inactive then background)', () => {
    const tracker = new IdleTracker();
    tracker.onBackground(0);
    tracker.onBackground(200_000);
    expect(tracker.onForeground(IDLE_RELOCK_MS)).toBe(true);
  });

  it('a foreground without a background does not lock', () => {
    expect(new IdleTracker().onForeground(10 * IDLE_RELOCK_MS)).toBe(false);
  });
});

describe('TouchIdleTracker (no touch while open)', () => {
  it('is 5 minutes', () => {
    expect(TOUCH_IDLE_MS).toBe(300_000);
  });

  it('locks at exactly 5 minutes without a touch, not before', () => {
    const tracker = new TouchIdleTracker();
    tracker.touch(0);
    expect(tracker.expired(TOUCH_IDLE_MS - 1)).toBe(false);
    expect(tracker.expired(TOUCH_IDLE_MS)).toBe(true);
  });

  it('any touch resets the timer', () => {
    const tracker = new TouchIdleTracker();
    tracker.touch(0);
    tracker.touch(TOUCH_IDLE_MS - 1);
    expect(tracker.expired(TOUCH_IDLE_MS + 1000)).toBe(false);
    expect(tracker.expired(2 * TOUCH_IDLE_MS - 1)).toBe(true);
  });

  it('does nothing while stopped (locked or signed out)', () => {
    const tracker = new TouchIdleTracker();
    expect(tracker.expired(10 * TOUCH_IDLE_MS)).toBe(false);
    tracker.touch(0);
    tracker.stop();
    expect(tracker.expired(10 * TOUCH_IDLE_MS)).toBe(false);
  });
});

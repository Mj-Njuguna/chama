/**
 * SecureVault: the ONLY place the refresh token is persisted. Never AsyncStorage, the query
 * cache, navigation params or logs.
 *
 * What protects the token: expo-secure-store encrypts it at rest (an Android Keystore key, the
 * iOS Keychain, this device only), and sign-in requires a device screen lock. The unlock
 * prompts are an APP-ENFORCED gate on the app's own unlock path; they are not a cryptographic
 * binding of the token. A rooted device or a tampered app that extracts the refresh token can
 * still use it until the session ends.
 *
 * Unlock paths (the caller picks one; see Session):
 * - `peek` + `open`: server PIN unlock. The token is read without a prompt and sent to
 *   POST /auth/unlock, which checks the PIN; only after the server accepts it does `open` let
 *   rotation store again.
 * - `unlock`: one system prompt (the device screen lock). Offline-only fallback.
 *
 * Implementations:
 * - `LocalAuthVault` (src/auth/localAuthVault.ts): expo-secure-store + the system prompt.
 * - `FakeVault` (src/auth/dev/fakeVault.ts): in-memory, tests only.
 *
 * Contract every implementation keeps:
 * - `unlock` shows at most ONE system prompt. After `ok` (or `open`), `load` and `store` never
 *   prompt until `lock` or `wipe` (token rotation never prompts).
 * - The first `store` after a login may show one "confirm it's you" prompt.
 * - `lock` forgets the unlocked state (idle re-lock, background); stored data is kept.
 * - `wipe` deletes the stored token; the next login starts from scratch.
 * - Data stored for one binding (user + installation) never loads for another: `unreadable`.
 */

/** What the stored token is bound to. */
export type VaultBinding = {
  readonly userId: string;
  readonly installationId: string;
};

export type UnlockResult =
  | { readonly kind: 'ok' }
  /** Nothing stored: show login. */
  | { readonly kind: 'empty' }
  /** Prompt cancelled or failed: stay locked, keep the stored token. */
  | { readonly kind: 'cancelled' }
  /** The device has no screen lock: show the "set a screen lock" screen. */
  | { readonly kind: 'no_screen_lock' }
  /** Stored data can no longer be decrypted (screen lock removed, key invalidated, wrong binding). */
  | { readonly kind: 'unreadable' };

export type LoadResult =
  | { readonly kind: 'ok'; readonly refreshToken: string }
  | { readonly kind: 'empty' }
  /** `unlock` has not succeeded since the last `lock`. */
  | { readonly kind: 'locked' }
  | { readonly kind: 'unreadable' };

export type StoreResult =
  | { readonly kind: 'ok' }
  /** The first-store prompt was cancelled: nothing stored. */
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'no_screen_lock' }
  /** Rotation while locked or with a different binding: refused, nothing changed. */
  | { readonly kind: 'locked' };

export type PeekResult =
  | { readonly kind: 'ok'; readonly refreshToken: string }
  | { readonly kind: 'empty' }
  | { readonly kind: 'unreadable' };

export interface SecureVault {
  /** Does the device still have a screen lock? Without one, nothing is unlocked. */
  hasScreenLock(): Promise<boolean>;
  /** Server PIN unlock, step 1: the stored token without a prompt. Unlocks nothing. */
  peek(binding: VaultBinding): Promise<PeekResult>;
  /** Server PIN unlock, step 2 (only after the server accepted the PIN): rotation may store. */
  open(binding: VaultBinding): Promise<PeekResult['kind']>;
  /** The device screen-lock prompt (offline-only unlock). */
  unlock(binding: VaultBinding): Promise<UnlockResult>;
  load(): Promise<LoadResult>;
  store(refreshToken: string, binding: VaultBinding): Promise<StoreResult>;
  lock(): Promise<void>;
  wipe(): Promise<void>;
}

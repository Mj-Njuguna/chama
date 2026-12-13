/**
 * SecureVault: the ONLY place the refresh token is persisted. Never AsyncStorage, the query
 * cache, navigation params or logs.
 *
 * What protects the token: expo-secure-store encrypts it at rest (an Android Keystore key, the
 * iOS Keychain, this device only). The phone's own screen lock is neither required nor used
 * (D-M4-23). The app's unlock paths (biometrics, the server-checked PIN) are an APP-ENFORCED
 * gate on the app's own unlock path, not a cryptographic binding of the token. A rooted device
 * or a tampered app that extracts the refresh token can still use it until the session ends.
 *
 * Unlock paths (the caller picks one; see Session):
 * - PIN: `peek` reads the token, POST /auth/unlock checks the PIN; only after the server accepts
 *   it does `open` let rotation store again.
 * - Biometrics: the hardware-bound key is read first (biometricKey.ts); then `open` + `load`.
 *
 * Implementations:
 * - `SecureStoreVault` (src/auth/secureStoreVault.ts): expo-secure-store.
 * - `FakeVault` (src/auth/dev/fakeVault.ts): in-memory, tests only.
 *
 * Contract every implementation keeps:
 * - Nothing here ever shows a prompt.
 * - After `open`, `load` and `store` work until `lock` or `wipe` (token rotation).
 * - The first `store` after a login writes and opens.
 * - `lock` forgets the opened state (idle re-lock, background); stored data is kept.
 * - `wipe` deletes the stored token; the next login starts from scratch.
 * - Data stored for one binding (user + installation) never loads for another: `unreadable`.
 */

/** What the stored token is bound to. */
export type VaultBinding = {
  readonly userId: string;
  readonly installationId: string;
};

export type LoadResult =
  | { readonly kind: 'ok'; readonly refreshToken: string }
  | { readonly kind: 'empty' }
  /** `open` has not succeeded since the last `lock`. */
  | { readonly kind: 'locked' }
  | { readonly kind: 'unreadable' };

export type StoreResult =
  | { readonly kind: 'ok' }
  /** Rotation while locked or with a different binding: refused, nothing changed. */
  | { readonly kind: 'locked' };

export type PeekResult =
  | { readonly kind: 'ok'; readonly refreshToken: string }
  | { readonly kind: 'empty' }
  /** Stored data can no longer be decrypted (copied to another phone) or another binding. */
  | { readonly kind: 'unreadable' };

export interface SecureVault {
  /** The stored token, read without opening anything (PIN unlock, step 1). */
  peek(binding: VaultBinding): Promise<PeekResult>;
  /** After the server accepted the PIN, or a biometric read: `load` and `store` may work. */
  open(binding: VaultBinding): Promise<PeekResult['kind']>;
  load(): Promise<LoadResult>;
  store(refreshToken: string, binding: VaultBinding): Promise<StoreResult>;
  lock(): Promise<void>;
  wipe(): Promise<void>;
}

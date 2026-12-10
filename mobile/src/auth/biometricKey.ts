import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import type { KeyValueStore } from './keyValue';

/**
 * Biometric unlock key (opt-in).
 *
 * At opt-in a random value is stored with `requireAuthentication`:
 * - Android: an AES key in the Android Keystore that needs a BIOMETRIC_STRONG match for every use,
 *   read through BiometricPrompt with a CryptoObject (expo-secure-store). New fingerprints
 *   permanently invalidate the key, and the value then reads as missing.
 * - iOS: a Keychain item with `.biometryCurrentSet`: a biometric change makes it unreadable.
 *
 * Reading it is the biometric unlock. This is a hardware-enforced convenience lock on the app's
 * own unlock path; it does NOT protect the refresh token itself. A rooted device or a tampered app
 * that extracts the stored refresh token can still use it until the session ends.
 *
 * Biometric failures are counted on the phone only (UnlockScreen); they never touch PIN counters.
 */

const KEY = 'chm.unlock.key';
/** Plain flag beside the token ("the user opted in"), so the app knows to try biometrics. */
const ENABLED = 'chm.unlock.biometric';
/** The one-time offer after the PIN is set has been shown. */
const OFFERED = 'chm.unlock.offered';

export type BiometricRead =
  | { readonly kind: 'ok' }
  /** Cancelled or not matched: counts toward the 3 tries, then the PIN or passcode. */
  | { readonly kind: 'failed' }
  /** The key is gone or unusable (biometrics changed or removed): turn the setting off. */
  | { readonly kind: 'invalidated' };

export interface BiometricUnlock {
  /** Strong biometrics enrolled and usable for a crypto-bound key. Otherwise no opt-in is shown. */
  available(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  /** Store a new key, then read it once (a successful biometric read). */
  enable(prompt: string): Promise<'ok' | 'failed' | 'unavailable'>;
  read(prompt: string): Promise<BiometricRead>;
  /** Delete the key and the flag (setting off, sign-out, session end, reinstall). */
  disable(): Promise<void>;
  wasOffered(): Promise<boolean>;
  markOffered(): Promise<void>;
}

function randomValue(): string {
  const bytes = new Uint8Array(32);
  const crypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (crypto?.getRandomValues !== undefined) crypto.getRandomValues(bytes);
  // The value's secrecy is not what protects anything: the Keystore/Keychain access rule is.
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isCancel(error: unknown): boolean {
  return error instanceof Error && /cancel/i.test(error.message);
}

/** expo-secure-store (`requireAuthentication`) + expo-local-authentication. */
export function createBiometricUnlock(plain: KeyValueStore): BiometricUnlock {
  const options = (prompt?: string): SecureStore.SecureStoreOptions => ({
    requireAuthentication: true,
    keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
    ...(prompt === undefined ? {} : { authenticationPrompt: prompt }),
  });

  async function available(): Promise<boolean> {
    try {
      if (!SecureStore.canUseBiometricAuthentication()) return false;
      if (Platform.OS !== 'android') return true;
      return (
        (await LocalAuthentication.getEnrolledLevelAsync()) ===
        LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG
      );
    } catch {
      return false;
    }
  }

  async function disable(): Promise<void> {
    await SecureStore.deleteItemAsync(KEY, options()).catch(() => undefined);
    await plain.delete(ENABLED);
  }

  return {
    available,
    isEnabled: async () => (await plain.get(ENABLED)) === '1',
    async enable(prompt) {
      if (!(await available())) return 'unavailable';
      const value = randomValue();
      try {
        await SecureStore.setItemAsync(KEY, value, options(prompt));
        const read = await SecureStore.getItemAsync(KEY, options(prompt));
        if (read !== value) {
          await disable();
          return 'failed';
        }
      } catch {
        await disable();
        return 'failed';
      }
      await plain.set(ENABLED, '1');
      return 'ok';
    },
    async read(prompt) {
      if (!(await available())) return { kind: 'invalidated' }; // biometrics removed
      try {
        const value = await SecureStore.getItemAsync(KEY, options(prompt));
        return value === null ? { kind: 'invalidated' } : { kind: 'ok' };
      } catch (error) {
        if (isCancel(error)) return { kind: 'failed' };
        // iOS: a failed key read means the item is unusable. Android: a failed match or a
        // temporary lockout; the key itself is still valid.
        return Platform.OS === 'ios' ? { kind: 'invalidated' } : { kind: 'failed' };
      }
    },
    disable,
    wasOffered: async () => (await plain.get(OFFERED)) === '1',
    markOffered: () => plain.set(OFFERED, '1'),
  };
}

/** TESTS ONLY. */
export class FakeBiometricUnlock implements BiometricUnlock {
  isAvailable = true;
  enabled = false;
  offered = false;
  /** Answers for the next reads, in order; then 'ok'. */
  answers: BiometricRead['kind'][] = [];
  reads = 0;
  disables = 0;

  async available() {
    return this.isAvailable;
  }
  async isEnabled() {
    return this.enabled;
  }
  async enable() {
    if (!this.isAvailable) return 'unavailable' as const;
    const answer = this.answers.shift() ?? 'ok';
    if (answer !== 'ok') return 'failed' as const;
    this.enabled = true;
    return 'ok' as const;
  }
  async read(): Promise<BiometricRead> {
    this.reads += 1;
    return { kind: this.answers.shift() ?? 'ok' };
  }
  async disable() {
    this.disables += 1;
    this.enabled = false;
  }
  async wasOffered() {
    return this.offered;
  }
  async markOffered() {
    this.offered = true;
  }
}

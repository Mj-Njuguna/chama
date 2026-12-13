import type { Schemas } from '../api/client';
import type { ApiError } from '../api/errors';
import type { BiometricUnlock } from './biometricKey';
import { type DeviceIdentityStore, ensureInstallationId } from './deviceIdentity';
import type { InstallMarker } from './firstRun';
import type { SignedOutReason } from './signedOut';
import { type RefreshCallResult, type TerminalReason, TokenManager } from './tokenManager';
import type { UnlockCallResult } from './unlockApi';
import type { SecureVault, VaultBinding } from './vault';

type TokenPair = Schemas['TokenPair'];

export type SessionDeps = {
  readonly vault: SecureVault;
  readonly identity: DeviceIdentityStore;
  readonly callRefresh: (refreshToken: string) => Promise<RefreshCallResult>;
  /** POST /auth/unlock (server PIN, then refresh). Never retried. */
  readonly callUnlock: (refreshToken: string, pin: string) => Promise<UnlockCallResult>;
  /** Any HTTP answer from the server = reachable; a failed or timed-out request = offline. */
  readonly probe: () => Promise<boolean>;
  /** Cancels in-flight authenticated requests (lock, sign-out, session end). */
  readonly requests?: { abort(): void };
  /** First launch after a (re)install: stale credentials are wiped (see firstRun.ts). */
  readonly installMarker?: InstallMarker;
  /** Biometric unlock key (biometricKey.ts). */
  readonly biometric?: BiometricUnlock;
  readonly newInstallationId: () => string;
  /** Called after every wipe that should show the login screen. */
  readonly onSignedOut: (reason: SignedOutReason) => void;
  /** Any authenticated call was refused with `consent_required`. */
  readonly onConsentRequired?: () => void;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

/** Online unlock with the server PIN. */
export type PinUnlockOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'signed_out' }
  /** No HTTP answer (failed or timed out): the PIN needs a connection (D-M4-24). */
  | { readonly kind: 'offline' }
  /** The server answered but did not unlock (wrong or locked PIN, a code needed, 5xx...). */
  | { readonly kind: 'refused'; readonly error: ApiError };

/** Biometric unlock (turned on). Works offline. */
export type BiometricUnlockOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'signed_out' }
  /** Cancelled or not matched: counts toward the 3 tries (on the phone only). */
  | { readonly kind: 'failed' }
  /** The key is gone (biometrics changed or removed): the PIN, then an offer to turn it on again. */
  | { readonly kind: 'invalidated' };

/**
 * The "fingerprint unlock is on" screen (D-M4-23, D-M4-26), shown once setup is done:
 * - `new_pin`: the PIN was just created in this session (the server has just seen it);
 * - `sign_in`: a code sign-in with a PIN set earlier: turning it on asks for the PIN first;
 * - `changed`: the key was invalidated and the PIN has just unlocked the app.
 */
export type BiometricOffer = 'new_pin' | 'sign_in' | 'changed';

const TERMINAL_ON_UNLOCK = new Set<string>([
  'refresh_reused',
  'session_revoked',
  'session_expired',
  'invalid_token',
]);

/** Raised inside the token manager when a rotated refresh token could not be stored. */
class VaultWriteError extends Error {}

/**
 * Ties the SecureVault, the device identity and the TokenManager together. Screens talk to this; they never touch tokens.
 */
export class Session {
  readonly tokens: TokenManager;
  private binding: VaultBinding | null = null;
  /** A lock in progress: an unlock that arrives meanwhile waits for it to finish. */
  private locking: Promise<void> | null = null;

  constructor(private readonly deps: SessionDeps) {
    this.tokens = new TokenManager({
      callRefresh: deps.callRefresh,
      persistRefreshToken: (token) => this.persist(token),
      onTerminal: (reason) => this.wipeTerminal(reason),
      abortAuthedRequests: () => deps.requests?.abort(),
      ...(deps.onConsentRequired === undefined ? {} : { onConsentRequired: deps.onConsentRequired }),
      now: deps.now ?? Date.now,
      sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    });
  }

  /** installation_id for `POST /auth/otp/request` and `/auth/otp/verify`. */
  installationId(): Promise<string> {
    return ensureInstallationId(this.deps.identity, this.deps.newInstallationId);
  }

  /**
   * After `POST /auth/otp/verify`: stores the refresh token and starts the session. No prompt and
   * no phone screen lock needed (D-M4-23).
   */
  async completeLogin(pair: TokenPair, userId: string): Promise<void> {
    const binding: VaultBinding = { userId, installationId: await this.installationId() };
    const stored = await this.deps.vault.store(pair.refresh_token, binding);
    if (stored.kind !== 'ok') throw new VaultWriteError('vault refused the first store');
    await this.deps.identity.setUserId(userId);
    this.binding = binding;
    this.tokens.startSession({ refreshToken: pair.refresh_token, accessToken: pair.access_token });
  }

  /**
   * App start: on the first launch after a (re)install, wipe whatever outlived the app (the iOS
   * Keychain survives an uninstall), then report whether a stored session exists.
   */
  async start(): Promise<boolean> {
    const marker = this.deps.installMarker;
    if (marker !== undefined && !(await marker.isSet())) {
      await this.deps.vault.wipe();
      await this.deps.identity.clear('all');
      await this.deps.biometric?.disable();
      await marker.set();
    }
    return this.hasStoredSession();
  }

  /** Any HTTP answer from the server (errors included); false when the request fails or times out. */
  reachable(): Promise<boolean> {
    return this.deps.probe();
  }

  /**
   * Online unlock: the stored token (read without a prompt) and the PIN go to POST /auth/unlock;
   * the server checks the PIN and only then rotates the token. Never retried: a retry would
   * spend another PIN attempt.
   */
  async unlockWithPin(pin: string): Promise<PinUnlockOutcome> {
    if (this.locking !== null) await this.locking;
    const binding = await this.storedBinding();
    if (binding === null) {
      await this.deps.vault.wipe();
      return { kind: 'signed_out' };
    }
    const peeked = await this.deps.vault.peek(binding);
    if (peeked.kind === 'empty') {
      await this.deps.identity.clear('user');
      return { kind: 'signed_out' };
    }
    if (peeked.kind === 'unreadable') {
      await this.wipeTerminal('unreadable_credentials');
      return { kind: 'signed_out' };
    }
    const result = await this.deps.callUnlock(peeked.refreshToken, pin);
    if (result.kind === 'network') return { kind: 'offline' };
    if (result.kind === 'api') {
      const { code, status } = result.error;
      if (status === 401 && TERMINAL_ON_UNLOCK.has(code)) {
        await this.wipeTerminal(code as TerminalReason);
        return { kind: 'signed_out' };
      }
      return { kind: 'refused', error: result.error };
    }
    // Store the rotated token BEFORE using the new access token (as a refresh does).
    const opened = await this.deps.vault.open(binding);
    const stored = opened === 'ok' ? await this.deps.vault.store(result.pair.refresh_token, binding) : null;
    if (stored?.kind !== 'ok') {
      await this.wipeTerminal('unreadable_credentials');
      return { kind: 'signed_out' };
    }
    this.binding = binding;
    this.tokens.startSession({
      refreshToken: result.pair.refresh_token,
      accessToken: result.pair.access_token,
    });
    return { kind: 'ok' };
  }

  /** Biometric unlock turned on on this device? */
  async biometricEnabled(): Promise<boolean> {
    return (await this.deps.biometric?.isEnabled()) ?? false;
  }

  /** Strong biometrics usable here (otherwise it is never offered: PIN only). */
  async biometricAvailable(): Promise<boolean> {
    return (await this.deps.biometric?.available()) ?? false;
  }

  /**
   * Which "fingerprint unlock is on" screen to show after `event`, or null (strong biometrics
   * missing, or already on). A changed-fingerprints key is offered again after any of them.
   */
  async biometricOffer(event: 'pin_set' | 'sign_in' | 'pin_unlock'): Promise<BiometricOffer | null> {
    const bio = this.deps.biometric;
    if (bio === undefined || (await bio.isEnabled()) || !(await bio.available())) return null;
    if (await bio.wasChanged()) return 'changed';
    if (event === 'pin_unlock') return null;
    return event === 'pin_set' ? 'new_pin' : 'sign_in';
  }

  /**
   * Turn biometric unlock on: stores the key and reads it once (one biometric touch). The caller
   * decides whether the PIN must be checked first (see BiometricOffer and useEnableBiometric).
   */
  async enableBiometric(prompt: string): Promise<'ok' | 'failed' | 'unavailable'> {
    return this.deps.biometric?.enable(prompt) ?? 'unavailable';
  }

  /** Turn biometric unlock off ("Use PIN only", Profile): the key is deleted. */
  async disableBiometric(): Promise<void> {
    await this.deps.biometric?.disable();
  }

  /**
   * Biometric unlock: reading the key IS the biometric check (hardware-enforced on the app's
   * unlock path). Then the stored token is loaded without another prompt; the first API call
   * refreshes as usual. Failures are counted by the caller, on the phone only.
   */
  async unlockWithBiometric(prompt: string): Promise<BiometricUnlockOutcome> {
    const bio = this.deps.biometric;
    if (bio === undefined || !(await bio.isEnabled())) return { kind: 'invalidated' };
    if (this.locking !== null) await this.locking;
    const binding = await this.storedBinding();
    if (binding === null) {
      await this.deps.vault.wipe();
      return { kind: 'signed_out' };
    }
    const read = await bio.read(prompt);
    if (read.kind === 'invalidated') {
      await bio.invalidate();
      return { kind: 'invalidated' };
    }
    if (read.kind === 'failed') return { kind: 'failed' };
    const opened = await this.deps.vault.open(binding);
    if (opened === 'empty') {
      await this.deps.identity.clear('user');
      return { kind: 'signed_out' };
    }
    const loaded = opened === 'ok' ? await this.deps.vault.load() : null;
    if (loaded?.kind !== 'ok') {
      await this.wipeTerminal('unreadable_credentials');
      return { kind: 'signed_out' };
    }
    this.binding = binding;
    // The access token is not stored: the first API call refreshes.
    this.tokens.startSession({ refreshToken: loaded.refreshToken, accessToken: null });
    return { kind: 'ok' };
  }

  /** Is there a stored session to unlock (cold start: unlock screen vs login)? */
  async hasStoredSession(): Promise<boolean> {
    const [userId, installationId] = await Promise.all([
      this.deps.identity.getUserId(),
      this.deps.identity.getInstallationId(),
    ]);
    return userId !== null && installationId !== null;
  }

  /**
   * Idle re-lock or explicit lock. Waits for an in-flight refresh first and lets no new one
   * start: locking the vault mid-rotation would lose the new refresh token and force a
   * sign-in later.
   */
  lock(): Promise<void> {
    this.locking ??= (async () => {
      await this.tokens.closeForLock();
      this.binding = null;
      await this.deps.vault.lock();
    })().finally(() => {
      this.locking = null;
    });
    return this.locking;
  }

  /** User tapped Log out / Log out everywhere (server call is the caller's, best effort). */
  async logout(): Promise<void> {
    this.tokens.clear();
    this.binding = null;
    await this.deps.vault.wipe();
    await this.deps.biometric?.disable();
    await this.deps.identity.clear('user');
    this.deps.onSignedOut('user_logout');
  }

  private async storedBinding(): Promise<VaultBinding | null> {
    const [userId, installationId] = await Promise.all([
      this.deps.identity.getUserId(),
      this.deps.identity.getInstallationId(),
    ]);
    return userId === null || installationId === null ? null : { userId, installationId };
  }

  private async persist(refreshToken: string): Promise<void> {
    if (this.binding === null) throw new VaultWriteError('no binding');
    const stored = await this.deps.vault.store(refreshToken, this.binding);
    if (stored.kind !== 'ok') throw new VaultWriteError(`vault refused rotation: ${stored.kind}`);
  }

  private async wipeTerminal(reason: TerminalReason | 'unreadable_credentials'): Promise<void> {
    this.tokens.clear();
    this.binding = null;
    await this.deps.vault.wipe();
    await this.deps.biometric?.disable(); // any session end, the 90-day cap included
    await this.deps.identity.clear('all');
    this.deps.onSignedOut(reason);
  }
}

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
  /** Opt-in biometric unlock key (biometricKey.ts). */
  readonly biometric?: BiometricUnlock;
  readonly newInstallationId: () => string;
  /** Called after every wipe that should show the login screen. */
  readonly onSignedOut: (reason: SignedOutReason) => void;
  /** Any authenticated call was refused with `consent_required`. */
  readonly onConsentRequired?: () => void;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

export type LoginResult = { readonly kind: 'ok' } | { readonly kind: 'cancelled' | 'no_screen_lock' };

export type UnlockOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'no_screen_lock' };

/** Online unlock with the server PIN. */
export type PinUnlockOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'no_screen_lock' }
  /** No HTTP answer (failed or timed out): the device passcode may be offered. */
  | { readonly kind: 'offline' }
  /** The server answered but did not unlock (wrong or locked PIN, a code needed, 5xx...). */
  | { readonly kind: 'refused'; readonly error: ApiError };

/** Offline-only unlock with the device screen lock. */
export type OfflineUnlockOutcome = UnlockOutcome | { readonly kind: 'online' };

/** Biometric unlock (opted in). */
export type BiometricUnlockOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'no_screen_lock' }
  /** Cancelled or not matched: counts toward the 3 tries (on the phone only). */
  | { readonly kind: 'failed' }
  /** The key is gone (biometrics changed or removed): the setting was turned off. */
  | { readonly kind: 'invalidated' };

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
  /**
   * Opened with the device passcode while offline. No refresh reaches the server in this mode;
   * as soon as the server answers again the app locks and asks for the PIN.
   */
  private offlineMode = false;
  private probing = false;
  private readonly backOnline = new Set<() => void>();

  constructor(private readonly deps: SessionDeps) {
    this.tokens = new TokenManager({
      callRefresh: deps.callRefresh,
      persistRefreshToken: (token) => this.persist(token),
      onTerminal: (reason) => this.wipeTerminal(reason),
      abortAuthedRequests: () => deps.requests?.abort(),
      refreshBlocked: () => this.offlineMode,
      onRefreshBlocked: () => void this.checkBackOnline(),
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
   * After `POST /auth/otp/verify`. Stores the refresh token (the first store may show one
   * "confirm it's you" prompt). On cancel nothing is stored and no session starts; the caller
   * may call again with the same pair.
   */
  async completeLogin(pair: TokenPair, userId: string): Promise<LoginResult> {
    const binding: VaultBinding = { userId, installationId: await this.installationId() };
    const stored = await this.deps.vault.store(pair.refresh_token, binding);
    if (stored.kind === 'cancelled' || stored.kind === 'no_screen_lock') return { kind: stored.kind };
    if (stored.kind !== 'ok') throw new VaultWriteError('vault refused the first store');
    await this.deps.identity.setUserId(userId);
    this.binding = binding;
    this.tokens.startSession({ refreshToken: pair.refresh_token, accessToken: pair.access_token });
    return { kind: 'ok' };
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

  hasScreenLock(): Promise<boolean> {
    return this.deps.vault.hasScreenLock();
  }

  /** Opened with the device passcode offline: sensitive actions need a connection and the PIN. */
  isOfflineUnlocked(): boolean {
    return this.offlineMode;
  }

  /** Called when the server answers again after an offline passcode unlock. Returns unsubscribe. */
  onBackOnline(listener: () => void): () => void {
    this.backOnline.add(listener);
    return () => {
      this.backOnline.delete(listener);
    };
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
    if (!(await this.deps.vault.hasScreenLock())) return this.screenLockRemoved();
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
    this.offlineMode = false;
    this.tokens.startSession({
      refreshToken: result.pair.refresh_token,
      accessToken: result.pair.access_token,
    });
    return { kind: 'ok' };
  }

  /**
   * Offline-only unlock with the device screen lock. Refused (`online`) whenever the server
   * answers: then the PIN is the way in. The session stays in offline mode until the server is
   * back, when the app locks and asks for the PIN.
   */
  async unlockOffline(): Promise<OfflineUnlockOutcome> {
    if (await this.deps.probe()) return { kind: 'online' };
    this.offlineMode = true; // before startSession, so no refresh can slip out
    const outcome = await this.unlockWithDevicePrompt();
    if (outcome.kind !== 'ok') this.offlineMode = false;
    if (outcome.kind === 'no_screen_lock') return this.screenLockRemoved();
    return outcome;
  }

  /** Opted in to biometric unlock on this device? */
  async biometricEnabled(): Promise<boolean> {
    return (await this.deps.biometric?.isEnabled()) ?? false;
  }

  /** Strong biometrics usable here (otherwise the opt-in is never shown). */
  async biometricAvailable(): Promise<boolean> {
    return (await this.deps.biometric?.available()) ?? false;
  }

  /** The one-time offer after the PIN is set: only with strong biometrics, never twice. */
  async shouldOfferBiometric(): Promise<boolean> {
    const bio = this.deps.biometric;
    if (bio === undefined || (await bio.wasOffered()) || (await bio.isEnabled())) return false;
    return bio.available();
  }

  async markBiometricOffered(): Promise<void> {
    await this.deps.biometric?.markOffered();
  }

  /**
   * Turn biometric unlock on. The caller has just had the PIN checked by the server
   * (POST /auth/step-up/pin); this stores the key and reads it once.
   */
  async enableBiometric(prompt: string): Promise<'ok' | 'failed' | 'unavailable'> {
    return this.deps.biometric?.enable(prompt) ?? 'unavailable';
  }

  /** Turn biometric unlock off: the key is deleted. */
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
    if (!(await this.deps.vault.hasScreenLock())) return this.screenLockRemoved();
    const read = await bio.read(prompt);
    if (read.kind === 'invalidated') {
      await bio.disable();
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
    this.offlineMode = false;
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

  /** The device screen-lock prompt, then the refresh token is in memory (offline path only). */
  private async unlockWithDevicePrompt(): Promise<UnlockOutcome> {
    // The unlock screen can appear (and prompt) before an idle re-lock has finished waiting for a
    // refresh. Unlocking then would load the OLD stored token and start a new session, so the
    // in-flight rotation would be thrown away and the next refresh would get refresh_reused.
    if (this.locking !== null) await this.locking;
    const binding = await this.storedBinding();
    if (binding === null) {
      await this.deps.vault.wipe();
      return { kind: 'signed_out' };
    }
    const unlocked = await this.deps.vault.unlock(binding);
    switch (unlocked.kind) {
      case 'cancelled':
      case 'no_screen_lock':
        return { kind: unlocked.kind };
      case 'empty':
        await this.deps.identity.clear('user');
        return { kind: 'signed_out' };
      case 'unreadable':
        await this.wipeTerminal('unreadable_credentials');
        return { kind: 'signed_out' };
      case 'ok':
        break;
    }
    const loaded = await this.deps.vault.load();
    if (loaded.kind !== 'ok') {
      await this.wipeTerminal('unreadable_credentials');
      return { kind: 'signed_out' };
    }
    this.binding = binding;
    // The access token is not stored: the first API call refreshes.
    this.tokens.startSession({ refreshToken: loaded.refreshToken, accessToken: null });
    return { kind: 'ok' };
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
      this.offlineMode = false;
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
    this.offlineMode = false;
    await this.deps.vault.wipe();
    await this.deps.biometric?.disable();
    await this.deps.identity.clear('user');
    this.deps.onSignedOut('user_logout');
  }

  /** The phone's screen lock is gone: biometrics off and the key deleted; ask for a lock again. */
  private async screenLockRemoved(): Promise<{ readonly kind: 'no_screen_lock' }> {
    await this.deps.biometric?.disable();
    return { kind: 'no_screen_lock' };
  }

  private async storedBinding(): Promise<VaultBinding | null> {
    const [userId, installationId] = await Promise.all([
      this.deps.identity.getUserId(),
      this.deps.identity.getInstallationId(),
    ]);
    return userId === null || installationId === null ? null : { userId, installationId };
  }

  /** After an offline passcode unlock: is the server back? Then the app must ask for the PIN. */
  private async checkBackOnline(): Promise<void> {
    if (this.probing || !this.offlineMode) return;
    this.probing = true;
    try {
      if ((await this.deps.probe()) && this.offlineMode) this.backOnline.forEach((listener) => listener());
    } finally {
      this.probing = false;
    }
  }

  private async persist(refreshToken: string): Promise<void> {
    if (this.binding === null) throw new VaultWriteError('no binding');
    const stored = await this.deps.vault.store(refreshToken, this.binding);
    if (stored.kind !== 'ok') throw new VaultWriteError(`vault refused rotation: ${stored.kind}`);
  }

  private async wipeTerminal(reason: TerminalReason | 'unreadable_credentials'): Promise<void> {
    this.tokens.clear();
    this.binding = null;
    this.offlineMode = false;
    await this.deps.vault.wipe();
    await this.deps.biometric?.disable(); // any session end, the 90-day cap included
    await this.deps.identity.clear('all');
    this.deps.onSignedOut(reason);
  }
}

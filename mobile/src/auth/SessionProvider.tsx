import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, type AppStateStatus, StyleSheet, View } from 'react-native';

import type { LoginResponse } from '../features/login/loginApi';
import { CHECKING, type Setup, setupFromMe, setupUnreadable } from '../features/onboarding/setup';
import type { ConsentChannel } from './consentChannel';
import { IdleTracker, TOUCH_IDLE_CHECK_MS, TouchIdleTracker } from './idle';
import type { MonotonicClock } from './monotonicClock';
import { t } from '../i18n';
import type {
  BiometricUnlockOutcome,
  LoginResult,
  OfflineUnlockOutcome,
  PinUnlockOutcome,
  Session,
} from './session';
import type { Me, SessionApi } from './sessionApi';
import type { SignedOutReason } from './signedOut';
import type { SignedOutChannel } from './signedOutChannel';

/** What screens may know about the session. Never tokens, never the phone number. */
export type AuthState =
  | { readonly status: 'starting' }
  | { readonly status: 'signed_out'; readonly reason: SignedOutReason | null }
  /**
   * Stored session, not unlocked. `notice`: why it locked when that needs saying (the server is
   * reachable again after an offline passcode unlock, so the PIN is needed).
   */
  | { readonly status: 'locked'; readonly notice: 'back_online' | null }
  | { readonly status: 'no_screen_lock' }
  | {
      readonly status: 'signed_in';
      readonly membershipCount: number | null;
      /**
       * First-time setup still to do, from GET /me: privacy consent, the name and the server
       * PIN (`features/onboarding/setup.ts`). Whatever /me could not confirm (offline) is
       * `unknown` and blocks nothing.
       */
      readonly setup: Setup;
    };

export type { PinState } from '../features/onboarding/setup';

export type SessionActions = {
  completeLogin(login: LoginResponse): Promise<LoginResult>;
  /** Online unlock: the server checks the PIN (POST /auth/unlock). */
  unlockWithPin(pin: string): Promise<PinUnlockOutcome>;
  /** Offline-only unlock with the device screen lock (refused while the server answers). */
  unlockOffline(): Promise<OfflineUnlockOutcome>;
  /** Does the server answer? (A failed or timed-out request is offline; any HTTP status is not.) */
  reachable(): Promise<boolean>;
  /** From the unlock screen: drop the stored session on this device and sign in with a code. */
  signInWithCode(): Promise<void>;
  /** "Set a screen lock" screen: check again. */
  retryScreenLock(): Promise<void>;
  /** Biometric unlock (opted in): reading the hardware-bound key is the check. */
  unlockWithBiometric(): Promise<BiometricUnlockOutcome>;
  /** The one-time biometric offer after the PIN is set is done (either answer). */
  finishBiometricOffer(): Promise<void>;
  lock(): Promise<void>;
  logout(scope: 'this_device' | 'everywhere'): Promise<void>;
  /** The first server PIN was set (PUT /auth/pin answered 204 or pin_already_set). */
  pinSet(): void;
  /** A fresh GET /me body (the consent and name calls answer with one): update the setup. */
  applyMe(me: Me): void;
};

type SessionContextValue = SessionActions & {
  readonly state: AuthState;
  readonly session: Session;
  /** Signed in with the device passcode while offline: sensitive actions need a connection and the PIN. */
  readonly offlineUnlocked: boolean;
  /** Show the one-time "unlock with fingerprint?" offer (after the PIN was set). */
  readonly offerBiometric: boolean;
};

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * The auth state machine:
 *
 *   starting -> locked (stored session; always unlock on cold start) | signed_out
 *   signed_out -> signed_in (login)
 *   locked -> signed_in (server PIN online, or the device passcode offline only)
 *           | no_screen_lock | signed_out (unreadable, session ended, "sign in with a code")
 *   signed_in -> locked (5 min in background; 5 min without a touch while open; back online
 *                after an offline passcode unlock)
 *              | signed_out (logout, terminal error)
 *
 * Signed-in content is only rendered in `signed_in`; a cancelled unlock never shows content.
 */
export function SessionProvider({
  session,
  sessionApi,
  signedOut,
  consentRequired,
  idle,
  touchIdle,
  clock,
  children,
}: {
  session: Session;
  sessionApi: SessionApi;
  signedOut: SignedOutChannel;
  /** Any call refused with `consent_required` (e.g. a new policy version mid-session). */
  consentRequired?: ConsentChannel;
  idle?: IdleTracker;
  /** No touch for 5 minutes while the app is open (injectable for tests). */
  touchIdle?: TouchIdleTracker;
  /** Monotonic clock for idle re-lock (never the wall clock). Defaults to performance.now(). */
  clock?: MonotonicClock;
  children: ReactNode;
}) {
  const [state, setState] = useState<AuthState>({ status: 'starting' });
  const [offerBiometric, setOfferBiometric] = useState(false);
  const [tracker] = useState(() => idle ?? new IdleTracker());
  const [touchTracker] = useState(() => touchIdle ?? new TouchIdleTracker());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => signedOut.subscribe((reason) => setState({ status: 'signed_out', reason })), [signedOut]);

  useEffect(() => {
    let live = true;
    void session.start().then((stored) => {
      if (!live) return;
      setState(stored ? { status: 'locked', notice: null } : { status: 'signed_out', reason: null });
    });
    return () => {
      live = false;
    };
  }, [session]);

  const loadSummary = useCallback(async () => {
    const result = await session.tokens.callAuthed(sessionApi.me);
    // Only if still signed in (a lock or sign-out may have happened meanwhile).
    if (!result.ok) {
      setState((prev) =>
        prev.status === 'signed_in' ? { ...prev, setup: setupUnreadable(prev.setup) } : prev,
      );
      return;
    }
    const me = result.data;
    setState((prev) =>
      prev.status === 'signed_in'
        ? { status: 'signed_in', membershipCount: me.memberships.length, setup: setupFromMe(me) }
        : prev,
    );
  }, [session, sessionApi]);

  // The server refused a call for consent: show the consent screen (after re-reading /me).
  useEffect(
    () =>
      consentRequired?.subscribe(() => {
        if (stateRef.current.status !== 'signed_in') return;
        setState((prev) =>
          prev.status === 'signed_in'
            ? { ...prev, setup: { ...prev.setup, consent: { kind: 'checking' } } }
            : prev,
        );
        void loadSummary();
      }),
    [consentRequired, loadSummary],
  );

  const lockWith = useCallback(
    async (notice: 'back_online' | null) => {
      if (stateRef.current.status !== 'signed_in') return;
      setState({ status: 'locked', notice }); // hide content first
      await session.lock();
    },
    [session],
  );
  const lock = useCallback(() => lockWith(null), [lockWith]);

  // After an offline passcode unlock, the server answering again means the PIN is needed.
  useEffect(() => session.onBackOnline(() => void lockWith('back_online')), [session, lockWith]);

  // No touch for 5 minutes while open and signed in: lock. Any touch resets the timer; the time in
  // the background is the other tracker's job, so coming back to the foreground restarts this one.
  const signedInNow = state.status === 'signed_in';
  useEffect(() => {
    if (!signedInNow) {
      touchTracker.stop();
      return;
    }
    const now = clock ?? defaultClock;
    touchTracker.touch(now());
    const id = setInterval(() => {
      if (!inBackground(AppState.currentState) && touchTracker.expired(now())) void lock();
    }, TOUCH_IDLE_CHECK_MS);
    return () => clearInterval(id);
  }, [signedInNow, touchTracker, clock, lock]);

  const onTouchCapture = useCallback(() => {
    touchTracker.touch((clock ?? defaultClock)());
    return false; // observe only: the touch still goes to whatever was pressed
  }, [touchTracker, clock]);

  useEffect(() => {
    const onChange = (next: AppStateStatus) => {
      const now = (clock ?? defaultClock)();
      if (next === 'active') {
        if (tracker.onForeground(now)) void lock();
        else if (stateRef.current.status === 'signed_in') touchTracker.touch(now);
      } else {
        tracker.onBackground(now);
      }
    };
    const subscription = AppState.addEventListener('change', onChange);
    return () => subscription.remove();
  }, [tracker, touchTracker, lock, clock]);

  const signedIn = useCallback(() => {
    setState({ status: 'signed_in', membershipCount: null, setup: CHECKING });
    void loadSummary();
  }, [loadSummary]);

  const value = useMemo<SessionContextValue>(
    () => ({
      state,
      session,
      offlineUnlocked: state.status === 'signed_in' && session.isOfflineUnlocked(),
      offerBiometric: state.status === 'signed_in' && offerBiometric,
      lock,
      async completeLogin(login) {
        const result = await session.completeLogin(login, login.user.id);
        if (result.kind === 'ok') {
          setState({ status: 'signed_in', membershipCount: login.memberships.length, setup: CHECKING });
          // The sign-in response has no consent, name or PIN state: read them from /me.
          void loadSummary();
        }
        return result;
      },
      async unlockWithPin(pin) {
        const result = await session.unlockWithPin(pin);
        if (result.kind === 'ok') signedIn();
        if (result.kind === 'no_screen_lock') setState({ status: 'no_screen_lock' });
        if (result.kind === 'signed_out') {
          // Unreadable data or an ended session was reported through `signedOut`.
          setState((prev) => (prev.status === 'signed_out' ? prev : { status: 'signed_out', reason: null }));
        }
        return result;
      },
      async unlockOffline() {
        const result = await session.unlockOffline();
        if (result.kind === 'ok') signedIn();
        if (result.kind === 'no_screen_lock') setState({ status: 'no_screen_lock' });
        if (result.kind === 'signed_out') {
          setState((prev) => (prev.status === 'signed_out' ? prev : { status: 'signed_out', reason: null }));
        }
        return result;
      },
      reachable: () => session.reachable(),
      async signInWithCode() {
        // The server session cannot be ended without an access token; the stored token is deleted
        // here, and the old session expires on the server.
        await session.logout();
      },
      async retryScreenLock() {
        if (await session.hasScreenLock()) setState({ status: 'locked', notice: null });
      },
      async unlockWithBiometric() {
        const result = await session.unlockWithBiometric(t('unlock.biometric.prompt'));
        if (result.kind === 'ok') signedIn();
        if (result.kind === 'no_screen_lock') setState({ status: 'no_screen_lock' });
        if (result.kind === 'signed_out') {
          setState((prev) => (prev.status === 'signed_out' ? prev : { status: 'signed_out', reason: null }));
        }
        return result;
      },
      async finishBiometricOffer() {
        await session.markBiometricOffered();
        setOfferBiometric(false);
      },
      pinSet() {
        setState((prev) =>
          prev.status === 'signed_in' ? { ...prev, setup: { ...prev.setup, pin: 'set' } } : prev,
        );
        // Offered once, only where strong biometrics are enrolled.
        void session.shouldOfferBiometric().then(setOfferBiometric);
      },
      applyMe(me) {
        setState((prev) =>
          prev.status === 'signed_in'
            ? { status: 'signed_in', membershipCount: me.memberships.length, setup: setupFromMe(me) }
            : prev,
        );
      },
      async logout(scope) {
        // Best effort: the local wipe happens even when offline or the server refuses.
        await session.tokens.callAuthed(scope === 'everywhere' ? sessionApi.logoutAll : sessionApi.logout);
        await session.logout();
      },
    }),
    [state, session, sessionApi, lock, loadSummary, signedIn, offerBiometric],
  );

  return (
    <SessionContext.Provider value={value}>
      <View
        style={styles.root}
        onStartShouldSetResponderCapture={onTouchCapture}
        onMoveShouldSetResponderCapture={onTouchCapture}
        testID="session-root"
      >
        {children}
      </View>
    </SessionContext.Provider>
  );
}

const defaultClock: MonotonicClock = () => performance.now();

const styles = StyleSheet.create({ root: { flex: 1 } });

/** In the background (or inactive) the background lock applies, not the touch timer. */
function inBackground(state: string | null | undefined): boolean {
  return state === 'background' || state === 'inactive';
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('useSession outside SessionProvider');
  return value;
}

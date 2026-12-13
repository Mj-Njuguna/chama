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
import { systemPdfSharer } from '../features/documents/pdfFiles';
import { CHECKING, type Setup, setupFromMe, setupUnreadable } from '../features/onboarding/setup';
import type { ConsentChannel } from './consentChannel';
import { IdleTracker, TOUCH_IDLE_CHECK_MS, TouchIdleTracker } from './idle';
import type { MonotonicClock } from './monotonicClock';
import { t } from '../i18n';
import type { BiometricOffer, BiometricUnlockOutcome, PinUnlockOutcome, Session } from './session';
import type { Me, SessionApi } from './sessionApi';
import type { SignedOutReason } from './signedOut';
import type { SignedOutChannel } from './signedOutChannel';

/** What screens may know about the session. Never tokens, never the phone number. */
export type AuthState =
  | { readonly status: 'starting' }
  | { readonly status: 'signed_out'; readonly reason: SignedOutReason | null }
  /** Stored session, not unlocked. */
  | { readonly status: 'locked' }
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
  completeLogin(login: LoginResponse): Promise<void>;
  /** Online unlock: the server checks the PIN (POST /auth/unlock). */
  unlockWithPin(pin: string): Promise<PinUnlockOutcome>;
  /** Does the server answer? (A failed or timed-out request is offline; any HTTP status is not.) */
  reachable(): Promise<boolean>;
  /** From the unlock screen: drop the stored session on this device and sign in with a code. */
  signInWithCode(): Promise<void>;
  /** Biometric unlock (turned on): reading the hardware-bound key is the check. */
  unlockWithBiometric(): Promise<BiometricUnlockOutcome>;
  /** The "fingerprint unlock is on" screen is done; `pinOnly`: the user chose the PIN only. */
  finishBiometricOffer(pinOnly: boolean): Promise<void>;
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
  /** Show the "fingerprint unlock is on" screen (once setup is done), or null. */
  readonly offerBiometric: BiometricOffer | null;
};

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * The auth state machine:
 *
 *   starting -> locked (stored session; always unlock on cold start) | signed_out
 *   signed_out -> signed_in (login)
 *   locked -> signed_in (biometrics, online or offline; or the server-checked PIN, online)
 *           | signed_out (unreadable, session ended, "sign in with a code")
 *   signed_in -> locked (5 min in background; 5 min without a touch while open)
 *              | signed_out (logout, terminal error)
 *
 * The phone's own screen lock is never used or required (D-M4-23).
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
  const [offerBiometric, setOfferBiometric] = useState<BiometricOffer | null>(null);
  const [tracker] = useState(() => idle ?? new IdleTracker());
  const [touchTracker] = useState(() => touchIdle ?? new TouchIdleTracker());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(
    () =>
      signedOut.subscribe((reason) => {
        // Downloaded statement and report PDFs never outlive the session (D-M4-10).
        systemPdfSharer.clear();
        setState({ status: 'signed_out', reason });
      }),
    [signedOut],
  );

  useEffect(() => {
    let live = true;
    void session.start().then((stored) => {
      if (!live) return;
      setState(stored ? { status: 'locked' } : { status: 'signed_out', reason: null });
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

  const lock = useCallback(async () => {
    if (stateRef.current.status !== 'signed_in') return;
    setState({ status: 'locked' }); // hide content first
    await session.lock();
  }, [session]);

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
      offerBiometric: state.status === 'signed_in' ? offerBiometric : null,
      lock,
      async completeLogin(login) {
        await session.completeLogin(login, login.user.id);
        setOfferBiometric(null);
        setState({ status: 'signed_in', membershipCount: login.memberships.length, setup: CHECKING });
        // The sign-in response has no consent, name or PIN state: read them from /me.
        void loadSummary();
        // Biometrics on by default, shown once setup is done (a PIN created meanwhile overrides).
        void session.biometricOffer('sign_in').then(setOfferBiometric);
      },
      async unlockWithPin(pin) {
        const result = await session.unlockWithPin(pin);
        if (result.kind === 'ok') {
          signedIn();
          // After a changed-fingerprints invalidation: offer it again now the PIN was accepted.
          void session.biometricOffer('pin_unlock').then(setOfferBiometric);
        }
        if (result.kind === 'signed_out') {
          // Unreadable data or an ended session was reported through `signedOut`.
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
      async unlockWithBiometric() {
        const result = await session.unlockWithBiometric(t('unlock.biometric.prompt'));
        if (result.kind === 'ok') signedIn();
        if (result.kind === 'signed_out') {
          setState((prev) => (prev.status === 'signed_out' ? prev : { status: 'signed_out', reason: null }));
        }
        return result;
      },
      async finishBiometricOffer(pinOnly) {
        if (pinOnly) await session.disableBiometric();
        setOfferBiometric(null);
      },
      pinSet() {
        setState((prev) =>
          prev.status === 'signed_in' ? { ...prev, setup: { ...prev.setup, pin: 'set' } } : prev,
        );
        // Biometrics on by default right after the PIN is created (strong biometrics only).
        void session.biometricOffer('pin_set').then(setOfferBiometric);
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

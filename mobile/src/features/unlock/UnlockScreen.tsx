import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { BiometricUnlockOutcome, PinUnlockOutcome } from '../../auth/session';
import { PIN_LENGTH } from '../../auth/StepUpPrompt';
import { t } from '../../i18n';
import { useCountdown } from '../../lib/useCountdown';
import { space } from '../../theme';
import { Banner, Button, Heading, HeroIcon, Keypad, Loading, PinDots, Screen, Text } from '../../ui';
import { formatWait } from '../login/messages';
import { unlockErrorView } from './unlockMessages';

type Mode = 'checking' | 'biometric' | 'pin' | 'offline';

/** Biometric failures or cancels before switching to the PIN. */
export const BIOMETRIC_TRIES = 3;
type Notice = { readonly tone: 'error' | 'info' | 'offline'; readonly message: string };

/**
 * S2 Unlock (D-M4-23..26). The phone's own PIN, pattern or screen lock is never offered.
 *
 * - Biometrics turned on: tried first, online or offline. After BIOMETRIC_TRIES failures or
 *   cancels, counted on the phone only, it falls back to the PIN. A key that no longer reads
 *   (fingerprints or faces changed or removed) says why and asks for the PIN; after the PIN the
 *   app offers to turn biometrics on again.
 * - The app's PIN, checked by the server (POST /auth/unlock); the app never checks it itself.
 *   After a lockout, or when the server wants a code, it offers "Sign in with a code".
 * - Offline (a failed or timed-out request, never a server error): the PIN needs a connection,
 *   so "You're offline" with "Try again", plus biometrics when turned on.
 *
 * Never renders signed-in content. The PIN is never shown, stored or logged.
 */
export function UnlockScreen({
  reachable,
  unlockWithPin,
  signInWithCode,
  biometricEnabled = async () => false,
  unlockWithBiometric = async () => ({ kind: 'invalidated' }),
}: {
  reachable: () => Promise<boolean>;
  unlockWithPin: (pin: string) => Promise<PinUnlockOutcome>;
  signInWithCode: () => Promise<void>;
  biometricEnabled?: () => Promise<boolean>;
  unlockWithBiometric?: () => Promise<BiometricUnlockOutcome>;
}) {
  const [mode, setMode] = useState<Mode>('checking');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Biometrics turned on and still valid: also offered on the offline screen. */
  const [biometricOn, setBiometricOn] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const [lockedWait, setLockedWait] = useState(false);
  const wait = useCountdown();
  const live = useRef(true);
  const biometricFailures = useRef(0);

  async function probe(): Promise<boolean> {
    const online = await reachable();
    if (live.current) setMode(online ? 'pin' : 'offline');
    return online;
  }

  async function start(): Promise<void> {
    if (await biometricEnabled()) {
      if (!live.current) return;
      setBiometricOn(true);
      setMode('biometric');
      await tryBiometric();
      return;
    }
    await probe();
  }

  async function tryBiometric(): Promise<void> {
    setBusy(true);
    try {
      const outcome = await unlockWithBiometric();
      if (!live.current) return;
      if (outcome.kind === 'invalidated') {
        setBiometricOn(false);
        setMode('checking');
        await probe();
        setNotice({ tone: 'info', message: t('unlock.biometric.invalidated') });
      } else if (outcome.kind === 'failed') {
        biometricFailures.current += 1;
        const left = BIOMETRIC_TRIES - biometricFailures.current;
        if (left > 0) {
          setNotice({ tone: 'error', message: t('unlock.biometric.failedLeft', { count: left }) });
        } else {
          setMode('checking');
          const online = await probe();
          setNotice({
            tone: 'error',
            message: t(online ? 'unlock.biometric.fallbackPin' : 'unlock.biometric.fallbackOffline'),
          });
        }
      }
    } finally {
      if (live.current) setBusy(false);
    }
  }

  function check(): void {
    setMode('checking');
    void probe();
  }

  useEffect(() => {
    live.current = true;
    void start(); // starts in 'checking'
    return () => {
      live.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- check once on arrival
  }, []);

  async function submit(full: string): Promise<void> {
    setBusy(true);
    try {
      const outcome = await unlockWithPin(full);
      if (!live.current) return;
      if (outcome.kind === 'offline') {
        setNotice(null);
        setMode('offline');
      } else if (outcome.kind === 'refused') {
        const view = unlockErrorView(outcome.error);
        setNotice({ tone: 'error', message: view.message });
        setNeedsCode(view.needsCode === true);
        setLockedWait(view.waitSeconds !== undefined && view.needsCode === true);
        if (view.waitSeconds !== undefined) wait.start(view.waitSeconds);
      }
    } finally {
      if (live.current) {
        setPin('');
        setBusy(false);
      }
    }
  }

  function press(key: string): void {
    if (busy || wait.secondsLeft > 0 || needsCode) return;
    if (key === 'del') {
      setPin((p) => p.slice(0, -1));
      return;
    }
    const next = (pin + key).slice(0, PIN_LENGTH);
    setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }

  if (mode === 'checking') return <Loading label={t('common.checking')} />;

  if (mode === 'biometric') {
    return (
      <Screen
        testID="unlock-biometric"
        centered
        footer={
          <Button
            label={t('unlock.biometric.button')}
            icon="fingerprint"
            busy={busy}
            onPress={() => void tryBiometric()}
            testID="unlock-use-biometric"
          />
        }
      >
        <HeroIcon name="fingerprint" />
        <Heading level="display">{t('unlock.title')}</Heading>
        <Text tone="secondary">{t('unlock.biometric.explain')}</Text>
        {notice !== null ? <Banner tone={notice.tone} message={notice.message} /> : null}
      </Screen>
    );
  }

  if (mode === 'offline') {
    return (
      <Screen
        testID="unlock-offline"
        centered
        footer={
          <>
            {biometricOn ? (
              <Button
                label={t('unlock.biometric.button')}
                icon="fingerprint"
                busy={busy}
                onPress={() => void tryBiometric()}
                testID="unlock-offline-biometric"
              />
            ) : null}
            <Button
              variant={biometricOn ? 'quiet' : 'primary'}
              label={t('common.retry')}
              disabled={busy}
              onPress={check}
              testID="unlock-offline-retry"
            />
          </>
        }
      >
        <HeroIcon name="cloud-off" />
        <Heading level="display">{t('unlock.offline.title')}</Heading>
        <Text tone="secondary">
          {t(biometricOn ? 'unlock.offline.explainBiometric' : 'unlock.offline.explain')}
        </Text>
        {notice !== null ? <Banner tone={notice.tone} message={notice.message} /> : null}
      </Screen>
    );
  }

  const waiting = wait.secondsLeft > 0;
  // A running lockout keeps its countdown in the message.
  const message =
    lockedWait && waiting ? t('unlock.pin.locked', { time: formatWait(wait.secondsLeft) }) : notice?.message;
  const codeButton = (
    <Button
      variant={needsCode ? 'primary' : 'quiet'}
      label={t('unlock.signInWithCode')}
      onPress={() => void signInWithCode()}
      testID="unlock-sign-in-with-code"
    />
  );
  return (
    <Screen
      testID="unlock"
      footer={
        needsCode ? (
          codeButton
        ) : (
          <View style={styles.footer}>
            <Keypad onKey={press} disabled={busy || waiting} />
            {codeButton}
          </View>
        )
      }
    >
      <View style={styles.center}>
        <HeroIcon name="lock-outline" />
        <Heading level="title" align="center">
          {t('unlock.title')}
        </Heading>
        <Text tone="secondary" align="center">
          {t('unlock.pin.explain')}
        </Text>
      </View>
      {needsCode ? null : (
        <PinDots
          count={pin.length}
          total={PIN_LENGTH}
          label={t('stepUp.pinProgress', { count: pin.length, total: PIN_LENGTH })}
          testID="unlock-pin"
        />
      )}
      {notice !== null && message !== undefined ? <Banner tone={notice.tone} message={message} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: space.sm },
  footer: { gap: space.xs },
});

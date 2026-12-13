import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { StepUpResult } from '../../auth/stepUp';
import type { AuthedCall } from '../../auth/tokenManager';
import { PIN_LENGTH } from '../../auth/StepUpPrompt';
import { type MessageKey, t } from '../../i18n';
import { space } from '../../theme';
import { Banner, Heading, HeroIcon, Keypad, PinDots, Screen, Text, toneFor } from '../../ui';

type Step = 'create' | 'confirm';

const REJECTED: Readonly<Record<string, MessageKey>> = {
  repeated: 'setPin.rejected.repeated',
  sequence: 'setPin.rejected.sequence',
  phone_digits: 'setPin.rejected.phone_digits',
};

/** What the screen shows after the server's answer to PUT /auth/pin (exported for tests). */
export function setPinOutcome(result: StepUpResult<null>): 'done' | MessageKey {
  if (result.ok) return 'done';
  if ('stepUp' in result) return result.stepUp === 'cancelled' ? 'setPin.needsCode' : 'setPin.failed';
  if ('offline' in result) return 'common.needsConnection';
  if (!('error' in result)) return 'setPin.failed';
  if (result.error.code === 'pin_already_set') return 'done';
  if (result.error.code === 'pin_rejected') {
    return REJECTED[result.error.reason ?? ''] ?? 'setPin.rejected.other';
  }
  return 'setPin.failed';
}

/**
 * First-time setup: the user must create the SERVER PIN before using the app. It opens the app
 * when biometrics are off or fail (POST /auth/unlock) and confirms sensitive actions. Shown while GET /me says `has_pin: false`; there is no
 * skip. The app only collects the six digits twice and sends them; the server checks the rules
 * (no repeats, no runs, not the phone number's end) and stores only a hash. This is not the
 * phone's screen lock. The PIN is never shown, kept or logged.
 */
export function SetPinScreen({
  setPin,
  runWithStepUp,
  onDone,
}: {
  setPin: (pin: string) => AuthedCall<null>;
  /** Runs the call; the server may ask for a fresh code first (the sign-in counts for 5 min). */
  runWithStepUp: (call: AuthedCall<null>) => Promise<StepUpResult<null>>;
  onDone: () => void;
}) {
  const [step, setStep] = useState<Step>('create');
  const [first, setFirst] = useState('');
  const [entry, setEntry] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(pin: string): Promise<void> {
    setBusy(true);
    try {
      const outcome = setPinOutcome(await runWithStepUp(setPin(pin)));
      if (outcome === 'done') {
        onDone();
        return;
      }
      setError(outcome);
      setStep('create');
    } finally {
      setFirst('');
      setEntry('');
      setBusy(false);
    }
  }

  function press(key: string): void {
    if (busy) return;
    if (key === 'del') {
      setEntry((value) => value.slice(0, -1));
      return;
    }
    const next = (entry + key).slice(0, PIN_LENGTH);
    setEntry(next);
    if (next.length < PIN_LENGTH) return;
    if (step === 'create') {
      setFirst(next);
      setEntry('');
      setError(null);
      setStep('confirm');
    } else if (next !== first) {
      setFirst('');
      setEntry('');
      setError('setPin.mismatch');
      setStep('create');
    } else {
      void submit(next);
    }
  }

  return (
    <Screen testID="set-pin" footer={<Keypad onKey={press} disabled={busy} />}>
      <View style={styles.center}>
        <HeroIcon name="lock-outline" />
        <Heading level="title" align="center">
          {t(step === 'create' ? 'setPin.title.create' : 'setPin.title.confirm')}
        </Heading>
        <Text tone="secondary" align="center">
          {t('setPin.why')}
        </Text>
      </View>
      <PinDots
        count={entry.length}
        total={PIN_LENGTH}
        label={t('stepUp.pinProgress', { count: entry.length, total: PIN_LENGTH })}
        testID="set-pin-dots"
      />
      {error !== null ? <Banner tone={toneFor(error)} message={t(error)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { alignItems: 'center', gap: space.sm } });

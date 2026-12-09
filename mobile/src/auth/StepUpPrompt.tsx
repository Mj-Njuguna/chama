import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { t } from '../i18n';
import { colors, radius, size, space } from '../theme';
import { Banner, Heading, HeroIcon, Icon, Keypad, PinDots, Screen, Text } from '../ui';

/** Server PINs are exactly six digits. */
export const PIN_LENGTH = 6;

/**
 * The SERVER step-up PIN prompt: lock icon, dots and a keypad.
 * It only collects the PIN and hands it to `onSubmit` when the sixth digit is typed; the backend
 * checks it. The app NEVER checks a PIN itself. This is unrelated to
 * local unlock. The PIN is never shown, is cleared after every try and is never stored.
 */
export function StepUpPrompt({
  onSubmit,
  onCancel,
  error,
  reason,
  waiting = false,
  final = false,
}: {
  onSubmit: (pin: string) => Promise<void>;
  onCancel: () => void;
  error?: string;
  /** Why it is asked ("Needed to record a payment"). */
  reason?: string;
  /** A server-given wait is running: typing is disabled. */
  waiting?: boolean;
  /** Typing a PIN cannot help (no PIN set, account frozen): only Cancel is offered. */
  final?: boolean;
}) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(full: string): Promise<void> {
    setBusy(true);
    try {
      await onSubmit(full);
    } finally {
      setPin('');
      setBusy(false);
    }
  }

  function press(key: string): void {
    if (busy || waiting) return;
    if (key === 'del') {
      setPin((p) => p.slice(0, -1));
      return;
    }
    const next = (pin + key).slice(0, PIN_LENGTH);
    setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }

  return (
    <Screen
      testID="step-up"
      {...(final ? {} : { footer: <Keypad onKey={press} disabled={busy || waiting} /> })}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('stepUp.cancel')}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={onCancel}
        style={({ pressed }) => [styles.close, pressed && styles.closePressed]}
      >
        <Icon name="close" color={colors.textPrimary} />
      </Pressable>
      <View style={styles.center}>
        <HeroIcon name="lock-outline" />
        <Heading level="title" align="center">
          {t('stepUp.title')}
        </Heading>
        <Text tone="secondary" align="center">
          {t('step_up_why')}
        </Text>
        {reason !== undefined ? (
          <Text variant="small" tone="secondary" align="center">
            {reason}
          </Text>
        ) : null}
      </View>
      {final ? null : (
        <PinDots
          count={pin.length}
          total={PIN_LENGTH}
          label={t('stepUp.pinProgress', { count: pin.length, total: PIN_LENGTH })}
          testID="step-up-pin"
        />
      )}
      {error !== undefined && error !== '' ? <Banner tone="error" message={error} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: space.sm },
  close: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -space.sm,
    marginTop: -space.md,
  },
  closePressed: { backgroundColor: colors.surface },
});

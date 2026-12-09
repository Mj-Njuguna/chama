import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, type TextInputInstance, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { AuthedResult } from '../../auth/tokenManager';
import { Button, LinkButton, TextField } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { c } from '../app/theme';
import type { Me } from './onboardingApi';

/** The server's rule (PATCH /me): 1 to 50 characters after trimming. */
export const NAME_MAX = 50;

/** Checks the app can make before sending; the server checks again (exported for tests). */
export function nameProblem(raw: string): MessageKey | null {
  const name = raw.trim();
  if (name === '') return 'name.error.required';
  if (name.length > NAME_MAX) return 'name.error.tooLong';
  return null;
}

/** What the screen shows after the server's answer to PATCH /me (exported for tests). */
export function nameOutcome(result: AuthedResult<Me>): 'done' | 'field' | MessageKey {
  if (result.ok) return 'done';
  if ('offline' in result) return 'common.needsConnection';
  if ('error' in result && result.error.code === 'validation_error') return 'field';
  return 'name.failed';
}

/**
 * Asked once after consent, for new accounts and for existing ones without a name. There is no
 * skip: chama officials and statements need a name. The default is the name an official entered
 * on the roster (`suggested_name` from GET /me), if any.
 */
export function NameScreen({
  suggested,
  setName,
  onMe,
  title = 'name.title',
  onCancel,
}: {
  suggested: string | null;
  setName: (displayName: string) => Promise<AuthedResult<Me>>;
  /** The updated /me body: the session moves to the next setup step. */
  onMe: (me: Me) => void;
  /** "Change your name" when reached from the profile. */
  title?: MessageKey;
  /** Only when changing an existing name; the first time there is no way past it. */
  onCancel?: () => void;
}) {
  const [value, setValue] = useState(suggested ?? '');
  const [fieldError, setFieldError] = useState<MessageKey | null>(null);
  const [message, setMessage] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<TextInputInstance>(null);

  function invalid(key: MessageKey): void {
    setFieldError(key);
    input.current?.focus(); // focus goes to the field that needs fixing
  }

  async function save(): Promise<void> {
    setMessage(null);
    const problem = nameProblem(value);
    if (problem !== null) {
      invalid(problem);
      return;
    }
    setFieldError(null);
    setBusy(true);
    try {
      const result = await setName(value.trim());
      const outcome = nameOutcome(result);
      if (outcome === 'done' && result.ok) {
        onMe(result.data);
        return;
      }
      if (outcome === 'field') {
        invalid('name.error.invalid');
        return;
      }
      setMessage(outcome === 'done' ? 'name.failed' : outcome);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} testID="name-step">
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        <View style={styles.content}>
          <Text accessibilityRole="header" style={styles.title}>
            {t(title)}
          </Text>
          <Text style={styles.why}>{t('name.why')}</Text>
          <TextField
            label={t('name.label')}
            hint={t('name.hint')}
            value={value}
            onChangeText={(text) => {
              setValue(text);
              if (fieldError !== null) setFieldError(null);
            }}
            maxLength={NAME_MAX + 10}
            testID="name-input"
            inputRef={input}
            {...(fieldError === null ? {} : { error: t(fieldError) })}
          />
          {message !== null ? (
            <Text accessibilityLiveRegion="polite" style={styles.error} testID="name-message">
              {t(message)}
            </Text>
          ) : null}
        </View>
        <View style={styles.footer}>
          <Button label={t('name.save')} onPress={() => void save()} busy={busy} />
          {onCancel !== undefined ? (
            <LinkButton label={t('common.cancel')} onPress={onCancel} disabled={busy} />
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.white },
  flex: { flex: 1 },
  content: { flex: 1, paddingHorizontal: 24, paddingTop: 56, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', color: c.ink },
  why: { fontSize: 16, lineHeight: 23, color: c.muted, marginTop: -8 },
  error: { fontSize: 15, lineHeight: 21, color: c.red },
  footer: { paddingHorizontal: 24, paddingBottom: 16 },
});

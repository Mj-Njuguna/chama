import { type Ref, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, type TextInputInstance, View } from 'react-native';

import { borderWidth, colors, iconSize, radius, size, space, type } from '../theme';
import { Icon, type IconName, MAX_FONT_SCALE, Text } from './Text';

/**
 * A field's error: an alert icon and the message in normal text colour (never red text). The
 * input's edge also turns Signal Red, so the error is shown by icon, words and edge together.
 */
export function FieldError({ message, testID }: { message: string; testID?: string }) {
  return (
    <View style={styles.errorRow} accessibilityLiveRegion="polite" testID={testID}>
      <Icon name="error-outline" color={colors.danger} />
      <Text variant="small" style={styles.errorText}>
        {message}
      </Text>
    </View>
  );
}

type FieldProps = {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  hint?: string;
  error?: string;
  keyboardType?: 'default' | 'phone-pad' | 'number-pad';
  maxLength?: number;
  testID?: string;
  autoComplete?: 'tel' | 'sms-otp' | 'name' | 'off';
  /** Hides what is typed. */
  secure?: boolean;
  /** Lets a form move focus to this field (the first invalid one after a failed submit). */
  inputRef?: Ref<TextInputInstance>;
  /** Decorative icon at the start of the input. */
  leadingIcon?: IconName;
};

/** Labelled single-line input with hint and error. The label is also the accessible name. */
export function TextField({
  label,
  value,
  onChangeText,
  hint,
  error,
  keyboardType = 'default',
  maxLength,
  testID,
  autoComplete,
  secure = false,
  inputRef,
  leadingIcon,
}: FieldProps) {
  const [focused, setFocused] = useState(false);
  const invalid = error !== undefined;
  return (
    <View style={styles.field}>
      <Text variant="bodyStrong">{label}</Text>
      <View style={[styles.box, focused && styles.boxFocused, invalid && styles.boxError]}>
        {leadingIcon !== undefined ? (
          <Icon name={leadingIcon} size={iconSize.sm} color={colors.textSecondary} />
        ) : null}
        <TextInput
          ref={inputRef}
          accessibilityLabel={label}
          accessibilityHint={invalid ? error : hint}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          keyboardType={keyboardType}
          maxLength={maxLength}
          autoComplete={autoComplete}
          secureTextEntry={secure}
          testID={testID}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          cursorColor={colors.textPrimary}
          selectionColor={colors.textSecondary}
          placeholderTextColor={colors.textSecondary}
          style={[styles.input, keyboardType !== 'default' && type.entry]}
        />
      </View>
      {hint !== undefined && !invalid ? (
        <Text variant="small" tone="secondary">
          {hint}
        </Text>
      ) : null}
      {invalid ? <FieldError message={error} /> : null}
    </View>
  );
}

/** Phone number entry: the phone keypad, a phone icon and wide digits. Same rules as TextField. */
export function PhoneField(props: Omit<FieldProps, 'keyboardType' | 'autoComplete' | 'leadingIcon'>) {
  return <TextField {...props} keyboardType="phone-pad" autoComplete="tel" leadingIcon="phone" />;
}

/**
 * One-time code entry: six boxes drawn over a single real text input, so paste, SMS autofill and
 * screen readers work as with any field. Tapping the boxes focuses the input.
 */
export function CodeField({
  label,
  value,
  onChangeText,
  length = 6,
  error,
  testID,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  length?: number;
  error?: string;
  testID?: string;
}) {
  const input = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);
  const invalid = error !== undefined;
  const active = Math.min(value.length, length - 1);
  return (
    <View style={styles.field}>
      <Text variant="bodyStrong">{label}</Text>
      <Pressable
        onPress={() => input.current?.focus()}
        accessible={false}
        importantForAccessibility="no"
        style={styles.codeRow}
      >
        {Array.from({ length }, (_, i) => {
          const digit = value[i] ?? '';
          return (
            <View
              key={i}
              style={[
                styles.codeBox,
                digit !== '' && styles.codeBoxFilled,
                focused && i === active && styles.boxFocused,
                invalid && styles.boxError,
              ]}
            >
              <Text variant="figure" align="center">
                {digit}
              </Text>
            </View>
          );
        })}
        <TextInput
          ref={input}
          accessibilityLabel={label}
          accessibilityHint={error}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          keyboardType="number-pad"
          autoComplete="sms-otp"
          textContentType="oneTimeCode"
          maxLength={length}
          caretHidden
          testID={testID}
          style={styles.codeInput}
        />
      </Pressable>
      {invalid ? <FieldError message={error} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs },
  box: {
    minHeight: size.control,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: borderWidth.strong,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  boxFocused: { borderColor: colors.focus },
  boxError: { borderColor: colors.danger },
  input: {
    ...type.body,
    flex: 1,
    paddingVertical: space.sm,
    color: colors.textPrimary,
  },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs },
  errorText: { flex: 1, paddingTop: space.xxs / 2 },
  codeRow: { flexDirection: 'row', gap: space.xs },
  codeBox: {
    flex: 1,
    minHeight: size.control + space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: borderWidth.strong,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  codeBoxFilled: { borderColor: colors.textPrimary },
  codeInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    color: 'transparent',
    backgroundColor: 'transparent',
  },
});

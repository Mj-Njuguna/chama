import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { borderWidth, colors, iconSize, radius, size, space } from '../theme';
import { Icon, type IconName, Text } from './Text';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive';

/**
 * - primary: the one main action of a screen (filled ember red, brand-white label).
 * - secondary: an alternative action (outlined).
 * - quiet: low-emphasis actions such as Back, Not now (underlined text).
 * - destructive: an action that removes or ends something (Signal Red outline plus an icon,
 *   never a red fill, so it cannot be mistaken for the primary action).
 *
 * `busy` shows a spinner but keeps the label for screen readers; busy and disabled buttons
 * ignore presses.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  busy = false,
  icon,
  testID,
  style,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  icon?: IconName;
  testID?: string;
  style?: ViewStyle;
}) {
  const [focused, setFocused] = useState(false);
  const inactive = disabled || busy;
  const filled = variant === 'primary';
  const labelColor = disabled ? colors.textDisabled : filled ? colors.onPrimary : colors.textPrimary;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        styles[variant],
        pressed && !inactive && (filled ? styles.primaryPressed : styles.pressed),
        disabled && variant !== 'quiet' && styles.disabled,
        focused && styles.focused,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={labelColor} testID={testID === undefined ? undefined : `${testID}-busy`} />
      ) : (
        <View style={styles.row}>
          {icon !== undefined ? (
            <Icon
              name={icon}
              size={iconSize.md}
              color={variant === 'destructive' && !disabled ? colors.danger : labelColor}
            />
          ) : null}
          <Text
            variant="label"
            align="center"
            style={{
              color: labelColor,
              ...(variant === 'quiet' && !disabled ? styles.underline : {}),
            }}
          >
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: size.control,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexShrink: 1 },
  primary: { backgroundColor: colors.primary },
  primaryPressed: { backgroundColor: colors.primaryPressed },
  secondary: { borderWidth: borderWidth.strong, borderColor: colors.borderStrong },
  quiet: { minHeight: size.touch },
  destructive: { borderWidth: borderWidth.strong, borderColor: colors.danger },
  pressed: { backgroundColor: colors.surface },
  disabled: { backgroundColor: colors.surfaceRaised, borderColor: colors.surfaceRaised },
  focused: {
    outlineColor: colors.focus,
    outlineWidth: size.focusRing,
    outlineOffset: size.focusGap,
    outlineStyle: 'solid',
  },
  underline: { textDecorationLine: 'underline' },
});

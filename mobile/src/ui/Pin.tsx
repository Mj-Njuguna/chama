import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { t } from '../i18n';
import { borderWidth, colors, radius, size, space } from '../theme';
import { Icon, Text } from './Text';

/**
 * PIN progress: filled and empty dots. Screen readers hear "n of 6 digits entered" (the label is
 * passed in, already translated); the digits themselves are never shown or announced.
 */
export function PinDots({
  count,
  total,
  label,
  testID,
}: {
  count: number;
  total: number;
  label: string;
  testID?: string;
}) {
  return (
    <View style={styles.dots} accessible accessibilityLabel={label} testID={testID}>
      {Array.from({ length: total }, (_, i) => (
        <View key={i} style={[styles.dot, i < count && styles.dotOn]} />
      ))}
    </View>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const;

/** 3 x 4 number pad for PINs. `extraKey` replaces the empty bottom-left key. */
export function Keypad({
  onKey,
  extraKey,
  disabled = false,
  style,
}: {
  onKey: (key: string) => void;
  extraKey?: string;
  disabled?: boolean;
  style?: ViewStyle;
}) {
  return (
    <View style={[styles.keypad, style]}>
      {KEYS.map((key, i) => {
        const label = key === '' ? (extraKey ?? '') : key;
        if (label === '') return <View key={`blank-${i}`} style={styles.blank} />;
        const isDelete = label === 'del';
        return (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={isDelete ? t('common.delete') : label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => onKey(label)}
            style={({ pressed }) => [
              styles.key,
              isDelete && styles.keyQuiet,
              pressed && styles.keyPressed,
              disabled && styles.keyDisabled,
            ]}
          >
            {isDelete ? (
              <Icon name="backspace" color={colors.textPrimary} />
            ) : (
              <Text variant="figure" align="center">
                {label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: 'row', gap: space.md, justifyContent: 'center' },
  dot: {
    width: size.pinDot,
    height: size.pinDot,
    borderRadius: radius.pill,
    borderWidth: borderWidth.strong,
    borderColor: colors.borderStrong,
  },
  dotOn: { backgroundColor: colors.textPrimary, borderColor: colors.textPrimary },
  keypad: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
    paddingHorizontal: space.md,
    maxWidth: size.maxContent,
    alignSelf: 'center',
    width: '100%',
  },
  key: {
    flexBasis: '30%',
    flexGrow: 1,
    minHeight: size.key,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyQuiet: { backgroundColor: colors.background },
  keyPressed: { backgroundColor: colors.border },
  keyDisabled: { opacity: 0.6 },
  blank: { flexBasis: '30%', flexGrow: 1, minHeight: size.key },
});

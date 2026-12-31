import { Pressable, StyleSheet, View } from 'react-native';

import { borderWidth, colors, radius, size, space } from '../../theme';
import { Icon, Text } from '../../ui';

export type PickOption = { readonly key: string; readonly label: string; readonly note?: string };

/**
 * A single-choice list (members), each row a large touch target. The chosen row has a strong
 * white edge, bold text and a check mark, so the choice never depends on colour.
 */
export function OptionList({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly PickOption[];
  value: string | null;
  onChange: (key: string) => void;
  label: string;
}) {
  return (
    <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text variant="bodyStrong">{label}</Text>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.note === undefined ? o.label : `${o.label}, ${o.note}`}
            onPress={() => onChange(o.key)}
            style={({ pressed }) => [styles.option, on && styles.optionOn, pressed && styles.optionPressed]}
            testID={`option-${o.key}`}
          >
            <View style={styles.text}>
              <Text variant={on ? 'bodyStrong' : 'body'}>{o.label}</Text>
              {o.note !== undefined ? (
                <Text variant="small" tone="secondary">
                  {o.note}
                </Text>
              ) : null}
            </View>
            {on ? <Icon name="check" color={colors.textPrimary} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.xs },
  option: {
    minHeight: size.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: borderWidth.hairline,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  optionOn: {
    borderWidth: borderWidth.strong,
    borderColor: colors.textPrimary,
    backgroundColor: colors.surfaceRaised,
  },
  optionPressed: { backgroundColor: colors.surfaceRaised },
  text: { flex: 1, minWidth: 0, gap: space.xxs / 2 },
});

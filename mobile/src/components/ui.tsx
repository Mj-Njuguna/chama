import type { ReactNode, Ref } from 'react';
import { Pressable, StyleSheet, type TextInputInstance, View } from 'react-native';

import { borderWidth, colors as tokens, radius, size, space } from '../theme';
import { legacyUi } from '../theme/legacy';
import * as ui from '../ui';

/**
 * The first shared primitives, kept with their original props so the M3 screens need no change.
 * Each one now draws with the design-system component in src/ui; new code uses src/ui directly.
 * Text passed in must already be translated.
 */

export const colors = legacyUi;

export function Screen({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <ui.Screen centered {...(testID === undefined ? {} : { testID })}>
      {children}
    </ui.Screen>
  );
}

export function Title({ children }: { children: string }) {
  return <ui.Heading level="title">{children}</ui.Heading>;
}

/** `danger` is shown as an error banner (icon and words), never as red text. */
export function Body({
  children,
  tone = 'normal',
}: {
  children: string;
  tone?: 'normal' | 'muted' | 'danger';
}) {
  if (tone === 'danger') return <ui.Banner tone="error" message={children} />;
  return <ui.Text tone={tone === 'muted' ? 'secondary' : 'primary'}>{children}</ui.Text>;
}

export function Button({
  label,
  onPress,
  disabled = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return <ui.Button label={label} onPress={onPress} disabled={disabled} busy={busy} />;
}

export function TextField(props: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  hint?: string;
  error?: string;
  keyboardType?: 'default' | 'phone-pad' | 'number-pad';
  maxLength?: number;
  testID?: string;
  autoComplete?: 'tel' | 'sms-otp' | 'off';
  /** Hides what is typed (the server PIN). */
  secure?: boolean;
  /** Lets a form move focus to this field (the first invalid one after a failed submit). */
  inputRef?: Ref<TextInputInstance>;
}) {
  return <ui.TextField {...props} />;
}

export function LinkButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return <ui.Button variant="quiet" label={label} onPress={onPress} disabled={disabled} />;
}

/** Two or more mutually exclusive options (e.g. official view / my view). */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            onPress={() => onChange(o.key)}
            style={[styles.segment, on && styles.segmentOn]}
          >
            <ui.Text variant={on ? 'bodyStrong' : 'body'} tone={on ? 'primary' : 'secondary'} align="center">
              {o.label}
            </ui.Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Loading({ label }: { label: string }) {
  return <ui.Loading label={label} />;
}

const styles = StyleSheet.create({
  segmented: {
    flexDirection: 'row',
    backgroundColor: legacyUi.segmentTrack,
    borderRadius: radius.md,
    padding: space.xxs,
    gap: space.xxs,
  },
  segment: {
    flex: 1,
    minHeight: size.touch - space.xs,
    paddingVertical: space.xxs,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentOn: {
    backgroundColor: legacyUi.segmentOn,
    borderWidth: borderWidth.hairline,
    borderColor: tokens.borderStrong,
  },
});

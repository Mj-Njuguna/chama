import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import type { ComponentProps, ReactNode } from 'react';
import { Text as RNText, type TextProps, type TextStyle } from 'react-native';

import { colors, iconSize, type TypeName, type } from '../theme';

/** Text scales with the phone's font size up to 200%; layouts must grow, never clip. */
export const MAX_FONT_SCALE = 2;

type Tone = 'primary' | 'secondary';

/** Text in one of the type-scale styles. Strings passed in must already be translated. */
export function Text({
  variant = 'body',
  tone = 'primary',
  align,
  style,
  children,
  ...rest
}: Omit<TextProps, 'style'> & {
  variant?: TypeName;
  tone?: Tone;
  align?: TextStyle['textAlign'];
  style?: TextStyle;
  children: ReactNode;
}) {
  return (
    <RNText
      maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={[
        type[variant],
        { color: tone === 'primary' ? colors.textPrimary : colors.textSecondary },
        align !== undefined && { textAlign: align },
        style,
      ]}
      {...rest}
    >
      {children}
    </RNText>
  );
}

/** A screen or section title, announced as a header. */
export function Heading({
  children,
  level = 'title',
  align,
}: {
  children: string;
  level?: 'display' | 'title' | 'heading';
  align?: TextStyle['textAlign'];
}) {
  return (
    <Text variant={level} accessibilityRole="header" {...(align === undefined ? {} : { align })}>
      {children}
    </Text>
  );
}

export type IconName = ComponentProps<typeof MaterialIcons>['name'];

/**
 * Material icon. Always decorative: the meaning is in the text next to it, so screen readers skip
 * it. Red icons must be 24dp or larger (Signal Red is 3:1 only as a mark).
 */
export function Icon({
  name,
  size = iconSize.md,
  color = colors.textPrimary,
  testID,
}: {
  name: IconName;
  size?: number;
  color?: string;
  testID?: string;
}) {
  return (
    <MaterialIcons
      name={name}
      size={size}
      color={color}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      allowFontScaling={false}
      {...(testID === undefined ? {} : { testID })}
    />
  );
}

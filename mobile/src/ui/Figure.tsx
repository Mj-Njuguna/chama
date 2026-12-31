import type { ReactNode } from 'react';
import { Pressable, StyleSheet, type TextStyle, View } from 'react-native';

import { t } from '../i18n';
import { borderWidth, colors, iconSize, radius, size, space, type TypeName } from '../theme';
import { useFigurePrivacy, useFiguresHidden } from './figurePrivacy';
import { Icon, Text } from './Text';

/** Blur strength of a hidden figure, by text style (about 60% of the font size). */
const BLUR: Partial<Record<TypeName, number>> = { hero: 20, figure: 14, title: 14, heading: 11 };
const DEFAULT_BLUR = 10;

function hiddenStyle(variant: TypeName): TextStyle {
  return {
    color: colors.hiddenFigure,
    textShadowColor: colors.hiddenFigureBlur,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: BLUR[variant] ?? DEFAULT_BLUR,
  };
}

/**
 * A money figure that follows the eye toggle. `value` is already formatted (lib/money). When
 * hidden, a fixed placeholder is drawn blurred instead, so no digit (not even the number of
 * digits) is on screen or in the accessibility tree; screen readers hear "{label}: Amount hidden".
 */
export function Figure({
  value,
  label,
  variant = 'bodyStrong',
  testID,
}: {
  value: string;
  /** What the figure is ("My savings"): part of the screen-reader name. */
  label: string;
  variant?: TypeName;
  testID?: string;
}) {
  const hidden = useFiguresHidden();
  return (
    <Text
      variant={variant}
      style={hidden ? hiddenStyle(variant) : styles.digits}
      accessibilityLabel={`${label}: ${hidden ? t('figure.hidden') : value}`}
      {...(testID === undefined ? {} : { testID })}
    >
      {hidden ? t('figure.placeholder') : value}
    </Text>
  );
}

/**
 * The eye button. Figures showing: a crossed-out eye ("hide"). Figures hidden: a plain eye
 * ("show"). One setting for the whole app (D-UI-07).
 */
export function FigureToggle({ testID = 'figure-toggle' }: { testID?: string }) {
  const hidden = useFigurePrivacy((s) => s.hidden);
  const toggle = useFigurePrivacy((s) => s.toggle);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hidden ? t('figure.show') : t('figure.hide')}
      onPress={toggle}
      testID={testID}
      style={({ pressed }) => [styles.eye, pressed && styles.eyePressed]}
    >
      <Icon name={hidden ? 'visibility' : 'visibility-off'} color={colors.textSecondary} />
    </Pressable>
  );
}

/**
 * The main figure of a screen: a small label, the figure in the hero style with the eye toggle
 * beside it, then optional content (mini figures, a progress bar). `aside` sits at the end of the
 * label row (a StatusPill). A soft ember glow in the corner is decoration only.
 */
export function MoneyHero({
  label,
  value,
  aside,
  children,
  testID,
}: {
  label: string;
  value: string;
  aside?: ReactNode;
  children?: ReactNode;
  testID?: string;
}) {
  return (
    <View style={styles.hero} testID={testID}>
      <View style={styles.glow} pointerEvents="none" importantForAccessibility="no-hide-descendants" />
      <View style={styles.labelRow}>
        <View style={styles.grow}>
          <Text variant="small" tone="secondary">
            {label}
          </Text>
        </View>
        {aside ?? null}
      </View>
      <View style={styles.valueRow}>
        <View style={styles.grow}>
          <Figure
            value={value}
            label={label}
            variant="hero"
            {...(testID === undefined ? {} : { testID: `${testID}-value` })}
          />
        </View>
        <FigureToggle />
      </View>
      {children !== undefined ? <View style={styles.extra}>{children}</View> : null}
    </View>
  );
}

/**
 * A smaller figure inside a hero card (loan balance under savings): icon, label, figure that
 * follows the eye toggle, and a chevron when it opens something.
 */
export function MiniFigure({
  label,
  value,
  icon,
  onPress,
  testID,
}: {
  label: string;
  value: string;
  icon?: Parameters<typeof Icon>[0]['name'];
  onPress?: () => void;
  testID?: string;
}) {
  const hidden = useFiguresHidden();
  const content = (
    <>
      {icon !== undefined ? <Icon name={icon} size={iconSize.sm} color={colors.textSecondary} /> : null}
      <View style={styles.grow}>
        <Text variant="small" tone="secondary">
          {label}
        </Text>
        <Figure value={value} label={label} />
      </View>
      {onPress !== undefined ? <Icon name="chevron-right" color={colors.textSecondary} /> : null}
    </>
  );
  if (onPress === undefined) {
    return (
      <View style={styles.mini} testID={testID}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${hidden ? t('figure.hidden') : value}`}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.mini, pressed && styles.miniPressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  digits: { fontVariant: ['tabular-nums'] },
  grow: { flex: 1, minWidth: 0 },
  hero: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: colors.border,
    padding: space.lg,
    overflow: 'hidden',
  },
  glow: {
    position: 'absolute',
    top: -space.xl,
    right: -space.xl,
    width: space.xxl,
    height: space.xxl,
    borderRadius: radius.pill,
    // Filled too: Android draws a box shadow only outside the shape, leaving a hole otherwise.
    backgroundColor: colors.heroGlow,
    boxShadow: [{ offsetX: 0, offsetY: 0, blurRadius: 72, spreadDistance: 40, color: colors.heroGlow }],
  },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  valueRow: { flexDirection: 'row', alignItems: 'center', gap: space.xxs, marginTop: space.xxs },
  extra: { marginTop: space.md, gap: space.sm },
  eye: {
    width: size.touch,
    height: size.touch,
    marginRight: -space.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyePressed: { backgroundColor: colors.surfaceRaised },
  mini: {
    minHeight: size.touch + space.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.backgroundSunken,
  },
  miniPressed: { backgroundColor: colors.surfaceRaised },
});

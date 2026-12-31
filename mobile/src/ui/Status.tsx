import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { t } from '../i18n';
import { borderWidth, colors, iconSize, radius, size, space, useReducedMotion } from '../theme';
import { Icon, type IconName, Text } from './Text';

export type PillTone = 'success' | 'warning' | 'info' | 'neutral' | 'danger';

const PILL: Readonly<Record<PillTone, { icon: IconName; color: string }>> = {
  success: { icon: 'check-circle', color: colors.success },
  warning: { icon: 'schedule', color: colors.warning },
  info: { icon: 'info-outline', color: colors.info },
  neutral: { icon: 'remove-circle-outline', color: colors.textSecondary },
  danger: { icon: 'error-outline', color: colors.danger },
};

/**
 * A status in words with an icon (never colour alone). Danger is an outline with a 24dp red icon
 * (red marks need 24dp and never sit on surfaceRaised); the others are a raised pill with a 20dp
 * icon in the tone colour. Words are always the normal text colour.
 */
export function StatusPill({
  tone,
  label,
  icon,
  testID,
}: {
  tone: PillTone;
  label: string;
  /** Overrides the tone's default icon. */
  icon?: IconName;
  testID?: string;
}) {
  const spec = PILL[tone];
  const danger = tone === 'danger';
  return (
    <View
      style={[styles.pill, danger ? styles.pillDanger : styles.pillRaised]}
      accessible
      accessibilityLabel={label}
      testID={testID}
    >
      <Icon name={icon ?? spec.icon} size={danger ? iconSize.md : iconSize.sm} color={spec.color} />
      <Text variant="small" style={styles.pillText}>
        {label}
      </Text>
    </View>
  );
}

/** A count on a light pill with a dark number (8.85:1), e.g. pending approvals. */
export function CountBadge({ count, label, testID }: { count: number; label: string; testID?: string }) {
  return (
    <View style={styles.badge} accessible accessibilityLabel={label} testID={testID}>
      <Text variant="small" style={styles.badgeText} maxFontSizeMultiplier={1.5}>
        {String(count)}
      </Text>
    </View>
  );
}

/** A server-computed percentage (0-100); the app never computes it. */
export function ProgressBar({ percent, label, testID }: { percent: number; label: string; testID?: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: clamped }}
      style={styles.track}
      testID={testID}
    >
      <View style={[styles.fill, { width: `${clamped}%` }]} />
    </View>
  );
}

export type TimelineStatus = 'done' | 'current' | 'pending' | 'rejected';

export type TimelineStep = {
  readonly key: string;
  readonly title: string;
  /** Who and when ("Thu 4 Dec · Joseph Kamau"), already formatted. */
  readonly detail?: string;
  readonly status: TimelineStatus;
};

/**
 * Steps as a vertical timeline (loan approvals). Each status has its own shape: done is a filled
 * dot with a check, current a ring with a dot, pending an empty ring, rejected a red ring with a
 * cross. Each step is read as one sentence with its status in words.
 */
export function Timeline({ steps, testID }: { steps: readonly TimelineStep[]; testID?: string }) {
  return (
    <View testID={testID}>
      {steps.map((step, i) => {
        const last = i === steps.length - 1;
        const words = t(`timeline.${step.status}`);
        return (
          <View
            key={step.key}
            style={styles.step}
            accessible
            accessibilityLabel={[step.title, words, step.detail].filter(Boolean).join('. ')}
            testID={testID === undefined ? undefined : `${testID}-${step.key}`}
          >
            <View style={styles.rail}>
              <StepDot status={step.status} />
              {last ? null : (
                <View style={[styles.line, step.status === 'done' ? styles.lineDone : styles.linePending]} />
              )}
            </View>
            <View style={[styles.stepText, !last && styles.stepGap]}>
              <Text variant="bodyStrong">{step.title}</Text>
              {step.detail !== undefined ? (
                <Text variant="small" tone="secondary">
                  {step.detail}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function StepDot({ status }: { status: TimelineStatus }) {
  switch (status) {
    case 'done':
      return (
        <View style={[styles.dot, styles.dotDone]}>
          <Icon name="check" size={iconSize.sm} color={colors.surface} />
        </View>
      );
    case 'current':
      return (
        <View style={[styles.dot, styles.dotRing]}>
          <View style={styles.dotInner} />
        </View>
      );
    case 'rejected':
      return (
        <View style={[styles.dot, styles.dotRejected]}>
          <Icon name="close" size={iconSize.md} color={colors.danger} />
        </View>
      );
    default:
      return <View style={[styles.dot, styles.dotPending]} />;
  }
}

/**
 * The success moment (D-UI-05): a green disc with a check that pops in and a ring that spreads
 * once. Decorative (the screen's title says what happened); nothing waits on it; no motion when
 * the phone asks for reduced motion.
 */
export function SuccessMark({ testID }: { testID?: string }) {
  const reduced = useReducedMotion();
  const [pop] = useState(() => new Animated.Value(reduced ? 1 : 0));
  const [ring] = useState(() => new Animated.Value(reduced ? 1 : 0));
  useEffect(() => {
    if (reduced) return;
    Animated.parallel([
      Animated.timing(pop, {
        toValue: 1,
        duration: 280,
        easing: Easing.out(Easing.back(1.6)),
        useNativeDriver: true,
      }),
      Animated.timing(ring, { toValue: 1, duration: 700, delay: 160, useNativeDriver: true }),
    ]).start();
  }, [pop, ring, reduced]);
  return (
    <View style={styles.mark} importantForAccessibility="no-hide-descendants" testID={testID}>
      <View style={styles.halo} />
      {reduced ? null : (
        <Animated.View
          style={[
            styles.ring,
            {
              opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
              transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1.45] }) }],
            },
          ]}
        />
      )}
      <Animated.View
        style={[
          styles.disc,
          {
            opacity: pop.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] }),
            transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }],
          },
        ]}
      >
        <Icon name="check" size={iconSize.xl} color={colors.background} />
      </Animated.View>
    </View>
  );
}

const DOT = space.xl;
const MARK = size.mark;
const DISC = size.markDisc;

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: space.xxs + space.xxs / 2,
    minHeight: space.xl,
    borderRadius: radius.pill,
  },
  pillRaised: {
    backgroundColor: colors.surfaceRaised,
    paddingVertical: space.xxs,
    paddingLeft: space.xs,
    paddingRight: space.sm,
  },
  pillDanger: {
    borderWidth: borderWidth.strong,
    borderColor: colors.danger,
    paddingVertical: space.xxs / 2,
    paddingLeft: space.xxs,
    paddingRight: space.sm - borderWidth.strong,
  },
  pillText: { fontWeight: '700' },
  badge: {
    minWidth: size.badge,
    minHeight: size.badge,
    paddingHorizontal: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.textPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: colors.background, fontWeight: '700' },
  track: {
    height: space.xs,
    borderRadius: radius.pill,
    backgroundColor: colors.backgroundSunken,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: radius.pill, backgroundColor: colors.textPrimary },
  step: { flexDirection: 'row', gap: space.sm },
  rail: { width: DOT, alignItems: 'center' },
  line: { flex: 1, width: borderWidth.strong, marginVertical: space.xxs / 2 },
  lineDone: { backgroundColor: colors.textPrimary },
  linePending: { backgroundColor: colors.borderStrong },
  stepText: { flex: 1, paddingTop: space.xxs / 2 },
  stepGap: { paddingBottom: space.md + space.xxs },
  dot: { width: DOT, height: DOT, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  dotDone: { backgroundColor: colors.textPrimary },
  dotRing: { borderWidth: borderWidth.strong, borderColor: colors.textPrimary },
  dotInner: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: colors.textPrimary,
  },
  dotPending: { borderWidth: borderWidth.strong, borderColor: colors.borderStrong },
  dotRejected: { borderWidth: borderWidth.strong, borderColor: colors.danger },
  mark: { width: MARK, height: MARK, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  halo: {
    position: 'absolute',
    width: MARK,
    height: MARK,
    borderRadius: radius.pill,
    backgroundColor: colors.successHalo,
  },
  ring: {
    position: 'absolute',
    width: MARK - space.lg,
    height: MARK - space.lg,
    borderRadius: radius.pill,
    borderWidth: borderWidth.strong,
    borderColor: colors.success,
  },
  disc: {
    width: DISC,
    height: DISC,
    borderRadius: radius.pill,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

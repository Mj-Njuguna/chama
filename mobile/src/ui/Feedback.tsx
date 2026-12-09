import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, Animated, Modal, StyleSheet, View } from 'react-native';

import {
  borderWidth,
  colors,
  duration,
  iconSize,
  motionMs,
  radius,
  size,
  space,
  useReducedMotion,
} from '../theme';
import { Button } from './Button';
import { Heading, Icon, type IconName, Text } from './Text';

export type BannerTone = 'error' | 'info' | 'success' | 'warning' | 'offline';

const TONE: Readonly<Record<BannerTone, { icon: IconName; color: string }>> = {
  error: { icon: 'error-outline', color: colors.danger },
  info: { icon: 'info-outline', color: colors.info },
  success: { icon: 'check-circle-outline', color: colors.success },
  warning: { icon: 'warning-amber', color: colors.warning },
  offline: { icon: 'cloud-off', color: colors.offline },
};

/** Fades content in (skipped when the phone asks for reduced motion). Never delays input. */
function FadeIn({ children, style }: { children: ReactNode; style?: object }) {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(reduced ? 1 : 0));
  useEffect(() => {
    Animated.timing(opacity, {
      toValue: 1,
      duration: motionMs(duration.base, reduced),
      useNativeDriver: true,
    }).start();
  }, [opacity, reduced]);
  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>;
}

/**
 * A status message. Every tone has its own icon and an outlined edge; the words are always in
 * the normal text colour, so nothing depends on colour alone and error red (outline + icon) is
 * never confused with the brand red of filled buttons. Errors are announced as alerts.
 */
export function Banner({
  tone,
  message,
  title,
  action,
  testID,
}: {
  tone: BannerTone;
  message: string;
  title?: string;
  /** An optional action inside the banner (e.g. Try again). */
  action?: { label: string; onPress: () => void };
  testID?: string;
}) {
  const { icon, color } = TONE[tone];
  return (
    <FadeIn style={[styles.banner, { borderColor: color }]}>
      <View
        style={styles.bannerRow}
        accessible
        accessibilityRole={tone === 'error' ? 'alert' : 'text'}
        accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'}
        testID={testID}
      >
        <Icon name={icon} color={color} size={iconSize.md} testID={`banner-icon-${tone}`} />
        <View style={styles.bannerText}>
          {title !== undefined ? <Text variant="bodyStrong">{title}</Text> : null}
          <Text variant="body">{message}</Text>
        </View>
      </View>
      {action !== undefined ? (
        <Button variant="secondary" label={action.label} onPress={action.onPress} />
      ) : null}
    </FadeIn>
  );
}

/** A grouped block on the surface colour. */
export function Card({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={styles.card} testID={testID}>
      {children}
    </View>
  );
}

/** Centered spinner for whole-screen waits; the label is read by screen readers. */
export function Loading({ label }: { label: string }) {
  return (
    <View style={styles.centered} accessible accessibilityLabel={label} accessibilityRole="progressbar">
      <ActivityIndicator size="large" color={colors.textPrimary} />
    </View>
  );
}

/**
 * Grey placeholder blocks while a list loads. A slow pulse unless reduced motion is on.
 * Hidden from screen readers; pair it with a `Loading` label or `accessibilityLabel` above.
 */
export function Skeleton({ lines = 3, label }: { lines?: number; label: string }) {
  const reduced = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (reduced) return;
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.5, duration: duration.base * 4, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: duration.base * 4, useNativeDriver: true }),
      ]),
    );
    pulse.start();
    return () => pulse.stop();
  }, [opacity, reduced]);
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="progressbar" testID="skeleton">
      <Animated.View style={[styles.skeleton, { opacity }]} importantForAccessibility="no-hide-descendants">
        {Array.from({ length: lines }, (_, i) => (
          <View key={i} style={styles.skeletonCard}>
            <View style={[styles.skeletonLine, styles.skeletonWide]} />
            <View style={styles.skeletonLine} />
          </View>
        ))}
      </Animated.View>
    </View>
  );
}

/** Nothing to show: an icon, a short title or sentence, and optionally one action. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  testID,
}: {
  icon: IconName;
  title?: string;
  body: string;
  action?: { label: string; onPress: () => void };
  testID?: string;
}) {
  return (
    <View style={styles.empty} testID={testID}>
      <View style={styles.emptyIcon}>
        <Icon name={icon} size={iconSize.lg} color={colors.textSecondary} />
      </View>
      {title !== undefined ? (
        <Heading level="heading" align="center">
          {title}
        </Heading>
      ) : null}
      <Text tone="secondary" align="center">
        {body}
      </Text>
      {action !== undefined ? (
        <Button variant="secondary" label={action.label} onPress={action.onPress} />
      ) : null}
    </View>
  );
}

/**
 * A confirmation over the current screen. The confirm action can be primary or destructive;
 * the cancel action is quiet. Android back closes it like Cancel.
 */
export function Dialog({
  visible,
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  destructive = false,
  busy = false,
  children,
  testID,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  destructive?: boolean;
  busy?: boolean;
  children?: ReactNode;
  testID?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduced ? 'none' : 'fade'}
      onRequestClose={busy ? () => undefined : onCancel}
      statusBarTranslucent
    >
      <View style={styles.scrim}>
        <View style={styles.dialog} accessibilityViewIsModal testID={testID}>
          <Heading level="heading">{title}</Heading>
          {body !== undefined ? <Text>{body}</Text> : null}
          {children}
          <View style={styles.dialogActions}>
            <Button
              label={confirmLabel}
              variant={destructive ? 'destructive' : 'primary'}
              {...(destructive ? { icon: 'close' as const } : {})}
              busy={busy}
              onPress={onConfirm}
            />
            <Button label={cancelLabel} variant="quiet" disabled={busy} onPress={onCancel} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  banner: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: borderWidth.strong,
    backgroundColor: colors.surface,
  },
  bannerRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  bannerText: { flex: 1, gap: space.xxs },
  card: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  skeleton: { gap: space.sm },
  skeletonCard: {
    gap: space.xs,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  skeletonLine: {
    height: space.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    width: '45%',
  },
  skeletonWide: { width: '70%' },
  empty: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl, paddingHorizontal: space.md },
  emptyIcon: {
    width: size.touch + space.md,
    height: size.touch + space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrim: {
    flex: 1,
    justifyContent: 'center',
    padding: space.lg,
    backgroundColor: colors.scrim,
  },
  dialog: {
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    maxWidth: size.maxContent,
    width: '100%',
    alignSelf: 'center',
  },
  dialogActions: { gap: space.xs },
});

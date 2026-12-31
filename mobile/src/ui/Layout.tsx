import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { borderWidth, colors, iconSize, radius, size, space, type } from '../theme';
import { Icon, type IconName, Text } from './Text';

/**
 * Screen frame: dark background, safe areas, a scrolling body (so 200% text never clips) and an
 * optional footer for the screen's actions that stays above the keyboard.
 */
export function Screen({
  children,
  footer,
  testID,
  centered = false,
  scroll = true,
}: {
  children: ReactNode;
  footer?: ReactNode;
  testID?: string;
  /** Vertically centre short content (single-message screens). */
  centered?: boolean;
  /** False when the body manages its own scrolling or must not scroll (keypad screens). */
  scroll?: boolean;
}) {
  const body = scroll ? (
    <ScrollView
      contentContainerStyle={[styles.body, centered && styles.centered]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.column}>{children}</View>
    </ScrollView>
  ) : (
    <View style={[styles.flex, styles.body, centered && styles.centered]}>
      <View style={[styles.column, styles.flex]}>{children}</View>
    </View>
  );
  return (
    <SafeAreaView style={styles.screen} testID={testID}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {body}
        {footer !== undefined ? (
          <View style={styles.footer}>
            <View style={styles.column}>{footer}</View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Large brand-coloured icon at the top of a first-run screen. */
export function HeroIcon({ name }: { name: IconName }) {
  return (
    <View style={styles.hero}>
      <Icon name={name} size={iconSize.lg} color={colors.accent} />
    </View>
  );
}

/**
 * Placeholder wordmark: the product name in Signal Red (large text, 3.5:1 on Graphite).
 * REPLACE with the real logo when it exists (docs/design/README.md, "Identity").
 */
export function Wordmark({ label }: { label: string }) {
  return (
    <View style={styles.wordmark} accessible accessibilityRole="header" accessibilityLabel={label}>
      <View style={styles.mark} importantForAccessibility="no-hide-descendants">
        <View style={styles.markBar} />
        <View style={[styles.markBar, styles.markBarShort]} />
      </View>
      <Text variant="display" style={styles.wordmarkText} importantForAccessibility="no">
        {label}
      </Text>
    </View>
  );
}

/**
 * A row in a list or settings group. Pressable when `onPress` is given (then it is a button whose
 * accessible name is `label`, or the title and subtitle). `trailing` is a short value or a Pill.
 */
export function ListRow({
  title,
  subtitle,
  icon,
  leading,
  trailing,
  onPress,
  selected = false,
  disabled = false,
  busy = false,
  label,
  testID,
  last = false,
}: {
  title: string;
  subtitle?: string;
  icon?: IconName;
  /** Replaces `icon` with a larger leading element (IconWell, Avatar). */
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  testID?: string;
  /** No divider under the last row of a group. */
  last?: boolean;
}) {
  const content = (
    <>
      {leading !== undefined ? (
        leading
      ) : icon !== undefined ? (
        <Icon name={icon} color={colors.textSecondary} />
      ) : null}
      <View style={styles.rowText}>
        <Text variant="bodyStrong">{title}</Text>
        {subtitle !== undefined ? (
          <Text variant="small" tone="secondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {typeof trailing === 'string' ? (
        <Text variant="small" tone="secondary">
          {trailing}
        </Text>
      ) : (
        (trailing ?? null)
      )}
      {selected ? <Icon name="check" color={colors.textPrimary} /> : null}
      {onPress !== undefined && !selected ? <Icon name="chevron-right" color={colors.textSecondary} /> : null}
    </>
  );
  const style = [styles.row, !last && styles.rowDivider, selected && styles.rowSelected];
  if (onPress === undefined) {
    return (
      <View style={style} accessible testID={testID}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? (subtitle === undefined ? title : `${title}, ${subtitle}`)}
      accessibilityState={{ selected, disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [...style, pressed && styles.rowPressed]}
    >
      {content}
    </Pressable>
  );
}

/** Rows grouped on one surface. */
export function ListGroup({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={styles.group} testID={testID}>
      {children}
    </View>
  );
}

/** A neutral icon on a raised square, leading a row or card ([icon + title] ... [key figure]). */
export function IconWell({ name }: { name: IconName }) {
  return (
    <View style={styles.well}>
      <Icon name={name} color={colors.textPrimary} />
    </View>
  );
}

/** Initials in a circle, for a person in a list (never colour-coded). */
export function Avatar({ initials }: { initials: string }) {
  return (
    <View style={styles.avatar} importantForAccessibility="no-hide-descendants">
      <Text variant="small" style={styles.avatarText} maxFontSizeMultiplier={1.3}>
        {initials}
      </Text>
    </View>
  );
}

/** A section label above a group of cards, announced as a header. */
export function SectionTitle({ children }: { children: string }) {
  return (
    <Text variant="overline" tone="secondary" accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

/**
 * The screen's main action, fixed at the bottom above the tab bar (the thumb zone, D-UI-04).
 * The scrolling content above it needs bottom padding so nothing hides behind it.
 */
export function Dock({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={styles.dock} testID={testID}>
      <View style={styles.column}>{children}</View>
    </View>
  );
}

/** A short count or status in a rounded outline (never colour alone: it always has words). */
export function Pill({ label }: { label: string }) {
  return (
    <View style={styles.pill}>
      <Text variant="small" style={styles.pillText}>
        {label}
      </Text>
    </View>
  );
}

/**
 * The signed-in header: the active chama (opens the switcher) and the person's initials (opens
 * the profile). A Signal Red dot on the initials means invitations are waiting; the button's
 * accessible name says so in words.
 */
export function AppHeader({
  title,
  subtitle,
  titleLabel,
  onTitlePress,
  initials,
  avatarLabel,
  onAvatarPress,
  dot,
}: {
  title: string;
  subtitle: string;
  titleLabel: string;
  onTitlePress: () => void;
  initials: string;
  avatarLabel: string;
  onAvatarPress: () => void;
  dot: boolean;
}) {
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={titleLabel}
        onPress={onTitlePress}
        style={({ pressed }) => [styles.headerTitle, pressed && styles.headerPressed]}
        testID="open-switcher"
      >
        <View style={styles.flexShrink}>
          <Text variant="heading" numberOfLines={1}>
            {title}
          </Text>
          <Text variant="small" tone="secondary">
            {subtitle}
          </Text>
        </View>
        <Icon name="swap-horiz" size={iconSize.sm} color={colors.textSecondary} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={avatarLabel}
        onPress={onAvatarPress}
        style={({ pressed }) => [styles.avatarButton, pressed && styles.headerPressed]}
        testID="open-profile"
      >
        <View style={styles.avatar}>
          <Text
            variant="small"
            style={styles.avatarText}
            maxFontSizeMultiplier={1.3}
            importantForAccessibility="no"
          >
            {initials}
          </Text>
        </View>
        {dot ? <View style={styles.dot} testID="pending-dot" /> : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  body: { flexGrow: 1, paddingHorizontal: space.lg, paddingTop: space.xl, paddingBottom: space.lg },
  centered: { justifyContent: 'center' },
  column: { width: '100%', maxWidth: size.maxContent, alignSelf: 'center', gap: space.md },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.md,
    borderTopWidth: borderWidth.hairline,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  hero: {
    width: size.touch + space.md,
    height: size.touch + space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  mark: { gap: space.xxs },
  markBar: { width: space.lg, height: space.xs, borderRadius: radius.sm, backgroundColor: colors.accent },
  markBarShort: { width: space.md },
  wordmarkText: { color: colors.accent, letterSpacing: 0.5 },
  group: {
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  row: {
    minHeight: size.touch + space.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surface,
  },
  rowDivider: { borderBottomWidth: borderWidth.hairline, borderBottomColor: colors.border },
  rowSelected: { borderLeftWidth: space.xxs, borderLeftColor: colors.textPrimary },
  rowPressed: { backgroundColor: colors.surfaceRaised },
  rowText: { flex: 1, gap: space.xxs / 2 },
  well: {
    width: size.well,
    height: size.well,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: { marginTop: space.xs, marginHorizontal: space.xxs },
  dock: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.sm,
    backgroundColor: colors.background,
    borderTopWidth: borderWidth.hairline,
    borderTopColor: colors.border,
  },
  pill: {
    borderRadius: radius.pill,
    borderWidth: borderWidth.hairline,
    borderColor: colors.borderStrong,
    paddingHorizontal: space.sm,
    paddingVertical: space.xxs / 2,
  },
  pillText: { ...type.small, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    backgroundColor: colors.backgroundSunken,
    borderBottomWidth: borderWidth.hairline,
    borderBottomColor: colors.border,
  },
  headerTitle: {
    flex: 1,
    minHeight: size.touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    borderRadius: radius.sm,
  },
  headerPressed: { backgroundColor: colors.surface },
  avatarButton: {
    width: size.touch,
    height: size.touch,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: size.avatar,
    height: size.avatar,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontWeight: '700' },
  dot: {
    position: 'absolute',
    top: space.xxs,
    right: space.xxs,
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    borderWidth: borderWidth.strong,
    borderColor: colors.backgroundSunken,
  },
});

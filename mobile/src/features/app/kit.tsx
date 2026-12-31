import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { borderWidth, radius, size, space, type } from '../../theme';
import { c } from './theme';

/** A card with a small label and one big value (savings, liquidity). */
export function StatCard({
  label,
  value,
  note,
  testID,
}: {
  label: string;
  value: string;
  note?: string;
  testID?: string;
}) {
  return (
    <View style={s.card} testID={testID}>
      <Text style={s.cardLabel}>{label}</Text>
      <Text style={s.cardValue} accessibilityLabel={`${label}: ${value}`}>
        {value}
      </Text>
      {note !== undefined ? <Text style={s.cardNote}>{note}</Text> : null}
    </View>
  );
}

/** A labelled row inside a card. */
export function Row({
  label,
  value,
  tone = 'normal',
}: {
  label: string;
  value: string;
  tone?: 'normal' | 'alert';
}) {
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={[s.rowValue, tone === 'alert' && { color: c.alertText }]}>{value}</Text>
    </View>
  );
}

/** Progress bar for a server-computed percentage (0-100); the app never computes it. */
export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: clamped }}
      style={s.track}
    >
      <View style={[s.fill, { width: `${clamped}%` }]} />
    </View>
  );
}

/** Small count badge (pending approvals). */
export function Badge({ count, label }: { count: number; label: string }) {
  return (
    <View style={s.badge} accessibilityLabel={label}>
      <Text style={s.badgeText}>{String(count)}</Text>
    </View>
  );
}

export function Card({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={s.card} testID={testID}>
      {children}
    </View>
  );
}

export function SectionLabel({ children }: { children: string }) {
  return <Text style={s.section}>{children}</Text>;
}

// On the type scale and spacing tokens (U1): nothing under 14sp; the screens move to src/ui in U2-U5.
const s = StyleSheet.create({
  card: {
    backgroundColor: c.white,
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: c.border,
    padding: space.md,
    gap: space.xs,
  },
  cardLabel: { ...type.small, color: c.muted },
  cardValue: { ...type.title, fontVariant: ['tabular-nums'], color: c.ink },
  cardNote: { ...type.small, color: c.muted },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
    minHeight: space.xl,
  },
  rowLabel: { ...type.body, color: c.muted, flexShrink: 1 },
  rowValue: { ...type.bodyStrong, fontVariant: ['tabular-nums'], color: c.ink },
  track: { height: space.xs, borderRadius: radius.pill, backgroundColor: c.line, overflow: 'hidden' },
  fill: { height: space.xs, borderRadius: radius.pill, backgroundColor: c.teal },
  badge: {
    minWidth: size.badge,
    minHeight: size.badge,
    borderRadius: radius.pill,
    paddingHorizontal: space.xs,
    backgroundColor: c.teal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...type.small, color: c.white, fontWeight: '700' },
  section: { ...type.overline, color: c.muted, textTransform: 'uppercase', marginTop: space.xs },
});

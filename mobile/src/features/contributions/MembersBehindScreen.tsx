import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Segmented } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { initials } from '../../lib/initials';
import { formatKes } from '../../lib/money';
import { formatDate } from '../../lib/nairobiTime';
import { borderWidth, colors, iconSize, radius, size, space } from '../../theme';
import { Avatar, Button, Card, Heading, Icon, ListGroup, ListRow, Text } from '../../ui';
import type { M2Api, MemberBehind } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { type CallAuthed, useAuthedQuery } from '../shell/useAuthedQuery';

type Sort = 'owed' | 'late' | 'name';
type Filter = 'contributions' | 'fines' | 'loans' | 'cycles';

/** Each chip keeps the members that match it; with several on, a member must match them all. */
const FILTERS: readonly { key: Filter; label: MessageKey; keep: (m: MemberBehind) => boolean }[] = [
  { key: 'contributions', label: 'behind.filter.contributions', keep: (m) => m.late_contributions_minor > 0 },
  { key: 'fines', label: 'behind.filter.fines', keep: (m) => m.open_fines_minor > 0 },
  { key: 'loans', label: 'behind.filter.loans', keep: (m) => m.late_installments_minor > 0 },
  { key: 'cycles', label: 'behind.filter.cycles', keep: (m) => m.late_cycles >= 2 },
];

export function behindQueryKey(chamaId: string) {
  return ['members-behind', chamaId] as const;
}

/** One line of the server's figures: what is late, and for how long. */
export function behindDetail(m: MemberBehind): string {
  const parts: string[] = [];
  if (m.late_contributions_minor > 0) {
    parts.push(
      t(m.late_cycles === 1 ? 'behind.detail.cycle' : 'behind.detail.cycles', {
        amount: formatKes(m.late_contributions_minor),
        count: m.late_cycles,
      }),
    );
  }
  if (m.open_fines_minor > 0) {
    parts.push(t('behind.detail.fines', { amount: formatKes(m.open_fines_minor) }));
  }
  if (m.late_installments_minor > 0) {
    parts.push(t('behind.detail.loan', { amount: formatKes(m.late_installments_minor) }));
  }
  parts.push(
    m.days_late === 0
      ? t('behind.detail.today')
      : t(m.days_late === 1 ? 'behind.detail.day' : 'behind.detail.days', { count: m.days_late }),
  );
  return parts.join(' · ');
}

function descending(a: number, b: number): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/** The server sends most owed first; the other orders only rearrange its rows. */
function ordered(rows: readonly MemberBehind[], sort: Sort): readonly MemberBehind[] {
  if (sort === 'owed') return rows;
  const copy = [...rows];
  if (sort === 'late') {
    copy.sort((a, b) => descending(a.days_late, b.days_late) || descending(a.total_minor, b.total_minor));
  } else {
    copy.sort((a, b) => a.name.localeCompare(b.name));
  }
  return copy;
}

/** Members with their total owed and the detail line, as the server sends them. */
export function BehindList({ rows, testID }: { rows: readonly MemberBehind[]; testID?: string }) {
  return (
    <ListGroup {...(testID !== undefined ? { testID } : {})}>
      {rows.map((m, i) => (
        <ListRow
          key={m.member_id}
          leading={<Avatar initials={initials(m.name)} />}
          title={m.name}
          subtitle={behindDetail(m)}
          trailing={
            <Text variant="bodyStrong" style={styles.figure}>
              {formatKes(m.total_minor)}
            </Text>
          }
          last={i === rows.length - 1}
          testID={`behind-${m.member_id}`}
        />
      ))}
    </ListGroup>
  );
}

function FilterChip({
  label,
  on,
  onPress,
  testID,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={space.xxs}
      style={[styles.chip, on && styles.chipOn]}
      testID={testID}
    >
      {on ? <Icon name="check" size={iconSize.sm} /> : null}
      <Text variant="small" tone={on ? 'primary' : 'secondary'}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Officials: everyone behind on any cycle (late contributions, open fines, late loan
 * installments), with quick sorts and filters. Every figure is the server's; the app only
 * orders and narrows its rows.
 */
export function MembersBehindScreen({
  m2,
  callAuthed,
  chamaId,
  onClose,
}: {
  m2: M2Api;
  callAuthed: CallAuthed;
  chamaId: string;
  onClose: () => void;
}) {
  const query = useAuthedQuery(behindQueryKey(chamaId), m2.membersBehind, callAuthed);
  const [sort, setSort] = useState<Sort>('owed');
  const [filters, setFilters] = useState<readonly Filter[]>([]);
  const toggle = (key: Filter) =>
    setFilters((on) => (on.includes(key) ? on.filter((f) => f !== key) : [...on, key]));

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <ScrollView contentContainerStyle={styles.screen} testID="members-behind">
        <Heading>{t('behind.title')}</Heading>
        <QueryBlock query={query} isEmpty={(d) => d.members.length === 0} emptyText={t('behind.none')}>
          {(data) => {
            const shown = ordered(
              data.members.filter((m) => FILTERS.every((f) => !filters.includes(f.key) || f.keep(m))),
              sort,
            );
            return (
              <View style={styles.stack}>
                <Text variant="small" tone="secondary">
                  {t('behind.asOf', { date: formatDate(data.as_of) })}
                </Text>
                <Segmented
                  options={[
                    { key: 'owed', label: t('behind.sort.owed') },
                    { key: 'late', label: t('behind.sort.late') },
                    { key: 'name', label: t('behind.sort.name') },
                  ]}
                  value={sort}
                  onChange={setSort}
                />
                <View style={styles.chips}>
                  {FILTERS.map((f) => (
                    <FilterChip
                      key={f.key}
                      label={t(f.label)}
                      on={filters.includes(f.key)}
                      onPress={() => toggle(f.key)}
                      testID={`behind-filter-${f.key}`}
                    />
                  ))}
                </View>
                {shown.length === 0 ? (
                  <Card>
                    <Text tone="secondary">{t('behind.noMatch')}</Text>
                  </Card>
                ) : (
                  <BehindList rows={shown} testID="behind-list" />
                )}
              </View>
            );
          }}
        </QueryBlock>
        <Button variant="quiet" label={t('common.close')} onPress={onClose} />
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: space.lg, gap: space.md, backgroundColor: colors.background },
  stack: { gap: space.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xxs,
    minHeight: size.touch - space.xs,
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
    borderWidth: borderWidth.hairline,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipOn: { backgroundColor: colors.surfaceRaised, borderColor: colors.textPrimary },
  figure: { fontVariant: ['tabular-nums'] },
});

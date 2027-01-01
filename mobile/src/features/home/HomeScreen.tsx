import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Segmented } from '../../components/ui';
import { t } from '../../i18n';
import { initials } from '../../lib/initials';
import { formatKes } from '../../lib/money';
import { formatDate } from '../../lib/nairobiTime';
import { colors, iconSize, space } from '../../theme';
import {
  Avatar,
  Button,
  Card,
  CountBadge,
  Dock,
  Icon,
  IconWell,
  ListGroup,
  ListRow,
  MiniFigure,
  MoneyHero,
  ProgressBar,
  SectionTitle,
  StatusPill,
  Text,
} from '../../ui';
import { type ChamaApi, type ChamaHome, isOfficial } from '../chamas/chamaApi';
import { useChamaUi } from '../chamas/store';
import type { M2Api } from '../m2/m2Api';
import { NoData, StaleNotice } from '../shell/QueryStates';
import { type CallAuthed, useAuthedQuery } from '../shell/useAuthedQuery';

/** "Not available yet" for values the server does not compute. */
function money(minor: number | null): string {
  return minor === null ? t('home.notYet') : formatKes(minor);
}

/**
 * Home tab. Members see their own position with Pay fixed at the bottom (the thumb zone);
 * officials can switch to the group view. Every figure comes from GET /chama/home: the app
 * formats, it never computes balances, statuses or rates.
 */
export function HomeScreen({
  api,
  m2,
  callAuthed,
  chamaId,
  onPay,
  onOpenLoans,
  onOpenApprovals,
  onOpenExpenses,
  onOpenOverdue,
}: {
  api: ChamaApi;
  m2: M2Api;
  callAuthed: CallAuthed;
  chamaId: string;
  /** Opens the M-Pesa payment modal, prefilled with the server's "still to pay" figure. */
  onPay: (prefillMinor: number | null) => void;
  onOpenLoans?: () => void;
  /** Where officials decide what is waiting for approval. */
  onOpenApprovals?: () => void;
  /** Where officials approve or reject expenses another official recorded. */
  onOpenExpenses?: () => void;
  /** Where officials see who is overdue in the cycle. */
  onOpenOverdue?: () => void;
}) {
  const query = useAuthedQuery(['chama-home', chamaId], api.home, callAuthed);
  const viewMode = useChamaUi((s) => s.viewMode);
  const setViewMode = useChamaUi((s) => s.setViewMode);

  if (query.data === undefined) {
    return (
      <NoData
        loading={query.isPending && query.fetchStatus !== 'idle'}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const home = query.data;
  const official = isOfficial(home.role) && home.official !== null;
  const showOfficial = official && viewMode === 'official';
  const member = home.member;

  return (
    <View style={styles.flex}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={query.isFetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.textPrimary}
            colors={[colors.textPrimary]}
            progressBackgroundColor={colors.surface}
          />
        }
        testID="home"
      >
        <StaleNotice error={query.error} />
        {official ? (
          <Segmented
            options={[
              { key: 'official', label: t('home.view.official') },
              { key: 'member', label: t('home.view.member') },
            ]}
            value={viewMode}
            onChange={setViewMode}
          />
        ) : null}
        {showOfficial && home.official !== null ? (
          <OfficialHome
            data={home.official}
            m2={m2}
            callAuthed={callAuthed}
            chamaId={chamaId}
            onOpenApprovals={onOpenApprovals}
            onOpenExpenses={onOpenExpenses}
            onOpenOverdue={onOpenOverdue}
          />
        ) : (
          <MemberHome data={member} onOpenLoans={onOpenLoans} />
        )}
      </ScrollView>
      {!showOfficial && member !== null ? (
        <Dock testID="home-dock">
          <Button
            icon="phone-android"
            label={
              member.cycle_balance_minor !== null && member.cycle_balance_minor > 0
                ? t('home.member.payAmount', { amount: formatKes(member.cycle_balance_minor) })
                : t('home.member.pay')
            }
            onPress={() => onPay(member.cycle_balance_minor)}
            testID="home-pay"
          />
        </Dock>
      ) : null}
    </View>
  );
}

function MemberHome({ data, onOpenLoans }: { data: ChamaHome['member']; onOpenLoans?: () => void }) {
  if (data === null) {
    return (
      <Text tone="secondary" align="center" style={styles.empty}>
        {t('home.member.empty')}
      </Text>
    );
  }
  const loan = data.active_loan_balance_minor;
  return (
    <View style={styles.stack} testID="member-home">
      <MoneyHero label={t('home.member.savings')} value={money(data.savings_minor)} testID="member-savings">
        {loan === 0 ? null : (
          <MiniFigure
            label={t('home.member.loanBalance')}
            value={money(loan)}
            icon="handshake"
            {...(loan !== null && onOpenLoans !== undefined ? { onPress: onOpenLoans } : {})}
            testID="member-loan"
          />
        )}
      </MoneyHero>

      <SectionTitle>{t('home.member.cycle')}</SectionTitle>
      <CycleCard data={data} />
      {data.cycle_status === 'due' || data.cycle_status === 'overdue' ? (
        <Card>
          <View style={styles.note}>
            <Icon name="info-outline" size={iconSize.sm} color={colors.info} />
            <Text variant="small" tone="secondary" style={styles.flexShrink}>
              {t('home.member.allocationNote')}
            </Text>
          </View>
        </Card>
      ) : null}
    </View>
  );
}

/** The member's cycle: what is due and when, or a calm "up to date"; status from the server. */
function CycleCard({ data }: { data: NonNullable<ChamaHome['member']> }) {
  const status = data.cycle_status;
  const owing = status === 'due' || status === 'overdue';
  return (
    <Card testID="member-cycle">
      <View style={styles.cycle}>
        <IconWell name={status === 'paid' ? 'task-alt' : owing ? 'event' : 'event-available'} />
        <View style={styles.flexShrink}>
          {owing ? (
            <>
              <Text variant="heading" style={styles.figure}>
                {money(data.cycle_balance_minor)}
              </Text>
              {data.cycle_due_date !== null ? (
                <Text variant="small" tone="secondary">
                  {t('home.member.dueOn', { date: formatDate(data.cycle_due_date) })}
                </Text>
              ) : null}
            </>
          ) : (
            <>
              <Text variant="bodyStrong">
                {status === 'paid'
                  ? t('home.member.upToDate')
                  : status === 'none'
                    ? t('cycle.none')
                    : t('home.notYet')}
              </Text>
              {status === 'paid' || status === 'none' ? (
                <Text variant="small" tone="secondary">
                  {status === 'paid' ? t('home.member.nothingMore') : t('home.member.noneOpen')}
                </Text>
              ) : null}
            </>
          )}
        </View>
        {status === 'due' ? <StatusPill tone="warning" label={t('cycle.due')} /> : null}
        {status === 'overdue' ? <StatusPill tone="danger" label={t('cycle.overdue')} /> : null}
        {status === 'paid' ? <StatusPill tone="success" label={t('cycle.paid')} /> : null}
      </View>
    </Card>
  );
}

function OfficialHome({
  data,
  m2,
  callAuthed,
  chamaId,
  onOpenApprovals,
  onOpenExpenses,
  onOpenOverdue,
}: {
  data: NonNullable<ChamaHome['official']>;
  m2: M2Api;
  callAuthed: CallAuthed;
  chamaId: string;
  onOpenApprovals?: () => void;
  onOpenExpenses?: () => void;
  onOpenOverdue?: () => void;
}) {
  const rate = data.collection_rate_percent;
  return (
    <View style={styles.stack} testID="official-home">
      <MoneyHero
        label={t('home.official.liquidity')}
        value={money(data.liquidity_minor)}
        testID="official-liquidity"
      >
        <View style={styles.between}>
          <Text variant="small" tone="secondary" style={styles.flexShrink}>
            {t('home.official.collection')}
          </Text>
          <Text variant="bodyStrong">
            {rate === null ? t('home.notYet') : t('home.official.collectionRate', { percent: rate })}
          </Text>
        </View>
        {rate !== null ? (
          <ProgressBar percent={rate} label={t('home.official.collectionRate', { percent: rate })} />
        ) : null}
      </MoneyHero>

      <SectionTitle>{t('home.official.needsYou')}</SectionTitle>
      <ListGroup testID="needs-you">
        <ListRow
          leading={<IconWell name="how-to-reg" />}
          title={t('home.official.approvals')}
          trailing={
            <Count
              value={data.pending_approvals}
              label={(n) => t('home.official.approvalsBadge', { count: n })}
            />
          }
          {...(onOpenApprovals !== undefined ? { onPress: onOpenApprovals } : {})}
          testID="needs-approvals"
        />
        <ListRow
          leading={<IconWell name="receipt-long" />}
          title={t('home.official.expenses')}
          trailing={
            <Count
              value={data.pending_expenses}
              label={(n) => t('home.official.expensesBadge', { count: n })}
            />
          }
          {...(onOpenExpenses !== undefined ? { onPress: onOpenExpenses } : {})}
          testID="needs-expenses"
        />
        <ListRow
          leading={<IconWell name="schedule" />}
          title={t('home.official.overdue')}
          trailing={
            <Count value={data.overdue_count} label={(n) => t('home.official.overdueBadge', { count: n })} />
          }
          {...(onOpenOverdue !== undefined ? { onPress: onOpenOverdue } : {})}
          testID="needs-overdue"
          last
        />
      </ListGroup>

      <OverdueList m2={m2} callAuthed={callAuthed} chamaId={chamaId} />
    </View>
  );
}

/** A count as a badge when there is something to do, plain text otherwise. */
function Count({ value, label }: { value: number | null; label: (n: number) => string }) {
  if (value === null) {
    return (
      <Text variant="small" tone="secondary">
        {t('home.notYet')}
      </Text>
    );
  }
  if (value === 0) {
    return (
      <Text variant="bodyStrong" tone="secondary">
        {String(value)}
      </Text>
    );
  }
  return <CountBadge count={value} label={label(value)} />;
}

/** Members the server marks overdue in the current cycle (from GET /chama/collection). */
function OverdueList({ m2, callAuthed, chamaId }: { m2: M2Api; callAuthed: CallAuthed; chamaId: string }) {
  const query = useAuthedQuery(['collection', chamaId], m2.collection, callAuthed);
  if (query.data === undefined) return null;
  const overdue = query.data.members.filter((m) => m.status === 'overdue');
  return (
    <View style={styles.stack} testID="overdue-list">
      <SectionTitle>{t('home.official.overdueList')}</SectionTitle>
      {overdue.length === 0 ? (
        <Card>
          <Text tone="secondary">{t('home.official.noOverdue')}</Text>
        </Card>
      ) : (
        <ListGroup>
          {overdue.map((m, i) => (
            <ListRow
              key={m.member_id}
              leading={<Avatar initials={initials(m.name)} />}
              title={m.name}
              trailing={
                <Text variant="bodyStrong" style={styles.figure}>
                  {formatKes(m.balance_minor)}
                </Text>
              }
              last={i === overdue.length - 1}
            />
          ))}
        </ListGroup>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flexShrink: { flex: 1, minWidth: 0 },
  content: { padding: space.md, gap: space.md, paddingBottom: space.lg },
  stack: { gap: space.md },
  empty: { marginTop: space.xl },
  cycle: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  figure: { fontVariant: ['tabular-nums'] },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
});

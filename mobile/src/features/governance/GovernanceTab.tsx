import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { space } from '../../theme';
import { Banner, Button, Card, IconWell, ListGroup, ListRow, SectionTitle, Text, Toggle } from '../../ui';
import { isOfficial, type Member } from '../chamas/chamaApi';
import { LineItem } from '../contributions/rows';
import { DocumentsCard } from '../documents/DocumentsCard';
import { ExpensesCard } from '../expenses/Expenses';
import { ShareoutPreviewScreen } from '../shareout/ShareoutPreviewScreen';
import { type Deps, writeFailure } from '../m2/deps';
import type { FeedEvent, Waiver } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { ChamaDetailsCard } from './ChamaDetails';
import { PaymentLinkingScreen } from './PaymentLinkingScreen';

const FEED_KINDS: Record<string, MessageKey> = {
  payment_confirmed: 'feed.kind.payment_confirmed',
  fine_assessed: 'feed.kind.fine_assessed',
  fine_waived: 'feed.kind.fine_waived',
  cycle_opened: 'feed.kind.cycle_opened',
  member_joined: 'feed.kind.member_joined',
};

/** Governance & Alerts: group activity feed, my settings, and for officials fine waivers,
 * expenses and (chair) the M-Pesa account. */
export function GovernanceTab({ deps }: { deps: Deps }) {
  const official = isOfficial(deps.role);
  const chair = deps.role === 'chair';
  const [linkingOpen, setLinkingOpen] = useState(false);
  const [shareoutOpen, setShareoutOpen] = useState(false);
  return (
    <ScrollView contentContainerStyle={styles.content} testID="governance-tab">
      {official ? <PendingWaivers deps={deps} /> : null}
      {official ? <ExpensesCard deps={deps} /> : null}
      {official ? (
        <ListGroup>
          <ListRow
            leading={<IconWell name="pie-chart" />}
            title={t('shareout.open')}
            onPress={() => setShareoutOpen(true)}
            last={!chair}
          />
          {chair ? (
            <ListRow
              leading={<IconWell name="account-balance" />}
              title={t('linking.open')}
              onPress={() => setLinkingOpen(true)}
              last
            />
          ) : null}
        </ListGroup>
      ) : null}
      {shareoutOpen ? (
        <ShareoutPreviewScreen deps={deps} visible={shareoutOpen} onClose={() => setShareoutOpen(false)} />
      ) : null}
      {linkingOpen ? <PaymentLinkingScreen deps={deps} onClose={() => setLinkingOpen(false)} /> : null}
      <DocumentsCard deps={deps} />
      <ChamaDetailsCard deps={deps} />
      <Settings deps={deps} />
      <Feed deps={deps} />
    </ScrollView>
  );
}

function Settings({ deps }: { deps: Deps }) {
  const queryClient = useQueryClient();
  const key = ['membership', deps.chamaId];
  const query = useAuthedQuery(key, deps.m2.membership, deps.callAuthed);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggle(next: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await deps.callAuthed(deps.m2.setScheduledStk(next));
    setBusy(false);
    if (result.ok) {
      queryClient.setQueryData(key, result.data);
      return;
    }
    const text = writeFailure(result, () => 'settings.saveFailed');
    if (text !== null) setError(text);
  }

  return (
    <View style={styles.section}>
      <SectionTitle>{t('settings.title')}</SectionTitle>
      <Card testID="settings">
        <QueryBlock query={query}>
          {(prefs) => (
            <View style={styles.switchRow}>
              <View style={styles.grow}>
                <Text variant="bodyStrong">{t('settings.scheduledStk')}</Text>
                <Text variant="small" tone="secondary">
                  {t('settings.scheduledStkHint')}
                </Text>
              </View>
              <Toggle
                label={t('settings.scheduledStk')}
                value={prefs.scheduled_stk_opt_in}
                disabled={busy}
                onValueChange={(v) => void toggle(v)}
                testID="scheduled-stk-switch"
              />
            </View>
          )}
        </QueryBlock>
        {error !== null ? <Banner tone="error" message={error} /> : null}
      </Card>
    </View>
  );
}

function PendingWaivers({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['waivers', deps.chamaId, 'pending'], deps.m2.pendingWaivers, deps.callAuthed);
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  const list = members.data?.members ?? [];
  const mine = list.find((m) => m.user_id === deps.myUserId)?.membership_id ?? null;
  return (
    <View style={styles.section}>
      <SectionTitle>{t('waiver.pending')}</SectionTitle>
      <Card testID="pending-waivers">
        <QueryBlock query={query} isEmpty={(d) => d.waivers.length === 0} emptyText={t('waiver.none')}>
          {(data) =>
            data.waivers.map((w) => (
              <WaiverRow key={w.waiver_id} deps={deps} waiver={w} members={list} myMembershipId={mine} />
            ))
          }
        </QueryBlock>
      </Card>
    </View>
  );
}

export function WaiverRow({
  deps,
  waiver,
  members,
  myMembershipId,
}: {
  deps: Deps;
  waiver: Waiver;
  members: readonly Member[];
  myMembershipId: string | null;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const name = members.find((m) => m.membership_id === waiver.member_id)?.name ?? '';
  // Maker-checker: the official who asked may not approve. The server enforces this too.
  const requestedByMe = myMembershipId !== null && waiver.requested_by_member_id === myMembershipId;

  // Approve and reject both need a fresh PIN; a rejection is final and posts nothing.
  async function decide(decision: 'approve' | 'reject'): Promise<void> {
    setBusy(true);
    const call =
      decision === 'approve'
        ? deps.m2.approveWaiver(waiver.waiver_id)
        : deps.m2.rejectWaiver(waiver.waiver_id);
    const result = await deps.runWithStepUp(call, { reason: 'waiver.reasonStepUp' });
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t(decision === 'approve' ? 'waiver.approved' : 'waiver.rejected'), ok: true });
      void queryClient.invalidateQueries();
      return;
    }
    const text = writeFailure(result);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <View style={styles.waiver} testID={`waiver-${waiver.waiver_id}`}>
      <LineItem title={name} detail={waiver.reason} amount={formatKes(waiver.amount_minor)} />
      {waiver.earlier_rejections.length > 0 ? (
        <View testID={`waiver-earlier-${waiver.waiver_id}`}>
          <Text style={styles.note}>
            {t('waiver.earlier', { count: String(waiver.earlier_rejections.length) })}
          </Text>
          {waiver.earlier_rejections.map((r) => (
            <Text key={r.waiver_id} style={styles.note}>
              {t('waiver.earlierLine', {
                date: r.decided_at === null ? '' : formatDayMonth(r.decided_at),
                reason: r.reason,
              })}
            </Text>
          ))}
        </View>
      ) : null}
      {message !== null ? (
        <Banner tone={message.ok ? 'success' : 'error'} message={message.text} />
      ) : requestedByMe ? (
        <Text variant="small" tone="secondary">
          {t('waiver.yours')}
        </Text>
      ) : (
        <View style={styles.decide}>
          <Button label={t('waiver.approve')} busy={busy} onPress={() => void decide('approve')} />
          <Button
            variant="secondary"
            label={t('waiver.reject')}
            disabled={busy}
            onPress={() => void decide('reject')}
          />
        </View>
      )}
    </View>
  );
}

function Feed({ deps }: { deps: Deps }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [older, setOlder] = useState<readonly FeedEvent[]>([]);
  const first = useAuthedQuery(['feed', deps.chamaId], deps.m2.feed(null), deps.callAuthed);
  const [busy, setBusy] = useState(false);

  async function more(next: string): Promise<void> {
    setBusy(true);
    const result = await deps.callAuthed(deps.m2.feed(next));
    setBusy(false);
    if (result.ok) {
      setOlder((prev) => [...prev, ...result.data.events]);
      setCursor(result.data.next_cursor);
    }
  }

  return (
    <View style={styles.section}>
      <SectionTitle>{t('feed.title')}</SectionTitle>
      <Card testID="feed">
        <QueryBlock query={first} isEmpty={(d) => d.events.length === 0} emptyText={t('feed.empty')}>
          {(page) => {
            const nextCursor = older.length === 0 ? page.next_cursor : cursor;
            return (
              <>
                {[...page.events, ...older].map((e) => (
                  <FeedRow key={e.event_id} event={e} />
                ))}
                {nextCursor !== null ? (
                  <Button
                    variant="quiet"
                    label={t('feed.more')}
                    disabled={busy}
                    onPress={() => void more(nextCursor)}
                  />
                ) : null}
              </>
            );
          }}
        </QueryBlock>
      </Card>
    </View>
  );
}

function FeedRow({ event }: { event: FeedEvent }) {
  const amount = typeof event.payload.amount_minor === 'number' ? event.payload.amount_minor : null;
  const who = typeof event.payload.member_name === 'string' ? event.payload.member_name : undefined;
  return (
    <LineItem
      title={t(FEED_KINDS[event.kind] ?? 'feed.kind.other')}
      detail={
        who === undefined ? formatDayMonth(event.created_at) : `${who} · ${formatDayMonth(event.created_at)}`
      }
      amount={amount !== null && Number.isSafeInteger(amount) ? formatKes(amount) : ''}
    />
  );
}

const styles = StyleSheet.create({
  content: { padding: space.md, gap: space.lg, paddingBottom: space.lg },
  section: { gap: space.sm },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grow: { flex: 1, minWidth: 0, gap: space.xxs / 2 },
  waiver: { gap: space.xs, paddingBottom: space.xs },
  decide: { gap: space.sm },
});

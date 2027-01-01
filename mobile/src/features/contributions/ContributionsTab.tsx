import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Segmented } from '../../components/ui';
import { t } from '../../i18n';
import { initials } from '../../lib/initials';
import { formatKes } from '../../lib/money';
import { formatDate } from '../../lib/nairobiTime';
import { space } from '../../theme';
import {
  Avatar,
  Button,
  Card,
  Dock,
  IconWell,
  ListGroup,
  ListRow,
  MoneyHero,
  type PillTone,
  SectionTitle,
  StatusPill,
  Text,
} from '../../ui';
import { isOfficial } from '../chamas/chamaApi';
import type { Deps } from '../m2/deps';
import type { CollectionMember } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { MemberObligations } from './MemberObligations';
import { NoCycleYet } from './NoCycleYet';
import { ReceiptForm } from './ReceiptForm';
import { CashbookRow, ObligationRow, PaymentRow, StatementRow } from './rows';
import { UnallocatedList } from './UnallocatedList';

type MemberView = 'obligations' | 'payments' | 'statement';
type OfficialView = 'collection' | 'cashbook' | 'unallocated' | 'mine';

/**
 * Contributions & Ledger tab. Members see what they owe, their payments and their statement.
 * Officials also get the collection list, the cashbook, the unmatched payment resolver and bank
 * slip entry. Every figure and status comes from the server.
 */
export function ContributionsTab({ deps, onPay }: { deps: Deps; onPay?: () => void }) {
  const official = isOfficial(deps.role);
  const [officialView, setOfficialView] = useState<OfficialView>('collection');
  const [memberView, setMemberView] = useState<MemberView>('obligations');
  const [receiptOpen, setReceiptOpen] = useState(false);
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed, official);
  const memberList = members.data?.members ?? [];

  const showMine = !official || officialView === 'mine';
  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} testID="contributions-tab">
        {official ? (
          <>
            <Segmented
              options={[
                { key: 'collection', label: t('ledger.view.collection') },
                { key: 'cashbook', label: t('ledger.view.cashbook') },
                { key: 'unallocated', label: t('ledger.view.unallocated') },
                { key: 'mine', label: t('ledger.view.mine') },
              ]}
              value={officialView}
              onChange={setOfficialView}
            />
            <Button
              variant="secondary"
              icon="receipt-long"
              label={t('receipt.open')}
              onPress={() => setReceiptOpen(true)}
            />
            <ReceiptForm
              deps={deps}
              members={memberList}
              visible={receiptOpen}
              onClose={() => setReceiptOpen(false)}
            />
          </>
        ) : null}
        {showMine ? (
          <>
            <CycleCard deps={deps} />
            <Segmented
              options={[
                { key: 'obligations', label: t('ledger.view.obligations') },
                { key: 'payments', label: t('ledger.view.payments') },
                { key: 'statement', label: t('ledger.view.statement') },
              ]}
              value={memberView}
              onChange={setMemberView}
            />
            {memberView === 'obligations' ? <MyObligations deps={deps} /> : null}
            {memberView === 'payments' ? <MyPayments deps={deps} /> : null}
            {memberView === 'statement' ? <MyStatement deps={deps} /> : null}
          </>
        ) : null}
        {official && officialView === 'collection' ? <CollectionList deps={deps} /> : null}
        {official && officialView === 'cashbook' ? <CashbookView deps={deps} /> : null}
        {official && officialView === 'unallocated' ? (
          <UnallocatedList deps={deps} members={memberList} />
        ) : null}
      </ScrollView>
      {showMine && onPay !== undefined ? (
        // No amount prefilled: the app never adds up what is owed (the server allocates).
        <Dock testID="contributions-dock">
          <Button
            icon="phone-android"
            label={t('home.member.pay')}
            onPress={onPay}
            testID="contributions-pay"
          />
        </Dock>
      ) : null}
    </View>
  );
}

function CycleCard({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['cycle', deps.chamaId], deps.m2.currentCycle, deps.callAuthed);
  if (query.data === undefined) {
    // No cycle yet answers 404: say so rather than showing an error.
    if (query.error !== null && !query.isFetching) {
      return (
        <Card>
          <View style={styles.cycle}>
            <IconWell name="event-busy" />
            <Text tone="secondary" style={styles.grow}>
              {t('ledger.cycle.none')}
            </Text>
          </View>
        </Card>
      );
    }
    return null;
  }
  const cycle = query.data;
  return (
    <Card testID="cycle-card">
      <View style={styles.cycle}>
        <IconWell name="event" />
        <View style={styles.grow}>
          <Text variant="small" tone="secondary">
            {t('ledger.cycle.title')}
          </Text>
          <Text variant="heading" style={styles.figure}>
            {formatKes(cycle.amount_minor)}
          </Text>
          <Text variant="small" tone="secondary">
            {t('ledger.cycle.due', { date: formatDate(cycle.due_date) })}
          </Text>
        </View>
      </View>
    </Card>
  );
}

/** Open obligations first ("To pay"), then settled ones ("Earlier"), each in the server's order. */
function MyObligations({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(
    ['obligations', deps.chamaId, 'me'],
    deps.m2.obligations('me'),
    deps.callAuthed,
  );
  return (
    <QueryBlock
      query={query}
      isEmpty={(d) => d.obligations.length === 0}
      emptyText={t('ledger.empty.obligations')}
    >
      {(data) => {
        const toPay = data.obligations.filter((o) => o.status === 'open');
        const earlier = data.obligations.filter((o) => o.status !== 'open');
        return (
          <>
            {toPay.length > 0 ? (
              <>
                <SectionTitle>{t('ledger.toPay')}</SectionTitle>
                <Card testID="obligations-open">
                  {toPay.map((o) => (
                    <ObligationRow key={o.obligation_id} item={o} />
                  ))}
                </Card>
              </>
            ) : null}
            {earlier.length > 0 ? (
              <>
                <SectionTitle>{t('ledger.earlier')}</SectionTitle>
                <Card testID="obligations-settled">
                  {earlier.map((o) => (
                    <ObligationRow key={o.obligation_id} item={o} />
                  ))}
                </Card>
              </>
            ) : null}
          </>
        );
      }}
    </QueryBlock>
  );
}

function MyPayments({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['payments', deps.chamaId, 'mine'], deps.m2.payments(true), deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.payments.length === 0} emptyText={t('ledger.empty.payments')}>
      {(data) => (
        <Card>
          {data.payments.map((p) => (
            <PaymentRow key={p.payment_id} item={p} />
          ))}
        </Card>
      )}
    </QueryBlock>
  );
}

function MyStatement({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['statement', deps.chamaId], deps.m2.statement, deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.entries.length === 0} emptyText={t('ledger.empty.statement')}>
      {(data) => (
        <Card>
          {data.entries.map((e, i) => (
            <StatementRow key={`${e.transaction_id}-${i}`} item={e} />
          ))}
        </Card>
      )}
    </QueryBlock>
  );
}

const COLLECTION_TONE: Readonly<Record<CollectionMember['status'], PillTone>> = {
  paid: 'success',
  partial: 'warning',
  unpaid: 'neutral',
  overdue: 'danger',
};

function CollectionList({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['collection', deps.chamaId], deps.m2.collection, deps.callAuthed);
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <QueryBlock
        query={query}
        isEmpty={(d) => d.cycle_id !== null && d.members.length === 0}
        emptyText={t('ledger.empty.collection')}
      >
        {(data) =>
          data.cycle_id === null ? (
            <NoCycleYet deps={deps} />
          ) : (
            <ListGroup>
              {data.members.map((m, i) => {
                const status = t(`collection.status.${m.status}`);
                const owed = t('obligation.balance', { amount: formatKes(m.balance_minor) });
                return (
                  <ListRow
                    key={m.member_id}
                    leading={<Avatar initials={initials(m.name)} />}
                    title={m.name}
                    subtitle={owed}
                    trailing={<StatusPill tone={COLLECTION_TONE[m.status]} label={status} />}
                    label={`${m.name}, ${status}, ${owed}`}
                    onPress={() => setOpen({ id: m.member_id, name: m.name })}
                    testID={`collection-${m.member_id}`}
                    last={i === data.members.length - 1}
                  />
                );
              })}
            </ListGroup>
          )
        }
      </QueryBlock>
      {open !== null ? (
        <MemberObligations deps={deps} memberId={open.id} name={open.name} onClose={() => setOpen(null)} />
      ) : null}
    </>
  );
}

function CashbookView({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['cashbook', deps.chamaId], deps.m2.cashbook, deps.callAuthed);
  return (
    <QueryBlock query={query}>
      {(data) => (
        <>
          <MoneyHero
            label={t('cashbook.balance')}
            value={formatKes(data.balance_minor)}
            testID="cashbook-balance"
          />
          {data.transactions.length === 0 ? (
            <Text tone="secondary">{t('ledger.empty.cashbook')}</Text>
          ) : (
            <Card>
              {data.transactions.map((tx) => (
                <CashbookRow key={tx.transaction_id} item={tx} />
              ))}
            </Card>
          )}
        </>
      )}
    </QueryBlock>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: space.md, gap: space.md, paddingBottom: space.lg },
  cycle: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grow: { flex: 1, minWidth: 0 },
  figure: { fontVariant: ['tabular-nums'] },
});

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { space } from '../../theme';
import { Banner, Button, Card, IconWell, SectionTitle, Text } from '../../ui';
import type { Member } from '../chamas/chamaApi';
import type { StepUpResult } from '../../auth/stepUp';
import { type Deps, writeFailure } from '../m2/deps';
import type { Receipt, UnallocatedPayment } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { OptionList } from './MemberPicker';

/**
 * The unmatched payment resolver: payments the server could not link to a member (till payments,
 * mistyped account numbers), then receipts an official recorded without a member. The server's
 * suggestions come first; assigning needs a fresh PIN.
 */
export function UnallocatedList({ deps, members }: { deps: Deps; members: readonly Member[] }) {
  const query = useAuthedQuery(['unallocated', deps.chamaId], deps.m2.unallocated, deps.callAuthed);
  const receipts = useAuthedQuery(
    ['unallocated-receipts', deps.chamaId],
    deps.m2.unallocatedReceipts,
    deps.callAuthed,
  );
  return (
    <>
      <QueryBlock
        query={query}
        isEmpty={(d) => d.payments.length === 0}
        emptyText={t('ledger.empty.unallocated')}
      >
        {(data) =>
          data.payments.map((p) => (
            <UnallocatedCard key={p.payment_id} deps={deps} payment={p} members={members} />
          ))
        }
      </QueryBlock>
      <QueryBlock query={receipts}>
        {(data) =>
          data.receipts.length === 0 ? null : (
            <>
              <SectionTitle>{t('resolver.receipts')}</SectionTitle>
              {data.receipts.map((r) => (
                <ReceiptCard key={r.receipt_id} deps={deps} receipt={r} members={members} />
              ))}
            </>
          )
        }
      </QueryBlock>
    </>
  );
}

/** A receipt recorded without a member: no payer details or suggestions, just the slip. */
function ReceiptCard({
  deps,
  receipt,
  members,
}: {
  deps: Deps;
  receipt: Receipt;
  members: readonly Member[];
}) {
  const active = members.filter((m) => m.status === 'active');
  return (
    <AssignCard
      testID={`unallocated-receipt-${receipt.receipt_id}`}
      amountMinor={receipt.amount_minor}
      lines={[
        `${formatDayMonth(receipt.received_on)} · ${t(`receipt.channel.${receipt.channel}`)} · ${receipt.reference}`,
        ...(receipt.note === '' ? [] : [receipt.note]),
      ]}
      options={active.map((m) => ({ key: m.membership_id, label: m.name, note: m.member_code }))}
      initial={null}
      assign={(memberId) =>
        deps.runWithStepUp(deps.m2.allocateReceipt(receipt.receipt_id, memberId), {
          reason: 'resolver.reason',
        })
      }
      doneText={t('resolver.receiptAssigned')}
      nameOf={(memberId) => active.find((m) => m.membership_id === memberId)?.name ?? ''}
    />
  );
}

function UnallocatedCard({
  deps,
  payment,
  members,
}: {
  deps: Deps;
  payment: UnallocatedPayment;
  members: readonly Member[];
}) {
  const suggested = new Set(payment.suggestions.map((s) => s.member_id));
  const active = members.filter((m) => m.status === 'active');
  const ordered = [
    ...active.filter((m) => suggested.has(m.membership_id)),
    ...active.filter((m) => !suggested.has(m.membership_id)),
  ];
  return (
    <AssignCard
      testID={`unallocated-${payment.payment_id}`}
      amountMinor={payment.amount_minor}
      lines={[
        `${formatDayMonth(payment.received_at)} · ${payment.mpesa_receipt}`,
        ...(payment.payer_masked !== null ? [t('resolver.payer', { payer: payment.payer_masked })] : []),
        ...(payment.bill_ref !== null && payment.bill_ref !== ''
          ? [t('resolver.billRef', { ref: payment.bill_ref })]
          : []),
      ]}
      options={ordered.map((m) => ({
        key: m.membership_id,
        label: m.name,
        note: suggested.has(m.membership_id) ? t('resolver.suggested') : m.member_code,
      }))}
      initial={payment.suggestions[0]?.member_id ?? null}
      assign={(memberId) =>
        deps.runWithStepUp(deps.m2.allocate(payment.payment_id, memberId), { reason: 'resolver.reason' })
      }
      doneText={t('resolver.assigned')}
      nameOf={(memberId) => active.find((m) => m.membership_id === memberId)?.name ?? ''}
    />
  );
}

/** One unmatched item: its details, a member picker and the assign button (fresh PIN). */
function AssignCard({
  testID,
  amountMinor,
  lines,
  options,
  initial,
  assign,
  doneText,
  nameOf,
}: {
  testID: string;
  amountMinor: number;
  lines: readonly string[];
  options: readonly { key: string; label: string; note: string }[];
  initial: string | null;
  assign: (memberId: string) => Promise<StepUpResult<unknown>>;
  doneText: string;
  nameOf: (memberId: string) => string;
}) {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<string | null>(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const chosen = options.find((o) => o.key === choice);

  async function onAssign(): Promise<void> {
    if (chosen === undefined) return;
    setBusy(true);
    const result = await assign(chosen.key);
    setBusy(false);
    if (result.ok) {
      setMessage({ text: doneText, ok: true });
      void queryClient.invalidateQueries();
      return;
    }
    const text = writeFailure(result);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <Card testID={testID}>
      <View style={styles.head}>
        <IconWell name="call-received" />
        <View style={styles.grow}>
          <Text variant="figure">{formatKes(amountMinor)}</Text>
          {lines.map((line) => (
            <Text key={line} variant="small" tone="secondary">
              {line}
            </Text>
          ))}
        </View>
      </View>
      <View style={styles.pick}>
        <OptionList label={t('receipt.member')} value={choice} onChange={setChoice} options={options} />
      </View>
      {message !== null ? <Banner tone={message.ok ? 'success' : 'error'} message={message.text} /> : null}
      {chosen !== undefined ? (
        <Button
          label={t('resolver.assign', { name: nameOf(chosen.key) })}
          busy={busy}
          onPress={() => void onAssign()}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  grow: { flex: 1, minWidth: 0, gap: space.xxs / 2 },
  pick: { marginVertical: space.xs },
});

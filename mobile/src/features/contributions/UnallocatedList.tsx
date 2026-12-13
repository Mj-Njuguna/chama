import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { ApiError } from '../../api/errors';
import { Button } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { Card, SectionLabel } from '../app/kit';
import { c } from '../app/theme';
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
              <SectionLabel>{t('resolver.receipts')}</SectionLabel>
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
      known={(e) =>
        e.code === 'state_conflict' && e.reason === 'same_official' ? 'resolver.receiptSameOfficial' : null
      }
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
  known,
  nameOf,
}: {
  testID: string;
  amountMinor: number;
  lines: readonly string[];
  options: readonly { key: string; label: string; note: string }[];
  initial: string | null;
  assign: (memberId: string) => Promise<StepUpResult<unknown>>;
  doneText: string;
  /** Refusals with their own message; anything else is the generic failure. */
  known?: (error: ApiError) => MessageKey | null;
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
    const text = writeFailure(result, known);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <Card testID={testID}>
      <Text style={styles.amount}>{formatKes(amountMinor)}</Text>
      {lines.map((line) => (
        <Text key={line} style={styles.detail}>
          {line}
        </Text>
      ))}
      <View style={styles.pick}>
        <OptionList label={t('receipt.member')} value={choice} onChange={setChoice} options={options} />
      </View>
      {message !== null ? (
        <Text
          style={[styles.detail, { color: message.ok ? c.green : c.alertText }]}
          accessibilityLiveRegion="polite"
        >
          {message.text}
        </Text>
      ) : null}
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
  amount: { fontSize: 20, fontWeight: '700', color: c.ink },
  detail: { fontSize: 14, color: c.muted },
  pick: { marginVertical: 8 },
});

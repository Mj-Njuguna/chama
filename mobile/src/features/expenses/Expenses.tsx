import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Body, Button, LinkButton, Segmented, TextField, Title } from '../../components/ui';
import type { ApiError } from '../../api/errors';
import { type MessageKey, t } from '../../i18n';
import { formatKes, parseKesInput } from '../../lib/money';
import { formatDayMonth, nairobiToday } from '../../lib/nairobiTime';
import { space } from '../../theme';
import { Button as UiButton } from '../../ui';
import { Card, SectionLabel } from '../app/kit';
import { c } from '../app/theme';
import type { Member } from '../chamas/chamaApi';
import { OptionList } from '../contributions/MemberPicker';
import { LineItem } from '../contributions/rows';
import { type Deps, writeFailure } from '../m2/deps';
import type { Expense, ExpenseIn } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';

type Category = ExpenseIn['category'];
type PaidFrom = ExpenseIn['paid_from'];

const CATEGORIES: readonly Category[] = [
  'welfare_payout',
  'bank_charges',
  'meeting_costs',
  'transport',
  'stationery',
  'other',
];
const CATEGORY_LABEL: Record<Category, MessageKey> = {
  welfare_payout: 'expense.category.welfare_payout',
  bank_charges: 'expense.category.bank_charges',
  meeting_costs: 'expense.category.meeting_costs',
  transport: 'expense.category.transport',
  stationery: 'expense.category.stationery',
  other: 'expense.category.other',
};
const PAID_FROM_LABEL: Record<PaidFrom, MessageKey> = {
  mpesa: 'expense.paidFrom.mpesa',
  bank: 'expense.paidFrom.bank',
  cash: 'expense.paidFrom.cash',
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The server's answers an official can act on. */
function expenseError(e: ApiError): MessageKey | null {
  if (e.code === 'state_conflict' && e.reason === 'needs_second_official')
    return 'expense.needsSecondOfficial';
  if (e.code === 'state_conflict' && e.reason === 'expense_decided') return 'expense.alreadyDecided';
  if (e.code === 'state_conflict' && e.reason === 'same_official') return 'expense.yours';
  if (e.code === 'validation_error') return 'expense.invalid';
  return null;
}

/**
 * Expenses (W4.1, officials only): the ones waiting for a decision, and "Record an expense".
 * One official records; a DIFFERENT official approves or rejects with a fresh PIN. The server
 * enforces both; the app only hides the buttons from the official who recorded it.
 */
export function ExpensesCard({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(
    ['expenses', deps.chamaId, 'pending'],
    deps.m2.expenses('pending'),
    deps.callAuthed,
  );
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  const [formOpen, setFormOpen] = useState(false);
  const list = members.data?.members ?? [];
  const mine = list.find((m) => m.user_id === deps.myUserId)?.membership_id ?? null;
  return (
    <Card testID="expenses">
      <SectionLabel>{t('expense.pending')}</SectionLabel>
      <QueryBlock query={query} isEmpty={(d) => d.expenses.length === 0} emptyText={t('expense.none')}>
        {(data) =>
          data.expenses.map((e) => (
            <ExpenseRow key={e.expense_id} deps={deps} expense={e} members={list} myMembershipId={mine} />
          ))
        }
      </QueryBlock>
      <Button label={t('expense.record')} onPress={() => setFormOpen(true)} />
      {formOpen ? <ExpenseForm deps={deps} visible={formOpen} onClose={() => setFormOpen(false)} /> : null}
    </Card>
  );
}

export function ExpenseRow({
  deps,
  expense,
  members,
  myMembershipId,
}: {
  deps: Deps;
  expense: Expense;
  members: readonly Member[];
  myMembershipId: string | null;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const recorder = members.find((m) => m.membership_id === expense.recorded_by_member_id)?.name ?? '';
  // Maker-checker: the official who recorded it may not decide. The server enforces this too.
  const recordedByMe = myMembershipId !== null && expense.recorded_by_member_id === myMembershipId;
  const detail = [
    formatDayMonth(expense.spent_on),
    t(PAID_FROM_LABEL[expense.paid_from]),
    expense.note,
    recorder === '' ? '' : t('expense.recordedBy', { name: recorder }),
  ]
    .filter((part) => part !== '')
    .join(' · ');

  // Approve and reject both need a fresh PIN; a rejection is final and posts nothing.
  async function decide(decision: 'approve' | 'reject'): Promise<void> {
    setBusy(true);
    const call =
      decision === 'approve'
        ? deps.m2.approveExpense(expense.expense_id)
        : deps.m2.rejectExpense(expense.expense_id);
    const result = await deps.runWithStepUp(call, { reason: 'expense.reasonStepUp' });
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t(decision === 'approve' ? 'expense.approved' : 'expense.rejected'), ok: true });
      void queryClient.invalidateQueries();
      return;
    }
    const text = writeFailure(result, expenseError);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <View style={styles.row} testID={`expense-${expense.expense_id}`}>
      <LineItem
        title={t(CATEGORY_LABEL[expense.category])}
        detail={detail}
        amount={formatKes(expense.amount_minor)}
      />
      {message !== null ? (
        <Text style={{ color: message.ok ? c.green : c.alertText }} accessibilityLiveRegion="polite">
          {message.text}
        </Text>
      ) : recordedByMe ? (
        <Text style={styles.note}>{t('expense.yours')}</Text>
      ) : (
        <View style={styles.decide}>
          <Button label={t('expense.approve')} busy={busy} onPress={() => void decide('approve')} />
          <UiButton
            variant="secondary"
            label={t('expense.reject')}
            disabled={busy}
            onPress={() => void decide('reject')}
          />
        </View>
      )}
    </View>
  );
}

/**
 * Record an expense (an official, fresh PIN through the step-up provider). Nothing is posted until
 * a different official approves it. "Other" needs a note; the server checks everything again.
 */
export function ExpenseForm({
  deps,
  visible,
  onClose,
  nowMs = Date.now,
}: {
  deps: Deps;
  visible: boolean;
  onClose: () => void;
  nowMs?: () => number;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<Category>('bank_charges');
  const [paidFrom, setPaidFrom] = useState<PaidFrom>('mpesa');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => nairobiToday(nowMs()));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function submit(): Promise<void> {
    const minor = parseKesInput(amount);
    if (minor === null || !DATE.test(date)) {
      setMessage({ text: t('expense.invalid'), ok: false });
      return;
    }
    if (category === 'other' && note.trim() === '') {
      setMessage({ text: t('expense.noteRequired'), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await deps.runWithStepUp(
      deps.m2.createExpense({
        category,
        paid_from: paidFrom,
        amount_minor: minor,
        spent_on: date,
        note: note.trim(),
      }),
      { reason: 'expense.reasonStepUp' },
    );
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t('expense.saved'), ok: true });
      setAmount('');
      setNote('');
      void queryClient.invalidateQueries();
      return;
    }
    const text = writeFailure(result, expenseError);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView contentContainerStyle={styles.screen} testID="expense-form">
        <Title>{t('expense.title')}</Title>
        <OptionList
          label={t('expense.category')}
          value={category}
          onChange={(key) => setCategory(key as Category)}
          options={CATEGORIES.map((key) => ({ key, label: t(CATEGORY_LABEL[key]) }))}
        />
        <Text style={styles.label}>{t('expense.paidFrom')}</Text>
        <Segmented
          options={(['mpesa', 'bank', 'cash'] as const).map((key) => ({
            key,
            label: t(PAID_FROM_LABEL[key]),
          }))}
          value={paidFrom}
          onChange={setPaidFrom}
        />
        <TextField
          label={t('expense.amount')}
          value={amount}
          onChangeText={setAmount}
          keyboardType="number-pad"
          testID="expense-amount"
        />
        <TextField
          label={t('expense.date')}
          value={date}
          onChangeText={setDate}
          testID="expense-date"
          maxLength={10}
        />
        <TextField
          label={t(category === 'other' ? 'expense.noteRequiredLabel' : 'expense.note')}
          value={note}
          onChangeText={setNote}
          maxLength={200}
          testID="expense-note"
        />
        {message !== null ? (
          <Text
            style={message.ok ? styles.ok : styles.bad}
            accessibilityLiveRegion="polite"
            testID="expense-message"
          >
            {message.text}
          </Text>
        ) : null}
        <Button label={t('expense.submit')} busy={busy} onPress={() => void submit()} />
        <LinkButton label={t('common.close')} onPress={onClose} />
        <Body tone="muted">{t('expense.explain')}</Body>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { padding: space.lg, gap: space.md, backgroundColor: c.white },
  row: { gap: space.xs, paddingVertical: space.xs },
  decide: { gap: space.sm },
  label: { color: c.ink, fontSize: 15 },
  note: { fontSize: 13, color: c.muted },
  ok: { color: c.green },
  bad: { color: c.alertText },
});

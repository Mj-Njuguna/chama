import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { StyleSheet, Text, type TextInputInstance, View } from 'react-native';

import { TextField } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { type } from '../../theme';
import { c, type ColorToken } from '../app/theme';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import type { AgingBucket, AttentionItem, DefaultCase } from './api';
import { type LoanDeps, loanKeys } from './deps';
import { conflictReason, KV, loanStyles, loanWriteFailure, OutlineButton, Pill, StatusLine } from './parts';

const BUCKET: Record<AgingBucket, { label: MessageKey; fill: ColorToken }> = {
  current: { label: 'loans.book.current', fill: 'ageCurrent' },
  days_1_30: { label: 'loans.book.d1_30', fill: 'age1to30' },
  days_31_90: { label: 'loans.book.d31_90', fill: 'age31to90' },
  days_90_plus: { label: 'loans.book.d90plus', fill: 'age90plus' },
};

/** Officials: money out on loan, arrears by age and the loans that need attention. */
export function LoanBookView({ deps }: { deps: LoanDeps }) {
  const query = useAuthedQuery(loanKeys.book(deps.chamaId), deps.loans.loanBook, deps.callAuthed);
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  const myMembershipId =
    members.data?.members.find((m) => m.user_id === deps.myUserId)?.membership_id ?? null;
  return (
    <QueryBlock query={query}>
      {(book) => (
        <View style={loanStyles.stack} testID="loan-book">
          <View style={loanStyles.row2}>
            <View style={[styles.tile, loanStyles.half]}>
              <Text style={styles.small}>{t('loans.book.out')}</Text>
              <Text style={styles.tileValue}>{formatKes(book.outstanding_principal_minor)}</Text>
              <Text style={styles.tiny}>{t('loans.book.activeCount', { count: book.active_loans })}</Text>
            </View>
            <View style={[styles.tile, loanStyles.half]}>
              <Text style={styles.small}>{t('loans.book.interest')}</Text>
              <Text style={styles.tileValue}>{formatKes(book.interest_earned_minor)}</Text>
              <Text style={styles.tiny}>{t('loans.book.thisCycle')}</Text>
            </View>
          </View>

          <View style={styles.card} testID="aging">
            <Text style={loanStyles.cardTitle}>{t('loans.book.aging')}</Text>
            {book.aging.map((b) => {
              const meta = BUCKET[b.bucket];
              const late = b.bucket === 'days_90_plus' && b.principal_minor > 0;
              return (
                <View
                  key={b.bucket}
                  style={styles.ageRow}
                  accessible
                  accessibilityLabel={`${t(meta.label)}: ${formatKes(b.principal_minor)}`}
                >
                  <Text style={styles.ageLabel}>{t(meta.label)}</Text>
                  <View style={styles.track}>
                    <View
                      style={[
                        styles.fill,
                        { width: `${Math.max(0, Math.min(100, b.percent))}%`, backgroundColor: c[meta.fill] },
                      ]}
                    />
                  </View>
                  <Text style={[styles.ageValue, late && { color: c.alertText }]}>
                    {formatKes(b.principal_minor)}
                  </Text>
                </View>
              );
            })}
            <Text style={styles.tiny}>{t('loans.book.agingNote')}</Text>
          </View>

          <Text style={loanStyles.section}>{t('loans.book.attention')}</Text>
          {book.attention.length === 0 ? (
            <Text style={styles.empty}>{t('loans.book.allCurrent')}</Text>
          ) : (
            <View style={styles.list}>
              {book.attention.map((item, i) => (
                <AttentionRow
                  key={item.loan_id}
                  deps={deps}
                  item={item}
                  first={i === 0}
                  myMembershipId={myMembershipId}
                />
              ))}
            </View>
          )}
          {book.attention.some((a) => a.default_eligible || a.default_status !== null) ? (
            <Text style={loanStyles.footNote}>{t('loans.book.defaultNote')}</Text>
          ) : null}
        </View>
      )}
    </QueryBlock>
  );
}

type DefaultStep = 'propose' | 'declare' | 'recoveryRequest' | 'recoveryApprove';

/** Which default action, if any, the server's status offers this official now. */
export function defaultStep(item: AttentionItem, myMembershipId: string | null): DefaultStep | null {
  if (item.default_status === null) return item.default_eligible ? 'propose' : null;
  if (item.default_status === 'proposed') {
    // Maker-checker: the proposer never confirms. Unknown identity: let the server decide.
    return myMembershipId !== null && item.default_proposed_by_member_id === myMembershipId
      ? null
      : 'declare';
  }
  if (item.default_status === 'declared') return 'recoveryRequest';
  if (item.default_status === 'recovery_requested') return 'recoveryApprove';
  return null;
}

const STEP_BUTTON: Record<DefaultStep, MessageKey> = {
  propose: 'loans.default.propose',
  declare: 'loans.default.confirm',
  recoveryRequest: 'loans.default.recoveryRequest',
  recoveryApprove: 'loans.default.recoveryApprove',
};

const STEP_DONE: Record<DefaultStep, MessageKey> = {
  propose: 'loans.default.proposed',
  declare: 'loans.default.declared',
  recoveryRequest: 'loans.default.recoveryRequested',
  recoveryApprove: 'loans.default.recovered',
};

/** One late loan, with the default declaration step the server allows now (two officials, PIN). */
function AttentionRow({
  deps,
  item,
  first,
  myMembershipId,
}: {
  deps: LoanDeps;
  item: AttentionItem;
  first: boolean;
  myMembershipId: string | null;
}) {
  const queryClient = useQueryClient();
  const [proposing, setProposing] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [result, setResult] = useState<DefaultCase | null>(null);
  const reasonRef = useRef<TextInputInstance>(null);
  const step = result === null ? defaultStep(item, myMembershipId) : null;
  const proposedByMe =
    item.default_status === 'proposed' &&
    myMembershipId !== null &&
    item.default_proposed_by_member_id === myMembershipId;

  async function act(kind: DefaultStep): Promise<void> {
    if (kind === 'propose' && reason.trim() === '') {
      setReasonError(t('loans.review.reasonMissing'));
      setStatus({ text: t('loans.form.fix'), ok: false });
      reasonRef.current?.focus();
      return;
    }
    const call =
      kind === 'propose'
        ? deps.loans.proposeDefault(item.loan_id, reason.trim())
        : kind === 'declare'
          ? deps.loans.declareDefault(item.loan_id)
          : kind === 'recoveryRequest'
            ? deps.loans.requestRecovery(item.loan_id)
            : deps.loans.approveRecovery(item.loan_id);
    setBusy(true);
    setStatus(null);
    const outcome = await deps.runWithStepUp(call, { reason: 'loans.default.stepUp' });
    setBusy(false);
    if (outcome.ok) {
      setProposing(false);
      setResult(outcome.data);
      setStatus({ text: t(STEP_DONE[kind]), ok: true });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    // Recovery waits for the guarantor notice period to end (the server says not_eligible).
    const text =
      kind === 'recoveryRequest' && conflictReason(outcome) === 'not_eligible'
        ? t('loans.default.noticeNotOver')
        : loanWriteFailure(outcome);
    if (text !== null) setStatus({ text, ok: false });
  }

  const detail = [
    t(item.installments_late === 1 ? 'loans.book.lateOne' : 'loans.book.lateMany', {
      count: item.installments_late,
    }),
    t('loans.book.owing', { amount: formatKes(item.outstanding_principal_minor) }),
    item.default_status === null ? null : defaultStatusLabel(item.default_status),
  ]
    .filter((x) => x !== null)
    .join(' · ');

  return (
    <View style={[styles.row, !first && styles.rowLine]} testID={`attention-${item.loan_id}`}>
      <View
        style={styles.rowTop}
        accessible
        accessibilityLabel={`${item.borrower_name}, ${detail}, ${t('loans.book.days', { count: item.days_late })}`}
      >
        <View style={styles.rowText}>
          <Text style={styles.name}>{item.borrower_name}</Text>
          <Text style={styles.small}>{detail}</Text>
        </View>
        <Pill
          label={t('loans.book.days', { count: item.days_late })}
          tone={item.days_late > 90 ? 'bad' : 'warn'}
        />
      </View>
      {proposedByMe && result === null ? <Text style={styles.small}>{t('loans.default.yours')}</Text> : null}
      {step === 'propose' && proposing ? (
        <>
          <TextField
            label={t('loans.default.reason')}
            value={reason}
            onChangeText={(v) => {
              setReason(v);
              setReasonError(undefined);
            }}
            maxLength={200}
            inputRef={reasonRef}
            testID={`default-reason-${item.loan_id}`}
            {...(reasonError === undefined ? {} : { error: reasonError })}
          />
          <View style={loanStyles.row2}>
            <View style={loanStyles.half}>
              <OutlineButton label={t('common.cancel')} onPress={() => setProposing(false)} />
            </View>
            <View style={loanStyles.half}>
              <OutlineButton
                label={t('loans.default.send')}
                tone="danger"
                disabled={busy}
                onPress={() => void act('propose')}
                testID={`default-send-${item.loan_id}`}
              />
            </View>
          </View>
        </>
      ) : step !== null ? (
        <OutlineButton
          label={t(STEP_BUTTON[step], { name: item.borrower_name })}
          tone="danger"
          disabled={busy}
          onPress={() => (step === 'propose' ? setProposing(true) : void act(step))}
          testID={`default-${step}-${item.loan_id}`}
        />
      ) : null}
      {result !== null ? <DefaultSummary item={result} /> : null}
      <StatusLine status={status} />
    </View>
  );
}

const DEFAULT_STATUS: Readonly<Record<string, MessageKey>> = {
  proposed: 'loans.defaultStatus.proposed',
  declared: 'loans.defaultStatus.declared',
  recovery_requested: 'loans.defaultStatus.recovery_requested',
  recovered: 'loans.defaultStatus.recovered',
  withdrawn: 'loans.defaultStatus.withdrawn',
};

function defaultStatusLabel(status: string): string {
  return t(DEFAULT_STATUS[status] ?? 'loans.defaultStatus.other');
}

/** The server's recovery figures after a default step. The app shows them; it never splits them. */
function DefaultSummary({ item }: { item: DefaultCase }) {
  return (
    <View style={styles.summary} testID={`default-case-${item.loan_id}`}>
      <KV label={t('loans.default.status')} value={defaultStatusLabel(item.status)} />
      <KV label={t('loans.default.principalDue')} value={formatKes(item.principal_due_minor)} />
      <KV label={t('loans.default.interestDue')} value={formatKes(item.interest_due_minor)} />
      <KV label={t('loans.default.fromBorrower')} value={formatKes(item.from_borrower_minor)} />
      <KV label={t('loans.default.fromGuarantors')} value={formatKes(item.from_guarantors_minor)} />
      <KV label={t('loans.default.residual')} value={formatKes(item.residual_minor)} />
      {item.notice_until !== null ? (
        <KV label={t('loans.default.noticeUntil')} value={formatDayMonth(item.notice_until)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    backgroundColor: c.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.border,
    padding: 14,
    gap: 4,
  },
  tileValue: { ...type.title, fontVariant: ['tabular-nums'], color: c.ink },
  small: { ...type.small, color: c.muted },
  tiny: { ...type.small, color: c.muted },
  empty: { ...type.body, color: c.muted },
  card: {
    backgroundColor: c.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
  },
  ageRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ageLabel: { width: 84, ...type.small, color: c.muted },
  track: { flex: 1, height: 10, borderRadius: 5, backgroundColor: c.line, overflow: 'hidden' },
  fill: { height: 10 },
  ageValue: {
    width: 96,
    textAlign: 'right',
    ...type.small,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    color: c.ink,
  },
  list: { backgroundColor: c.white, borderRadius: 16, borderWidth: 1, borderColor: c.border },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  rowLine: { borderTopWidth: 1, borderTopColor: c.line },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, gap: 2 },
  name: { ...type.bodyStrong, color: c.ink },
  summary: { gap: 4, backgroundColor: c.surface, borderRadius: 12, padding: 12 },
});

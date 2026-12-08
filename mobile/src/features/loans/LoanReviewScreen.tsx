import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, type TextInputInstance, View } from 'react-native';

import { Button, Segmented, TextField } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import type { DisbursementChannel, LoanDetail, ReviewStep } from './api';
import { type LoanDeps, loanKeys } from './deps';
import {
  CoverBreakdown,
  KV,
  LoanCard,
  LoanPage,
  loanStyles,
  loanWriteFailure,
  OutlineButton,
  rateLabel,
  StatusLine,
  Stepper,
} from './parts';

type Status = { text: string; ok: boolean } | null;

const CHECKS: Record<string, MessageKey> = {
  within_multiplier: 'loans.check.within_multiplier',
  no_other_active_loan: 'loans.check.no_other_active_loan',
  group_cash_after: 'loans.check.group_cash_after',
  contributions_up_to_date: 'loans.check.contributions_up_to_date',
  guarantors_confirmed: 'loans.check.guarantors_confirmed',
};

const NEXT_AFTER: Record<ReviewStep, MessageKey> = {
  treasurer_review: 'loans.review.nextChair',
  chair_approval: 'loans.review.nextDisburse',
  disbursement: 'loans.review.nextRepay',
};

/**
 * An official's view of one loan: the approval steps, how the principal is covered, the server's
 * eligibility checks, and the one action the server gives this official now (approve/reject a
 * review step, or record the disbursement). Every action asks for the step-up PIN.
 */
export function LoanReviewScreen({
  deps,
  loanId,
  onClose,
}: {
  deps: LoanDeps;
  loanId: string;
  onClose: () => void;
}) {
  const query = useAuthedQuery(
    loanKeys.detail(deps.chamaId, loanId),
    deps.loans.detail(loanId),
    deps.callAuthed,
  );
  const loan = query.data;
  return (
    <LoanPage
      title={
        loan === undefined
          ? t('loans.review.title')
          : t('loans.review.heading', { name: loan.borrower_name, amount: formatKes(loan.principal_minor) })
      }
      {...(loan === undefined
        ? {}
        : {
            subtitle: t('loans.review.subtitle', {
              months: loan.term_months,
              rate: rateLabel(loan.rate_bp, loan.interest_method),
              installment: formatKes(loan.installment_minor),
            }),
          })}
      onBack={onClose}
      {...(loan === undefined ? {} : { footer: <Actions deps={deps} loan={loan} /> })}
      testID="loan-review"
    >
      <QueryBlock query={query}>{(data) => <ReviewBody loan={data} />}</QueryBlock>
    </LoanPage>
  );
}

function ReviewBody({ loan }: { loan: LoanDetail }) {
  const pledged = loan.pledges.filter((p) => p.pledged_minor !== null && p.status !== 'released');
  return (
    <>
      <Stepper steps={loan.steps} myStep={loan.my_action !== null && loan.my_part !== 'borrower'} />
      {loan.rejection_reason !== null ? (
        <LoanCard testID="rejection">
          <Text style={loanStyles.cardTitle}>{t('loans.review.rejected')}</Text>
          <Text style={loanStyles.note}>{loan.rejection_reason}</Text>
        </LoanCard>
      ) : null}
      <CoverBreakdown
        ownMinor={loan.own_cover_minor}
        parts={pledged.map((p) => ({
          key: p.pledge_id,
          label:
            p.responded_at === null
              ? p.guarantor_name
              : t('loans.cover.guarantor', { name: p.guarantor_name, date: formatDayMonth(p.responded_at) }),
          minor: p.pledged_minor ?? 0,
        }))}
      />
      {loan.pledges.some((p) => p.status === 'requested') ? (
        <Text style={loanStyles.note}>{t('loans.review.waitingPledges')}</Text>
      ) : null}
      {loan.checks.length > 0 ? (
        <LoanCard testID="checks">
          <Text style={loanStyles.cardTitle}>{t('loans.review.checks')}</Text>
          {loan.checks.map((check) => (
            <KV
              key={check.code}
              label={t(CHECKS[check.code] ?? 'loans.check.other')}
              value={
                check.value_minor !== null
                  ? formatKes(check.value_minor)
                  : t(check.passed ? 'loans.check.pass' : 'loans.check.fail')
              }
              tone={check.passed ? 'good' : 'bad'}
            />
          ))}
        </LoanCard>
      ) : null}
      {loan.disbursement !== null ? (
        <LoanCard>
          <Text style={loanStyles.cardTitle}>{t('loans.disburse.recorded')}</Text>
          <KV label={t('loans.disburse.channel')} value={t(`loans.channel.${loan.disbursement.channel}`)} />
          <KV label={t('loans.disburse.reference')} value={loan.disbursement.reference} />
          <KV label={t('loans.disburse.on')} value={formatDayMonth(loan.disbursement.disbursed_on)} />
        </LoanCard>
      ) : null}
      <LoanCard>
        <KV label={t('loans.review.purpose')} value={loan.purpose} />
      </LoanCard>
    </>
  );
}

/** The footer: only what the server lets this official do now, never for the borrower. */
function Actions({ deps, loan }: { deps: LoanDeps; loan: LoanDetail }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'idle' | 'reject'>('idle');
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [channel, setChannel] = useState<DisbursementChannel>('mpesa');
  const [reference, setReference] = useState('');
  const [referenceError, setReferenceError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const reasonRef = useRef<TextInputInstance>(null);
  const referenceRef = useRef<TextInputInstance>(null);

  const action = loan.my_part === 'borrower' ? null : loan.my_action;
  const step = loan.waiting_on?.step ?? 'treasurer_review';

  async function run(kind: 'approve' | 'reject' | 'disburse'): Promise<void> {
    if (kind === 'reject' && reason.trim() === '') {
      setReasonError(t('loans.review.reasonMissing'));
      setStatus({ text: t('loans.form.fix'), ok: false });
      reasonRef.current?.focus();
      return;
    }
    if (kind === 'disburse' && reference.trim() === '') {
      setReferenceError(t('loans.disburse.referenceMissing'));
      setStatus({ text: t('loans.form.fix'), ok: false });
      referenceRef.current?.focus();
      return;
    }
    setBusy(true);
    setStatus(null);
    const call =
      kind === 'approve'
        ? deps.loans.approve(loan.loan_id)
        : kind === 'reject'
          ? deps.loans.reject(loan.loan_id, reason.trim())
          : deps.loans.disburse(loan.loan_id, channel, reference.trim());
    const result = await deps.runWithStepUp(call, {
      reason: kind === 'disburse' ? 'loans.disburse.stepUp' : 'loans.review.stepUp',
    });
    setBusy(false);
    if (result.ok) {
      setFinished(true);
      setMode('idle');
      setStatus({
        text: t(
          kind === 'approve'
            ? 'loans.review.approved'
            : kind === 'reject'
              ? 'loans.review.rejectedDone'
              : 'loans.disburse.done',
        ),
        ok: true,
      });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  if (finished || action === null) {
    return (
      <>
        <StatusLine status={status} />
        {finished ? null : <Text style={loanStyles.footNote}>{waitingText(loan)}</Text>}
      </>
    );
  }

  if (action === 'disburse') {
    return (
      <View style={loanStyles.stack} testID="disburse-form">
        <Text style={loanStyles.cardTitle}>{t('loans.disburse.title')}</Text>
        <Segmented
          options={[
            { key: 'mpesa', label: t('loans.channel.mpesa') },
            { key: 'bank', label: t('loans.channel.bank') },
            { key: 'cash', label: t('loans.channel.cash') },
          ]}
          value={channel}
          onChange={setChannel}
        />
        <TextField
          label={t('loans.disburse.reference')}
          value={reference}
          onChangeText={(v) => {
            setReference(v);
            setReferenceError(undefined);
          }}
          maxLength={64}
          hint={t('loans.disburse.referenceHint')}
          inputRef={referenceRef}
          testID="disburse-reference"
          {...(referenceError === undefined ? {} : { error: referenceError })}
        />
        <Button label={t('loans.disburse.submit')} busy={busy} onPress={() => void run('disburse')} />
        <Text style={loanStyles.footNote}>{t('loans.disburse.note')}</Text>
        <StatusLine status={status} />
      </View>
    );
  }

  if (mode === 'reject') {
    return (
      <View style={loanStyles.stack} testID="reject-form">
        <TextField
          label={t('loans.review.reason')}
          value={reason}
          onChangeText={(v) => {
            setReason(v);
            setReasonError(undefined);
          }}
          maxLength={200}
          hint={t('loans.review.reasonHint')}
          inputRef={reasonRef}
          testID="reject-reason"
          {...(reasonError === undefined ? {} : { error: reasonError })}
        />
        <View style={loanStyles.row2}>
          <View style={loanStyles.half}>
            <OutlineButton label={t('common.cancel')} onPress={() => setMode('idle')} />
          </View>
          <View style={loanStyles.half}>
            <OutlineButton
              label={t('loans.review.rejectConfirm')}
              tone="danger"
              disabled={busy}
              onPress={() => void run('reject')}
              testID="reject-confirm"
            />
          </View>
        </View>
        <StatusLine status={status} />
      </View>
    );
  }

  return (
    <View style={loanStyles.stack} testID="approve-actions">
      <View style={loanStyles.row2}>
        <View style={loanStyles.half}>
          <OutlineButton
            label={t('loans.review.reject')}
            tone="danger"
            disabled={busy}
            onPress={() => setMode('reject')}
            testID="review-reject"
          />
        </View>
        <View style={loanStyles.half}>
          <Button label={t('loans.review.approve')} busy={busy} onPress={() => void run('approve')} />
        </View>
      </View>
      <Text style={loanStyles.footNote}>{t('loans.review.pinNote', { next: t(NEXT_AFTER[step]) })}</Text>
      <StatusLine status={status} />
    </View>
  );
}

function waitingText(loan: LoanDetail): string {
  if (loan.my_part === 'borrower') return t('loans.review.yourOwn');
  if (loan.waiting_on === null) return t(`loans.state.${loan.state}`);
  return t('loans.review.waitingFor', {
    name: loan.waiting_on.member_name,
    step: t(`loans.step.${loan.waiting_on.step}`),
  });
}

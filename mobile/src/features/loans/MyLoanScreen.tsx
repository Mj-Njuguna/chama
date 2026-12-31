import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { StyleSheet, Text, type TextInputInstance, View } from 'react-native';

import { newInstallationId } from '../../auth/newInstallationId';
import { Button, Segmented, TextField } from '../../components/ui';
import { t } from '../../i18n';
import { formatKes, parseKesInput } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { borderWidth, radius, space, type } from '../../theme';
import { Banner, MiniFigure, MoneyHero, ProgressBar } from '../../ui';
import { c } from '../app/theme';
import { QueryBlock } from '../m2/QueryBlock';
import { PayModal } from '../payments/PayModal';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { type InstallmentRow, LIVE_STATES, type LoanDetail } from './api';
import { type LoanDeps, loanKeys } from './deps';
import {
  conflictReason,
  KV,
  LoanCard,
  LoanPage,
  loanStyles,
  loanWriteFailure,
  OutlineButton,
  Pill,
  pledgeStatusLabel,
  rateLabel,
  StatusLine,
  stateTone,
  Stepper,
} from './parts';

/**
 * The borrower's own loan. Before disbursement: the approval steps and guarantor answers, with a
 * cancel while that is still allowed. After: the server's repayment schedule and a one-tap M-Pesa
 * payment through the shared PayModal (the server allocates: fines, then due installments, then
 * contributions).
 */
export function MyLoanScreen({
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
  const [paying, setPaying] = useState(false);
  const loan = query.data;
  const live = loan !== undefined && LIVE_STATES.includes(loan.state);
  const next = loan?.next_installment ?? null;

  return (
    <LoanPage
      title={t(live ? 'loans.my.title' : 'loans.my.requestTitle')}
      {...(loan === undefined
        ? {}
        : {
            subtitle: t('loans.my.subtitle', {
              amount: formatKes(loan.principal_minor),
              months: loan.term_months,
              rate: rateLabel(loan.rate_bp, loan.interest_method),
            }),
          })}
      onBack={onClose}
      {...(live && next !== null
        ? {
            footer: (
              <Button
                label={t('loans.my.pay', { amount: formatKes(next.amount_minor) })}
                onPress={() => setPaying(true)}
              />
            ),
          }
        : {})}
      testID="my-loan"
    >
      <QueryBlock query={query}>
        {(data) => (live ? <Repayment deps={deps} loan={data} /> : <Pending deps={deps} loan={data} />)}
      </QueryBlock>
      {paying && next !== null ? (
        <PayModal
          visible
          m2={deps.m2}
          callAuthed={deps.callAuthed}
          prefillMinor={next.amount_minor}
          onClose={() => {
            setPaying(false);
            void query.refetch();
          }}
        />
      ) : null}
    </LoanPage>
  );
}

const ROW_STATUS: Record<InstallmentRow['status'], 'good' | 'warn' | 'bad' | null> = {
  paid: 'good',
  due: 'warn',
  overdue: 'bad',
  upcoming: null,
};

function Repayment({ deps, loan }: { deps: LoanDeps; loan: LoanDetail }) {
  const guarantors = loan.pledges.filter((p) => p.pledged_minor !== null);
  return (
    <>
      <MoneyHero
        label={t('loans.principalLeft')}
        value={formatKes(loan.outstanding_principal_minor)}
        aside={<Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />}
        testID="loan-hero"
      >
        <ProgressBar
          percent={loan.repaid_percent}
          label={t('loans.paidOf', { paid: loan.installments_paid, total: loan.installments_total })}
        />
        <Text style={styles.tileLabel}>
          {t('loans.my.installmentsPaid', { paid: loan.installments_paid, total: loan.installments_total })}
        </Text>
        <MiniFigure
          label={t('loans.interestPaid')}
          value={formatKes(loan.interest_paid_minor)}
          icon="percent"
        />
      </MoneyHero>
      {loan.state === 'defaulted' ? <Banner tone="error" message={t('loans.my.defaulted')} /> : null}
      <View style={styles.table} testID="schedule">
        <Text style={[loanStyles.section, styles.caption]}>{t('loans.schedule.title')}</Text>
        <View style={[styles.tr, styles.th]} importantForAccessibility="no-hide-descendants">
          <Text style={[styles.cDue, styles.thText]}>{t('loans.schedule.due')}</Text>
          <Text style={[styles.cNum, styles.thText]}>{t('loans.schedule.interest')}</Text>
          <Text style={[styles.cNum, styles.thText]}>{t('loans.schedule.amount')}</Text>
          <Text style={[styles.cStatus, styles.thText, styles.right]}>{t('loans.schedule.status')}</Text>
        </View>
        {loan.schedule.map((row) => {
          const tone = ROW_STATUS[row.status];
          const statusText = t(`loans.installment.${row.status}`);
          const dueNow = row.status === 'due' || row.status === 'overdue';
          return (
            <View
              key={row.installment_id}
              style={[styles.tr, dueNow && styles.trDue]}
              accessible
              accessibilityLabel={t('loans.schedule.rowLabel', {
                date: formatDayMonth(row.due_date),
                amount: formatKes(row.amount_minor),
                interest: formatKes(row.interest_minor),
                status: statusText,
              })}
              testID={`installment-${row.seq}`}
            >
              <Text style={[styles.cDue, styles.td, dueNow && styles.bold]}>
                {formatDayMonth(row.due_date)}
              </Text>
              <Text style={[styles.cNum, styles.td, { color: c.muted }]}>
                {formatKes(row.interest_minor)}
              </Text>
              <Text style={[styles.cNum, styles.td, styles.bold]}>{formatKes(row.amount_minor)}</Text>
              <View style={styles.cStatus}>
                {tone === null ? (
                  <Text style={styles.upcoming}>{statusText}</Text>
                ) : (
                  <Pill label={statusText} tone={tone} />
                )}
              </View>
            </View>
          );
        })}
        <Text style={[loanStyles.note, styles.tableNote]}>{t('loans.schedule.allocation')}</Text>
      </View>
      {guarantors.length > 0 ? (
        <LoanCard>
          <Text style={styles.tileLabel}>{t('loans.request.guarantors')}</Text>
          {guarantors.map((g) => (
            <KV key={g.pledge_id} label={g.guarantor_name} value={formatKes(g.pledged_minor ?? 0)} />
          ))}
          <Text style={loanStyles.note}>{t('loans.my.guarantorsLocked')}</Text>
        </LoanCard>
      ) : null}
      {loan.state !== 'defaulted' ? <EarlyRepayment deps={deps} loan={loan} /> : null}
      {loan.steps.length > 0 ? <Stepper steps={loan.steps} myStep={false} /> : null}
    </>
  );
}

type PayPart = 'full' | 'part';

/**
 * Early repayment from the borrower's own savings (D-M3-15): no penalty, interest only to today.
 * The server quotes today's payoff; the app never computes it. Each attempt carries a new
 * request id so a retried tap is applied once.
 */
function EarlyRepayment({ deps, loan }: { deps: LoanDeps; loan: LoanDetail }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState<PayPart>('full');
  const [amount, setAmount] = useState('');
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);
  const amountRef = useRef<TextInputInstance>(null);
  const payoff = useAuthedQuery(
    [...loanKeys.detail(deps.chamaId, loan.loan_id), 'payoff'],
    deps.loans.payoff(loan.loan_id),
    deps.callAuthed,
    open,
  );

  async function pay(): Promise<void> {
    let minor: number | null = null;
    if (part === 'part') {
      minor = parseKesInput(amount);
      if (minor === null) {
        setAmountError(t('loans.prepay.amountInvalid'));
        setStatus({ text: t('loans.form.fix'), ok: false });
        amountRef.current?.focus();
        return;
      }
    }
    requestId.current ??= newInstallationId();
    setBusy(true);
    setStatus(null);
    const result = await deps.runWithStepUp(deps.loans.prepay(loan.loan_id, minor, requestId.current), {
      reason: 'loans.prepay.stepUp',
    });
    setBusy(false);
    if (result.ok) {
      requestId.current = null;
      setStatus({ text: t(minor === null ? 'loans.prepay.doneFull' : 'loans.prepay.donePart'), ok: true });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  if (!open) {
    return (
      <OutlineButton label={t('loans.prepay.open')} onPress={() => setOpen(true)} testID="prepay-open" />
    );
  }
  return (
    <LoanCard testID="prepay">
      <Text style={loanStyles.cardTitle}>{t('loans.prepay.title')}</Text>
      <QueryBlock query={payoff}>
        {(p) => (
          <>
            <KV label={t('loans.prepay.principal')} value={formatKes(p.principal_minor)} />
            <KV label={t('loans.prepay.charged')} value={formatKes(p.charged_interest_minor)} />
            <KV label={t('loans.prepay.accrued')} value={formatKes(p.accrued_interest_minor)} />
            <KV label={t('loans.prepay.total')} value={formatKes(p.total_minor)} />
            <KV label={t('loans.prepay.usable')} value={formatKes(p.usable_savings_minor)} />
            <Text style={loanStyles.note}>{t('loans.prepay.note')}</Text>
          </>
        )}
      </QueryBlock>
      <Segmented
        options={[
          { key: 'full', label: t('loans.prepay.full') },
          { key: 'part', label: t('loans.prepay.part') },
        ]}
        value={part}
        onChange={(next) => {
          setPart(next);
          requestId.current = null;
        }}
      />
      {part === 'part' ? (
        <TextField
          label={t('loans.prepay.amount')}
          value={amount}
          onChangeText={(v) => {
            setAmount(v);
            setAmountError(undefined);
            requestId.current = null;
          }}
          keyboardType="number-pad"
          inputRef={amountRef}
          testID="prepay-amount"
          {...(amountError === undefined ? {} : { error: amountError })}
        />
      ) : null}
      <OutlineButton
        label={t(part === 'full' ? 'loans.prepay.submitFull' : 'loans.prepay.submitPart')}
        disabled={busy}
        onPress={() => void pay()}
        testID="prepay-submit"
      />
      <StatusLine status={status} />
    </LoanCard>
  );
}

function Pending({ deps, loan }: { deps: LoanDeps; loan: LoanDetail }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function cancel(): Promise<void> {
    setBusy(true);
    const result = await deps.runWithStepUp(deps.loans.cancel(loan.loan_id, loan.version), {
      reason: 'loans.request.stepUp',
    });
    setBusy(false);
    if (result.ok) {
      setStatus({ text: t('loans.my.cancelled'), ok: true });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    if (conflictReason(result) === 'loan_changed') {
      void queryClient.invalidateQueries({ queryKey: loanKeys.detail(deps.chamaId, loan.loan_id) });
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  return (
    <>
      <View style={styles.stateRow}>
        <Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />
      </View>
      {loan.state === 'rejected' && loan.rejection_reason !== null ? (
        <Banner
          tone="error"
          title={t('loans.rejectedBecause', { reason: loan.rejection_reason })}
          message={t('loans.my.rejectedFinal')}
          testID="rejection"
        />
      ) : null}
      <Stepper steps={loan.steps} myStep={false} />
      {loan.pledges.length > 0 ? (
        <LoanCard>
          <Text style={loanStyles.cardTitle}>{t('loans.request.guarantors')}</Text>
          {loan.pledges.map((p) => (
            <KV
              key={p.pledge_id}
              label={p.guarantor_name}
              value={`${formatKes(p.pledged_minor ?? p.requested_minor)} · ${pledgeStatusLabel(p.status)}`}
              {...(p.status === 'pledged' ? { tone: 'good' as const } : {})}
              {...(p.status === 'declined' || p.status === 'expired' ? { tone: 'bad' as const } : {})}
            />
          ))}
        </LoanCard>
      ) : null}
      {loan.can_cancel ? (
        <OutlineButton
          label={t('loans.my.cancel')}
          tone="danger"
          disabled={busy}
          onPress={() => void cancel()}
          testID="loan-cancel"
        />
      ) : null}
      <StatusLine status={status} />
    </>
  );
}

const styles = StyleSheet.create({
  tileLabel: { ...type.small, color: c.muted },
  table: {
    backgroundColor: c.white,
    borderRadius: radius.lg,
    borderWidth: borderWidth.hairline,
    borderColor: c.border,
    overflow: 'hidden',
  },
  caption: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.xs, marginTop: 0 },
  tr: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    minHeight: space.xxl,
    borderTopWidth: borderWidth.hairline,
    borderTopColor: c.border,
    gap: space.xxs,
  },
  th: { minHeight: space.xl, borderTopWidth: 0 },
  thText: { ...type.small, fontWeight: '700', color: c.muted },
  trDue: { backgroundColor: c.selectedBg },
  td: { ...type.small, fontVariant: ['tabular-nums'], color: c.ink },
  bold: { fontWeight: '700' },
  cDue: { flex: 1.1 },
  cNum: { flex: 1.3, textAlign: 'right' },
  cStatus: { flex: 1.4, alignItems: 'flex-end' },
  upcoming: { ...type.small, color: c.muted },
  right: { textAlign: 'right' },
  tableNote: { paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: space.md },
  stateRow: { flexDirection: 'row' },
});

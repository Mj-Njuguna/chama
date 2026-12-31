import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, type TextInputInstance, View } from 'react-native';

import type { StepUpResult } from '../../auth/stepUp';
import type { RunWithStepUp } from '../../auth/StepUpProvider';
import type { AuthedResult } from '../../auth/tokenManager';
import { otpErrorView } from '../../auth/stepUpMessages';
import { Button, LinkButton, TextField } from '../../components/ui';
import { formatWait } from '../login/messages';
import { t } from '../../i18n';
import { formatKes, minorToInput, parseKesInput } from '../../lib/money';
import { useCountdown } from '../../lib/useCountdown';
import { type } from '../../theme';
import { c } from '../app/theme';
import type { CallAuthed } from '../shell/useAuthedQuery';
import type { GuarantorRequest, LoansApi, PledgeOtp } from './api';
import {
  conflictReason,
  KV,
  LoanCard,
  LoanPage,
  loanStyles,
  loanWriteFailure,
  OutlineButton,
  pledgeStatusLabel,
  StatusLine,
} from './parts';

type Status = { text: string; ok: boolean } | null;

/** "4:12" for the code's remaining life. */
function clock(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A guarantor answers a request. Pledging needs a FRESH one-time code that the server binds to
 * this request and this amount (D-M3-14): changing the amount after the code was sent drops the
 * code and a new one must be sent. The app never checks the code; the server does.
 */
export function GuarantorPledgeScreen({
  loans,
  callAuthed,
  runWithStepUp,
  chamaId,
  request,
  onClose,
}: {
  loans: LoansApi;
  callAuthed: CallAuthed;
  runWithStepUp: RunWithStepUp;
  chamaId: string;
  request: GuarantorRequest;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState(request);
  const [amount, setAmount] = useState(minorToInput(request.requested_minor));
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [otp, setOtp] = useState<{ challenge: PledgeOtp; amountMinor: number } | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDecline, setConfirmDecline] = useState(false);
  const expires = useCountdown();
  const resend = useCountdown();
  const amountRef = useRef<TextInputInstance>(null);
  const codeRef = useRef<TextInputInstance>(null);

  // Move to the code field as soon as it appears after a code was sent.
  const challengeId = otp?.challenge.challenge_id ?? null;
  useEffect(() => {
    if (challengeId !== null) codeRef.current?.focus();
  }, [challengeId]);

  const parsed = parseKesInput(amount);
  const noticeMinor = parsed ?? current.requested_minor;

  function refresh(): void {
    void queryClient.invalidateQueries({ queryKey: ['loans', chamaId] });
  }

  function changeAmount(text: string): void {
    setAmount(text);
    setAmountError(undefined);
    if (otp !== null && parseKesInput(text) !== otp.amountMinor) {
      // The code is bound to the amount it was sent for.
      setOtp(null);
      setCode('');
      setCodeError(undefined);
      setStatus({ text: t('loans.pledge.amountChanged'), ok: false });
    }
  }

  function amountProblem(): string | null {
    if (parsed === null) return t('loans.pledge.amountInvalid');
    if (parsed > current.requested_minor)
      return t('loans.pledge.overRequested', { amount: formatKes(current.requested_minor) });
    if (parsed > current.max_pledge_minor)
      return t('loans.pledge.overFree', { amount: formatKes(current.max_pledge_minor) });
    return null;
  }

  async function sendCode(): Promise<void> {
    const problem = amountProblem();
    if (problem !== null || parsed === null) {
      setAmountError(problem ?? undefined);
      setStatus({ text: t('loans.form.fix'), ok: false });
      amountRef.current?.focus();
      return;
    }
    setBusy(true);
    setStatus(null);
    const result = await callAuthed(loans.pledgeOtp(current.request_id, parsed));
    setBusy(false);
    if (result.ok) {
      setOtp({ challenge: result.data, amountMinor: parsed });
      setCode('');
      setCodeError(undefined);
      expires.start(result.data.expires_in);
      resend.start(result.data.resend_after);
      setStatus({
        text: t(result.data.channel === 'sms' ? 'login.code.sent.sms' : 'login.code.sent.whatsapp'),
        ok: true,
      });
      return;
    }
    if (conflictReason(result) !== null) {
      conflict(result);
      return;
    }
    const view = otpErrorView(result);
    if (view.close !== true) setStatus({ text: view.message, ok: false });
  }

  /** A state_conflict from the code or pledge call: say why, and put it where it belongs. */
  function conflict<T>(result: AuthedResult<T> | StepUpResult<T>): void {
    const reason = conflictReason(result);
    const text = loanWriteFailure(result) ?? t('loans.error.changed');
    setStatus({ text, ok: false });
    if (reason === 'insufficient_free_savings') {
      setOtp(null);
      setAmountError(text);
      amountRef.current?.focus();
    } else if (reason === 'code_not_for_this_pledge') {
      setOtp(null);
      setCode('');
    } else if (reason === 'pledge_not_open') {
      setOtp(null);
      refresh();
    }
  }

  async function pledge(): Promise<void> {
    if (otp === null) return;
    if (!/^\d{6}$/.test(code)) {
      setCodeError(t('loans.pledge.codeInvalid'));
      setStatus({ text: t('loans.form.fix'), ok: false });
      codeRef.current?.focus();
      return;
    }
    setBusy(true);
    setStatus(null);
    const result = await runWithStepUp(
      loans.pledge(current.request_id, {
        challenge_id: otp.challenge.challenge_id,
        code,
      }),
    );
    setBusy(false);
    if (result.ok) {
      setCurrent(result.data);
      setOtp(null);
      setCode('');
      setStatus({ text: t('loans.pledge.done', { amount: formatKes(otp.amountMinor) }), ok: true });
      refresh();
      return;
    }
    if (
      !('stepUp' in result) &&
      'error' in result &&
      ['invalid_code', 'locked'].includes(result.error.code)
    ) {
      const view = otpErrorView(result);
      setCode('');
      setCodeError(view.message);
      setStatus({ text: view.message, ok: false });
      codeRef.current?.focus();
      return;
    }
    if (conflictReason(result) !== null) {
      conflict(result);
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  async function answer(kind: 'decline' | 'withdraw'): Promise<void> {
    setBusy(true);
    setStatus(null);
    const call = kind === 'decline' ? loans.decline(current.request_id) : loans.withdraw(current.request_id);
    const result = await runWithStepUp(call, { reason: 'loans.pledge.stepUp' });
    setBusy(false);
    setConfirmDecline(false);
    if (result.ok) {
      setCurrent(result.data);
      setStatus({
        text: t(kind === 'decline' ? 'loans.pledge.declined' : 'loans.pledge.withdrawn'),
        ok: true,
      });
      refresh();
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  const open = current.status === 'requested';
  const pledged = current.status === 'pledged';

  let footer;
  if (open && confirmDecline) {
    footer = (
      <>
        <Text style={loanStyles.note}>
          {t('loans.pledge.declineConfirm', { name: current.borrower_name })}
        </Text>
        <View style={loanStyles.row2}>
          <View style={loanStyles.half}>
            <OutlineButton label={t('common.cancel')} onPress={() => setConfirmDecline(false)} />
          </View>
          <View style={loanStyles.half}>
            <OutlineButton
              label={t('loans.pledge.declineYes')}
              tone="danger"
              disabled={busy}
              onPress={() => void answer('decline')}
              testID="pledge-decline-yes"
            />
          </View>
        </View>
      </>
    );
  } else if (open) {
    footer = (
      <View style={loanStyles.row2}>
        <View style={loanStyles.half}>
          <OutlineButton
            label={t('loans.pledge.decline')}
            tone="danger"
            disabled={busy}
            onPress={() => setConfirmDecline(true)}
            testID="pledge-decline"
          />
        </View>
        <View style={loanStyles.half}>
          {otp === null ? (
            <Button label={t('loans.pledge.sendCode')} busy={busy} onPress={() => void sendCode()} />
          ) : (
            <Button label={t('loans.pledge.submit')} busy={busy} onPress={() => void pledge()} />
          )}
        </View>
      </View>
    );
  } else if (pledged && current.can_withdraw) {
    footer = (
      <OutlineButton
        label={t('loans.pledge.withdraw')}
        tone="danger"
        disabled={busy}
        onPress={() => void answer('withdraw')}
        testID="pledge-withdraw"
      />
    );
  }

  return (
    <LoanPage title={t('loans.pledge.title')} onBack={onClose} footer={footer} testID="guarantor-pledge">
      <LoanCard>
        <Text style={styles.lead}>{t('loans.pledge.lead', { name: current.borrower_name })}</Text>
        <KV
          label={t('loans.pledge.loanAmount')}
          value={t('loans.amountTerm', {
            amount: formatKes(current.loan_principal_minor),
            months: current.term_months,
          })}
        />
        <KV label={t('loans.pledge.borrowerCover')} value={formatKes(current.borrower_own_cover_minor)} />
        <KV label={t('loans.pledge.askedOfYou')} value={formatKes(current.requested_minor)} />
      </LoanCard>

      {open ? (
        <>
          <LoanCard>
            <TextField
              label={t('loans.pledge.amount')}
              value={amount}
              onChangeText={changeAmount}
              keyboardType="number-pad"
              hint={t('loans.pledge.max', { amount: formatKes(current.max_pledge_minor) })}
              inputRef={amountRef}
              testID="pledge-amount"
              {...(amountError === undefined ? {} : { error: amountError })}
            />
          </LoanCard>
          <View style={styles.notice} testID="pledge-legal">
            <Text style={styles.noticeText}>
              {t('loans.pledge.legal', { amount: formatKes(noticeMinor) })}
            </Text>
          </View>
          {otp !== null ? (
            <LoanCard testID="pledge-otp">
              <TextField
                label={t('loans.pledge.codeLabel')}
                value={code}
                onChangeText={(text) => {
                  setCode(text.replace(/\D/g, ''));
                  setCodeError(undefined);
                }}
                keyboardType="number-pad"
                autoComplete="sms-otp"
                maxLength={6}
                inputRef={codeRef}
                testID="pledge-code"
                {...(codeError === undefined ? {} : { error: codeError })}
              />
              <Text style={loanStyles.note} accessibilityLiveRegion="none">
                {expires.secondsLeft > 0
                  ? t('loans.pledge.expiresIn', { time: clock(expires.secondsLeft) })
                  : t('loans.pledge.expired')}
              </Text>
              {resend.secondsLeft > 0 ? (
                <Text style={loanStyles.note}>
                  {t('login.code.resendIn', { time: formatWait(resend.secondsLeft) })}
                </Text>
              ) : (
                <LinkButton label={t('login.code.resend')} disabled={busy} onPress={() => void sendCode()} />
              )}
            </LoanCard>
          ) : (
            <Text style={loanStyles.note}>{t('loans.pledge.codeWhy')}</Text>
          )}
        </>
      ) : (
        <LoanCard testID="pledge-answered">
          <KV label={t('loans.pledge.yourAnswer')} value={pledgeStatusLabel(current.status)} />
          {current.pledged_minor !== null ? (
            <KV label={t('loans.pledge.youPledged')} value={formatKes(current.pledged_minor)} />
          ) : null}
          {pledged ? (
            <Text style={loanStyles.note}>
              {t(current.can_withdraw ? 'loans.pledge.canWithdraw' : 'loans.pledge.cannotWithdraw')}
            </Text>
          ) : null}
        </LoanCard>
      )}
      <StatusLine status={status} />
    </LoanPage>
  );
}

const styles = StyleSheet.create({
  lead: { ...type.body, color: c.ink },
  notice: {
    backgroundColor: c.warnBg,
    borderWidth: 1,
    borderColor: c.warnBorder,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  noticeText: { ...type.small, color: c.warnText },
});

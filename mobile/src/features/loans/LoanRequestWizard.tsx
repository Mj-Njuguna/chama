import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, type TextInputInstance, View } from 'react-native';

import { Button, LinkButton, TextField } from '../../components/ui';
import { t } from '../../i18n';
import { formatKes, minorToInput, parseKesInput } from '../../lib/money';
import { ProgressBar } from '../app/kit';
import { type } from '../../theme';
import { c } from '../app/theme';
import { OptionList } from '../contributions/MemberPicker';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import type { Eligibility } from './api';
import type { LoanDeps } from './deps';
import {
  KV,
  LoanCard,
  LoanPage,
  loanStyles,
  loanWriteFailure,
  OutlineButton,
  rateLabel,
  reasonText,
  StatusLine,
} from './parts';

type Step = 1 | 2 | 3;
type Guarantor = { memberId: string; name: string; minor: number };
type Status = { text: string; ok: boolean } | null;

/** The typed value after the person stops typing for `ms`, so the quote is not re-read per key. */
function useSettled<T>(value: T, ms = 400): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((p) => p !== '')
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join('');
}

/**
 * Loan request in three steps: amount and term (with the server's quote), guarantors for the part
 * above the member's own savings, then review and submit with the step-up PIN. Every limit and
 * figure is the server's; the app only checks that what was typed is well formed.
 */
export function LoanRequestWizard({
  deps,
  eligibility,
  onClose,
}: {
  deps: LoanDeps;
  eligibility: Eligibility;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>(1);
  const [amount, setAmount] = useState('');
  const [term, setTerm] = useState('');
  const [purpose, setPurpose] = useState('');
  const [errors, setErrors] = useState<{ amount?: string; term?: string; purpose?: string; cover?: string }>(
    {},
  );
  const [guarantors, setGuarantors] = useState<readonly Guarantor[]>([]);
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const amountRef = useRef<TextInputInstance>(null);
  const termRef = useRef<TextInputInstance>(null);
  const purposeRef = useRef<TextInputInstance>(null);

  const amountMinor = parseKesInput(amount);
  const termMonths = /^\d{1,2}$/.test(term) ? Number(term) : null;
  const settledAmount = useSettled(amountMinor);
  const settledTerm = useSettled(termMonths);
  const quote = useAuthedQuery(
    ['loans', deps.chamaId, 'quote', settledAmount, settledTerm],
    deps.loans.eligibility(settledAmount, settledTerm),
    deps.callAuthed,
    settledAmount !== null && settledTerm !== null && settledTerm > 0,
  );
  const quoted = quote.data !== undefined && settledAmount === amountMinor && settledTerm === termMonths;
  const q = quoted ? quote.data : undefined;
  const needs = q?.needs_guarantee_minor ?? 0;
  const asked = guarantors.reduce((sum, g) => sum + g.minor, 0);

  function next(): void {
    if (step === 1) {
      const e: typeof errors = {};
      if (amountMinor === null) e.amount = t('loans.request.amountInvalid');
      else if (amountMinor > eligibility.max_minor)
        e.amount = t('loans.request.overMax', { amount: formatKes(eligibility.max_minor) });
      if (termMonths === null || termMonths < 1 || termMonths > eligibility.terms.max_term_months)
        e.term = t('loans.request.termInvalid', { max: eligibility.terms.max_term_months });
      if (purpose.trim() === '') e.purpose = t('loans.request.purposeMissing');
      setErrors(e);
      const first =
        e.amount !== undefined ? amountRef : e.term !== undefined ? termRef : e.purpose ? purposeRef : null;
      if (first !== null) {
        setStatus({ text: t('loans.form.fix'), ok: false });
        first.current?.focus();
        return;
      }
      if (q === undefined) {
        setStatus({ text: t('loans.request.waitQuote'), ok: false });
        return;
      }
      if (q.reasons.length > 0) {
        setStatus({ text: q.reasons.map(reasonText).join(' '), ok: false });
        return;
      }
      setStatus(null);
      setStep(2);
      return;
    }
    if (step === 2) {
      if (asked < needs) {
        setErrors({ cover: t('loans.request.coverShort', { amount: formatKes(needs - asked) }) });
        setStatus({ text: t('loans.form.fix'), ok: false });
        return;
      }
      setErrors({});
      setStatus(null);
      setStep(3);
    }
  }

  function back(): void {
    setStatus(null);
    if (step === 1 || done) onClose();
    else setStep((step - 1) as Step);
  }

  async function submit(): Promise<void> {
    if (amountMinor === null || termMonths === null) return;
    setBusy(true);
    setStatus(null);
    const result = await deps.runWithStepUp(
      deps.loans.create({
        amount_minor: amountMinor,
        term_months: termMonths,
        purpose: purpose.trim(),
        guarantors:
          needs > 0 ? guarantors.map((g) => ({ member_id: g.memberId, requested_minor: g.minor })) : [],
      }),
      { reason: 'loans.request.stepUp' },
    );
    setBusy(false);
    if (result.ok) {
      setDone(true);
      setStatus({
        text: t(needs > 0 ? 'loans.request.sentGuarantors' : 'loans.request.sent'),
        ok: true,
      });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  const footer = done ? (
    <Button label={t('pay.done')} onPress={onClose} />
  ) : (
    <>
      {step < 3 ? (
        <Button label={t(step === 1 ? 'loans.request.next' : 'loans.request.toReview')} onPress={next} />
      ) : (
        <Button label={t('loans.request.submit')} busy={busy} onPress={() => void submit()} />
      )}
      <Text style={loanStyles.footNote}>{t(`loans.request.foot${step}`)}</Text>
    </>
  );

  return (
    <LoanPage
      title={t('loans.request.title')}
      subtitle={t('loans.request.stepOf', { step, name: t(`loans.request.step${step}`) })}
      onBack={back}
      footer={footer}
      testID="loan-request"
    >
      <View
        style={styles.progress}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {[1, 2, 3].map((n) => (
          <View key={n} style={[styles.seg, n <= step && styles.segOn]} />
        ))}
      </View>

      {step === 1 ? (
        <>
          <LoanCard>
            <TextField
              label={t('loans.request.amount')}
              value={amount}
              onChangeText={(v) => {
                setAmount(v);
                setErrors((e) => ({ ...e, amount: undefined }));
              }}
              keyboardType="number-pad"
              hint={t('loans.request.amountHint', { amount: formatKes(eligibility.max_minor) })}
              inputRef={amountRef}
              testID="request-amount"
              {...(errors.amount === undefined ? {} : { error: errors.amount })}
            />
            <TextField
              label={t('loans.request.term')}
              value={term}
              onChangeText={(v) => {
                setTerm(v.replace(/\D/g, ''));
                setErrors((e) => ({ ...e, term: undefined }));
              }}
              keyboardType="number-pad"
              maxLength={2}
              hint={t('loans.request.termHint', { max: eligibility.terms.max_term_months })}
              inputRef={termRef}
              testID="request-term"
              {...(errors.term === undefined ? {} : { error: errors.term })}
            />
            <TextField
              label={t('loans.request.purpose')}
              value={purpose}
              onChangeText={(v) => {
                setPurpose(v);
                setErrors((e) => ({ ...e, purpose: undefined }));
              }}
              maxLength={200}
              inputRef={purposeRef}
              testID="request-purpose"
              {...(errors.purpose === undefined ? {} : { error: errors.purpose })}
            />
          </LoanCard>
          <QuoteCard eligibility={eligibility} quote={q} loading={quote.isFetching} />
        </>
      ) : null}

      {step >= 2 && q !== undefined && amountMinor !== null && termMonths !== null ? (
        <LoanCard testID="request-summary">
          <KV label={t('loans.request.amountShort')} value={formatKes(amountMinor)} />
          <KV label={t('loans.request.repayOver')} value={t('loans.months', { count: termMonths })} />
          {q.quote !== null ? (
            <>
              <KV label={t('loans.request.installment')} value={formatKes(q.quote.installment_minor)} />
              <KV
                label={t('loans.request.totalInterest', {
                  rate: rateLabel(eligibility.terms.rate_bp, eligibility.terms.interest_method),
                })}
                value={formatKes(q.quote.total_interest_minor)}
              />
            </>
          ) : null}
          {step === 3 ? <KV label={t('loans.request.purpose')} value={purpose.trim()} /> : null}
          <Text style={loanStyles.note}>{t('loans.request.quoteNote')}</Text>
        </LoanCard>
      ) : null}

      {step === 2 ? (
        needs === 0 ? (
          <LoanCard>
            <Text style={loanStyles.cardTitle}>{t('loans.request.noGuarantors')}</Text>
            <Text style={loanStyles.note}>
              {t('loans.request.ownCovers', { amount: formatKes(q?.own_cover_minor ?? 0) })}
            </Text>
          </LoanCard>
        ) : (
          <>
            <LoanCard testID="cover-asked">
              <View style={styles.between}>
                <Text style={loanStyles.cardTitle}>{t('loans.request.coverAsked')}</Text>
                <Text style={[styles.coverFigure, asked >= needs && { color: c.green }]}>
                  {t('loans.request.coverOf', { asked: formatKes(asked), needed: formatKes(needs) })}
                </Text>
              </View>
              <ProgressBar
                percent={needs === 0 ? 100 : Math.floor((Math.min(asked, needs) * 100) / needs)}
                label={t('loans.request.coverAsked')}
              />
              <Text style={loanStyles.note}>
                {t('loans.request.coverExplain', {
                  own: formatKes(q?.own_cover_minor ?? 0),
                  rest: formatKes(needs),
                })}
              </Text>
              {errors.cover !== undefined ? (
                <Text style={styles.error} accessibilityLiveRegion="polite" testID="cover-error">
                  {errors.cover}
                </Text>
              ) : null}
            </LoanCard>
            {guarantors.length > 0 ? (
              <>
                <Text style={loanStyles.section}>{t('loans.request.guarantors')}</Text>
                <View style={styles.list}>
                  {guarantors.map((g, i) => (
                    <View key={g.memberId} style={[styles.gRow, i > 0 && styles.gRowLine]}>
                      <View style={styles.avatar} importantForAccessibility="no-hide-descendants">
                        <Text style={styles.avatarText}>{initials(g.name)}</Text>
                      </View>
                      <View style={styles.gText}>
                        <Text style={styles.gName}>{g.name}</Text>
                        <Text style={loanStyles.note}>{formatKes(g.minor)}</Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('loans.request.removeGuarantor', { name: g.name })}
                        onPress={() => setGuarantors((list) => list.filter((x) => x.memberId !== g.memberId))}
                        style={styles.remove}
                      >
                        <Text style={styles.removeGlyph} importantForAccessibility="no">
                          ×
                        </Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
            {adding ? (
              <AddGuarantor
                deps={deps}
                exclude={guarantors.map((g) => g.memberId)}
                suggestedMinor={Math.max(0, needs - asked)}
                onAdd={(g) => {
                  setGuarantors((list) => [...list, g]);
                  setErrors({});
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            ) : (
              <OutlineButton label={t('loans.request.addGuarantor')} onPress={() => setAdding(true)} />
            )}
          </>
        )
      ) : null}

      {step === 3 && needs > 0 ? (
        <LoanCard>
          <Text style={loanStyles.cardTitle}>{t('loans.request.guarantors')}</Text>
          {guarantors.map((g) => (
            <KV key={g.memberId} label={g.name} value={formatKes(g.minor)} />
          ))}
          <Text style={loanStyles.note}>
            {t('loans.request.guarantorDays', { days: eligibility.terms.guarantor_request_days })}
          </Text>
        </LoanCard>
      ) : null}
      {step === 3 ? <Text style={loanStyles.note}>{t('loans.request.pinNote')}</Text> : null}
      <StatusLine status={status} />
    </LoanPage>
  );
}

function QuoteCard({
  eligibility,
  quote,
  loading,
}: {
  eligibility: Eligibility;
  quote: Eligibility | undefined;
  loading: boolean;
}) {
  if (quote === undefined) {
    return (
      <Text style={loanStyles.note} accessibilityLiveRegion="polite">
        {t(loading ? 'loans.request.quoting' : 'loans.request.quoteHint')}
      </Text>
    );
  }
  return (
    <LoanCard testID="request-quote">
      {quote.quote !== null ? (
        <>
          <KV label={t('loans.request.installment')} value={formatKes(quote.quote.installment_minor)} />
          <KV
            label={t('loans.request.totalInterest', {
              rate: rateLabel(eligibility.terms.rate_bp, eligibility.terms.interest_method),
            })}
            value={formatKes(quote.quote.total_interest_minor)}
          />
        </>
      ) : null}
      <KV label={t('loans.request.ownCover')} value={formatKes(quote.own_cover_minor)} />
      <KV label={t('loans.request.needsGuarantee')} value={formatKes(quote.needs_guarantee_minor)} />
      {quote.reasons.length > 0 ? (
        <View accessibilityLiveRegion="polite" testID="quote-reasons">
          {quote.reasons.map((r) => (
            <Text key={r} style={styles.error}>
              {reasonText(r)}
            </Text>
          ))}
        </View>
      ) : null}
      <Text style={loanStyles.note}>{t('loans.request.quoteNote')}</Text>
    </LoanCard>
  );
}

function AddGuarantor({
  deps,
  exclude,
  suggestedMinor,
  onAdd,
  onCancel,
}: {
  deps: LoanDeps;
  exclude: readonly string[];
  suggestedMinor: number;
  onAdd: (g: Guarantor) => void;
  onCancel: () => void;
}) {
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  const [picked, setPicked] = useState<string | null>(null);
  const [amount, setAmount] = useState(minorToInput(suggestedMinor));
  const [error, setError] = useState<string | undefined>(undefined);
  const amountRef = useRef<TextInputInstance>(null);
  const options = (members.data?.members ?? [])
    .filter((m) => m.status === 'active' && m.user_id !== deps.myUserId && !exclude.includes(m.membership_id))
    .map((m) => ({ key: m.membership_id, label: m.name }));

  function add(): void {
    const minor = parseKesInput(amount);
    if (minor === null) {
      setError(t('loans.request.amountInvalid'));
      amountRef.current?.focus();
      return;
    }
    const member = options.find((o) => o.key === picked);
    if (member === undefined) return;
    onAdd({ memberId: member.key, name: member.label, minor });
  }

  return (
    <LoanCard testID="add-guarantor">
      {members.data === undefined ? (
        <Text style={loanStyles.note}>{t('common.loading')}</Text>
      ) : options.length === 0 ? (
        <Text style={loanStyles.note}>{t('loans.request.noMembers')}</Text>
      ) : (
        <OptionList
          options={options}
          value={picked}
          onChange={setPicked}
          label={t('loans.request.pickGuarantor')}
        />
      )}
      <TextField
        label={t('loans.request.guarantorAmount')}
        value={amount}
        onChangeText={(v) => {
          setAmount(v);
          setError(undefined);
        }}
        keyboardType="number-pad"
        inputRef={amountRef}
        testID="guarantor-amount"
        {...(error === undefined ? {} : { error })}
      />
      <Button label={t('loans.request.addThis')} disabled={picked === null} onPress={add} />
      <LinkButton label={t('common.cancel')} onPress={onCancel} />
    </LoanCard>
  );
}

const styles = StyleSheet.create({
  progress: { flexDirection: 'row', gap: 6 },
  seg: { flex: 1, height: 4, borderRadius: 2, backgroundColor: c.border },
  segOn: { backgroundColor: c.teal },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  coverFigure: { ...type.small, fontWeight: '700', fontVariant: ['tabular-nums'], color: c.ink },
  error: { ...type.small, color: c.alertText },
  list: { backgroundColor: c.white, borderRadius: 16, borderWidth: 1, borderColor: c.border },
  gRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  gRowLine: { borderTopWidth: 1, borderTopColor: c.line },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: c.tealSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...type.small, color: c.teal, fontWeight: '700' },
  gText: { flex: 1 },
  gName: { ...type.bodyStrong, color: c.ink },
  remove: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  removeGlyph: { ...type.title, color: c.muted },
});

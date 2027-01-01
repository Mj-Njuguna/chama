import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Segmented } from '../../components/ui';
import { t } from '../../i18n';
import { parseKesInput } from '../../lib/money';
import { space } from '../../theme';
import { Banner, Button, Text, TextField, Toggle } from '../../ui';
import { type Deps, writeFailure } from '../m2/deps';
import type { Constitution, ConstitutionUpdate } from '../m2/m2Api';
import { contributionRule } from './ruleText';

type Draft = {
  frequency: Constitution['contribution_frequency'];
  amount: string;
  dueDay: string;
  cycleDays: string;
  startDate: string;
  graceDays: string;
  penaltyType: Constitution['penalty_type'];
  penaltyAmount: string;
  penaltyPercent: string;
  interestMethod: Constitution['interest_method'];
  interestPercent: string;
  multiplier: string;
  maxMonths: string;
  maxLoans: string;
  blockIfArrears: boolean;
};

const kes = (minor: number) => String(minor / 100);
const pct = (bp: number) => String(bp / 100);

function draftOf(r: Constitution): Draft {
  return {
    frequency: r.contribution_frequency,
    amount: kes(r.contribution_amount_minor),
    dueDay: String(r.due_day),
    cycleDays: String(r.cycle_days),
    startDate: r.cycle_start_date ?? '',
    graceDays: String(r.grace_days),
    penaltyType: r.penalty_type,
    penaltyAmount: kes(r.penalty_flat_minor),
    penaltyPercent: pct(r.penalty_rate_bp),
    interestMethod: r.interest_method,
    interestPercent: pct(r.interest_rate_bp),
    multiplier: String(Number(r.loan_multiplier)),
    maxMonths: String(r.max_loan_months),
    maxLoans: String(r.max_active_loans),
    blockIfArrears: r.block_if_arrears,
  };
}

function whole(text: string): number | null {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
}

function basisPoints(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
}

/**
 * The changed fields only, or null when a value cannot be read. The server checks every rule
 * (ranges, the due day for the frequency, ...) and answers with what is wrong.
 */
export function changesFrom(rules: Constitution, d: Draft): ConstitutionUpdate | null {
  const amount = parseKesInput(d.amount);
  const penaltyAmount = parseKesInput(d.penaltyAmount);
  const numbers = {
    dueDay: whole(d.dueDay),
    graceDays: whole(d.graceDays),
    maxMonths: whole(d.maxMonths),
    maxLoans: whole(d.maxLoans),
    penaltyBp: basisPoints(d.penaltyPercent),
    interestBp: basisPoints(d.interestPercent),
  };
  const multiplier = Number(d.multiplier.trim());
  if (amount === null || penaltyAmount === null || Object.values(numbers).some((v) => v === null))
    return null;
  if (d.multiplier.trim() === '' || !Number.isFinite(multiplier)) return null;
  // Every N days needs the count and a first due date; the server checks the ranges.
  const days = d.frequency === 'days';
  const cycleDays = whole(d.cycleDays);
  const startDate = d.startDate.trim();
  if (days && (cycleDays === null || !/^\d{4}-\d{2}-\d{2}$/.test(startDate))) return null;
  const next: ConstitutionUpdate = {
    contribution_frequency: d.frequency,
    contribution_amount_minor: amount,
    due_day: days ? undefined : (numbers.dueDay ?? undefined),
    cycle_days: days ? (cycleDays ?? undefined) : undefined,
    cycle_start_date: days ? startDate : undefined,
    grace_days: numbers.graceDays ?? undefined,
    penalty_type: d.penaltyType,
    penalty_flat_minor: penaltyAmount,
    penalty_rate_bp: numbers.penaltyBp ?? undefined,
    interest_method: d.interestMethod,
    interest_rate_bp: numbers.interestBp ?? undefined,
    loan_multiplier: multiplier.toFixed(2),
    max_loan_months: numbers.maxMonths ?? undefined,
    max_active_loans: numbers.maxLoans ?? undefined,
    block_if_arrears: d.blockIfArrears,
  };
  const current: Record<string, unknown> = {
    ...rules,
    loan_multiplier: Number(rules.loan_multiplier).toFixed(2),
  };
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => value !== undefined && value !== current[key]),
  ) as ConstitutionUpdate;
}

/**
 * Officials change the chama's rules with a fresh PIN. Every change is audited on the server. The
 * contribution schedule (frequency, amount, due day, every-N-days count and first date) is the
 * chair's alone: other officials see it as a sentence, and the server refuses it from them anyway.
 */
export function RulesEditor({
  deps,
  rules,
  onDone,
}: {
  deps: Deps;
  rules: Constitution;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const chair = deps.role === 'chair';
  const [d, setD] = useState<Draft>(() => draftOf(rules));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set =
    <K extends keyof Draft>(key: K) =>
    (value: Draft[K]) =>
      setD((prev) => ({ ...prev, [key]: value }));

  async function save(): Promise<void> {
    const body = changesFrom(rules, d);
    if (body === null) {
      setError(t('rules.invalid'));
      return;
    }
    if (Object.keys(body).length === 0) {
      onDone();
      return;
    }
    setBusy(true);
    setError(null);
    const result = await deps.runWithStepUp(deps.m2.updateConstitution(body), {
      reason: 'rules.reasonStepUp',
    });
    setBusy(false);
    if (result.ok) {
      void queryClient.invalidateQueries();
      onDone();
      return;
    }
    const text = writeFailure(result, (e) => (e.code === 'validation_error' ? 'rules.rejected' : null));
    if (text !== null) setError(text);
  }

  return (
    <View style={styles.form} testID="rules-editor">
      <Text tone="secondary">{t('rules.explain')}</Text>
      <Text variant="bodyStrong">{t('rules.frequency')}</Text>
      {chair ? (
        <>
          <Segmented
            options={[
              { key: 'monthly', label: t('details.rule.monthly') },
              { key: 'weekly', label: t('details.rule.weekly') },
              { key: 'days', label: t('details.rule.everyNDays') },
            ]}
            value={d.frequency}
            onChange={set('frequency')}
          />
          <TextField
            label={t('rules.amount')}
            value={d.amount}
            onChangeText={set('amount')}
            keyboardType="number-pad"
            testID="rules-amount"
          />
          {d.frequency === 'days' ? (
            <>
              <TextField
                label={t('rules.cycleDays')}
                value={d.cycleDays}
                onChangeText={set('cycleDays')}
                keyboardType="number-pad"
                testID="rules-cycle-days"
              />
              <TextField
                label={t('rules.startDate')}
                value={d.startDate}
                onChangeText={set('startDate')}
                keyboardType="default"
                testID="rules-start-date"
              />
              {whole(d.cycleDays) !== null && (whole(d.cycleDays) ?? 0) < 7 ? (
                <Text variant="small" tone="secondary">
                  {t('rules.shortNoReminders')}
                </Text>
              ) : null}
            </>
          ) : (
            <TextField
              label={t('rules.dueDay')}
              value={d.dueDay}
              onChangeText={set('dueDay')}
              keyboardType="number-pad"
            />
          )}
          <Text variant="small" tone="secondary">
            {t('rules.nextCycle')}
          </Text>
        </>
      ) : (
        <View testID="rules-schedule-readonly">
          <Text>{t('rules.scheduleNow', { rule: contributionRule(rules) })}</Text>
          <Text variant="small" tone="secondary">
            {t('rules.chairOnly')}
          </Text>
        </View>
      )}
      <TextField
        label={t('rules.graceDays')}
        value={d.graceDays}
        onChangeText={set('graceDays')}
        keyboardType="number-pad"
      />
      <Text variant="bodyStrong">{t('details.rule.penalty')}</Text>
      <Segmented
        options={[
          { key: 'flat', label: t('rules.penaltyFlat') },
          { key: 'percent', label: t('rules.penaltyPercent') },
          { key: 'none', label: t('details.rule.noPenalty') },
        ]}
        value={d.penaltyType}
        onChange={set('penaltyType')}
      />
      {d.penaltyType === 'flat' ? (
        <TextField
          label={t('rules.penaltyAmount')}
          value={d.penaltyAmount}
          onChangeText={set('penaltyAmount')}
          keyboardType="number-pad"
        />
      ) : null}
      {d.penaltyType === 'percent' ? (
        <TextField
          label={t('rules.penaltyRate')}
          value={d.penaltyPercent}
          onChangeText={set('penaltyPercent')}
          keyboardType="default"
        />
      ) : null}
      <TextField
        label={t('rules.interest')}
        value={d.interestPercent}
        onChangeText={set('interestPercent')}
        keyboardType="default"
        testID="rules-interest"
      />
      <Segmented
        options={[
          { key: 'reducing', label: t('details.rule.reducing') },
          { key: 'flat', label: t('details.rule.flat') },
        ]}
        value={d.interestMethod}
        onChange={set('interestMethod')}
      />
      <TextField
        label={t('details.rule.loanMultiplier')}
        value={d.multiplier}
        onChangeText={set('multiplier')}
        keyboardType="default"
      />
      <TextField
        label={t('details.rule.maxMonths')}
        value={d.maxMonths}
        onChangeText={set('maxMonths')}
        keyboardType="number-pad"
      />
      <TextField
        label={t('details.rule.maxLoans')}
        value={d.maxLoans}
        onChangeText={set('maxLoans')}
        keyboardType="number-pad"
      />
      <View style={styles.row}>
        <Text variant="bodyStrong" style={styles.grow}>
          {t('details.rule.arrears')}
        </Text>
        <Toggle
          label={t('details.rule.arrears')}
          value={d.blockIfArrears}
          onValueChange={set('blockIfArrears')}
        />
      </View>
      {error !== null ? <Banner tone="error" message={error} /> : null}
      <Button label={t('rules.save')} busy={busy} onPress={() => void save()} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grow: { flex: 1 },
});

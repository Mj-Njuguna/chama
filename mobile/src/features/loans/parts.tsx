import { type ReactNode, useEffect, useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ApiError, ErrorReason } from '../../api/errors';
import type { StepUpResult } from '../../auth/stepUp';
import type { AuthedResult } from '../../auth/tokenManager';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { c, type ColorToken } from '../app/theme';
import { writeFailure } from '../m2/deps';
import type { LoanState, LoanStepRow, WaitingOn } from './api';

/** True while the system "reduce motion" setting is on; screens then open without animation. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => {
        if (active) setReduced(on);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/**
 * A full-screen loan page over the tabs: back button, a title and subtitle, scrolling content
 * and an optional fixed footer for the one primary action.
 */
export function LoanPage({
  title,
  subtitle,
  onBack,
  children,
  footer,
  testID,
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  children: ReactNode;
  footer?: ReactNode;
  testID?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <Modal visible animationType={reduced ? 'none' : 'slide'} onRequestClose={onBack}>
      <SafeAreaView style={styles.page} testID={testID}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
            onPress={onBack}
            style={styles.back}
            testID="loan-page-back"
          >
            <Text style={styles.backGlyph} importantForAccessibility="no" accessibilityElementsHidden>
              ‹
            </Text>
          </Pressable>
          <View style={styles.headText}>
            <Text accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            {subtitle !== undefined ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer !== undefined ? <View style={styles.footer}>{footer}</View> : null}
      </SafeAreaView>
    </Modal>
  );
}

/**
 * The line that says what just happened (sent, saved, failed). Read out by screen readers when it
 * changes.
 */
export function StatusLine({ status }: { status: { text: string; ok: boolean } | null }) {
  useEffect(() => {
    if (status !== null) AccessibilityInfo.announceForAccessibility(status.text);
  }, [status]);
  if (status === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      accessibilityRole={status.ok ? 'text' : 'alert'}
      style={[styles.status, { color: status.ok ? c.green : c.alertText }]}
      testID="loan-status"
    >
      {status.text}
    </Text>
  );
}

type Tone = 'good' | 'warn' | 'bad' | 'neutral';
const PILL: Record<Tone, { fg: ColorToken; bg: ColorToken }> = {
  good: { fg: 'green', bg: 'greenBg' },
  warn: { fg: 'warnText', bg: 'amberBg' },
  bad: { fg: 'red', bg: 'redBg' },
  neutral: { fg: 'muted', bg: 'line' },
};

export function Pill({ label, tone }: { label: string; tone: Tone }) {
  const p = PILL[tone];
  return (
    <View style={[styles.pill, { backgroundColor: c[p.bg] }]}>
      <Text style={[styles.pillText, { color: c[p.fg] }]}>{label}</Text>
    </View>
  );
}

export function stateTone(state: LoanState): Tone {
  if (state === 'repaying' || state === 'disbursed' || state === 'cleared') return 'good';
  if (state === 'rejected' || state === 'defaulted') return 'bad';
  if (state === 'cancelled') return 'neutral';
  return 'warn';
}

/** A secondary action: outlined, never competing with the screen's one filled button. */
export function OutlineButton({
  label,
  onPress,
  tone = 'normal',
  disabled = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  tone?: 'normal' | 'danger';
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.outline,
        tone === 'danger' && { borderColor: c.red },
        (pressed || disabled) && { opacity: 0.6 },
      ]}
      testID={testID}
    >
      <Text style={[styles.outlineText, { color: tone === 'danger' ? c.alertText : c.teal }]}>{label}</Text>
    </Pressable>
  );
}

/** "1.5%/mo reducing" from the server's basis points; integer maths only. */
export function rateLabel(rateBp: number, method: string): string {
  const whole = Math.trunc(rateBp / 100);
  const frac = String(rateBp % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  const pct = frac === '' ? String(whole) : `${whole}.${frac}`;
  const known = method === 'flat' || method === 'reducing' ? t(`loans.method.${method}`) : method;
  return t('loans.rate', { rate: pct, method: known });
}

/**
 * Labels for server values the schema types as plain strings. An unknown value gets a neutral
 * label instead of crashing, so a new server value only needs a new string here.
 */
const STEP_LABEL: Readonly<Record<string, MessageKey>> = {
  submitted: 'loans.step.submitted',
  guarantors: 'loans.step.guarantors',
  treasurer_review: 'loans.step.treasurer_review',
  chair_approval: 'loans.step.chair_approval',
  disbursement: 'loans.step.disbursement',
};
export function stepLabel(step: string): string {
  return t(STEP_LABEL[step] ?? 'loans.step.other');
}

const PLEDGE_STATUS: Readonly<Record<string, MessageKey>> = {
  requested: 'loans.pledgeStatus.requested',
  pledged: 'loans.pledgeStatus.pledged',
  declined: 'loans.pledgeStatus.declined',
  expired: 'loans.pledgeStatus.expired',
  withdrawn: 'loans.pledgeStatus.withdrawn',
  invalidated: 'loans.pledgeStatus.invalidated',
  released: 'loans.pledgeStatus.released',
  called: 'loans.pledgeStatus.called',
};
export function pledgeStatusLabel(status: string): string {
  return t(PLEDGE_STATUS[status] ?? 'loans.pledgeStatus.other');
}

export function channelLabel(channel: string): string {
  return channel === 'mpesa' || channel === 'bank' ? t(`loans.channel.${channel}`) : channel;
}

const ROLE_LABEL: Readonly<Record<string, MessageKey>> = {
  chair: 'role.chair',
  treasurer: 'role.treasurer',
  secretary: 'role.secretary',
  member: 'role.member',
};
const REASONS = [
  'arrears',
  'late_installment',
  'max_active_loans',
  'no_limit',
  'insufficient_liquidity',
  'above_limit',
  'invalid_amount',
  'term_out_of_range',
] as const;

/** Plain text for an eligibility reason code from the server. */
export function reasonText(code: string): string {
  const hit = REASONS.find((k) => k === code);
  return t(hit === undefined ? 'loans.reason.other' : `loans.reason.${hit}`);
}

/** Who a loan waits on: the official's name, or their role when the server has no name. */
export function waitingName(w: WaitingOn | null): string {
  if (w === null) return '';
  if (w.member_name !== null && w.member_name !== '') return w.member_name;
  const role = ROLE_LABEL[w.role];
  return role === undefined ? t('loans.anotherOfficial') : t(role);
}

/** The approval steps, as the server reports them. `meStep` marks the step the caller holds. */
export function Stepper({ steps, myStep }: { steps: readonly LoanStepRow[]; myStep: boolean }) {
  return (
    <View style={styles.card} accessibilityLabel={t('loans.steps')} testID="loan-stepper">
      {steps.map((s) => {
        const current = s.status === 'current';
        const statusText = t(`loans.stepStatus.${s.status}`);
        const right =
          current && myStep
            ? t('loans.step.you')
            : s.at !== null
              ? formatDayMonth(s.at)
              : s.by_name !== null && current
                ? s.by_name
                : '';
        return (
          <View
            key={s.step}
            style={styles.stepRow}
            accessible
            accessibilityLabel={`${stepLabel(s.step)}, ${statusText}${right === '' ? '' : `, ${right}`}`}
          >
            <View
              style={[
                styles.stepMark,
                s.status === 'done' && styles.stepDone,
                current && styles.stepCurrent,
                s.status === 'rejected' && styles.stepRejected,
              ]}
            >
              {s.status === 'done' ? <Text style={styles.stepTick}>✓</Text> : null}
              {s.status === 'rejected' ? <Text style={styles.stepTick}>×</Text> : null}
            </View>
            <Text
              style={[
                styles.stepText,
                current && styles.stepTextCurrent,
                s.status === 'pending' && { color: c.muted },
              ]}
            >
              {stepLabel(s.step)}
            </Text>
            <Text style={[styles.stepRight, current && myStep && { color: c.teal, fontWeight: '600' }]}>
              {right}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const COVER_SHADES: readonly ColorToken[] = ['cover1', 'cover2', 'cover3'];

/** Own savings plus each guarantor's confirmed pledge, as a bar with a labelled row per part. */
export function CoverBreakdown({
  ownMinor,
  parts,
}: {
  ownMinor: number;
  parts: readonly { key: string; label: string; minor: number }[];
}) {
  const all = [{ key: 'own', label: t('loans.cover.own'), minor: ownMinor }, ...parts].filter(
    (p) => p.minor > 0,
  );
  const shade = (i: number): string =>
    i === 0 ? c.teal : c[COVER_SHADES[(i - 1) % COVER_SHADES.length] ?? 'cover1'];
  const summary = all.map((p) => `${p.label} ${formatKes(p.minor)}`).join('; ');
  return (
    <View style={styles.card} testID="cover-breakdown">
      <Text style={styles.cardTitle}>{t('loans.cover.title')}</Text>
      <View style={styles.coverBar} accessible accessibilityRole="image" accessibilityLabel={summary}>
        {all.map((p, i) => (
          // flex weights only scale the drawing; the figures below are the server's.
          <View key={p.key} style={{ flex: p.minor, backgroundColor: shade(i) }} />
        ))}
      </View>
      {all.map((p, i) => (
        <View key={p.key} style={styles.kv}>
          <View style={styles.legend}>
            <View style={[styles.dot, { backgroundColor: shade(i) }]} />
            <Text style={styles.kvLabel}>{p.label}</Text>
          </View>
          <Text style={styles.kvValue}>{formatKes(p.minor)}</Text>
        </View>
      ))}
    </View>
  );
}

/** A label and value row inside a card (design: 14px, muted label, bold value). */
export function KV({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return (
    <View style={styles.kv} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text
        style={[
          styles.kvValue,
          tone === 'good' && { color: c.green },
          tone === 'bad' && { color: c.alertText },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

export function LoanCard({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <View style={styles.card} testID={testID}>
      {children}
    </View>
  );
}

/** Short message per state_conflict reason the lending API sends (src/api/errors.ts). */
const CONFLICT: Partial<Record<ErrorReason, MessageKey>> = {
  illegal_transition: 'loans.conflict.illegal_transition',
  loan_changed: 'loans.conflict.loan_changed',
  not_borrower: 'loans.conflict.not_borrower',
  borrower_cannot_approve: 'loans.conflict.borrower_cannot_approve',
  guarantor_cannot_approve: 'loans.conflict.guarantor_cannot_approve',
  already_signed_other_step: 'loans.conflict.already_signed_other_step',
  not_step_holder: 'loans.conflict.not_step_holder',
  no_eligible_approver: 'loans.conflict.no_eligible_approver',
  not_eligible: 'loans.conflict.not_eligible',
  pledge_not_open: 'loans.conflict.pledge_not_open',
  code_not_for_this_pledge: 'loans.conflict.code_not_for_this_pledge',
  insufficient_free_savings: 'loans.conflict.insufficient_free_savings',
  recheck_failed: 'loans.conflict.recheck_failed',
  same_official: 'loans.conflict.same_official',
};

/** The state_conflict reason of a failed write, if any. */
export function conflictReason<T>(result: AuthedResult<T> | StepUpResult<T>): ErrorReason | null {
  if (result.ok || !('error' in result) || result.error.code !== 'state_conflict') return null;
  return result.error.reason ?? null;
}

/** Message for a failed loan write; null when nothing should be shown (see writeFailure). */
export function loanWriteFailure<T>(result: AuthedResult<T> | StepUpResult<T>): string | null {
  return writeFailure(result, (e: ApiError) => {
    const known = e.reason === undefined ? undefined : CONFLICT[e.reason];
    if (known !== undefined) return known;
    if (e.code === 'state_conflict') return 'loans.error.changed';
    if (e.code === 'permission_denied') return 'loans.error.notAllowed';
    if (e.code === 'validation_error') return 'loans.error.invalid';
    if (e.code === 'chama_frozen') return 'stepUp.frozen';
    if (e.code === 'pin_not_set') return 'stepUp.pin.notSet';
    return null;
  });
}

export const loanStyles = StyleSheet.create({
  stack: { gap: 12 },
  section: { fontSize: 13, fontWeight: '600', color: c.muted, textTransform: 'uppercase', marginTop: 4 },
  cardTitle: { fontSize: 15, fontWeight: '600', color: c.ink },
  note: { fontSize: 13, color: c.muted, lineHeight: 18 },
  footNote: { fontSize: 12, color: c.muted, textAlign: 'center' },
  big: { fontSize: 28, fontWeight: '700', color: c.ink },
  row2: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
});

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface },
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 8 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  backGlyph: { fontSize: 32, lineHeight: 34, color: c.ink },
  headText: { flex: 1 },
  title: { fontSize: 20, fontWeight: '700', color: c.ink },
  subtitle: { fontSize: 13, color: c.muted },
  body: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 12 },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 8,
    backgroundColor: c.white,
    borderTopWidth: 1,
    borderTopColor: c.border,
  },
  status: { fontSize: 14, fontWeight: '600' },
  pill: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: 12, fontWeight: '600' },
  outline: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.white,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  outlineText: { fontSize: 16, fontWeight: '600' },
  card: {
    backgroundColor: c.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.border,
    padding: 16,
    gap: 10,
  },
  cardTitle: { fontSize: 15, fontWeight: '600', color: c.ink },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28 },
  stepMark: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: c.markIdle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDone: { backgroundColor: c.teal, borderColor: c.teal },
  stepCurrent: { borderColor: c.teal, backgroundColor: c.tealSoft },
  stepRejected: { backgroundColor: c.red, borderColor: c.red },
  stepTick: { color: c.white, fontSize: 12, fontWeight: '700', lineHeight: 14 },
  stepText: { flex: 1, fontSize: 14, color: c.ink },
  stepTextCurrent: { fontWeight: '600' },
  stepRight: { fontSize: 13, color: c.muted },
  coverBar: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', gap: 2 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 24 },
  kvLabel: { fontSize: 14, color: c.muted, flexShrink: 1 },
  kvValue: { fontSize: 14, fontWeight: '600', color: c.ink },
});

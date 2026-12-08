import { Pressable, StyleSheet, Text, View } from 'react-native';

import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { ProgressBar } from '../app/kit';
import { c } from '../app/theme';
import type { Member } from '../chamas/chamaApi';
import { WaiverRow } from '../governance/GovernanceTab';
import type { Waiver } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { type LoanSummary, OPEN_STATES } from './api';
import { type LoanDeps, loanKeys } from './deps';
import { loanStyles, stepLabel, waitingName } from './parts';

/**
 * Maker-checker split of the open loans and fine waivers, as the server reports it:
 * - a loan is "to sign" only when the server gives the caller an action AND the caller is not the
 *   borrower (a second guard; the server refuses anyway);
 * - a waiver is "to sign" unless the caller asked for it (two different officials).
 */
export function splitQueue(
  loans: readonly LoanSummary[],
  waivers: readonly Waiver[],
  myMembershipId: string | null,
): {
  loansToSign: LoanSummary[];
  loansBlocked: LoanSummary[];
  waiversToSign: Waiver[];
  waiversBlocked: Waiver[];
} {
  const canSign = (l: LoanSummary) => l.my_action !== null && l.my_part !== 'borrower';
  const mine = (w: Waiver) => myMembershipId !== null && w.requested_by_member_id === myMembershipId;
  return {
    loansToSign: loans.filter(canSign),
    loansBlocked: loans.filter(
      (l) => !canSign(l) && l.waiting_on !== null && (l.my_part !== null || l.cannot_sign_reason !== null),
    ),
    waiversToSign: waivers.filter((w) => !mine(w)),
    waiversBlocked: waivers.filter(mine),
  };
}

export function useSignOff(deps: LoanDeps, official: boolean) {
  const loans = useAuthedQuery(
    loanKeys.open(deps.chamaId),
    deps.loans.byState(OPEN_STATES),
    deps.callAuthed,
    official,
  );
  const waivers = useAuthedQuery(
    ['waivers', deps.chamaId, 'pending'],
    deps.m2.pendingWaivers,
    deps.callAuthed,
    official,
  );
  const members = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed, official);
  const memberList = members.data?.members ?? [];
  const myMembershipId = memberList.find((m) => m.user_id === deps.myUserId)?.membership_id ?? null;
  const split = splitQueue(loans.data?.loans ?? [], waivers.data?.waivers ?? [], myMembershipId);
  return {
    loans,
    waivers,
    members: memberList,
    myMembershipId,
    split,
    toSign: split.loansToSign.length + split.waiversToSign.length,
  };
}

export type SignOff = ReturnType<typeof useSignOff>;

/** Official sign-off queue: what waits for the caller, and what they may not sign and why. */
export function SignOffQueue({
  deps,
  signOff,
  onOpen,
}: {
  deps: LoanDeps;
  signOff: SignOff;
  onOpen: (loanId: string) => void;
}) {
  const book = useAuthedQuery(loanKeys.book(deps.chamaId), deps.loans.loanBook, deps.callAuthed);
  const { split } = signOff;
  const nothing = split.loansToSign.length + split.waiversToSign.length === 0;

  return (
    <View style={loanStyles.stack} testID="sign-off-queue">
      {book.data !== undefined ? (
        <View style={styles.cash} accessible testID="cash-to-lend">
          <View style={styles.cashLeft}>
            <Text style={styles.small}>{t('loans.queue.cash')}</Text>
            <Text style={styles.cashValue}>{formatKes(book.data.available_to_lend_minor)}</Text>
          </View>
          <Text style={[styles.small, styles.right]}>
            {t('loans.queue.reserve', { amount: formatKes(book.data.reserve_minor) })}
          </Text>
        </View>
      ) : null}

      <Text style={loanStyles.section}>{t('loans.queue.forYou')}</Text>
      <QueryBlock query={signOff.loans}>
        {() => (
          <>
            {split.loansToSign.map((loan) => (
              <LoanToSign key={loan.loan_id} loan={loan} onOpen={() => onOpen(loan.loan_id)} />
            ))}
            {split.waiversToSign.map((w) => (
              <WaiverCard
                key={w.waiver_id}
                deps={deps}
                waiver={w}
                members={signOff.members}
                mine={signOff.myMembershipId}
              />
            ))}
            {nothing ? <Text style={styles.empty}>{t('loans.queue.empty')}</Text> : null}
          </>
        )}
      </QueryBlock>

      {split.loansBlocked.length + split.waiversBlocked.length > 0 ? (
        <>
          <Text style={loanStyles.section}>{t('loans.queue.cannot')}</Text>
          {split.loansBlocked.map((loan) => (
            <Pressable
              key={loan.loan_id}
              accessibilityRole="button"
              onPress={() => onOpen(loan.loan_id)}
              style={styles.card}
              testID={`cannot-sign-${loan.loan_id}`}
            >
              <View style={styles.between}>
                <Text style={styles.name}>
                  {loan.my_part === 'borrower' ? t('loans.queue.ownLoan') : loan.borrower_name}
                </Text>
                <Text style={styles.amount}>{formatKes(loan.principal_minor)}</Text>
              </View>
              <Text style={styles.small}>{blockedText(loan)}</Text>
            </Pressable>
          ))}
          {split.waiversBlocked.map((w) => (
            <WaiverCard
              key={w.waiver_id}
              deps={deps}
              waiver={w}
              members={signOff.members}
              mine={signOff.myMembershipId}
            />
          ))}
        </>
      ) : null}
    </View>
  );
}

function blockedText(loan: LoanSummary): string {
  const name = waitingName(loan.waiting_on);
  if (loan.my_part === 'borrower' || loan.cannot_sign_reason === 'own_loan')
    return t('loans.queue.why.own_loan', { name });
  if (loan.my_part === 'guarantor' || loan.cannot_sign_reason === 'guarantor')
    return t('loans.queue.why.guarantor', { name });
  if (loan.cannot_sign_reason === 'signed_other_step')
    return t('loans.queue.why.signed_other_step', { name });
  return t('loans.queue.why.not_your_step', { name });
}

function LoanToSign({ loan, onOpen }: { loan: LoanSummary; onOpen: () => void }) {
  const step = loan.waiting_on?.step ?? 'treasurer_review';
  const action = loan.my_action === 'disburse' ? t('loans.queue.actDisburse') : t('loans.queue.actReview');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${action}: ${loan.borrower_name}, ${formatKes(loan.principal_minor)}, ${stepLabel(step)}`}
      onPress={onOpen}
      style={styles.card}
      testID={`to-sign-${loan.loan_id}`}
    >
      <View style={styles.between}>
        <Text style={styles.name}>{loan.borrower_name}</Text>
        <Text style={styles.amount}>{formatKes(loan.principal_minor)}</Text>
      </View>
      <View style={styles.between}>
        <Text style={styles.small}>
          {t('loans.queue.meta', { months: loan.term_months, date: formatDayMonth(loan.submitted_at) })}
        </Text>
        <Text style={styles.small}>{stepLabel(step)}</Text>
      </View>
      <View style={styles.coverRow}>
        <View style={styles.coverBar}>
          <ProgressBar
            percent={loan.cover_percent}
            label={t('loans.queue.coverLabel', { percent: loan.cover_percent })}
          />
        </View>
        <Text style={[styles.coverText, loan.cover_percent >= 100 && { color: c.green }]}>
          {loan.cover_percent >= 100
            ? t('loans.queue.covered')
            : t('loans.queue.coverLabel', { percent: loan.cover_percent })}
        </Text>
      </View>
    </Pressable>
  );
}

function WaiverCard({
  deps,
  waiver,
  members,
  mine,
}: {
  deps: LoanDeps;
  waiver: Waiver;
  members: readonly Member[];
  mine: string | null;
}) {
  return (
    <View style={styles.card} testID={`queue-waiver-${waiver.waiver_id}`}>
      <Text style={styles.kind}>{t('loans.queue.waiver')}</Text>
      <WaiverRow deps={deps} waiver={waiver} members={members} myMembershipId={mine} />
    </View>
  );
}

const styles = StyleSheet.create({
  cash: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: c.white,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  cashLeft: { gap: 2, flexShrink: 1 },
  cashValue: { fontSize: 20, fontWeight: '700', color: c.ink },
  right: { textAlign: 'right', maxWidth: 140 },
  small: { fontSize: 13, color: c.muted },
  empty: { fontSize: 15, color: c.muted },
  card: {
    backgroundColor: c.white,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
  },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  name: { fontSize: 16, fontWeight: '600', color: c.ink, flexShrink: 1 },
  amount: { fontSize: 16, fontWeight: '700', color: c.ink },
  kind: { fontSize: 13, fontWeight: '600', color: c.muted },
  coverRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  coverBar: { flex: 1 },
  coverText: { fontSize: 12, fontWeight: '600', color: c.muted },
});

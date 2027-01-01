import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Segmented } from '../../components/ui';
import { t } from '../../i18n';
import { initials } from '../../lib/initials';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { colors, space, type } from '../../theme';
import {
  Avatar,
  Button,
  Card,
  Dock,
  Icon,
  type IconName,
  IconWell,
  ListGroup,
  ListRow,
  MoneyHero,
  ProgressBar,
  SectionTitle,
  StatusPill,
  Text,
} from '../../ui';
import { isOfficial } from '../chamas/chamaApi';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { type Eligibility, type GuarantorRequest, LIVE_STATES, type LoanSummary, OPEN_STATES } from './api';
import { type LoanDeps, loanKeys } from './deps';
import { GuarantorPledgeScreen } from './GuarantorPledgeScreen';
import { LoanBookView } from './LoanBook';
import { LoanRequestWizard } from './LoanRequestWizard';
import { LoanReviewScreen } from './LoanReviewScreen';
import { MyLoanScreen } from './MyLoanScreen';
import { KV, loanStyles, Pill, reasonText, stateTone, waitingName } from './parts';
import { SignOffQueue, useSignOff } from './SignOffQueue';

type OfficialView = 'queue' | 'progress' | 'book' | 'mine';

type Overlay =
  | { kind: 'none' }
  | { kind: 'request' }
  | { kind: 'pledge'; request: GuarantorRequest }
  | { kind: 'loan'; loanId: string };

/** The server may borrow now: no reason against it and a limit above zero. */
function canBorrow(e: Eligibility): boolean {
  return e.reasons.length === 0 && e.max_minor > 0;
}

/** "3" from the server's "3.0" multiplier (display only). */
function multiplierText(e: Eligibility): string {
  return e.terms.multiplier.replace(/\.0+$/, '');
}

/**
 * Loans tab. Members: what the server says they may borrow, guarantor requests waiting for them,
 * their loans, and the one useful action fixed at the bottom. Officials also get the sign-off
 * queue, loans in progress and the loan book.
 */
export function LoansTab({ deps, onPay }: { deps: LoanDeps; onPay?: () => void }) {
  const official = isOfficial(deps.role);
  const [view, setView] = useState<OfficialView>('queue');
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' });
  const signOff = useSignOff(deps, official);
  const memberView = !official || view === 'mine';
  const eligibility = useAuthedQuery(
    loanKeys.eligibility(deps.chamaId),
    deps.loans.eligibility(null, null),
    deps.callAuthed,
    memberView,
  );
  const close = () => setOverlay({ kind: 'none' });

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} testID="loans-tab">
        {official ? (
          <Segmented
            options={[
              {
                key: 'queue',
                label:
                  signOff.toSign === 0
                    ? t('loans.view.queue')
                    : t('loans.view.queueCount', { count: signOff.toSign }),
              },
              { key: 'progress', label: t('loans.view.progress') },
              { key: 'book', label: t('loans.view.book') },
              { key: 'mine', label: t('loans.view.mine') },
            ]}
            value={view}
            onChange={setView}
          />
        ) : null}
        {official && view === 'queue' ? (
          <SignOffQueue deps={deps} signOff={signOff} onOpen={setReviewing} />
        ) : null}
        {official && view === 'progress' ? <InProgress deps={deps} onOpen={setReviewing} /> : null}
        {official && view === 'book' ? <LoanBookView deps={deps} /> : null}
        {memberView ? <MemberLoans deps={deps} eligibility={eligibility} onOverlay={setOverlay} /> : null}
      </ScrollView>
      {memberView && eligibility.data !== undefined ? (
        <MemberDock
          eligibility={eligibility.data}
          onRequest={() => setOverlay({ kind: 'request' })}
          {...(onPay === undefined ? {} : { onPay })}
        />
      ) : null}

      {reviewing !== null ? (
        <LoanReviewScreen deps={deps} loanId={reviewing} onClose={() => setReviewing(null)} />
      ) : null}
      {overlay.kind === 'request' && eligibility.data !== undefined ? (
        <LoanRequestWizard deps={deps} eligibility={eligibility.data} onClose={close} />
      ) : null}
      {overlay.kind === 'pledge' ? (
        <GuarantorPledgeScreen
          loans={deps.loans}
          callAuthed={deps.callAuthed}
          runWithStepUp={deps.runWithStepUp}
          chamaId={deps.chamaId}
          request={overlay.request}
          onClose={close}
        />
      ) : null}
      {overlay.kind === 'loan' ? <MyLoanScreen deps={deps} loanId={overlay.loanId} onClose={close} /> : null}
    </View>
  );
}

/**
 * The bottom action: Request a loan when the server allows it. Otherwise, when paying is what
 * unblocks borrowing (no savings yet, arrears, a late installment), the existing M-Pesa sheet.
 */
function MemberDock({
  eligibility,
  onRequest,
  onPay,
}: {
  eligibility: Eligibility;
  onRequest: () => void;
  onPay?: () => void;
}) {
  if (canBorrow(eligibility)) {
    return (
      <Dock testID="loans-dock">
        <Button icon="add" label={t('loans.request.open')} onPress={onRequest} testID="loan-request-open" />
      </Dock>
    );
  }
  if (onPay === undefined) return null;
  const owes = eligibility.reasons.some((r) => r === 'arrears' || r === 'late_installment');
  const noSavings = eligibility.reasons.includes('no_limit');
  if (!owes && !noSavings) return null;
  return (
    <Dock testID="loans-dock">
      <Button
        variant="secondary"
        icon="phone-android"
        label={owes ? t('home.member.pay') : t('loans.notYet.save')}
        onPress={onPay}
        testID="loans-pay"
      />
    </Dock>
  );
}

const REASON_ICON: Readonly<Record<string, IconName>> = {
  arrears: 'receipt-long',
  late_installment: 'event-busy',
  max_active_loans: 'filter-none',
  no_limit: 'savings',
  insufficient_liquidity: 'account-balance',
  above_limit: 'trending-up',
};

function MemberLoans({
  deps,
  eligibility,
  onOverlay,
}: {
  deps: LoanDeps;
  eligibility: ReturnType<typeof useAuthedQuery<Eligibility>>;
  onOverlay: (overlay: Overlay) => void;
}) {
  const requests = useAuthedQuery(
    loanKeys.requests(deps.chamaId),
    deps.loans.guarantorRequests,
    deps.callAuthed,
  );
  const mine = useAuthedQuery(loanKeys.mine(deps.chamaId), deps.loans.mine, deps.callAuthed);

  return (
    <View style={loanStyles.stack} testID="member-loans">
      <QueryBlock query={eligibility}>{(e) => <EligibilityCard e={e} />}</QueryBlock>

      <QueryBlock query={requests}>
        {(data) => {
          const open = data.requests.filter((r) => r.status === 'requested' || r.status === 'pledged');
          if (open.length === 0) return null;
          return (
            <View style={loanStyles.stack}>
              <SectionTitle>{t('loans.requests.title')}</SectionTitle>
              <ListGroup>
                {open.map((r, i) => (
                  <RequestRow
                    key={r.request_id}
                    request={r}
                    last={i === open.length - 1}
                    onOpen={() => onOverlay({ kind: 'pledge', request: r })}
                  />
                ))}
              </ListGroup>
            </View>
          );
        }}
      </QueryBlock>

      <QueryBlock query={mine}>
        {(data) => (
          <MyLoansList loans={data.loans} onOpen={(loanId) => onOverlay({ kind: 'loan', loanId })} />
        )}
      </QueryBlock>

      {eligibility.data !== undefined && eligibility.data.pledged_locked_minor > 0 ? (
        <Card>
          <KV label={t('loans.lockedAsGuarantor')} value={formatKes(eligibility.data.pledged_locked_minor)} />
        </Card>
      ) : null}
    </View>
  );
}

/**
 * What the server says the member may borrow: the limit as the hero with how it is covered, or,
 * when they cannot borrow, why (each server reason with an icon) and the rule behind it.
 */
function EligibilityCard({ e }: { e: Eligibility }) {
  // Asked without an amount, the server's own_cover_minor is 0. Its free savings figure is what
  // the member's own savings can cover; above it, a loan needs guarantors.
  const explain = t('loans.eligible.explain', {
    multiplier: multiplierText(e),
    savings: formatKes(e.savings_minor),
    own: formatKes(e.free_savings_minor),
  });
  if (canBorrow(e)) {
    const own = Math.min(e.free_savings_minor, e.max_minor);
    return (
      <MoneyHero label={t('loans.eligible.title')} value={formatKes(e.max_minor)} testID="eligibility">
        {/* Flex weights only scale the drawing; the figures in the text are the server's. */}
        <View style={styles.cover} importantForAccessibility="no-hide-descendants">
          {own > 0 ? <View style={[styles.coverOwn, { flex: own }]} /> : null}
          {e.max_minor > own ? <View style={[styles.coverGuarantee, { flex: e.max_minor - own }]} /> : null}
        </View>
        <Text variant="small" tone="secondary">
          {explain}
        </Text>
      </MoneyHero>
    );
  }
  return (
    <Card testID="eligibility">
      <View style={styles.headRow}>
        <IconWell name="lock-clock" />
        <View style={styles.grow}>
          <Text variant="heading">{t('loans.notYet.title')}</Text>
          <Text variant="small" tone="secondary">
            {t('loans.notYet.rule', { multiplier: multiplierText(e) })}
          </Text>
        </View>
      </View>
      {e.reasons.length > 0 ? (
        <View style={styles.reasons} testID="eligibility-reasons">
          {e.reasons.map((r) => (
            <View key={r} style={styles.reason}>
              <Icon name={REASON_ICON[r] ?? 'info-outline'} color={colors.warning} />
              <Text style={styles.grow}>{reasonText(r)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {e.max_minor > 0 ? (
        <Text variant="small" tone="secondary">
          {explain}
        </Text>
      ) : null}
    </Card>
  );
}

function RequestRow({
  request,
  last,
  onOpen,
}: {
  request: GuarantorRequest;
  last: boolean;
  onOpen: () => void;
}) {
  const pledged = request.status === 'pledged';
  const title = pledged
    ? t('loans.requests.pledged', {
        name: request.borrower_name,
        amount: formatKes(request.pledged_minor ?? 0),
      })
    : t('loans.requests.asks', { name: request.borrower_name });
  const detail = pledged
    ? t('loans.requests.pledgedDetail', { loan: formatKes(request.loan_principal_minor) })
    : t('loans.requests.detail', {
        amount: formatKes(request.requested_minor),
        loan: formatKes(request.loan_principal_minor),
        date: formatDayMonth(request.expires_at),
      });
  return (
    <ListRow
      leading={<Avatar initials={initials(request.borrower_name)} />}
      title={title}
      subtitle={detail}
      label={`${title}. ${detail}`}
      trailing={
        pledged ? undefined : (
          <StatusPill tone="warning" icon="pending-actions" label={t('loans.requests.reply')} />
        )
      }
      onPress={onOpen}
      last={last}
      testID={`guarantor-request-${request.request_id}`}
    />
  );
}

function MyLoansList({ loans, onOpen }: { loans: readonly LoanSummary[]; onOpen: (loanId: string) => void }) {
  const live = loans.filter((l) => LIVE_STATES.includes(l.state));
  const open = loans.filter((l) => OPEN_STATES.includes(l.state));
  const rejected = loans.filter((l) => l.state === 'rejected');
  if (live.length + open.length + rejected.length === 0) return null;
  return (
    <>
      {live.map((loan) => (
        <View key={loan.loan_id} style={loanStyles.stack}>
          <SectionTitle>{t('loans.active.title')}</SectionTitle>
          <ListGroup>
            <View style={styles.activeCard} testID={`my-loan-${loan.loan_id}`}>
              <ListRow
                leading={<IconWell name="handshake" />}
                title={formatKes(loan.outstanding_principal_minor)}
                subtitle={t('loans.principalLeft')}
                trailing={<Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />}
                label={t('loans.active.open')}
                onPress={() => onOpen(loan.loan_id)}
                testID={`my-loan-open-${loan.loan_id}`}
                last
              />
              <View style={styles.activeExtra}>
                <ProgressBar
                  percent={loan.repaid_percent}
                  label={t('loans.paidOf', { paid: loan.installments_paid, total: loan.installments_total })}
                />
                {loan.next_installment !== null ? (
                  <KV
                    label={t('loans.nextInstallment')}
                    value={`${formatKes(loan.next_installment.amount_minor)} · ${formatDayMonth(loan.next_installment.due_date)}`}
                  />
                ) : null}
                <KV
                  label={t('loans.paidSoFar')}
                  value={t('loans.paidOf', { paid: loan.installments_paid, total: loan.installments_total })}
                />
              </View>
            </View>
          </ListGroup>
        </View>
      ))}
      {open.length + rejected.length > 0 ? <SectionTitle>{t('loans.myRequests')}</SectionTitle> : null}
      {open.length + rejected.length > 0 ? (
        <ListGroup>
          {[...open, ...rejected].map((loan, i, all) => (
            <ListRow
              key={loan.loan_id}
              leading={<IconWell name="request-quote" />}
              title={formatKes(loan.principal_minor)}
              subtitle={
                loan.state === 'rejected' && loan.rejection_reason !== null
                  ? t('loans.rejectedBecause', { reason: loan.rejection_reason })
                  : loan.waiting_on !== null
                    ? t('loans.waitingOn', { name: waitingName(loan.waiting_on) })
                    : t('loans.waitingGuarantors')
              }
              trailing={<Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />}
              onPress={() => onOpen(loan.loan_id)}
              last={i === all.length - 1}
              testID={`my-loan-${loan.loan_id}`}
            />
          ))}
        </ListGroup>
      ) : null}
    </>
  );
}

function InProgress({ deps, onOpen }: { deps: LoanDeps; onOpen: (loanId: string) => void }) {
  const query = useAuthedQuery(loanKeys.open(deps.chamaId), deps.loans.byState(OPEN_STATES), deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.loans.length === 0} emptyText={t('loans.progress.empty')}>
      {(data) => (
        <ListGroup>
          {data.loans.map((loan, i) => (
            <ListRow
              key={loan.loan_id}
              leading={<Avatar initials={initials(loan.borrower_name)} />}
              title={loan.borrower_name}
              subtitle={`${t(`loans.state.${loan.state}`)} · ${
                loan.waiting_on !== null ? waitingName(loan.waiting_on) : t('loans.waitingGuarantors')
              }`}
              trailing={<Text style={styles.amount}>{formatKes(loan.principal_minor)}</Text>}
              onPress={() => onOpen(loan.loan_id)}
              last={i === data.loans.length - 1}
              testID={`progress-${loan.loan_id}`}
            />
          ))}
        </ListGroup>
      )}
    </QueryBlock>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  content: { padding: space.md, gap: space.md, paddingBottom: space.lg },
  headRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  reasons: {
    marginTop: space.md,
    paddingTop: space.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  reason: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.sm },
  cover: {
    flexDirection: 'row',
    height: space.sm,
    gap: space.xxs / 2,
    borderRadius: space.xs,
    overflow: 'hidden',
    backgroundColor: colors.backgroundSunken,
  },
  coverOwn: { backgroundColor: colors.textPrimary },
  coverGuarantee: { backgroundColor: colors.info },
  activeCard: { backgroundColor: colors.surface },
  activeExtra: { paddingHorizontal: space.md, paddingBottom: space.md, gap: space.sm },
  amount: { ...type.bodyStrong, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
});

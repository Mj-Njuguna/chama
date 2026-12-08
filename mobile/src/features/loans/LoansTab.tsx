import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button, Segmented } from '../../components/ui';
import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { ProgressBar } from '../app/kit';
import { c, CONTENT_BOTTOM } from '../app/theme';
import { isOfficial } from '../chamas/chamaApi';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { type GuarantorRequest, LIVE_STATES, type LoanSummary, OPEN_STATES } from './api';
import { type LoanDeps, loanKeys } from './deps';
import { GuarantorPledgeScreen } from './GuarantorPledgeScreen';
import { LoanBookView } from './LoanBook';
import { LoanRequestWizard } from './LoanRequestWizard';
import { LoanReviewScreen } from './LoanReviewScreen';
import { MyLoanScreen } from './MyLoanScreen';
import { KV, LoanCard, loanStyles, Pill, stateTone } from './parts';
import { SignOffQueue, useSignOff } from './SignOffQueue';

type OfficialView = 'queue' | 'progress' | 'book' | 'mine';

/**
 * Loans tab. Members: what the server says they may borrow, guarantor requests waiting for them,
 * their loans. Officials also get the sign-off queue, loans in progress and the loan book.
 */
export function LoansTab({ deps }: { deps: LoanDeps }) {
  const official = isOfficial(deps.role);
  const [view, setView] = useState<OfficialView>('queue');
  const [reviewing, setReviewing] = useState<string | null>(null);
  const signOff = useSignOff(deps, official);

  return (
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
      {!official || view === 'mine' ? <MemberLoans deps={deps} /> : null}
      {reviewing !== null ? (
        <LoanReviewScreen deps={deps} loanId={reviewing} onClose={() => setReviewing(null)} />
      ) : null}
    </ScrollView>
  );
}

type Overlay =
  | { kind: 'none' }
  | { kind: 'request' }
  | { kind: 'pledge'; request: GuarantorRequest }
  | { kind: 'loan'; loanId: string };

function MemberLoans({ deps }: { deps: LoanDeps }) {
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' });
  const eligibility = useAuthedQuery(
    loanKeys.eligibility(deps.chamaId),
    deps.loans.eligibility(null, null),
    deps.callAuthed,
  );
  const requests = useAuthedQuery(
    loanKeys.requests(deps.chamaId),
    deps.loans.guarantorRequests,
    deps.callAuthed,
  );
  const mine = useAuthedQuery(loanKeys.mine(deps.chamaId), deps.loans.mine, deps.callAuthed);

  return (
    <View style={loanStyles.stack} testID="member-loans">
      <QueryBlock query={eligibility}>
        {(e) => (
          <LoanCard testID="eligibility">
            <Text style={styles.label}>{t('loans.eligible.title')}</Text>
            <Text
              style={loanStyles.big}
              accessibilityLabel={`${t('loans.eligible.title')} ${formatKes(e.max_minor)}`}
            >
              {formatKes(e.max_minor)}
            </Text>
            <Text style={loanStyles.note}>
              {t('loans.eligible.explain', {
                multiplier: e.terms.multiplier.replace(/\.0+$/, ''),
                savings: formatKes(e.savings_minor),
                own: formatKes(e.own_cover_minor),
              })}
            </Text>
            {e.reasons.length > 0 ? (
              <View style={styles.reasons} testID="eligibility-reasons">
                {e.reasons.map((r) => (
                  <Text key={r} style={styles.reason}>
                    {reasonText(r)}
                  </Text>
                ))}
              </View>
            ) : null}
            <Button
              label={t('loans.request.open')}
              disabled={e.reasons.length > 0 || e.max_minor <= 0}
              onPress={() => setOverlay({ kind: 'request' })}
            />
          </LoanCard>
        )}
      </QueryBlock>

      <QueryBlock query={requests}>
        {(data) => {
          const open = data.requests.filter((r) => r.status === 'requested' || r.status === 'pledged');
          if (open.length === 0) return null;
          return (
            <>
              <Text style={loanStyles.section}>{t('loans.requests.title')}</Text>
              {open.map((r) => (
                <RequestRow
                  key={r.request_id}
                  request={r}
                  onOpen={() => setOverlay({ kind: 'pledge', request: r })}
                />
              ))}
            </>
          );
        }}
      </QueryBlock>

      <QueryBlock query={mine}>
        {(data) => (
          <MyLoansList loans={data.loans} onOpen={(loanId) => setOverlay({ kind: 'loan', loanId })} />
        )}
      </QueryBlock>

      {eligibility.data !== undefined && eligibility.data.pledged_locked_minor > 0 ? (
        <LoanCard>
          <KV label={t('loans.lockedAsGuarantor')} value={formatKes(eligibility.data.pledged_locked_minor)} />
        </LoanCard>
      ) : null}

      {overlay.kind === 'request' && eligibility.data !== undefined ? (
        <LoanRequestWizard
          deps={deps}
          eligibility={eligibility.data}
          onClose={() => setOverlay({ kind: 'none' })}
        />
      ) : null}
      {overlay.kind === 'pledge' ? (
        <GuarantorPledgeScreen
          loans={deps.loans}
          callAuthed={deps.callAuthed}
          runWithStepUp={deps.runWithStepUp}
          chamaId={deps.chamaId}
          request={overlay.request}
          onClose={() => setOverlay({ kind: 'none' })}
        />
      ) : null}
      {overlay.kind === 'loan' ? (
        <MyLoanScreen deps={deps} loanId={overlay.loanId} onClose={() => setOverlay({ kind: 'none' })} />
      ) : null}
    </View>
  );
}

function reasonText(code: string): string {
  const known = [
    'arrears',
    'active_loan_limit',
    'no_savings',
    'over_max',
    'term_too_long',
    'group_liquidity',
    'officials_unavailable',
  ] as const;
  const hit = known.find((k) => k === code);
  return t(hit === undefined ? 'loans.reason.other' : `loans.reason.${hit}`);
}

function RequestRow({ request, onOpen }: { request: GuarantorRequest; onOpen: () => void }) {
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
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
      onPress={onOpen}
      style={[styles.request, pledged && styles.requestDone]}
      testID={`guarantor-request-${request.request_id}`}
    >
      <View style={styles.requestText}>
        <Text style={styles.requestTitle}>{title}</Text>
        <Text style={[styles.requestDetail, pledged && { color: c.muted }]}>{detail}</Text>
      </View>
      <Text style={styles.chevron} importantForAccessibility="no" accessibilityElementsHidden>
        ›
      </Text>
    </Pressable>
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
          <Text style={loanStyles.section}>{t('loans.active.title')}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('loans.active.open')}
            onPress={() => onOpen(loan.loan_id)}
            style={styles.cardPress}
            testID={`my-loan-${loan.loan_id}`}
          >
            <View style={styles.between}>
              <Text style={styles.label}>{t('loans.principalLeft')}</Text>
              <Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />
            </View>
            <Text style={styles.amountBig}>{formatKes(loan.outstanding_principal_minor)}</Text>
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
          </Pressable>
        </View>
      ))}
      {open.length + rejected.length > 0 ? (
        <Text style={loanStyles.section}>{t('loans.myRequests')}</Text>
      ) : null}
      {[...open, ...rejected].map((loan) => (
        <Pressable
          key={loan.loan_id}
          accessibilityRole="button"
          onPress={() => onOpen(loan.loan_id)}
          style={styles.cardPress}
          testID={`my-loan-${loan.loan_id}`}
        >
          <View style={styles.between}>
            <Text style={styles.amount}>{formatKes(loan.principal_minor)}</Text>
            <Pill label={t(`loans.state.${loan.state}`)} tone={stateTone(loan.state)} />
          </View>
          <Text style={loanStyles.note}>
            {loan.state === 'rejected' && loan.rejection_reason !== null
              ? t('loans.rejectedBecause', { reason: loan.rejection_reason })
              : loan.waiting_on !== null
                ? t('loans.waitingOn', { name: loan.waiting_on.member_name })
                : t('loans.waitingGuarantors')}
          </Text>
        </Pressable>
      ))}
    </>
  );
}

function InProgress({ deps, onOpen }: { deps: LoanDeps; onOpen: (loanId: string) => void }) {
  const query = useAuthedQuery(loanKeys.open(deps.chamaId), deps.loans.byState(OPEN_STATES), deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.loans.length === 0} emptyText={t('loans.progress.empty')}>
      {(data) =>
        data.loans.map((loan) => (
          <Pressable
            key={loan.loan_id}
            accessibilityRole="button"
            onPress={() => onOpen(loan.loan_id)}
            style={styles.cardPress}
            testID={`progress-${loan.loan_id}`}
          >
            <View style={styles.between}>
              <Text style={styles.name}>{loan.borrower_name}</Text>
              <Text style={styles.amount}>{formatKes(loan.principal_minor)}</Text>
            </View>
            <View style={styles.between}>
              <Text style={loanStyles.note}>{t(`loans.state.${loan.state}`)}</Text>
              <Text style={loanStyles.note}>
                {loan.waiting_on !== null ? loan.waiting_on.member_name : t('loans.waitingGuarantors')}
              </Text>
            </View>
          </Pressable>
        ))
      }
    </QueryBlock>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: CONTENT_BOTTOM },
  label: { fontSize: 14, color: c.muted },
  reasons: { gap: 4, backgroundColor: c.warnBg, borderRadius: 12, padding: 12 },
  reason: { fontSize: 14, color: c.warnText },
  request: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    backgroundColor: c.warnBg,
    borderWidth: 1,
    borderColor: c.warnBorder,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  requestDone: { backgroundColor: c.white, borderColor: c.border },
  requestText: { flex: 1, gap: 2 },
  requestTitle: { fontSize: 15, fontWeight: '600', color: c.ink },
  requestDetail: { fontSize: 13, color: c.warnText },
  chevron: { fontSize: 24, color: c.muted },
  cardPress: {
    backgroundColor: c.white,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  amountBig: { fontSize: 26, fontWeight: '700', color: c.ink },
  amount: { fontSize: 16, fontWeight: '700', color: c.ink },
  name: { fontSize: 16, fontWeight: '600', color: c.ink, flexShrink: 1 },
});

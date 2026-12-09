/**
 * DEV ONLY: an in-memory stand-in for the M3 lending endpoints, so the loan screens can be seen
 * on a device before the backend serves them. Reached only behind `__DEV__` AND the
 * EXPO_PUBLIC_DEV_LOAN_FIXTURES=1 flag (set it in the git-ignored .env.development.local).
 * Sample data only; nothing here is real.
 */
import type { CallResult } from '../auth/tokenManager';
import type {
  DefaultCase,
  Eligibility,
  GuarantorRequest,
  LoanBook,
  LoanDetail,
  LoansApi,
  LoanStepRow,
  LoanSummary,
} from '../features/loans/api';

export const DEV_LOAN_FIXTURES_MARKER = 'DEV_ONLY_LOAN_FIXTURES__NEVER_IN_RELEASE';

const ok = <T>(data: T): Promise<CallResult<T>> => Promise.resolve({ ok: true, status: 200, data });
const KES = (shillings: number) => shillings * 100;

const terms = {
  multiplier: '3.0',
  rate_bp: 150,
  interest_method: 'reducing' as const,
  max_term_months: 12,
  guarantor_request_days: 7,
};

function quoteFor(amountMinor: number | null, months: number | null): Eligibility {
  const own = KES(15_000);
  const amount = amountMinor ?? 0;
  const term = months ?? 0;
  // Sample numbers only: the real quote is the server's.
  const interest = term > 0 ? Math.round((amount * 150 * (term + 1)) / 20_000) : 0;
  return {
    max_minor: KES(45_000),
    limit_minor: KES(45_000),
    free_savings_minor: KES(10_000),
    available_to_lend_minor: KES(182_400),
    own_cover_minor: Math.min(own, amount === 0 ? own : amount),
    needs_guarantee_minor: Math.max(0, amount - own),
    quote:
      amount > 0 && term > 0
        ? { installment_minor: Math.round((amount + interest) / term), total_interest_minor: interest }
        : null,
    reasons: amount > KES(45_000) ? ['above_limit'] : term > 12 ? ['term_out_of_range'] : [],
    savings_minor: KES(15_000),
    pledged_locked_minor: KES(5_000),
    terms,
  };
}

const base: Omit<
  LoanSummary,
  'loan_id' | 'borrower_member_id' | 'borrower_name' | 'principal_minor' | 'state'
> = {
  term_months: 6,
  version: 3,
  submitted_at: '2026-12-03T07:30:00Z',
  cover_percent: 100,
  my_part: null,
  my_action: null,
  cannot_sign_reason: null,
  waiting_on: null,
  outstanding_principal_minor: 0,
  next_installment: null,
  installments_paid: 0,
  installments_total: 6,
  repaid_percent: 0,
  rejection_reason: null,
};

const steps = (current: LoanStepRow['step']): LoanStepRow[] => {
  const order: LoanStepRow['step'][] = [
    'submitted',
    'guarantors',
    'treasurer_review',
    'chair_approval',
    'disbursement',
  ];
  const at = [
    '2026-12-03T07:30:00Z',
    '2026-12-05T09:00:00Z',
    '2026-12-06T09:00:00Z',
    '2026-12-07T09:00:00Z',
    null,
  ];
  const idx = order.indexOf(current);
  return order.map((step, i) => ({
    step,
    status: i < idx ? 'done' : i === idx ? 'current' : 'pending',
    at: i < idx ? (at[i] ?? null) : null,
    by_name: null,
  }));
};

const wanjiru: LoanSummary = {
  ...base,
  loan_id: 'loan-wanjiru',
  borrower_member_id: 'm-wanjiru',
  borrower_name: 'Wanjiru K.',
  principal_minor: KES(40_000),
  state: 'guarantors_approved',
  my_action: 'approve',
  waiting_on: { step: 'treasurer_review', role: 'treasurer', member_name: 'You', is_substitute: false },
};

const kamau: LoanSummary = {
  ...base,
  loan_id: 'loan-kamau',
  borrower_member_id: 'm-kamau',
  borrower_name: 'Kamau J.',
  principal_minor: KES(18_000),
  term_months: 4,
  state: 'chair_approved',
  my_action: 'disburse',
  waiting_on: { step: 'disbursement', role: 'treasurer', member_name: 'You', is_substitute: false },
};

const ownOpen: LoanSummary = {
  ...base,
  loan_id: 'loan-own-open',
  borrower_member_id: 'm-me',
  borrower_name: 'You',
  principal_minor: KES(12_000),
  state: 'guarantors_approved',
  my_part: 'borrower',
  cannot_sign_reason: 'own_loan',
  waiting_on: {
    step: 'treasurer_review',
    role: 'secretary',
    member_name: 'The secretary',
    is_substitute: true,
  },
};

const schedule: LoanDetail['schedule'] = [
  ['2026-09-15', 405, 'paid'],
  ['2026-10-15', 340, 'paid'],
  ['2026-11-15', 274, 'paid'],
  ['2026-12-15', 207, 'due'],
  ['2027-01-15', 139, 'upcoming'],
  ['2027-02-15', 70, 'upcoming'],
].map(([due, interest, status], i) => ({
  installment_id: `inst-${i + 1}`,
  seq: i + 1,
  due_date: due as string,
  principal_minor: KES(4_739 - (interest as number)),
  interest_minor: KES(interest as number),
  amount_minor: KES(i === 5 ? 4_740 : 4_739),
  paid_minor: status === 'paid' ? KES(4_739) : 0,
  status: status as LoanDetail['schedule'][number]['status'],
}));

const ownLive: LoanSummary = {
  ...base,
  loan_id: 'loan-own-live',
  borrower_member_id: 'm-me',
  borrower_name: 'You',
  principal_minor: KES(27_000),
  state: 'repaying',
  my_part: 'borrower',
  outstanding_principal_minor: KES(13_802),
  next_installment: { due_date: '2026-12-15', amount_minor: KES(4_739) },
  installments_paid: 3,
  repaid_percent: 50,
};

function detail(summary: LoanSummary): LoanDetail {
  const live = summary.state === 'repaying';
  return {
    ...summary,
    purpose: live ? 'School fees' : 'Stock for the shop',
    interest_method: 'reducing',
    rate_bp: 150,
    installment_minor: KES(summary.principal_minor === KES(40_000) ? 7_060 : 4_739),
    total_interest_minor: KES(2_360),
    interest_paid_minor: KES(1_019),
    own_cover_minor: KES(15_000),
    guarantee_minor: Math.max(0, summary.principal_minor - KES(15_000)),
    pledges:
      summary.loan_id === 'loan-wanjiru'
        ? [
            ['James O.', 10_000, '2026-12-04T10:00:00Z'],
            ['Akinyi M.', 10_000, '2026-12-04T12:00:00Z'],
            ['Peter N.', 5_000, '2026-12-05T08:00:00Z'],
          ].map(([name, amount, at], i) => ({
            pledge_id: `p-${i}`,
            guarantor_member_id: `g-${i}`,
            guarantor_name: name as string,
            requested_minor: KES(amount as number),
            pledged_minor: KES(amount as number),
            status: 'pledged' as const,
            responded_at: at as string,
            expires_at: '2026-12-10T07:30:00Z',
          }))
        : live
          ? [
              {
                pledge_id: 'p-live',
                guarantor_member_id: 'g-james',
                guarantor_name: 'James O.',
                requested_minor: KES(10_000),
                pledged_minor: KES(10_000),
                status: 'pledged' as const,
                responded_at: '2026-08-10T10:00:00Z',
                expires_at: '2026-08-15T10:00:00Z',
              },
            ]
          : [],
    steps:
      summary.state === 'chair_approved'
        ? steps('disbursement')
        : summary.state === 'repaying'
          ? steps('disbursement').map((s) => ({ ...s, status: 'done' as const }))
          : steps('treasurer_review'),
    disbursement: live ? { channel: 'mpesa', reference: 'SLK8H2JQ9P', disbursed_on: '2026-08-15' } : null,
    schedule: live ? schedule : [],
    can_cancel: summary.my_part === 'borrower' && !live,
  };
}

const request: GuarantorRequest = {
  request_id: 'req-1',
  loan_id: 'loan-wanjiru-2',
  borrower_name: 'Wanjiru K.',
  loan_principal_minor: KES(40_000),
  term_months: 6,
  borrower_own_cover_minor: KES(15_000),
  requested_minor: KES(10_000),
  pledged_minor: null,
  status: 'requested',
  expires_at: '2026-12-10T07:30:00Z',
  max_pledge_minor: KES(12_000),
  can_withdraw: false,
};

const book: LoanBook = {
  outstanding_principal_minor: KES(236_500),
  active_loans: 9,
  interest_earned_minor: KES(18_930),
  available_to_lend_minor: KES(182_400),
  reserve_minor: KES(20_000),
  aging: [
    { bucket: 'current', principal_minor: KES(203_300), percent: 86 },
    { bucket: 'days_1_30', principal_minor: KES(21_400), percent: 9 },
    { bucket: 'days_31_90', principal_minor: KES(7_060), percent: 3 },
    { bucket: 'days_90_plus', principal_minor: KES(4_740), percent: 2 },
  ],
  attention: [
    {
      loan_id: 'loan-otieno',
      borrower_name: 'Otieno B.',
      days_late: 94,
      installments_late: 2,
      outstanding_principal_minor: KES(12_000),
      state: 'repaying',
      default_eligible: true,
      default_status: null,
      default_proposed_by_member_id: null,
    },
    {
      loan_id: 'loan-chebet',
      borrower_name: 'Chebet R.',
      days_late: 38,
      installments_late: 1,
      outstanding_principal_minor: KES(12_000),
      state: 'repaying',
      default_eligible: false,
      default_status: null,
      default_proposed_by_member_id: null,
    },
    {
      loan_id: 'loan-mwangi',
      borrower_name: 'Mwangi T.',
      days_late: 12,
      installments_late: 1,
      outstanding_principal_minor: KES(12_000),
      state: 'repaying',
      default_eligible: false,
      default_status: null,
      default_proposed_by_member_id: null,
    },
  ],
};

const defaultCase = (loanId: string, status: string): DefaultCase => ({
  default_id: `def-${loanId}`,
  loan_id: loanId,
  status,
  reason: 'No payment for 94 days',
  principal_due_minor: KES(12_000),
  interest_due_minor: KES(540),
  from_borrower_minor: KES(6_000),
  from_guarantors_minor: KES(6_000),
  residual_minor: KES(540),
  notice_until: status === 'declared' ? '2026-12-15T21:00:00Z' : null,
});

const all = [wanjiru, kamau, ownOpen, ownLive];
const find = (id: string) => detail(all.find((l) => l.loan_id === id) ?? wanjiru);

export function createFixtureLoansApi(): LoansApi {
  return {
    eligibility: (amount, term) => () => ok(quoteFor(amount, term)),
    create: () => () => ok(detail(ownOpen)),
    mine: () => ok({ loans: [ownLive, ownOpen] }),
    byState: () => () => ok({ loans: [wanjiru, kamau, ownOpen] }),
    detail: (id) => () => ok(find(id)),
    cancel: (id) => () => ok({ ...find(id), state: 'cancelled' }),
    approve: (id) => () => ok(find(id)),
    reject: (id) => () => ok({ ...find(id), state: 'rejected' }),
    disburse: (id) => () => ok(find(id)),
    guarantorRequests: () => ok({ requests: [request] }),
    pledgeOtp: () => () =>
      ok({ challenge_id: 'dev-challenge', channel: 'whatsapp' as const, expires_in: 300, resend_after: 60 }),
    pledge: () => () =>
      ok({ ...request, status: 'pledged' as const, pledged_minor: KES(10_000), can_withdraw: true }),
    decline: () => () => ok({ ...request, status: 'declined' as const }),
    withdraw: () => () => ok({ ...request, status: 'withdrawn' as const }),
    loanBook: () => ok(book),
    proposeDefault: (id) => () => ok(defaultCase(id, 'proposed')),
    declareDefault: (id) => () => ok(defaultCase(id, 'declared')),
    requestRecovery: (id) => () => ok(defaultCase(id, 'recovery_requested')),
    approveRecovery: (id) => () => ok(defaultCase(id, 'recovered')),
    payoff: () => () =>
      ok({
        principal_minor: KES(13_802),
        charged_interest_minor: KES(207),
        accrued_interest_minor: KES(96),
        total_minor: KES(14_105),
        usable_savings_minor: KES(10_000),
      }),
    prepay: (id) => () => ok(find(id)),
  };
}

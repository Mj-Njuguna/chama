// DRAFT contract: replace with generated types once backend/openapi/schema.yaml has /chama/loans.
//
// Every request and response shape for the M3 lending endpoints lives in this ONE module so the
// swap to `Schemas[...]` + the generated client touches nothing else: screens import the types
// and `LoansApi` from here only. Field names follow docs/milestones/M3.md ("API") and the
// lending models (states, pledge statuses, steps). Bodies are untrusted until generated: the
// shapes are assumed, never computed on.

import { toApiError } from '../../api/errors';
import type { Role } from '../chamas/chamaApi';
import { bearer } from '../../auth/apiCall';
import type { AuthedCall, CallResult } from '../../auth/tokenManager';

export type LoanState =
  | 'submitted'
  | 'guarantors_approved'
  | 'treasurer_review'
  | 'chair_approved'
  | 'disbursed'
  | 'repaying'
  | 'cleared'
  | 'rejected'
  | 'cancelled'
  | 'defaulted';

export type InterestMethod = 'reducing' | 'flat';
export type DisbursementChannel = 'mpesa' | 'bank' | 'cash';
/** The signed steps of a loan, in order. */
export type ReviewStep = 'treasurer_review' | 'chair_approval' | 'disbursement';
export type PledgeStatus =
  'requested' | 'pledged' | 'declined' | 'expired' | 'withdrawn' | 'invalidated' | 'released' | 'called';

/** What the server lets the caller do on this loan now. The app shows it; it never derives it. */
export type LoanAction = 'approve' | 'disburse';
/** Why the caller cannot sign a loan that is waiting on an official. */
export type CannotSignReason = 'own_loan' | 'guarantor' | 'signed_other_step' | 'not_your_step';

export type LoanQuote = { installment_minor: number; total_interest_minor: number };

/** Constitution terms (snapshotted on a loan at submission). */
export type LoanTerms = {
  /** Decimal string, e.g. "3.0". */
  multiplier: string;
  /** Per month, basis points (150 = 1.5%). */
  rate_bp: number;
  interest_method: InterestMethod;
  max_term_months: number;
  /** Days a guarantor request stays open. */
  guarantor_request_days: number;
};

/** GET /chama/loans/eligibility?amount_minor=&term_months= */
export type Eligibility = {
  max_minor: number;
  own_cover_minor: number;
  needs_guarantee_minor: number;
  quote: LoanQuote | null;
  /** Server codes; empty means the member may apply. */
  reasons: string[];
  savings_minor: number;
  /** Savings locked by the caller's own pledges as a guarantor. */
  pledged_locked_minor: number;
  terms: LoanTerms;
};

export type NextInstallment = { due_date: string; amount_minor: number };

/** Who the loan waits on now (null when nobody official: collecting pledges, repaying, closed). */
export type WaitingOn = {
  step: ReviewStep;
  role: Role;
  member_name: string;
  /** The secretary or the alternate checker holds the step in place of the usual official. */
  is_substitute: boolean;
};

/** One row of GET /chama/loans. */
export type LoanSummary = {
  loan_id: string;
  borrower_member_id: string;
  borrower_name: string;
  principal_minor: number;
  term_months: number;
  state: LoanState;
  submitted_at: string;
  /** 0-100, server computed: own cover plus confirmed pledges over principal. */
  cover_percent: number;
  /** The caller's relation to the loan. */
  my_part: 'borrower' | 'guarantor' | null;
  my_action: LoanAction | null;
  cannot_sign_reason: CannotSignReason | null;
  waiting_on: WaitingOn | null;
  outstanding_principal_minor: number;
  next_installment: NextInstallment | null;
  installments_paid: number;
  installments_total: number;
  /** 0-100, server computed. */
  repaid_percent: number;
  rejection_reason: string | null;
};

export type Pledge = {
  pledge_id: string;
  guarantor_member_id: string;
  guarantor_name: string;
  requested_minor: number;
  pledged_minor: number | null;
  status: PledgeStatus;
  responded_at: string | null;
  expires_at: string;
};

export type StepStatus = 'done' | 'current' | 'pending' | 'rejected';
export type LoanStepRow = {
  step: 'submitted' | 'guarantors' | ReviewStep;
  status: StepStatus;
  at: string | null;
  by_name: string | null;
};

export type EligibilityCheck = {
  /** e.g. within_multiplier, no_other_active_loan, group_cash_after, contributions_up_to_date */
  code: string;
  passed: boolean;
  /** For checks that report an amount (group cash after the loan). */
  value_minor: number | null;
};

export type InstallmentRow = {
  installment_id: string;
  seq: number;
  due_date: string;
  principal_minor: number;
  interest_minor: number;
  amount_minor: number;
  paid_minor: number;
  status: 'paid' | 'due' | 'overdue' | 'upcoming';
};

/** GET /chama/loans/<id> */
export type LoanDetail = LoanSummary & {
  purpose: string;
  interest_method: InterestMethod;
  rate_bp: number;
  installment_minor: number;
  total_interest_minor: number;
  interest_paid_minor: number;
  own_cover_minor: number;
  guarantee_minor: number;
  pledges: Pledge[];
  steps: LoanStepRow[];
  checks: EligibilityCheck[];
  disbursement: { channel: DisbursementChannel; reference: string; disbursed_on: string } | null;
  schedule: InstallmentRow[];
  can_cancel: boolean;
};

/** One row of GET /chama/guarantor-requests (the caller is the guarantor). */
export type GuarantorRequest = {
  request_id: string;
  loan_id: string;
  borrower_name: string;
  loan_principal_minor: number;
  term_months: number;
  borrower_own_cover_minor: number;
  requested_minor: number;
  pledged_minor: number | null;
  status: PledgeStatus;
  expires_at: string;
  /** The caller's free savings now: the most they may pledge. */
  max_pledge_minor: number;
  /** True only before official approval (D-M3-13). */
  can_withdraw: boolean;
};

/** A fresh code bound to this request and amount (same shape as the step-up OtpRequested). */
export type PledgeOtp = {
  challenge_id: string;
  channel: 'whatsapp' | 'sms';
  expires_in: number;
  resend_after: number;
};

export type AgingBucket = 'current' | 'days_1_30' | 'days_31_90' | 'days_90_plus';

/** GET /chama/loan-book (officials). */
export type LoanBook = {
  outstanding_principal_minor: number;
  active_loans: number;
  interest_earned_minor: number;
  available_to_lend_minor: number;
  reserve_minor: number;
  aging: { bucket: AgingBucket; principal_minor: number; percent: number }[];
  attention: AttentionItem[];
};

export type AttentionItem = {
  loan_id: string;
  borrower_name: string;
  days_late: number;
  installments_late: number;
  guarantors_notified: boolean;
  /** none | proposed (one official asked, a second must confirm) */
  default_status: 'none' | 'proposed';
  /** Server: this caller may start a default declaration on this loan now. */
  can_propose_default: boolean;
  /** Server: this caller may confirm a proposed default (not the official who proposed it). */
  can_confirm_default: boolean;
};

export type NewLoan = {
  amount_minor: number;
  term_months: number;
  purpose: string;
  guarantors: { member_id: string; requested_minor: number }[];
};

export type LoansApi = {
  readonly eligibility: (amountMinor: number | null, termMonths: number | null) => AuthedCall<Eligibility>;
  readonly create: (body: NewLoan) => AuthedCall<LoanDetail>;
  readonly mine: AuthedCall<{ loans: LoanSummary[] }>;
  /** Officials: loans in the given states (comma list on the wire). */
  readonly byState: (states: readonly LoanState[]) => AuthedCall<{ loans: LoanSummary[] }>;
  readonly detail: (loanId: string) => AuthedCall<LoanDetail>;
  readonly cancel: (loanId: string) => AuthedCall<LoanDetail>;
  readonly approve: (loanId: string) => AuthedCall<LoanDetail>;
  readonly reject: (loanId: string, reason: string) => AuthedCall<LoanDetail>;
  readonly disburse: (
    loanId: string,
    channel: DisbursementChannel,
    reference: string,
  ) => AuthedCall<LoanDetail>;
  readonly guarantorRequests: AuthedCall<{ requests: GuarantorRequest[] }>;
  readonly pledgeOtp: (requestId: string, amountMinor: number) => AuthedCall<PledgeOtp>;
  readonly pledge: (
    requestId: string,
    body: { amount_minor: number; challenge_id: string; code: string },
  ) => AuthedCall<GuarantorRequest>;
  readonly decline: (requestId: string) => AuthedCall<GuarantorRequest>;
  readonly withdraw: (requestId: string) => AuthedCall<GuarantorRequest>;
  readonly loanBook: AuthedCall<LoanBook>;
  readonly proposeDefault: (loanId: string, reason: string) => AuthedCall<LoanDetail>;
  readonly confirmDefault: (loanId: string) => AuthedCall<LoanDetail>;
};

/** Loan states that still wait on someone before the money goes out. */
export const OPEN_STATES: readonly LoanState[] = [
  'submitted',
  'guarantors_approved',
  'treasurer_review',
  'chair_approved',
];
/** Money is out: the repayment view applies. */
export const LIVE_STATES: readonly LoanState[] = ['disbursed', 'repaying', 'defaulted'];

type Fetch = typeof fetch;

/** One JSON call, mapped like the generated client's calls (no HTTP response = offline). */
async function call<T>(
  fetchImpl: Fetch,
  url: string,
  token: string | null,
  method: 'GET' | 'POST',
  body?: unknown,
): Promise<CallResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...bearer(token),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, status: 0, offline: true };
  }
  let parsed: unknown = null;
  try {
    parsed = response.status === 204 ? null : await response.json();
  } catch {
    parsed = null;
  }
  if (response.ok) return { ok: true, status: response.status, data: parsed as T };
  return { ok: false, status: response.status, error: toApiError(response.status, parsed) };
}

export function createLoansApi(apiBaseUrl: string, fetchImpl: Fetch = fetch): LoansApi {
  const base = `${apiBaseUrl}/api/v1/chama`;
  const get =
    <T>(path: string): AuthedCall<T> =>
    (token) =>
      call<T>(fetchImpl, `${base}${path}`, token, 'GET');
  const post =
    <T>(path: string, body: unknown = {}): AuthedCall<T> =>
    (token) =>
      call<T>(fetchImpl, `${base}${path}`, token, 'POST', body);
  const id = encodeURIComponent;

  return {
    eligibility: (amountMinor, termMonths) => {
      const query = [
        amountMinor === null ? null : `amount_minor=${amountMinor}`,
        termMonths === null ? null : `term_months=${termMonths}`,
      ].filter((q) => q !== null);
      return get(`/loans/eligibility${query.length === 0 ? '' : `?${query.join('&')}`}`);
    },
    create: (body) => post('/loans', body),
    mine: get('/loans?mine=true'),
    byState: (states) => get(`/loans?state=${states.join(',')}`),
    detail: (loanId) => get(`/loans/${id(loanId)}`),
    cancel: (loanId) => post(`/loans/${id(loanId)}/cancel`),
    approve: (loanId) => post(`/loans/${id(loanId)}/approve`),
    reject: (loanId, reason) => post(`/loans/${id(loanId)}/reject`, { reason }),
    disburse: (loanId, channel, reference) => post(`/loans/${id(loanId)}/disburse`, { channel, reference }),
    guarantorRequests: get('/guarantor-requests'),
    pledgeOtp: (requestId, amountMinor) =>
      post(`/guarantor-requests/${id(requestId)}/otp`, { amount_minor: amountMinor }),
    pledge: (requestId, body) => post(`/guarantor-requests/${id(requestId)}/pledge`, body),
    decline: (requestId) => post(`/guarantor-requests/${id(requestId)}/decline`),
    withdraw: (requestId) => post(`/guarantor-requests/${id(requestId)}/withdraw`),
    loanBook: get('/loan-book'),
    proposeDefault: (loanId, reason) => post(`/loans/${id(loanId)}/default`, { reason }),
    confirmDefault: (loanId) => post(`/loans/${id(loanId)}/default/approve`),
  };
}

import type { M2Client, M2Schemas } from '../../api/m2Client';
import { bearer, runCall } from '../../auth/apiCall';
import type { AuthedCall } from '../../auth/tokenManager';

/** Lending calls (M3) over the GENERATED client and schema types (`npm run gen:api`). */

export type LoanState = M2Schemas['StateEnum'];
export type Eligibility = M2Schemas['Eligibility'];
export type LoanQuote = M2Schemas['Quote'];
export type LoanSummary = M2Schemas['LoanSummary'];
export type LoanDetail = M2Schemas['LoanDetail'];
export type WaitingOn = M2Schemas['WaitingOn'];
export type Pledge = M2Schemas['Pledge'];
export type LoanStepRow = M2Schemas['Step'];
export type StepStatus = M2Schemas['StepStatusEnum'];
export type InstallmentRow = M2Schemas['Installment'];
export type GuarantorRequest = M2Schemas['GuarantorRequest'];
export type PledgeOtp = M2Schemas['PledgeCodeSent'];
export type LoanBook = M2Schemas['LoanBook'];
export type AttentionItem = M2Schemas['Attention'];
export type AgingBucket = M2Schemas['BucketEnum'];
export type DisbursementChannel = M2Schemas['DisburseChannelEnum'];
export type LoanAction = M2Schemas['MyActionEnum'];
export type CannotSignReason = M2Schemas['CannotSignReasonEnum'];
export type NewLoan = M2Schemas['LoanApplyRequest'];
export type DefaultCase = M2Schemas['DefaultCase'];
export type Payoff = M2Schemas['Payoff'];

export type LoansApi = {
  readonly eligibility: (amountMinor: number | null, termMonths: number | null) => AuthedCall<Eligibility>;
  readonly create: (body: NewLoan) => AuthedCall<LoanDetail>;
  readonly mine: AuthedCall<{ loans: LoanSummary[] }>;
  /** Officials: loans in the given states. */
  readonly byState: (states: readonly LoanState[]) => AuthedCall<{ loans: LoanSummary[] }>;
  readonly detail: (loanId: string) => AuthedCall<LoanDetail>;
  /** Actions carry the loan's `version` as `expected_version`: a stale view gets loan_changed. */
  readonly cancel: (loanId: string, version: number) => AuthedCall<LoanDetail>;
  readonly approve: (loanId: string, version: number) => AuthedCall<LoanDetail>;
  readonly reject: (loanId: string, version: number, reason: string) => AuthedCall<LoanDetail>;
  readonly disburse: (
    loanId: string,
    version: number,
    channel: DisbursementChannel,
    reference: string,
  ) => AuthedCall<LoanDetail>;
  readonly guarantorRequests: AuthedCall<{ requests: GuarantorRequest[] }>;
  /** Sends a fresh code bound server-side to this request AND this amount. */
  readonly pledgeOtp: (requestId: string, amountMinor: number) => AuthedCall<PledgeOtp>;
  readonly pledge: (
    requestId: string,
    body: { challenge_id: string; code: string },
  ) => AuthedCall<GuarantorRequest>;
  readonly decline: (requestId: string) => AuthedCall<GuarantorRequest>;
  readonly withdraw: (requestId: string) => AuthedCall<GuarantorRequest>;
  readonly loanBook: AuthedCall<LoanBook>;
  /** Default declaration (D-M3-09): one official proposes, a second declares; after the
   * guarantor notice period, recovery is requested and approved by two officials. */
  readonly proposeDefault: (loanId: string, reason: string) => AuthedCall<DefaultCase>;
  readonly declareDefault: (loanId: string) => AuthedCall<DefaultCase>;
  readonly requestRecovery: (loanId: string) => AuthedCall<DefaultCase>;
  readonly approveRecovery: (loanId: string) => AuthedCall<DefaultCase>;
  /** Early repayment from the borrower's own savings (D-M3-15): today's payoff figure, then a
   * full payoff (amount omitted) or a part payment. `requestId` is new per attempt. */
  readonly payoff: (loanId: string) => AuthedCall<Payoff>;
  readonly prepay: (loanId: string, amountMinor: number | null, requestId: string) => AuthedCall<LoanDetail>;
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

export function createLoansApi(client: M2Client): LoansApi {
  const loanPath = (loanId: string) => ({ path: { loan_id: loanId } });
  const pledgePath = (pledgeId: string) => ({ path: { pledge_id: pledgeId } });
  return {
    eligibility: (amountMinor, termMonths) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/loans/eligibility', {
          headers: bearer(token),
          params: {
            query: {
              ...(amountMinor === null ? {} : { amount_minor: amountMinor }),
              ...(termMonths === null ? {} : { term_months: termMonths }),
            },
          },
        }),
      ),
    create: (body) => (token) =>
      runCall(() => client.POST('/api/v1/chama/loans', { headers: bearer(token), body })),
    mine: (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/loans', { headers: bearer(token), params: { query: { mine: true } } }),
      ),
    byState: (states) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/loans', {
          headers: bearer(token),
          params: { query: { state: states.join(',') } },
        }),
      ),
    detail: (loanId) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/loans/{loan_id}', { headers: bearer(token), params: loanPath(loanId) }),
      ),
    cancel: (loanId, version) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/cancel', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { expected_version: version },
        }),
      ),
    approve: (loanId, version) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/approve', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { expected_version: version },
        }),
      ),
    reject: (loanId, version, reason) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/reject', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { expected_version: version, reason },
        }),
      ),
    disburse: (loanId, version, channel, reference) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/disburse', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { expected_version: version, channel, reference },
        }),
      ),
    guarantorRequests: (token) =>
      runCall(() => client.GET('/api/v1/chama/guarantor-requests', { headers: bearer(token) })),
    pledgeOtp: (requestId, amountMinor) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/guarantor-requests/{pledge_id}/otp', {
          headers: bearer(token),
          params: pledgePath(requestId),
          body: { amount_minor: amountMinor },
        }),
      ),
    pledge: (requestId, body) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/guarantor-requests/{pledge_id}/pledge', {
          headers: bearer(token),
          params: pledgePath(requestId),
          body,
        }),
      ),
    decline: (requestId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/guarantor-requests/{pledge_id}/decline', {
          headers: bearer(token),
          params: pledgePath(requestId),
        }),
      ),
    withdraw: (requestId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/guarantor-requests/{pledge_id}/withdraw', {
          headers: bearer(token),
          params: pledgePath(requestId),
        }),
      ),
    loanBook: (token) => runCall(() => client.GET('/api/v1/chama/loan-book', { headers: bearer(token) })),
    proposeDefault: (loanId, reason) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/default', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { reason },
        }),
      ),
    declareDefault: (loanId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/default/declare', {
          headers: bearer(token),
          params: loanPath(loanId),
        }),
      ),
    requestRecovery: (loanId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/default/recovery-request', {
          headers: bearer(token),
          params: loanPath(loanId),
        }),
      ),
    payoff: (loanId) => (token) =>
      runCall(() =>
        client.GET('/api/v1/chama/loans/{loan_id}/payoff', {
          headers: bearer(token),
          params: loanPath(loanId),
        }),
      ),
    prepay: (loanId, amountMinor, requestId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/prepay', {
          headers: bearer(token),
          params: loanPath(loanId),
          body: { request_id: requestId, ...(amountMinor === null ? {} : { amount_minor: amountMinor }) },
        }),
      ),
    approveRecovery: (loanId) => (token) =>
      runCall(() =>
        client.POST('/api/v1/chama/loans/{loan_id}/default/recovery-approve', {
          headers: bearer(token),
          params: loanPath(loanId),
        }),
      ),
  };
}

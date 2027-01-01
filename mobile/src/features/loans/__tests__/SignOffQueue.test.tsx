import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall } from '../../../auth/tokenManager';
import type { ChamaApi, Member, Role } from '../../chamas/chamaApi';
import type { M2Api, Waiver } from '../../m2/m2Api';
import type { LoanDetail, LoansApi, LoanSummary } from '../api';
import type { LoanDeps } from '../deps';
import { LoanReviewScreen } from '../LoanReviewScreen';
import { LoansTab } from '../LoansTab';
import { splitQueue } from '../SignOffQueue';

const callAuthed = <T,>(call: AuthedCall<T>) => call('chm_at_x');
const ok =
  <T,>(data: T) =>
  async () => ({ ok: true as const, status: 200, data });

const ME = 'mem-treasurer';
const OTHER = 'mem-chair';

function loan(id: string, over: Partial<LoanSummary> = {}): LoanSummary {
  return {
    loan_id: id,
    borrower_member_id: `b-${id}`,
    borrower_name: `Borrower ${id}`,
    principal_minor: 4_000_000,
    term_months: 6,
    state: 'guarantors_approved',
    version: 4,
    submitted_at: '2026-12-03T07:30:00Z',
    cover_percent: 100,
    my_part: null,
    my_action: null,
    cannot_sign_reason: null,
    waiting_on: {
      step: 'treasurer_review',
      role: 'treasurer',
      member_name: 'Treasurer T.',
      is_substitute: false,
    },
    outstanding_principal_minor: 0,
    next_installment: null,
    installments_paid: 0,
    installments_total: 6,
    repaid_percent: 0,
    rejection_reason: null,
    ...over,
  };
}

function waiver(id: string, requestedBy: string): Waiver {
  return {
    waiver_id: id,
    obligation_id: `ob-${id}`,
    member_id: 'mem-peter',
    reason: 'Hospital',
    status: 'pending',
    requested_by_member_id: requestedBy,
    approved_by_member_id: null,
    rejected_by_member_id: null,
    amount_minor: 50_000,
    created_at: '2026-12-05T08:00:00Z',
    decided_at: null,
    earlier_rejections: [],
  };
}

const toSign = loan('A', { borrower_name: 'Wanjiru K.', my_action: 'approve' });
// Bad server data on purpose: the borrower must never get an action, whatever the server says.
const ownLoan = loan('B', {
  my_part: 'borrower',
  my_action: 'approve',
  cannot_sign_reason: 'own_loan',
  principal_minor: 1_200_000,
  waiting_on: {
    step: 'treasurer_review',
    role: 'secretary',
    member_name: 'Secretary S.',
    is_substitute: true,
  },
});
const guaranteed = loan('C', {
  borrower_name: 'Otieno B.',
  my_part: 'guarantor',
  cannot_sign_reason: 'guarantor',
  waiting_on: {
    step: 'treasurer_review',
    role: 'secretary',
    member_name: 'Secretary S.',
    is_substitute: true,
  },
});
const notMine = loan('D', {
  state: 'treasurer_review',
  waiting_on: { step: 'chair_approval', role: 'chair', member_name: 'Chair C.', is_substitute: false },
});
const disburse = loan('E', {
  borrower_name: 'Kamau J.',
  state: 'chair_approved',
  my_action: 'disburse',
  waiting_on: { step: 'disbursement', role: 'treasurer', member_name: 'Treasurer T.', is_substitute: false },
});

const members: Member[] = [
  {
    membership_id: ME,
    user_id: 'user-me',
    name: 'Treasurer T.',
    role: 'treasurer',
    status: 'active',
    member_code: 'M1',
    phone: null,
    joined_at: null,
  },
  {
    membership_id: OTHER,
    user_id: 'user-chair',
    name: 'Chair C.',
    role: 'chair',
    status: 'active',
    member_code: 'M2',
    phone: null,
    joined_at: null,
  },
  {
    membership_id: 'mem-peter',
    user_id: 'user-peter',
    name: 'Peter N.',
    role: 'member',
    status: 'active',
    member_code: 'M3',
    phone: null,
    joined_at: null,
  },
];

function deps(
  role: Role,
  loansOver: Partial<LoansApi> = {},
  run?: RunWithStepUp,
  openLoans: LoanSummary[] = [toSign, ownLoan, guaranteed, notMine, disburse],
): LoanDeps {
  const loans = {
    byState: () => ok({ loans: openLoans }),
    loanBook: ok({
      outstanding_principal_minor: 0,
      active_loans: 0,
      interest_earned_minor: 0,
      available_to_lend_minor: 18_240_000,
      reserve_minor: 2_000_000,
      aging: [],
      attention: [],
    }),
    eligibility: () =>
      ok({
        max_minor: 4_500_000,
        free_savings_minor: 1_500_000,
        own_cover_minor: 0,
        needs_guarantee_minor: 0,
        quote: null,
        reasons: [],
        savings_minor: 1_500_000,
        pledged_locked_minor: 0,
        terms: {
          multiplier: '3.0',
          rate_bp: 150,
          interest_method: 'reducing',
          max_term_months: 12,
          guarantor_request_days: 7,
        },
      }),
    guarantorRequests: ok({ requests: [] }),
    mine: ok({ loans: [] }),
    ...loansOver,
  } as unknown as LoansApi;
  return {
    chamaApi: { members: ok({ members }) } as unknown as ChamaApi,
    m2: {
      pendingWaivers: ok({ waivers: [waiver('w-other', OTHER), waiver('w-mine', ME)] }),
    } as unknown as M2Api,
    callAuthed,
    runWithStepUp: run ?? (async (call) => callAuthed(call)),
    chamaId: 'chama-1',
    role,
    myUserId: 'user-me',
    loans,
  };
}

let client: QueryClient | undefined;
async function show(ui: React.ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
afterEach(() => {
  client?.clear();
  client = undefined;
});

describe('maker-checker split', () => {
  it('only server-given actions are "to sign"; the borrower never signs; my own waiver request is not mine to approve', () => {
    const split = splitQueue(
      [toSign, ownLoan, guaranteed, notMine, disburse],
      [waiver('w-other', OTHER), waiver('w-mine', ME)],
      ME,
    );
    expect(split.loansToSign.map((l) => l.loan_id)).toEqual(['A', 'E']);
    expect(split.loansBlocked.map((l) => l.loan_id)).toEqual(['B', 'C']);
    expect(split.waiversToSign.map((w) => w.waiver_id)).toEqual(['w-other']);
    expect(split.waiversBlocked.map((w) => w.waiver_id)).toEqual(['w-mine']);
  });

  it('without knowing who I am, every waiver is shown but none is treated as mine', () => {
    const split = splitQueue([], [waiver('w-1', ME)], null);
    expect(split.waiversToSign).toHaveLength(1);
  });
});

describe('sign-off queue (treasurer)', () => {
  it('shows what waits for me with a count, and why I cannot sign the rest', async () => {
    await show(<LoansTab deps={deps('treasurer')} />);
    expect(await screen.findByRole('tab', { name: 'To sign · 3' })).toBeTruthy();
    expect(await screen.findByText('KES 182,400')).toBeTruthy();
    expect(screen.getByText('after a reserve of KES 20,000')).toBeTruthy();

    expect(screen.getByTestId('to-sign-A')).toBeTruthy();
    expect(screen.getByTestId('to-sign-E')).toBeTruthy();
    expect(screen.queryByTestId('to-sign-B')).toBeNull();
    expect(screen.queryByTestId('to-sign-D')).toBeNull();

    const own = screen.getByTestId('cannot-sign-B');
    expect(within(own).getByText('Your own loan')).toBeTruthy();
    expect(within(own).getByText('Secretary S. signs this one in your place.')).toBeTruthy();
    expect(
      within(screen.getByTestId('cannot-sign-C')).getByText(
        'You guarantee this loan, so Secretary S. signs instead.',
      ),
    ).toBeTruthy();

    // Waivers: approve only the one another official asked for.
    const other = await screen.findByTestId('queue-waiver-w-other');
    expect(within(other).getByRole('button', { name: 'Approve waiver' })).toBeTruthy();
    const mine = screen.getByTestId('queue-waiver-w-mine');
    expect(within(mine).queryByRole('button', { name: 'Approve waiver' })).toBeNull();
    expect(
      within(mine).getByText('You asked for this one. Another official must approve or reject it.'),
    ).toBeTruthy();
  });

  it('a plain member gets no queue at all', async () => {
    await show(<LoansTab deps={deps('member')} />);
    expect(await screen.findByTestId('member-loans')).toBeTruthy();
    expect(screen.queryByTestId('sign-off-queue')).toBeNull();
    expect(screen.queryByRole('tab', { name: /To sign/ })).toBeNull();
  });
});

function detailOf(summary: LoanSummary): LoanDetail {
  return {
    ...summary,
    purpose: 'Stock',
    interest_method: 'reducing',
    rate_bp: 150,
    installment_minor: 706_000,
    total_interest_minor: 236_000,
    interest_paid_minor: 0,
    own_cover_minor: 1_500_000,
    guarantee_minor: 2_500_000,
    pledges: [
      {
        pledge_id: 'p1',
        guarantor_member_id: 'g1',
        guarantor_name: 'James O.',
        requested_minor: 2_500_000,
        pledged_minor: 2_500_000,
        status: 'pledged',
        responded_at: '2026-12-04T10:00:00Z',
        expires_at: '2026-12-10T10:00:00Z',
      },
    ],
    steps: [
      { step: 'submitted', status: 'done', at: '2026-12-03T07:30:00Z', by_name: null },
      { step: 'guarantors', status: 'done', at: '2026-12-04T10:00:00Z', by_name: null },
      { step: 'treasurer_review', status: 'current', at: null, by_name: 'Treasurer T.' },
      { step: 'chair_approval', status: 'pending', at: null, by_name: null },
      { step: 'disbursement', status: 'pending', at: null, by_name: null },
    ],
    disbursement: null,
    schedule: [],
    can_cancel: false,
  };
}

function reviewDeps(summary: LoanSummary, role: Role = 'treasurer') {
  const calls: string[] = [];
  const reasons: (string | undefined)[] = [];
  const answer = (kind: string) => () => async () => {
    calls.push(kind);
    return { ok: true as const, status: 200, data: detailOf(summary) };
  };
  const run: RunWithStepUp = async (call, options) => {
    reasons.push(options?.reason);
    return callAuthed(call);
  };
  const d = deps(
    role,
    {
      detail: () => ok(detailOf(summary)),
      approve: ((_id: string, version: number) => answer(`approve:v${version}`)()) as LoansApi['approve'],
      reject: ((_id: string, version: number, reason: string) =>
        answer(`reject:v${version}:${reason}`)()) as LoansApi['reject'],
      disburse: ((_id: string, version: number, channel: string, ref: string) =>
        answer(`disburse:v${version}:${channel}:${ref}`)()) as LoansApi['disburse'],
    },
    run,
  );
  return { d, calls, reasons };
}

describe('loan review actions', () => {
  it('the official holding the review step approves with the PIN', async () => {
    const { d, calls, reasons } = reviewDeps(toSign);
    await show(<LoanReviewScreen deps={d} loanId="A" onClose={() => undefined} />);
    expect(await screen.findByText('Wanjiru K. · KES 40,000')).toBeTruthy();
    expect(screen.getByText('KES 25,000')).toBeTruthy(); // James O.'s pledge, from minor units
    expect(screen.queryByText('Eligibility checks')).toBeNull(); // the API sends none; none are invented
    expect(screen.queryByTestId('disburse-form')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(calls).toEqual(['approve:v4']); // the loan's version goes back as expected_version
    expect(reasons).toEqual(['loans.review.stepUp']);
    expect(await screen.findByText('Approved. The next official has been told.')).toBeTruthy();
  });

  it('rejecting needs a reason, reported on the field', async () => {
    const { d, calls } = reviewDeps(toSign);
    await show(<LoanReviewScreen deps={d} loanId="A" onClose={() => undefined} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Reject' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Reject loan' }));
    expect(calls).toEqual([]);
    expect(screen.getByText('Give a reason.')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('reject-reason'), 'Arrears');
    await fireEvent.press(screen.getByRole('button', { name: 'Reject loan' }));
    expect(calls).toEqual(['reject:v4:Arrears']);
  });

  it('the borrower sees no action even if the server wrongly offers one', async () => {
    const { d } = reviewDeps(ownLoan);
    await show(<LoanReviewScreen deps={d} loanId="B" onClose={() => undefined} />);
    expect(await screen.findByText('This is your own loan. Another official signs it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('an official with no action on this step sees who it waits for', async () => {
    const { d } = reviewDeps(notMine);
    await show(<LoanReviewScreen deps={d} loanId="D" onClose={() => undefined} />);
    expect(await screen.findByText('Waiting for Chair C. (Chair approval).')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('only the disbursing official records the disbursement: channel and reference, with the PIN', async () => {
    const { d, calls, reasons } = reviewDeps(disburse);
    await show(<LoanReviewScreen deps={d} loanId="E" onClose={() => undefined} />);
    expect(await screen.findByTestId('disburse-form')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Record disbursement' }));
    expect(calls).toEqual([]);
    expect(screen.getByText('Enter the transaction reference.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('tab', { name: 'Bank' }));
    await fireEvent.changeText(screen.getByTestId('disburse-reference'), ' FT2634 ');
    await fireEvent.press(screen.getByRole('button', { name: 'Record disbursement' }));
    expect(calls).toEqual(['disburse:v4:bank:FT2634']);
    expect(reasons).toEqual(['loans.disburse.stepUp']);
    expect(screen.queryByRole('tab', { name: 'Cash' })).toBeNull();
  });

  it('loan_changed (another official acted first) explains and reloads the loan', async () => {
    let reads = 0;
    const d = deps('treasurer', {
      detail: () => async () => {
        reads += 1;
        return { ok: true as const, status: 200, data: detailOf(toSign) };
      },
      approve: () => async () => ({
        ok: false as const,
        status: 409,
        error: {
          kind: 'api' as const,
          status: 409,
          code: 'state_conflict' as const,
          reason: 'loan_changed' as const,
        },
      }),
    });
    await show(<LoanReviewScreen deps={d} loanId="A" onClose={() => undefined} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/This loan changed while you were looking/)).toBeTruthy();
    await waitFor(() => expect(reads).toBe(2));
  });

  it('maker-checker refusals from the server get their own plain message', async () => {
    const d = deps('treasurer', {
      detail: () => ok(detailOf(toSign)),
      approve: () => async () => ({
        ok: false as const,
        status: 409,
        error: {
          kind: 'api' as const,
          status: 409,
          code: 'state_conflict' as const,
          reason: 'already_signed_other_step' as const,
        },
      }),
    });
    await show(<LoanReviewScreen deps={d} loanId="A" onClose={() => undefined} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText('You signed the other step. A different official signs this one.'),
    ).toBeTruthy();
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { ChamaApi, Member } from '../../chamas/chamaApi';
import type { M2Api } from '../../m2/m2Api';
import type { AttentionItem, DefaultCase, LoanBook, LoansApi } from '../api';
import type { LoanDeps } from '../deps';
import { defaultStep, LoanBookView } from '../LoanBook';

const callAuthed = <T,>(call: AuthedCall<T>) => call('chm_at_x');
const ok =
  <T,>(data: T) =>
  async () => ({ ok: true as const, status: 200, data });

const ME = 'mem-me';

function item(over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    loan_id: 'L1',
    borrower_name: 'Otieno B.',
    days_late: 94,
    installments_late: 2,
    outstanding_principal_minor: 1_200_000,
    state: 'repaying',
    default_eligible: true,
    default_status: null,
    default_proposed_by_member_id: null,
    ...over,
  };
}

function book(attention: AttentionItem[]): LoanBook {
  return {
    outstanding_principal_minor: 23_650_000,
    active_loans: 9,
    interest_earned_minor: 1_893_000,
    available_to_lend_minor: 18_240_000,
    reserve_minor: 2_000_000,
    aging: [
      { bucket: 'current', principal_minor: 20_330_000, percent: 86 },
      { bucket: 'days_90_plus', principal_minor: 474_000, percent: 2 },
    ],
    attention,
  };
}

const caseOf = (status: string): DefaultCase => ({
  default_id: 'd1',
  loan_id: 'L1',
  status,
  reason: 'No payment',
  principal_due_minor: 1_200_000,
  interest_due_minor: 54_050,
  from_borrower_minor: 600_000,
  from_guarantors_minor: 600_000,
  residual_minor: 54_050,
  notice_until: status === 'declared' ? '2026-12-15T21:00:00Z' : null,
});

const members: Member[] = [
  {
    membership_id: ME,
    user_id: 'user-me',
    name: 'Me',
    role: 'treasurer',
    status: 'active',
    member_code: 'M1',
    phone: null,
    joined_at: null,
  },
];

function deps(attention: AttentionItem[], over: Partial<LoansApi> = {}) {
  const calls: string[] = [];
  const reasons: (string | undefined)[] = [];
  const record =
    (name: string, answer: CallResult<DefaultCase>) =>
    (...args: unknown[]) =>
    async () => {
      calls.push([name, ...args].join(':'));
      return answer;
    };
  const run: RunWithStepUp = async (call, options) => {
    reasons.push(options?.reason);
    return callAuthed(call);
  };
  const d: LoanDeps = {
    chamaApi: { members: ok({ members }) } as unknown as ChamaApi,
    m2: {} as M2Api,
    callAuthed,
    runWithStepUp: run,
    chamaId: 'chama-1',
    role: 'treasurer',
    myUserId: 'user-me',
    loans: {
      loanBook: ok(book(attention)),
      proposeDefault: record('propose', { ok: true, status: 200, data: caseOf('proposed') }),
      declareDefault: record('declare', { ok: true, status: 200, data: caseOf('declared') }),
      requestRecovery: record('recoveryRequest', {
        ok: true,
        status: 200,
        data: caseOf('recovery_requested'),
      }),
      approveRecovery: record('recoveryApprove', { ok: true, status: 200, data: caseOf('recovered') }),
      ...over,
    } as unknown as LoansApi,
  };
  return { d, calls, reasons };
}

let client: QueryClient | undefined;
async function show(d: LoanDeps) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <LoanBookView deps={d} />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  client?.clear();
  client = undefined;
});

const conflict = (reason: 'not_eligible' | 'same_official'): CallResult<DefaultCase> => ({
  ok: false,
  status: 409,
  error: { kind: 'api', status: 409, code: 'state_conflict', reason },
});

describe('default declaration steps (maker-checker)', () => {
  it('offers exactly the step the server status allows, never to the proposer', () => {
    expect(defaultStep(item(), ME)).toBe('propose');
    expect(defaultStep(item({ default_eligible: false }), ME)).toBeNull();
    expect(
      defaultStep(item({ default_status: 'proposed', default_proposed_by_member_id: ME }), ME),
    ).toBeNull();
    expect(
      defaultStep(item({ default_status: 'proposed', default_proposed_by_member_id: 'other' }), ME),
    ).toBe('declare');
    expect(defaultStep(item({ default_status: 'declared' }), ME)).toBe('recoveryRequest');
    expect(defaultStep(item({ default_status: 'recovery_requested' }), ME)).toBe('recoveryApprove');
    expect(defaultStep(item({ default_status: 'recovered' }), ME)).toBeNull();
    expect(defaultStep(item({ default_status: 'withdrawn' }), ME)).toBeNull();
  });

  it('proposing needs a reason, asks for the PIN, then shows the server figures', async () => {
    const { d, calls, reasons } = deps([item()]);
    await show(d);
    await fireEvent.press(await screen.findByRole('button', { name: 'Propose default for Otieno B.…' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Propose default' }));
    expect(calls).toEqual([]);
    expect(screen.getByText('Give a reason.')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('default-reason-L1'), 'No payment for 94 days');
    await fireEvent.press(screen.getByRole('button', { name: 'Propose default' }));
    expect(calls).toEqual(['propose:L1:No payment for 94 days']);
    expect(reasons).toEqual(['loans.default.stepUp']);
    const summary = await screen.findByTestId('default-case-L1');
    expect(within(summary).getByText('KES 12,000')).toBeTruthy();
    expect(within(summary).getAllByText('KES 540.50')).toHaveLength(2); // interest due and residual
    expect(screen.getByText('Default proposed. A second official must confirm it.')).toBeTruthy();
  });

  it('the proposer sees who must confirm; another official gets Confirm default', async () => {
    await show(deps([item({ default_status: 'proposed', default_proposed_by_member_id: ME })]).d);
    expect(
      await screen.findByText('You proposed this default. Another official must confirm it.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Confirm default/ })).toBeNull();
    client?.clear();

    const other = deps([item({ default_status: 'proposed', default_proposed_by_member_id: 'mem-chair' })]);
    await show(other.d);
    await fireEvent.press(await screen.findByRole('button', { name: 'Confirm default for Otieno B.' }));
    expect(other.calls).toEqual(['declare:L1']);
  });

  it('recovery before the notice period ends is explained, not shown as a generic failure', async () => {
    const { d } = deps([item({ default_status: 'declared' })], {
      requestRecovery: () => async () => conflict('not_eligible'),
    });
    await show(d);
    await fireEvent.press(await screen.findByRole('button', { name: 'Request recovery for Otieno B.' }));
    expect(
      await screen.findByText('Recovery can start only after the guarantors’ notice period ends.'),
    ).toBeTruthy();
  });

  it('the same official approving twice gets a plain maker-checker message', async () => {
    const { d } = deps([item({ default_status: 'recovery_requested' })], {
      approveRecovery: () => async () => conflict('same_official'),
    });
    await show(d);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve recovery for Otieno B.' }));
    expect(
      await screen.findByText('The same official cannot sign both steps. Another official must sign.'),
    ).toBeTruthy();
  });

  it('a loan that is late but not yet eligible has no default button', async () => {
    await show(deps([item({ default_eligible: false, days_late: 38 })]).d);
    expect(await screen.findByText('38 days')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /default/i })).toBeNull();
  });
});

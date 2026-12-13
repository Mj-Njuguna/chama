import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { ChamaApi, Member } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { Expense, ExpenseIn, M2Api } from '../../m2/m2Api';
import { ExpenseForm, ExpenseRow } from '../Expenses';

const RECORDER: Member = {
  membership_id: '55555555-5555-5555-5555-555555555555',
  user_id: '33333333-3333-3333-3333-333333333333',
  name: 'Achieng',
  role: 'treasurer',
  status: 'active',
  member_code: 'K7M2QX',
  phone: null,
  joined_at: '2026-11-01T00:00:00Z',
};
const ME = '66666666-6666-6666-6666-666666666666';

const expense: Expense = {
  expense_id: '77777777-7777-7777-7777-777777777777',
  category: 'meeting_costs',
  paid_from: 'cash',
  amount_minor: 80_000,
  spent_on: '2026-12-12',
  note: 'Tea for the AGM',
  status: 'pending',
  recorded_by_member_id: RECORDER.membership_id,
  approved_by_member_id: null,
  rejected_by_member_id: null,
  created_at: '2026-12-12T09:00:00Z',
  decided_at: null,
};

const stepUpRequired = {
  ok: false,
  status: 403,
  error: { kind: 'api', status: 403, code: 'step_up_required', factors: ['pin'] },
} as const;

let client: QueryClient;

function makeDeps(m2: Partial<M2Api>, prompts: string[]): Deps {
  const runWithStepUp: RunWithStepUp = (call) =>
    withStepUp(
      () => call('chm_at_x'),
      async (factor) => {
        prompts.push(factor);
        return 'verified';
      },
    );
  return {
    chamaApi: {} as ChamaApi,
    m2: m2 as M2Api,
    callAuthed: (call) => call('chm_at_x'),
    runWithStepUp,
    chamaId: 'chama-1',
    role: 'chair',
    myUserId: 'user-1',
  };
}

/** The first call answers step_up_required (no fresh PIN), the retry answers `then`. */
function afterPin<T>(calls: string[], label: string, then: () => CallResult<T>): AuthedCall<T> {
  return async () => {
    calls.push(label);
    return calls.length === 1 ? (stepUpRequired as CallResult<T>) : then();
  };
}

async function renderNode(node: React.ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => client.clear());

describe('deciding an expense', () => {
  function decided(calls: string[], kind: 'approve' | 'reject') {
    return (id: string) =>
      afterPin<Expense>(calls, `${kind}:${id}`, () => ({
        ok: true,
        status: 200,
        data: { ...expense, status: kind === 'approve' ? 'approved' : 'rejected' },
      }));
  }

  async function renderRow(myMembershipId: string, calls: string[], prompts: string[]) {
    const deps = makeDeps(
      { approveExpense: decided(calls, 'approve'), rejectExpense: decided(calls, 'reject') },
      prompts,
    );
    await renderNode(
      <ExpenseRow deps={deps} expense={expense} members={[RECORDER]} myMembershipId={myMembershipId} />,
    );
  }

  it('shows what it was for, how it was paid and who recorded it', async () => {
    await renderRow(ME, [], []);
    expect(screen.getByText('Meeting costs')).toBeTruthy();
    expect(screen.getByText(/Cash · Tea for the AGM · recorded by Achieng/)).toBeTruthy();
  });

  it('a second official approves after a fresh PIN', async () => {
    const calls: string[] = [];
    const prompts: string[] = [];
    await renderRow(ME, calls, prompts);
    await fireEvent.press(screen.getByText('Approve expense'));
    expect(await screen.findByText('Expense approved and added to the books.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(calls).toEqual([`approve:${expense.expense_id}`, `approve:${expense.expense_id}`]);
  });

  it('a second official rejects: final, nothing added', async () => {
    const calls: string[] = [];
    await renderRow(ME, calls, []);
    await fireEvent.press(screen.getByText('Reject expense'));
    expect(await screen.findByText('Expense rejected. Nothing was added to the books.')).toBeTruthy();
  });

  it('offers no decision to the official who recorded it', async () => {
    await renderRow(RECORDER.membership_id, [], []);
    expect(
      screen.getByText('You recorded this one. Another official must approve or reject it.'),
    ).toBeTruthy();
    expect(screen.queryByText('Approve expense')).toBeNull();
    expect(screen.queryByText('Reject expense')).toBeNull();
  });
});

describe('recording an expense', () => {
  async function renderForm(answer: () => CallResult<Expense>, sent: ExpenseIn[], prompts: string[]) {
    const calls: string[] = [];
    const deps = makeDeps(
      {
        createExpense: (body) =>
          afterPin<Expense>(calls, 'create', () => {
            sent.push(body);
            return answer();
          }),
      },
      prompts,
    );
    await renderNode(
      <ExpenseForm
        deps={deps}
        visible
        onClose={() => undefined}
        nowMs={() => Date.parse('2026-12-13T06:00:00Z')}
      />,
    );
  }

  it('sends the category, where it was paid from, the amount and date, after a fresh PIN', async () => {
    const sent: ExpenseIn[] = [];
    const prompts: string[] = [];
    await renderForm(() => ({ ok: true, status: 201, data: expense }), sent, prompts);
    await fireEvent.press(screen.getByText('Meeting costs'));
    await fireEvent.press(screen.getByText('Cash'));
    await fireEvent.changeText(screen.getByTestId('expense-amount'), '800');
    await fireEvent.changeText(screen.getByTestId('expense-note'), 'Tea for the AGM');
    await fireEvent.press(screen.getByText('Record expense'));
    expect(await screen.findByText('Expense recorded. Another official must approve it.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(sent).toEqual([
      {
        category: 'meeting_costs',
        paid_from: 'cash',
        amount_minor: 80_000,
        spent_on: '2026-12-13',
        note: 'Tea for the AGM',
      },
    ]);
  });

  it('"Other" without a note is caught before anything is sent', async () => {
    const sent: ExpenseIn[] = [];
    await renderForm(() => ({ ok: true, status: 201, data: expense }), sent, []);
    await fireEvent.press(screen.getByText('Other'));
    await fireEvent.changeText(screen.getByTestId('expense-amount'), '500');
    await fireEvent.press(screen.getByText('Record expense'));
    expect(screen.getByText('Add a note to say what this was for.')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('a chama with one official is told to add another', async () => {
    await renderForm(
      () => ({
        ok: false,
        status: 409,
        error: { kind: 'api', status: 409, code: 'state_conflict', reason: 'needs_second_official' },
      }),
      [],
      [],
    );
    await fireEvent.changeText(screen.getByTestId('expense-amount'), '500');
    await fireEvent.press(screen.getByText('Record expense'));
    expect(
      await screen.findByText(
        'Expenses need two officials: one records, a different one approves. Add another official first.',
      ),
    ).toBeTruthy();
  });
});

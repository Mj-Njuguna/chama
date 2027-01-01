import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { ChamaApi, Role } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { Constitution, ConstitutionUpdate, M2Api } from '../../m2/m2Api';
import { ChamaDetailsCard } from '../ChamaDetails';
import { changesFrom } from '../RulesEditor';

const rules: Constitution = {
  contribution_frequency: 'monthly',
  contribution_amount_minor: 100_000,
  due_day: 5,
  cycle_days: 7,
  cycle_start_date: null,
  grace_days: 3,
  penalty_type: 'flat',
  penalty_flat_minor: 20_000,
  penalty_rate_bp: 0,
  loan_multiplier: '3.00',
  interest_method: 'reducing',
  interest_rate_bp: 150,
  max_loan_months: 12,
  payment_channel: 'paybill',
  max_active_loans: 1,
  lending_reserve_type: 'percent',
  lending_reserve_rate_bp: 1_000,
  lending_reserve_minor: 0,
  block_if_arrears: true,
  late_flag_days: 7,
  default_eligible_days: 90,
  default_notice_days: 14,
  guarantor_request_days: 3,
  resubmit_days: 30,
  alternate_checker_member_id: null,
  version: 4,
  updated_at: '2026-11-20T09:00:00Z',
  updated_by_user_id: null,
};

const draft = {
  frequency: 'monthly' as const,
  amount: '1000',
  dueDay: '5',
  cycleDays: '7',
  startDate: '',
  graceDays: '3',
  penaltyType: 'flat' as const,
  penaltyAmount: '200',
  penaltyPercent: '0',
  interestMethod: 'reducing' as const,
  interestPercent: '1.5',
  multiplier: '3',
  maxMonths: '12',
  maxLoans: '1',
  blockIfArrears: true,
};

describe('rule changes', () => {
  it('nothing changed sends nothing; changed fields only', () => {
    expect(changesFrom(rules, draft)).toEqual({});
    expect(changesFrom(rules, { ...draft, amount: '1500', interestPercent: '2', multiplier: '2.5' })).toEqual(
      {
        contribution_amount_minor: 150_000,
        interest_rate_bp: 200,
        loan_multiplier: '2.50',
      },
    );
  });

  it('every N days sends the count and the first due date, not the due day', () => {
    expect(
      changesFrom(rules, {
        ...draft,
        frequency: 'days',
        cycleDays: '14',
        startDate: '2027-02-01',
        dueDay: '9',
      }),
    ).toEqual({ contribution_frequency: 'days', cycle_days: 14, cycle_start_date: '2027-02-01' });
    expect(
      changesFrom(rules, { ...draft, frequency: 'days', cycleDays: '14', startDate: '1 Feb' }),
    ).toBeNull();
  });

  it('unreadable numbers are caught before sending', () => {
    expect(changesFrom(rules, { ...draft, dueDay: 'five' })).toBeNull();
    expect(changesFrom(rules, { ...draft, multiplier: '' })).toBeNull();
    expect(changesFrom(rules, { ...draft, amount: 'abc' })).toBeNull();
  });
});

let client: QueryClient | undefined;

async function renderCard(role: Role) {
  const sent: ConstitutionUpdate[] = [];
  const prompts: string[] = [];
  const stopped: string[] = [];
  const froze: number[] = [];
  let updates = 0;
  const m2 = {
    constitution: async () => ({ ok: true, status: 200, data: rules }),
    updateConstitution:
      (body: ConstitutionUpdate): AuthedCall<Constitution> =>
      async () => {
        updates += 1;
        if (updates === 1) {
          return {
            ok: false,
            status: 403,
            error: { kind: 'api', status: 403, code: 'step_up_required', factors: ['pin'] },
          } as CallResult<Constitution>;
        }
        sent.push(body);
        return { ok: true, status: 200, data: { ...rules, ...body } as Constitution };
      },
    pendingChanges: async () => ({
      ok: true,
      status: 200,
      data: {
        changes: [
          {
            id: 'c1',
            kind: 'payment_details',
            status: 'pending',
            requested_by_user_id: 'u1',
            requested_at: '2026-12-12T00:00:00Z',
            effective_at: '2026-12-14T00:00:00Z',
            expires_at: '2026-12-21T00:00:00Z',
          },
        ],
      },
    }),
    cancelChange: (id: string) => async () => {
      stopped.push(id);
      return { ok: true, status: 200, data: {} };
    },
    freezeChama: async () => {
      froze.push(1);
      return { ok: true, status: 200, data: { frozen_at: '2026-12-13T07:00:00Z' } };
    },
  } as unknown as M2Api;
  const runWithStepUp: RunWithStepUp = (call) =>
    withStepUp(
      () => call('chm_at_x'),
      async (factor) => {
        prompts.push(factor);
        return 'verified';
      },
    );
  const deps: Deps = {
    chamaApi: {} as ChamaApi,
    m2,
    callAuthed: (call) => call('chm_at_x'),
    runWithStepUp,
    chamaId: 'chama-1',
    role,
    myUserId: 'user-1',
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <ChamaDetailsCard deps={deps} />
    </QueryClientProvider>,
  );
  return { sent, prompts, stopped, froze };
}

afterEach(() => client?.clear());

describe('officials manage rules, changes and the freeze', () => {
  it('editing the rules sends only the change, after a fresh PIN', async () => {
    const { sent, prompts } = await renderCard('chair');
    await fireEvent.press(screen.getByText('Chama rules'));
    await fireEvent.press(await screen.findByText('Edit rules'));
    await fireEvent.changeText(screen.getByTestId('rules-amount'), '1500');
    await fireEvent.press(screen.getByText('Save rules'));
    expect(await screen.findByText('Rules saved.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(sent).toEqual([{ contribution_amount_minor: 150_000 }]);
  });

  it('other officials see the schedule but only the chair changes it', async () => {
    await renderCard('treasurer');
    await fireEvent.press(screen.getByText('Chama rules'));
    await fireEvent.press(await screen.findByText('Edit rules'));
    expect(screen.getByText('Now: KES 1,000 every month')).toBeTruthy();
    expect(screen.getByText('Only the chair can change the contribution schedule.')).toBeTruthy();
    expect(screen.queryByTestId('rules-amount')).toBeNull();
    expect(screen.getByTestId('rules-interest')).toBeTruthy();
  });

  it('a member sees the rules but cannot edit them', async () => {
    await renderCard('member');
    await fireEvent.press(screen.getByText('Chama rules'));
    expect(await screen.findByText('Contribution')).toBeTruthy();
    expect(screen.queryByText('Edit rules')).toBeNull();
    expect(screen.queryByText(/freeze the chama/)).toBeNull();
  });

  it('stopping a pending change needs no PIN', async () => {
    const { stopped, prompts } = await renderCard('chair');
    await fireEvent.press(screen.getByText('Pending changes'));
    await fireEvent.press(await screen.findByText('Stop this change'));
    expect(await screen.findByText(/Change stopped/)).toBeTruthy();
    expect(stopped).toEqual(['c1']);
    expect(prompts).toEqual([]);
  });

  it('freezing asks to confirm first', async () => {
    const { froze } = await renderCard('secretary');
    await fireEvent.press(screen.getByText('This wasn’t me: freeze the chama'));
    await fireEvent.press(screen.getByText('Freeze the chama'));
    expect(froze).toEqual([]);
    await fireEvent.press(screen.getByText('Yes, freeze it'));
    expect(await screen.findByText(/The chama is frozen/)).toBeTruthy();
    expect(froze).toEqual([1]);
  });
});

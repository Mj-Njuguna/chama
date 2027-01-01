import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import type { ChamaApi, Role } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { Constitution, M2Api } from '../../m2/m2Api';
import { ChamaDetailsCard, ruleLines } from '../ChamaDetails';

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

let client: QueryClient | undefined;

async function renderCard(role: Role) {
  const m2 = {
    constitution: async () => ({ ok: true, status: 200, data: rules }),
    devices: async () => ({
      ok: true,
      status: 200,
      data: {
        devices: [
          {
            id: 'd1',
            name: 'Pixel 8',
            platform: 'android',
            created_at: '2026-11-01T00:00:00Z',
            last_seen_at: '2026-12-12T00:00:00Z',
            current: true,
          },
        ],
      },
    }),
    securityEvents: async () => ({
      ok: true,
      status: 200,
      data: {
        events: [
          {
            id: 'e1',
            occurred_at: '2026-12-10T00:00:00Z',
            kind: 'manual_receipt_recorded',
            user_id: null,
            device_id: null,
            metadata: {},
          },
        ],
      },
    }),
    pendingChanges: async () => ({ ok: true, status: 200, data: { changes: [] } }),
  } as unknown as M2Api;
  const deps: Deps = {
    chamaApi: {} as ChamaApi,
    m2,
    callAuthed: (call) => call('chm_at_x'),
    runWithStepUp: (async () => ({ ok: false })) as never,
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
}

afterEach(() => client?.clear());

describe('chama details (read-only)', () => {
  it('turns the rules into plain lines', () => {
    const lines = Object.fromEntries(ruleLines(rules));
    expect(lines['Contribution']).toMatch(/1,000.*every month/);
    expect(lines['Loan limit (times savings)']).toBe('3×');
    expect(lines['Loan interest (a month)']).toBe('1.5% reducing balance');
    expect(lines['Kept back from lending']).toBe('10%');
    expect(lines['No loans while in arrears']).toBe('Yes');
    expect(lines['Grace before a fine']).toBe('3 days');
  });

  it('a member sees rules, members and devices, not the security log or pending changes', async () => {
    await renderCard('member');
    expect(screen.getByText('Chama rules')).toBeTruthy();
    expect(screen.getByText('My devices')).toBeTruthy();
    expect(screen.queryByText('Security log')).toBeNull();
    expect(screen.queryByText('Pending changes')).toBeNull();
    await fireEvent.press(screen.getByText('My devices'));
    expect(await screen.findByText('Pixel 8')).toBeTruthy();
    expect(screen.getByText(/this phone/)).toBeTruthy();
  });

  it('an official can open the security log and the (empty) pending changes', async () => {
    await renderCard('chair');
    await fireEvent.press(screen.getByText('Security log'));
    expect(await screen.findByText('Manual receipt recorded')).toBeTruthy();
    await fireEvent.press(screen.getByText('Close'));
    await fireEvent.press(screen.getByText('Pending changes'));
    expect(await screen.findByText('No changes waiting.')).toBeTruthy();
  });
});

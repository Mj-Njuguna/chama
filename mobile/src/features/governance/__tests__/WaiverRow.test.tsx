import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall } from '../../../auth/tokenManager';
import type { ChamaApi, Member } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { M2Api, Waiver } from '../../m2/m2Api';
import { WaiverRow } from '../GovernanceTab';

const fined: Member = {
  membership_id: '22222222-2222-2222-2222-222222222222',
  user_id: '33333333-3333-3333-3333-333333333333',
  name: 'Wanjiru',
  role: 'member',
  status: 'active',
  member_code: 'K7M2QX',
  phone: null,
  joined_at: '2026-11-01T00:00:00Z',
};
const REQUESTER = '55555555-5555-5555-5555-555555555555';
const ME = '66666666-6666-6666-6666-666666666666';

const waiver: Waiver = {
  waiver_id: '77777777-7777-7777-7777-777777777777',
  obligation_id: '88888888-8888-8888-8888-888888888888',
  member_id: fined.membership_id,
  reason: 'Bereavement',
  status: 'pending',
  requested_by_member_id: REQUESTER,
  approved_by_member_id: null,
  rejected_by_member_id: null,
  amount_minor: 20_000,
  created_at: '2026-11-26T09:00:00Z',
  decided_at: null,
  earlier_rejections: [],
};

let client: QueryClient;

async function renderRow(myMembershipId: string, calls: string[], prompts: string[], shown: Waiver = waiver) {
  const decided =
    (kind: string) =>
    (id: string): AuthedCall<Waiver> =>
    async () => {
      calls.push(`${kind}:${id}`);
      if (calls.length === 1) {
        return {
          ok: false,
          status: 403,
          error: { kind: 'api', status: 403, code: 'step_up_required', factors: ['pin'] },
        };
      }
      return {
        ok: true,
        status: 200,
        data: { ...waiver, status: kind === 'reject' ? 'rejected' : 'approved' },
      };
    };
  const m2 = { approveWaiver: decided('approve'), rejectWaiver: decided('reject') } as unknown as M2Api;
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
    role: 'chair',
    myUserId: 'user-1',
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <WaiverRow deps={deps} waiver={shown} members={[fined]} myMembershipId={myMembershipId} />
    </QueryClientProvider>,
  );
}

afterEach(() => client.clear());

describe('deciding a fine waiver', () => {
  it('rejects after a fresh PIN and says the fine stays', async () => {
    const calls: string[] = [];
    const prompts: string[] = [];
    await renderRow(ME, calls, prompts);
    await fireEvent.press(screen.getByText('Reject waiver'));
    expect(await screen.findByText('Waiver rejected. The fine stays on the member’s account.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(calls).toEqual([`reject:${waiver.waiver_id}`, `reject:${waiver.waiver_id}`]);
  });

  it('still approves', async () => {
    const calls: string[] = [];
    await renderRow(ME, calls, []);
    await fireEvent.press(screen.getByText('Approve waiver'));
    expect(await screen.findByText('Waiver approved.')).toBeTruthy();
    expect(calls[calls.length - 1]).toBe(`approve:${waiver.waiver_id}`);
  });

  it('shows the earlier rejected requests for the same fine', async () => {
    await renderRow(ME, [], [], {
      ...waiver,
      earlier_rejections: [
        {
          waiver_id: '99999999-9999-9999-9999-999999999999',
          reason: 'Was travelling',
          rejected_by_member_id: ME,
          decided_at: '2026-11-20T09:00:00Z',
        },
      ],
    });
    expect(screen.getByText('Asked before and rejected (1):')).toBeTruthy();
    expect(screen.getByText(/Was travelling/)).toBeTruthy();
  });

  it('shows nothing extra on a first request', async () => {
    await renderRow(ME, [], []);
    expect(screen.queryByText(/Asked before/)).toBeNull();
  });

  it('offers no decision to the official who asked for it', async () => {
    await renderRow(REQUESTER, [], []);
    expect(
      screen.getByText('You asked for this one. Another official must approve or reject it.'),
    ).toBeTruthy();
    expect(screen.queryByText('Reject waiver')).toBeNull();
    expect(screen.queryByText('Approve waiver')).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { ChamaApi, Member } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { M2Api, Receipt } from '../../m2/m2Api';
import { UnallocatedList } from '../UnallocatedList';

const member: Member = {
  membership_id: '22222222-2222-2222-2222-222222222222',
  user_id: '33333333-3333-3333-3333-333333333333',
  name: 'Wanjiru',
  role: 'member',
  status: 'active',
  member_code: 'K7M2QX',
  phone: null,
  joined_at: '2026-11-01T00:00:00Z',
};

const loose: Receipt = {
  receipt_id: '44444444-4444-4444-4444-444444444444',
  channel: 'bank',
  reference: 'FTC26110042',
  amount_minor: 500_000,
  received_on: '2026-11-26',
  member_id: null,
  note: 'Paid at the meeting',
  recorded_by_member_id: '55555555-5555-5555-5555-555555555555',
  created_at: '2026-11-26T09:00:00Z',
  status: 'unallocated',
  allocated_by_member_id: null,
  single_official: false,
};

const stepUpRequired = {
  ok: false,
  status: 403,
  error: { kind: 'api', status: 403, code: 'step_up_required', factors: ['pin'] },
} as const;

let client: QueryClient;

async function renderList(
  receipts: Receipt[],
  allocations: [string, string][],
  prompts: string[],
  refuseAs?: string,
) {
  let tries = 0;
  const m2 = {
    unallocated: async () => ({ ok: true, status: 200, data: { payments: [] } }),
    unallocatedReceipts: async () => ({ ok: true, status: 200, data: { receipts } }),
    allocateReceipt:
      (receiptId: string, memberId: string): AuthedCall<Receipt> =>
      async () => {
        tries += 1;
        if (tries === 1) return stepUpRequired as CallResult<Receipt>;
        if (refuseAs !== undefined) {
          return {
            ok: false,
            status: 409,
            error: { kind: 'api', status: 409, code: 'state_conflict', reason: refuseAs },
          } as CallResult<Receipt>;
        }
        allocations.push([receiptId, memberId]);
        return { ok: true, status: 200, data: { ...loose, member_id: memberId, status: 'allocated' } };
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
    role: 'treasurer',
    myUserId: 'user-1',
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <UnallocatedList deps={deps} members={[member]} />
    </QueryClientProvider>,
  );
}

afterEach(() => client.clear());

describe('receipts in the resolver', () => {
  it('lists a receipt recorded without a member and assigns it after a fresh PIN', async () => {
    const allocations: [string, string][] = [];
    const prompts: string[] = [];
    await renderList([loose], allocations, prompts);
    expect(await screen.findByText('Receipts recorded without a member')).toBeTruthy();
    expect(screen.getByText('Paid at the meeting')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`option-${member.membership_id}`));
    await fireEvent.press(screen.getByText('Assign to Wanjiru'));
    expect(await screen.findByText('Receipt assigned.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(allocations).toEqual([[loose.receipt_id, member.membership_id]]);
  });

  it('says why when the official who recorded the receipt tries to assign it', async () => {
    const allocations: [string, string][] = [];
    await renderList([loose], allocations, [], 'same_official');
    await screen.findByText('Receipts recorded without a member');
    await fireEvent.press(screen.getByTestId(`option-${member.membership_id}`));
    await fireEvent.press(screen.getByText('Assign to Wanjiru'));
    expect(
      await screen.findByText('You recorded this receipt. Another official must assign it.'),
    ).toBeTruthy();
    expect(allocations).toEqual([]);
  });

  it('shows no receipts section when every receipt has a member', async () => {
    await renderList([], [], []);
    expect(await screen.findByText('Every payment is matched to a member.')).toBeTruthy();
    expect(screen.queryByText('Receipts recorded without a member')).toBeNull();
  });
});

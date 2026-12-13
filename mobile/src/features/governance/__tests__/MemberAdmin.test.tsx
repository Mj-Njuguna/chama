import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { ChamaApi, Member, Role } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { M2Api, RosterResult } from '../../m2/m2Api';
import { InviteForm, MemberActions, RosterImport } from '../MemberAdmin';

const wanjiru: Member = {
  membership_id: '22222222-2222-2222-2222-222222222222',
  user_id: '33333333-3333-3333-3333-333333333333',
  name: 'Wanjiru',
  role: 'member',
  status: 'active',
  member_code: 'K7M2QX',
  phone: null,
  joined_at: '2026-11-01T00:00:00Z',
};

const checked: RosterResult = {
  rows: [
    { row: 2, name: 'Otieno', phone: '+254712000111', role: 'member', error: null },
    { row: 3, name: 'Akinyi', phone: '0712', role: 'member', error: 'invalid_phone' },
  ],
  valid: 1,
  invalid: 1,
  invited: 0,
};

let client: QueryClient | undefined;
afterEach(() => client?.clear());

function setup(role: Role) {
  const calls: string[] = [];
  const prompts: string[] = [];
  const m2 = {
    invite: (body: { name: string; phone: string; role: string }) => async () => {
      calls.push(`invite:${body.name}:${body.phone}:${body.role}`);
      return {
        ok: true,
        status: 201,
        data: {
          membership_id: 'm9',
          name: body.name,
          role: body.role,
          status: 'invited',
          member_code: 'Q4W8ZT',
        },
      };
    },
    importRoster: (csv: string, commit: boolean) => async () => {
      calls.push(`roster:${commit}`);
      return { ok: true, status: 200, data: commit ? { ...checked, invited: 1 } : checked };
    },
    changeRole: (id: string, newRole: string) => async () => {
      calls.push(`role:${id}:${newRole}`);
      return { ok: true, status: 200, data: { ...wanjiru, role: newRole } };
    },
    removeMember: (id: string) => async () => {
      calls.push(`remove:${id}`);
      return { ok: true, status: 204, data: null };
    },
  } as unknown as M2Api;
  // Every admin action asks for a fresh code first (server step-up: OTP).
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
  client = new QueryClient();
  return { deps, calls, prompts };
}

async function mount(node: React.ReactElement) {
  await render(<QueryClientProvider client={client!}>{node}</QueryClientProvider>);
}

describe('managing members (officials)', () => {
  it('invites a member with a normalized phone number and shows the member code', async () => {
    const { deps, calls } = setup('treasurer');
    await mount(<InviteForm deps={deps} />);
    await fireEvent.changeText(screen.getByTestId('invite-name'), 'Otieno');
    await fireEvent.changeText(screen.getByTestId('invite-phone'), '0712 000 111');
    await fireEvent.press(screen.getByText('Send invitation'));
    expect(await screen.findByText('Invitation recorded. Their member code is Q4W8ZT.')).toBeTruthy();
    expect(calls).toEqual(['invite:Otieno:+254712000111:member']);
  });

  it('only the chair can choose an official role when inviting', async () => {
    const { deps } = setup('secretary');
    await mount(<InviteForm deps={deps} />);
    expect(screen.queryByText('Treasurer')).toBeNull();
  });

  it('a bad phone number is caught before sending', async () => {
    const { deps, calls } = setup('treasurer');
    await mount(<InviteForm deps={deps} />);
    await fireEvent.changeText(screen.getByTestId('invite-name'), 'Otieno');
    await fireEvent.changeText(screen.getByTestId('invite-phone'), '12');
    await fireEvent.press(screen.getByText('Send invitation'));
    expect(screen.getByText('Add a name and a valid Kenyan phone number.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('a pasted roster is checked first, then only the valid rows are imported', async () => {
    const { deps, calls } = setup('chair');
    await mount(<RosterImport deps={deps} />);
    await fireEvent.changeText(
      screen.getByTestId('roster-csv'),
      'name,phone\nOtieno,0712000111\nAkinyi,0712',
    );
    await fireEvent.press(screen.getByText('Check the list'));
    expect(await screen.findByText('1 ready to import, 1 with a problem.')).toBeTruthy();
    expect(screen.getByText('Phone number not valid')).toBeTruthy();
    await fireEvent.press(screen.getByText('Import 1 members'));
    expect(await screen.findByText('1 members imported and invited.')).toBeTruthy();
    expect(calls).toEqual(['roster:false', 'roster:true']);
  });

  it('the chair changes a role; removing asks to confirm', async () => {
    const { deps, calls } = setup('chair');
    await mount(<MemberActions deps={deps} member={wanjiru} />);
    await fireEvent.press(screen.getByText('Secretary'));
    await fireEvent.press(screen.getByText('Save new role'));
    expect(await screen.findByText('Role changed.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Remove from the chama'));
    expect(calls).toEqual([`role:${wanjiru.membership_id}:secretary`]);
    await fireEvent.press(screen.getByText('Yes, remove'));
    expect(await screen.findByText('Member removed.')).toBeTruthy();
    expect(calls[1]).toBe(`remove:${wanjiru.membership_id}`);
  });

  it('other officials cannot change roles, only remove', async () => {
    const { deps } = setup('treasurer');
    await mount(<MemberActions deps={deps} member={wanjiru} />);
    expect(screen.queryByText('Secretary')).toBeNull();
    expect(screen.getByText('Remove from the chama')).toBeTruthy();
  });
});

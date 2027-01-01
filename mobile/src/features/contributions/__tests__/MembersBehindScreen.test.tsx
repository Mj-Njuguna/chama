import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

import type { AuthedCall } from '../../../auth/tokenManager';
import type { M2Api, MemberBehind, MembersBehind } from '../../m2/m2Api';
import { MembersBehindScreen } from '../MembersBehindScreen';

function member(over: Partial<MemberBehind> & Pick<MemberBehind, 'member_id' | 'name'>): MemberBehind {
  return {
    late_contributions_minor: 0,
    late_cycles: 0,
    open_fines_minor: 0,
    late_installments_minor: 0,
    total_minor: 0,
    oldest_due_date: '2026-12-01',
    days_late: 31,
    ...over,
  };
}

// The server's order: most owed first.
const data: MembersBehind = {
  as_of: '2027-01-01',
  members: [
    member({
      member_id: 'm1',
      name: 'Kevin Omondi',
      late_contributions_minor: 400_000,
      late_cycles: 2,
      total_minor: 400_000,
      days_late: 62,
    }),
    member({
      member_id: 'm2',
      name: 'Faith Njeri',
      late_contributions_minor: 200_000,
      late_cycles: 1,
      open_fines_minor: 20_000,
      total_minor: 220_000,
      days_late: 31,
    }),
    member({
      member_id: 'm3',
      name: 'Brian Kiprop',
      late_installments_minor: 52_660,
      total_minor: 52_660,
      oldest_due_date: '2026-12-27',
      days_late: 5,
    }),
  ],
};

const callAuthed = <T,>(call: AuthedCall<T>) => call('chm_at_x');

async function renderScreen() {
  const m2 = {
    membersBehind: async () => ({ ok: true as const, status: 200, data }),
  } as unknown as M2Api;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <MembersBehindScreen m2={m2} callAuthed={callAuthed} chamaId="chama-1" onClose={() => undefined} />
    </QueryClientProvider>,
  );
  return client;
}

/** Member names in the order the list renders them. */
function names(): string[] {
  const byId = new Map(data.members.map((m) => [`behind-${m.member_id}`, m.name]));
  return within(screen.getByTestId('behind-list'))
    .getAllByTestId(/^behind-m\d$/)
    .map((row) => byId.get(String(row.props.testID)) ?? '');
}

describe('members behind (officials)', () => {
  it('lists the server order, sorts by name, and narrows with a filter', async () => {
    const client = await renderScreen();
    expect(await screen.findByText('Kevin Omondi')).toBeTruthy();
    expect(names()).toEqual(['Kevin Omondi', 'Faith Njeri', 'Brian Kiprop']);
    expect(screen.getByText('Loan KES 526.60 · 5 days late')).toBeTruthy();

    await fireEvent.press(screen.getByRole('tab', { name: 'Name' }));
    expect(names()).toEqual(['Brian Kiprop', 'Faith Njeri', 'Kevin Omondi']);

    await fireEvent.press(screen.getByTestId('behind-filter-fines'));
    expect(names()).toEqual(['Faith Njeri']);
    await fireEvent.press(screen.getByTestId('behind-filter-loans'));
    expect(screen.getByText('No one matches these filters.')).toBeTruthy();
    client.clear();
  });
});

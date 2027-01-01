import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';

import type { ChamaApi } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { Constitution, M2Api } from '../../m2/m2Api';
import { NoCycleYet } from '../NoCycleYet';

async function renderCard(amountMinor: number) {
  const rules = {
    contribution_amount_minor: amountMinor,
    contribution_frequency: 'monthly',
  } as Constitution;
  const m2 = {
    constitution: async () => ({ ok: true, status: 200, data: rules }),
  } as unknown as M2Api;
  const deps: Deps = {
    chamaApi: {} as ChamaApi,
    m2,
    callAuthed: (call) => call('chm_at_x'),
    runWithStepUp: async () => ({ ok: false, stepUp: 'cancelled' }) as never,
    chamaId: 'chama-1',
    role: 'chair',
    myUserId: 'user-1',
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={client}>
      <NoCycleYet deps={deps} />
    </QueryClientProvider>,
  );
}

describe('Collection before the first cycle', () => {
  it('shows the contribution rule the server holds, then what happens next', async () => {
    await renderCard(100_000);
    expect(await screen.findByText('KES 1,000 every month')).toBeTruthy();
    expect(screen.getByText('Rules set')).toBeTruthy();
    expect(screen.getByText('Check the rules')).toBeTruthy();
  });

  it('asks for a contribution amount first when the rule is KES 0', async () => {
    await renderCard(0);
    expect(await screen.findByText('Set the contribution amount')).toBeTruthy();
    expect(screen.getByText('No cycle opens while it is KES 0')).toBeTruthy();
    expect(screen.getByText('Set the amount')).toBeTruthy();
  });
});

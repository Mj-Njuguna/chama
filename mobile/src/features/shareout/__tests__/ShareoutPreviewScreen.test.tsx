import { fireEvent, render, screen } from '@testing-library/react-native';

import type { CallResult } from '../../../auth/tokenManager';
import type { ChamaApi } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { M2Api, ShareoutPreview } from '../../m2/m2Api';
import { ShareoutPreviewScreen } from '../ShareoutPreviewScreen';

const WANJIRU = '22222222-2222-2222-2222-222222222222';
const OTIENO = '44444444-4444-4444-4444-444444444444';

const preview: ShareoutPreview = {
  start: '2026-01-01',
  end: '2026-12-13',
  days: 347,
  reserve_percent: 10,
  interest_income_minor: 15_000,
  fine_income_minor: 20_000,
  expenses_minor: 5_000,
  write_offs_minor: 0,
  profit_minor: 30_000,
  loss_minor: 0,
  reserve_minor: 3_001,
  rounding_remainder_minor: 1,
  distributed_profit_minor: 26_999,
  total_savings_minor: 300_000,
  total_payout_minor: 291_999,
  total_uncovered_minor: 35_000,
  cash_minor: 330_000,
  open_cycles: ['2026-12-01'],
  members: [
    {
      member_id: WANJIRU,
      name: 'Wanjiru',
      savings_minor: 200_000,
      average_savings_minor: 180_000,
      profit_share_minor: 18_000,
      loan_principal_minor: 0,
      loan_interest_minor: 0,
      fines_minor: 0,
      owed_minor: 0,
      payout_minor: 218_000,
      uncovered_minor: 0,
    },
    {
      member_id: OTIENO,
      name: 'Otieno',
      savings_minor: 10_000,
      average_savings_minor: 9_000,
      profit_share_minor: 999,
      loan_principal_minor: 40_000,
      loan_interest_minor: 5_000,
      fines_minor: 1_000,
      owed_minor: 46_000,
      payout_minor: 0,
      uncovered_minor: 35_001,
    },
  ],
};

async function renderScreen(answer: () => CallResult<ShareoutPreview>) {
  const asked: [string, string, number][] = [];
  const m2 = {
    shareoutPreview: (start: string, end: string, reserve: number) => async () => {
      asked.push([start, end, reserve]);
      return answer();
    },
  } as unknown as M2Api;
  const deps: Deps = {
    chamaApi: {} as ChamaApi,
    m2,
    callAuthed: (call) => call('chm_at_x'),
    runWithStepUp: async () => ({ ok: false, stepUp: 'cancelled' }) as never,
    chamaId: 'chama-1',
    role: 'treasurer',
    myUserId: 'user-1',
  };
  await render(
    <ShareoutPreviewScreen
      deps={deps}
      visible
      onClose={() => undefined}
      nowMs={() => Date.parse('2026-12-13T06:00:00Z')}
    />,
  );
  return asked;
}

describe('year-end shareout preview', () => {
  it('asks for this year to date with the reserve, then shows totals and each payout', async () => {
    const asked = await renderScreen(() => ({ ok: true, status: 200, data: preview }));
    await fireEvent.changeText(screen.getByTestId('shareout-reserve'), '10');
    await fireEvent.press(screen.getByText('Calculate'));
    expect(asked).toEqual([['2026-01-01', '2026-12-13', 10]]);
    expect(await screen.findByTestId('shareout-result')).toBeTruthy();
    expect(screen.getByText('Profit')).toBeTruthy();
    expect(screen.getByText(/includes .* left over from rounding/)).toBeTruthy();
    expect(screen.getByText('Wanjiru')).toBeTruthy();
    expect(screen.getByText(/minus owed .* · still owes/)).toBeTruthy();
  });

  it('shows the owed total the server sends, never its own sum', async () => {
    const [, otieno] = preview.members;
    await renderScreen(() => ({
      ok: true,
      status: 200,
      data: { ...preview, members: [{ ...otieno!, owed_minor: 1_234_500 }] },
    }));
    await fireEvent.press(screen.getByText('Calculate'));
    expect(await screen.findByText(/minus owed KES 12,345 ·/)).toBeTruthy();
  });

  it('warns about open cycles and a loss year', async () => {
    await renderScreen(() => ({
      ok: true,
      status: 200,
      data: { ...preview, profit_minor: -8_000, loss_minor: 8_000 },
    }));
    await fireEvent.press(screen.getByText('Calculate'));
    expect(await screen.findByText(/Contribution cycles not closed yet/)).toBeTruthy();
    expect(screen.getByText(/made a loss of/)).toBeTruthy();
  });

  it('catches a bad reserve before asking, and shows the server refusing a bad period', async () => {
    const asked = await renderScreen(() => ({
      ok: false,
      status: 400,
      error: { kind: 'api', status: 400, code: 'validation_error' },
    }));
    await fireEvent.changeText(screen.getByTestId('shareout-reserve'), '150');
    await fireEvent.press(screen.getByText('Calculate'));
    expect(asked).toEqual([]);
    expect(screen.getByText(/a reserve from 0 to 100/)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('shareout-reserve'), '0');
    await fireEvent.changeText(screen.getByTestId('shareout-start'), '2024-01-01');
    await fireEvent.press(screen.getByText('Calculate'));
    expect(asked).toHaveLength(1);
    expect(await screen.findByText(/Check the dates/)).toBeTruthy();
  });
});

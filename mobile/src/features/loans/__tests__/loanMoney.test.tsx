import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react-native';

import type { AuthedCall } from '../../../auth/tokenManager';
import type { ChamaApi } from '../../chamas/chamaApi';
import type { M2Api } from '../../m2/m2Api';
import type { Eligibility, LoanDetail, LoansApi, LoanSummary } from '../api';
import type { LoanDeps } from '../deps';
import { LoansTab } from '../LoansTab';
import { MyLoanScreen } from '../MyLoanScreen';
import { rateLabel } from '../parts';

const callAuthed = <T,>(call: AuthedCall<T>) => call('chm_at_x');
const ok =
  <T,>(data: T) =>
  async () => ({ ok: true as const, status: 200, data });

const eligibility: Eligibility = {
  max_minor: 4_500_000,
  limit_minor: 4_500_000,
  free_savings_minor: 1_000_050,
  available_to_lend_minor: 18_240_000,
  own_cover_minor: 1_500_050,
  needs_guarantee_minor: 0,
  quote: null,
  reasons: [],
  savings_minor: 1_500_050,
  pledged_locked_minor: 500_000,
  terms: {
    multiplier: '3.0',
    rate_bp: 150,
    interest_method: 'reducing',
    max_term_months: 12,
    guarantor_request_days: 7,
  },
};

const live: LoanSummary = {
  loan_id: 'L1',
  borrower_member_id: 'me',
  borrower_name: 'Me',
  principal_minor: 2_700_000,
  term_months: 6,
  state: 'repaying',
  version: 7,
  submitted_at: '2026-08-01T07:00:00Z',
  cover_percent: 100,
  my_part: 'borrower',
  my_action: null,
  cannot_sign_reason: null,
  waiting_on: null,
  outstanding_principal_minor: 1_380_250,
  next_installment: { due_date: '2026-12-15', amount_minor: 473_900 },
  installments_paid: 3,
  installments_total: 6,
  repaid_percent: 50,
  rejection_reason: null,
};

const detail: LoanDetail = {
  ...live,
  purpose: 'School fees',
  interest_method: 'reducing',
  rate_bp: 150,
  installment_minor: 473_900,
  total_interest_minor: 143_500,
  interest_paid_minor: 101_950,
  own_cover_minor: 1_500_000,
  guarantee_minor: 1_200_000,
  pledges: [],
  steps: [],
  disbursement: null,
  schedule: [
    {
      installment_id: 'i3',
      seq: 3,
      due_date: '2026-11-15',
      principal_minor: 446_500,
      interest_minor: 27_400,
      amount_minor: 473_900,
      paid_minor: 473_900,
      status: 'paid',
    },
    {
      installment_id: 'i4',
      seq: 4,
      due_date: '2026-12-15',
      principal_minor: 453_200,
      interest_minor: 20_750,
      amount_minor: 473_950,
      paid_minor: 0,
      status: 'due',
    },
  ],
  can_cancel: false,
};

function deps(): LoanDeps {
  return {
    // Officials-only reads are built but never run for a member.
    chamaApi: { members: ok({ members: [] }) } as unknown as ChamaApi,
    m2: { pendingWaivers: ok({ waivers: [] }) } as unknown as M2Api,
    callAuthed,
    runWithStepUp: async (call) => callAuthed(call),
    chamaId: 'chama-1',
    role: 'member',
    myUserId: 'user-me',
    loans: {
      eligibility: () => ok(eligibility),
      guarantorRequests: ok({ requests: [] }),
      mine: ok({ loans: [live] }),
      byState: () => ok({ loans: [] }),
      detail: () => ok(detail),
    } as unknown as LoansApi,
  };
}

let client: QueryClient;
async function show(ui: React.ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
afterEach(() => client.clear());

describe('loan money display', () => {
  it('Loans tab formats the server minor units, cents only when present', async () => {
    await show(<LoansTab deps={deps()} />);
    const card = await screen.findByTestId('eligibility');
    expect(within(card).getByText('KES 45,000')).toBeTruthy();
    expect(
      within(card).getByText(
        '3 × your savings of KES 15,000.50, less active loans and pledges. Above KES 15,000.50 needs guarantors.',
      ),
    ).toBeTruthy();
    const active = await screen.findByTestId('my-loan-L1');
    expect(within(active).getByText('KES 13,802.50')).toBeTruthy();
    expect(within(active).getByText('KES 4,739 · 15 Dec')).toBeTruthy();
    expect(within(active).getAllByText('3 of 6').length).toBeGreaterThan(0);
    expect(screen.getByText('KES 5,000')).toBeTruthy(); // locked as guarantor
  });

  it('repayment schedule shows each installment from minor units and the pay button uses the next one', async () => {
    await show(<MyLoanScreen deps={deps()} loanId="L1" onClose={() => undefined} />);
    expect(await screen.findByText('KES 13,802.50')).toBeTruthy();
    expect(screen.getByText('KES 1,019.50')).toBeTruthy(); // interest paid
    const due = screen.getByTestId('installment-4');
    expect(within(due).getByText('KES 4,739.50')).toBeTruthy();
    expect(within(due).getByText('KES 207.50')).toBeTruthy();
    expect(within(due).getByText('Due')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay KES 4,739 via M-Pesa' })).toBeTruthy();
    expect(screen.getByText('KES 27,000 · 6 months · 1.5%/mo reducing')).toBeTruthy();
  });

  it('rate labels come from basis points with integer maths', () => {
    expect(rateLabel(150, 'reducing')).toBe('1.5%/mo reducing');
    expect(rateLabel(200, 'flat')).toBe('2%/mo flat');
    expect(rateLabel(125, 'flat')).toBe('1.25%/mo flat');
    expect(rateLabel(5, 'reducing')).toBe('0.05%/mo reducing');
  });
});

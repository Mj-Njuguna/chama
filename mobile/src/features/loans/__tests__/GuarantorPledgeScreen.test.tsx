import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { GuarantorRequest, LoansApi, PledgeOtp } from '../api';
import { GuarantorPledgeScreen } from '../GuarantorPledgeScreen';

const callAuthed = <T,>(call: AuthedCall<T>) => call('chm_at_x');

const request: GuarantorRequest = {
  request_id: 'req-1',
  loan_id: 'loan-1',
  borrower_name: 'Wanjiru K.',
  loan_principal_minor: 4_000_000,
  term_months: 6,
  borrower_own_cover_minor: 1_500_000,
  requested_minor: 1_000_000,
  pledged_minor: null,
  status: 'requested',
  expires_at: '2026-12-10T07:30:00Z',
  max_pledge_minor: 1_200_000,
  can_withdraw: false,
};

const challenge = (id: string): PledgeOtp => ({
  challenge_id: id,
  channel: 'whatsapp',
  expires_in: 300,
  resend_after: 60,
});

/** Records every call; pledge answers with `pledgeResult` (default: pledged). */
function fakeLoans(pledgeResult?: CallResult<GuarantorRequest>) {
  const otpCalls: [string, number][] = [];
  const pledges: [string, { challenge_id: string; code: string }][] = [];
  const declines: string[] = [];
  let n = 0;
  const loans = {
    pledgeOtp: (id: string, amount: number) => async () => {
      otpCalls.push([id, amount]);
      n += 1;
      return { ok: true, status: 200, data: challenge(`ch-${n}`) };
    },
    pledge: (id: string, body: { challenge_id: string; code: string }) => async () => {
      pledges.push([id, body]);
      return (
        pledgeResult ?? {
          ok: true,
          status: 200,
          data: { ...request, status: 'pledged', pledged_minor: 800_000, can_withdraw: true },
        }
      );
    },
    decline: (id: string) => async () => {
      declines.push(id);
      return { ok: true, status: 200, data: { ...request, status: 'declined' } };
    },
  } as unknown as LoansApi;
  return { loans, otpCalls, pledges, declines };
}

let client: QueryClient;
const stepUpReasons: (string | undefined)[] = [];
const runWithStepUp: RunWithStepUp = async (call, options) => {
  stepUpReasons.push(options?.reason);
  return callAuthed(call);
};

async function open(loans: LoansApi, req: GuarantorRequest = request) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await render(
    <QueryClientProvider client={client}>
      <GuarantorPledgeScreen
        loans={loans}
        callAuthed={callAuthed}
        runWithStepUp={runWithStepUp}
        chamaId="chama-1"
        request={req}
        onClose={() => undefined}
      />
    </QueryClientProvider>,
  );
}

const amountField = () => screen.getByTestId('pledge-amount');
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  stepUpReasons.length = 0;
});
afterEach(() => client.clear());

describe('guarantor pledge with a fresh code', () => {
  it('sends a code bound to the amount, then pledges that amount with that code', async () => {
    const fake = fakeLoans();
    await open(fake.loans);
    // The request's figures and the legal notice, formatted from minor units.
    expect(screen.getByText('KES 40,000 · 6 months')).toBeTruthy();
    expect(screen.getByTestId('pledge-legal')).toHaveTextContent(/^Up to KES 10,000 of your savings/);

    await fireEvent.changeText(amountField(), '8,000');
    expect(screen.getByTestId('pledge-legal')).toHaveTextContent(/^Up to KES 8,000 of your savings/);
    expect(screen.queryByTestId('pledge-code')).toBeNull();
    await press('Send code');
    expect(fake.otpCalls).toEqual([['req-1', 800_000]]);

    // No code typed yet: the error sits on the code field and nothing is sent.
    await press('Pledge');
    expect(fake.pledges).toEqual([]);
    expect(screen.getAllByText('Enter the 6-digit code.').length).toBeGreaterThan(0);

    await fireEvent.changeText(screen.getByTestId('pledge-code'), '12 34-56');
    await press('Pledge');
    // The amount is bound to the code server-side; the pledge sends only the code.
    expect(fake.pledges).toEqual([['req-1', { challenge_id: 'ch-1', code: '123456' }]]);
    expect(await screen.findByTestId('loan-status')).toHaveTextContent(
      'You pledged KES 8,000. It stays locked until the loan is cleared.',
    );
    expect(screen.getByText('Pledged')).toBeTruthy();
  });

  it('changing the amount after the code was sent drops the code; a new one is bound to the new amount', async () => {
    const fake = fakeLoans();
    await open(fake.loans);
    await press('Send code');
    expect(fake.otpCalls).toEqual([['req-1', 1_000_000]]);
    expect(screen.getByTestId('pledge-code')).toBeTruthy();

    await fireEvent.changeText(amountField(), '9000');
    expect(screen.queryByTestId('pledge-code')).toBeNull();
    expect(screen.getByTestId('loan-status')).toHaveTextContent(/no longer applies/);
    expect(screen.queryByRole('button', { name: 'Pledge' })).toBeNull();

    await press('Send code');
    expect(fake.otpCalls).toEqual([
      ['req-1', 1_000_000],
      ['req-1', 900_000],
    ]);
    await fireEvent.changeText(screen.getByTestId('pledge-code'), '654321');
    await press('Pledge');
    expect(fake.pledges[0]?.[1]).toEqual({ challenge_id: 'ch-2', code: '654321' });
  });

  it('an amount above the free savings or the request is refused at the field, before any code is sent', async () => {
    const fake = fakeLoans();
    await open(fake.loans, { ...request, requested_minor: 1_500_000 });
    await fireEvent.changeText(amountField(), '13000');
    await press('Send code');
    expect(fake.otpCalls).toEqual([]);
    expect(screen.getByText('You can pledge up to KES 12,000.')).toBeTruthy();
    expect(screen.getByTestId('loan-status')).toHaveTextContent('Check the highlighted field and try again.');

    await fireEvent.changeText(amountField(), '16000');
    await press('Send code');
    expect(screen.getByText('You were asked for KES 15,000. You cannot pledge more than that.')).toBeTruthy();

    await fireEvent.changeText(amountField(), 'ten');
    await press('Send code');
    expect(screen.getByText('Enter an amount in shillings, for example 10000.')).toBeTruthy();
    expect(fake.otpCalls).toEqual([]);
  });

  it('a code the server bound to another request or amount is dropped; a new one must be sent', async () => {
    const fake = fakeLoans({
      ok: false,
      status: 409,
      error: { kind: 'api', status: 409, code: 'state_conflict', reason: 'code_not_for_this_pledge' },
    });
    await open(fake.loans);
    await press('Send code');
    await fireEvent.changeText(screen.getByTestId('pledge-code'), '111111');
    await press('Pledge');
    expect(screen.getByTestId('loan-status')).toHaveTextContent(
      'That code was for a different request or amount. Send a new code.',
    );
    expect(screen.queryByTestId('pledge-code')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeTruthy();
  });

  it('not enough free savings at pledge time is reported on the amount field', async () => {
    const fake = fakeLoans({
      ok: false,
      status: 409,
      error: { kind: 'api', status: 409, code: 'state_conflict', reason: 'insufficient_free_savings' },
    });
    await open(fake.loans);
    await press('Send code');
    await fireEvent.changeText(screen.getByTestId('pledge-code'), '222222');
    await press('Pledge');
    expect(screen.getAllByText('You do not have enough free savings to pledge that much.').length).toBe(2);
    expect(screen.queryByTestId('pledge-code')).toBeNull();
  });

  it('a wrong code is cleared and reported on the code field; the pledge is not recorded', async () => {
    const fake = fakeLoans({
      ok: false,
      status: 400,
      error: { kind: 'api', status: 400, code: 'invalid_code' },
    });
    await open(fake.loans);
    await press('Send code');
    await fireEvent.changeText(screen.getByTestId('pledge-code'), '000000');
    await press('Pledge');
    expect(fake.pledges).toHaveLength(1);
    expect(screen.getByTestId('pledge-code').props.value).toBe('');
    expect(screen.queryByText('Pledged')).toBeNull();
    expect(screen.getByTestId('loan-status')).toBeTruthy();
  });

  it('declining asks for confirmation first, with the step-up reason for guarantor answers', async () => {
    const fake = fakeLoans();
    await open(fake.loans);
    await press('Decline');
    expect(fake.declines).toEqual([]);
    expect(screen.getByText('Decline this request? Wanjiru K. can ask someone else.')).toBeTruthy();
    await press('Yes, decline');
    expect(fake.declines).toEqual(['req-1']);
    expect(stepUpReasons).toEqual(['loans.pledge.stepUp']);
    expect(await screen.findByText('You declined this request.')).toBeTruthy();
  });

  it('a pledge already given can be withdrawn only while the server allows it', async () => {
    await open(fakeLoans().loans, {
      ...request,
      status: 'pledged',
      pledged_minor: 1_000_000,
      can_withdraw: false,
    });
    expect(screen.queryByRole('button', { name: 'Withdraw my pledge' })).toBeNull();
    expect(screen.getByText(/can no longer be withdrawn/)).toBeTruthy();
    client.clear();
    await open(fakeLoans().loans, {
      ...request,
      status: 'pledged',
      pledged_minor: 1_000_000,
      can_withdraw: true,
    });
    expect(screen.getByRole('button', { name: 'Withdraw my pledge' })).toBeTruthy();
  });
});

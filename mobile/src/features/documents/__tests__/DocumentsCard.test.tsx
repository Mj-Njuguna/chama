import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { withStepUp } from '../../../auth/stepUp';
import type { RunWithStepUp } from '../../../auth/StepUpProvider';
import type { AuthedCall, CallResult } from '../../../auth/tokenManager';
import type { ChamaApi, Role } from '../../chamas/chamaApi';
import type { Deps } from '../../m2/deps';
import type { ChamaDocument, M2Api } from '../../m2/m2Api';
import { DocumentsCard, POLL_TRIES } from '../DocumentsCard';
import type { PdfSharer, ShareOutcome } from '../pdfFiles';

const pending: ChamaDocument = {
  document_id: '99999999-9999-9999-9999-999999999999',
  kind: 'statement',
  status: 'pending',
  period_start: '2026-01-01',
  period_end: '2026-12-13',
  created_at: '2026-12-13T06:00:00Z',
  expires_at: '2026-12-14T06:00:00Z',
  download_url: null,
};
const ready: ChamaDocument = {
  ...pending,
  status: 'ready',
  download_url: '/api/v1/documents/download?t=abc',
};

const stepUpRequired = {
  ok: false,
  status: 403,
  error: { kind: 'api', status: 403, code: 'step_up_required', factors: ['pin'] },
} as const;

let client: QueryClient;

async function renderCard({
  role = 'member' as Role,
  later = [ready] as ChamaDocument[],
  outcome = 'shared' as ShareOutcome,
} = {}) {
  const asked: string[] = [];
  const prompts: string[] = [];
  const shared: [string, string][] = [];
  let tries = 0;
  const request =
    (kind: string) =>
    (period: string): AuthedCall<ChamaDocument> =>
    async () => {
      tries += 1;
      if (tries === 1) return stepUpRequired as CallResult<ChamaDocument>;
      asked.push(`${kind}:${period}`);
      return { ok: true, status: 202, data: { ...pending, kind: kind as ChamaDocument['kind'] } };
    };
  const m2 = {
    requestStatement: request('statement'),
    requestAuditReport: request('audit_report'),
    document: () => async () => ({ ok: true, status: 200, data: later.shift() ?? pending }),
  } as unknown as M2Api;
  const runWithStepUp: RunWithStepUp = (call) =>
    withStepUp(
      () => call('chm_at_x'),
      async (factor) => {
        prompts.push(factor);
        return 'verified';
      },
    );
  const sharer: PdfSharer = {
    share: async (url, name) => {
      shared.push([url, name]);
      return outcome;
    },
    clear: () => undefined,
  };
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
  await render(
    <QueryClientProvider client={client}>
      <DocumentsCard deps={deps} sharer={sharer} sleep={async () => undefined} />
    </QueryClientProvider>,
  );
  return { asked, prompts, shared };
}

afterEach(() => client.clear());

describe('statements and reports', () => {
  it('a member gets this year’s statement after a PIN, waits for it and opens the share sheet', async () => {
    const { asked, prompts, shared } = await renderCard({ later: [pending, ready] });
    expect(screen.queryByText('Get the audit report (PDF)')).toBeNull();
    await fireEvent.press(screen.getByText('Get my statement (PDF)'));
    expect(await screen.findByText('Your PDF is ready. Choose where to save or send it.')).toBeTruthy();
    expect(prompts).toEqual(['pin']);
    expect(asked).toEqual(['statement:this_year']);
    expect(shared).toEqual([['/api/v1/documents/download?t=abc', 'statement.pdf']]);
  });

  it('officials can also get last year’s audit report', async () => {
    const { asked, shared } = await renderCard({ role: 'treasurer' });
    await fireEvent.press(screen.getByText('Last year'));
    await fireEvent.press(screen.getByText('Get the audit report (PDF)'));
    expect(await screen.findByText(/Your PDF is ready/)).toBeTruthy();
    expect(asked).toEqual(['audit_report:last_year']);
    expect(shared[0]?.[1]).toBe('audit-report.pdf');
  });

  it('a render that failed says so and shares nothing', async () => {
    const { shared } = await renderCard({ later: [{ ...pending, status: 'failed' }] });
    await fireEvent.press(screen.getByText('Get my statement (PDF)'));
    expect(await screen.findByText('The PDF could not be made. Please try again.')).toBeTruthy();
    expect(shared).toEqual([]);
  });

  it('a PDF still pending after the last check asks to try again', async () => {
    const { shared } = await renderCard({ later: Array(POLL_TRIES).fill(pending) });
    await fireEvent.press(screen.getByText('Get my statement (PDF)'));
    expect(await screen.findByText(/taking longer than usual/)).toBeTruthy();
    expect(shared).toEqual([]);
  });

  it('a phone that cannot share files is told so', async () => {
    await renderCard({ outcome: 'unavailable' });
    await fireEvent.press(screen.getByText('Get my statement (PDF)'));
    expect(await screen.findByText('This phone cannot open or share files from the app.')).toBeTruthy();
  });
});

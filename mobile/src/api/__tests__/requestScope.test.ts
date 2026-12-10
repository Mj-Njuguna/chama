import { makeReachabilityProbe, makeUnlockCall } from '../../auth/unlockApi';
import { createApiClient } from '../client';
import { AuthedRequestScope, scopedFetch, withTimeout } from '../requestScope';

/** A fetch that never answers until its signal aborts (then rejects like a dropped request). */
function hangingFetch() {
  const seen: { signal: AbortSignal | null | undefined }[] = [];
  const impl = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    // Like real fetch: the init's signal, else the Request's own (openapi-fetch sets that one).
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    seen.push({ signal });
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  return { impl: impl as unknown as typeof fetch, seen };
}

describe('scopedFetch', () => {
  it('cancels authenticated requests when the scope aborts', async () => {
    const scope = new AuthedRequestScope();
    const { impl } = hangingFetch();
    const call = scopedFetch(scope, impl)('https://api.test/x', {
      headers: { Authorization: 'Bearer chm_at_x' },
    });
    scope.abort();
    await expect(call).rejects.toThrow('aborted');
  });

  it('never cancels unauthenticated requests (sign-in, refresh, unlock)', async () => {
    const scope = new AuthedRequestScope();
    let answer!: (r: Response) => void;
    const base = jest.fn(() => new Promise<Response>((r) => (answer = r))) as unknown as typeof fetch;
    const call = scopedFetch(scope, base)('https://api.test/auth/token/refresh', { method: 'POST' });
    scope.abort();
    answer(new Response('{}', { status: 200 }));
    await expect(call).resolves.toBeInstanceOf(Response);
  });

  it('a new session gets a fresh signal after an abort', async () => {
    const scope = new AuthedRequestScope();
    scope.abort();
    const base = jest.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    await expect(
      scopedFetch(scope, base)('https://api.test/x', { headers: { Authorization: 'Bearer y' } }),
    ).resolves.toBeInstanceOf(Response);
  });
});

describe('timeouts count as offline; any HTTP answer does not', () => {
  afterEach(() => jest.useRealTimers());

  it('withTimeout aborts after the given time', async () => {
    jest.useFakeTimers();
    const { impl } = hangingFetch();
    const call = withTimeout(1000, (signal) => impl('https://api.test', { signal }));
    jest.advanceTimersByTime(1000);
    await expect(call).rejects.toThrow('aborted');
  });

  it('an unlock that times out is "network" (offline)', async () => {
    jest.useFakeTimers();
    const { impl } = hangingFetch();
    const call = makeUnlockCall(createApiClient('https://api.test', impl), 1000)('chm_rt_x', '275931');
    await jest.advanceTimersByTimeAsync(1000);
    await expect(call).resolves.toEqual({ kind: 'network' });
  });

  it.each([
    [429, { error: { code: 'pin_locked', message: 'x', retry_after: 900 } }],
    [503, { error: { code: 'service_unavailable', message: 'x' } }],
    [400, { error: { code: 'invalid_pin', message: 'x', attempts_left: 4 } }],
  ])('an unlock answered with HTTP %s is a server answer', async (status, body) => {
    const impl = jest.fn(async () => Response.json(body, { status })) as unknown as typeof fetch;
    const result = await makeUnlockCall(createApiClient('https://api.test', impl))('chm_rt_x', '275931');
    expect(result.kind).toBe('api');
  });

  it('the reachability probe: any HTTP status is reachable', async () => {
    const impl = jest.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    await expect(makeReachabilityProbe('https://api.test', impl)()).resolves.toBe(true);
    expect(impl).toHaveBeenCalledWith('https://api.test/healthz', expect.anything());
  });

  it('the reachability probe: a failed request is offline', async () => {
    const impl = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    await expect(makeReachabilityProbe('https://api.test', impl)()).resolves.toBe(false);
  });

  it('the reachability probe: a timeout is offline', async () => {
    jest.useFakeTimers();
    const { impl } = hangingFetch();
    const probe = makeReachabilityProbe('https://api.test', impl, 1000)();
    await jest.advanceTimersByTimeAsync(1000);
    await expect(probe).resolves.toBe(false);
  });
});

import type { ApiError } from '../../api/errors';
import { FakeVault } from '../dev/fakeVault';
import { MemoryDeviceIdentityStore } from '../deviceIdentity';
import { keyValueMarker } from '../firstRun';
import { MemoryKeyValueStore } from '../keyValue';
import { Session } from '../session';
import type { SignedOutReason } from '../signedOut';
import type { RefreshCallResult } from '../tokenManager';
import type { UnlockCallResult } from '../unlockApi';

const USER = '66af8a0f-1830-42fc-90c3-b5864ac56033';
const PIN = '275931';

const pair = (n: number) => ({
  session_id: 'abbe778d-812f-4251-bc99-1934ee33aebb',
  access_token: `chm_at_access${n}`,
  access_expires_in: 900,
  refresh_token: `chm_rt_refresh${n}`,
  refresh_expires_in: 2592000,
});

const apiError = (
  status: number,
  code: ApiError['code'],
  extra: Partial<ApiError> = {},
): UnlockCallResult => ({
  kind: 'api',
  error: { kind: 'api', status, code, ...extra },
});

function setup(
  answer: (token: string, pin: string) => UnlockCallResult = () => ({ kind: 'ok', pair: pair(9) }),
) {
  const vault = new FakeVault();
  const identity = new MemoryDeviceIdentityStore();
  const signedOut: SignedOutReason[] = [];
  const unlockCalls: { token: string; pin: string }[] = [];
  const refreshCalls: string[] = [];
  const net = { online: true };
  const requests = { abort: jest.fn() };
  const session = new Session({
    vault,
    identity,
    callRefresh: async (token): Promise<RefreshCallResult> => {
      refreshCalls.push(token);
      return { kind: 'ok', pair: pair(50 + refreshCalls.length) };
    },
    callUnlock: async (token, pin) => {
      unlockCalls.push({ token, pin });
      return net.online ? answer(token, pin) : { kind: 'network' };
    },
    probe: async () => net.online,
    requests,
    newInstallationId: () => '11111111-aaaa-4bbb-8ccc-000000000001',
    onSignedOut: (reason) => signedOut.push(reason),
    now: () => 0,
    sleep: async () => undefined,
  });
  return { vault, identity, session, signedOut, unlockCalls, refreshCalls, net, requests };
}

async function locked(answer?: (token: string, pin: string) => UnlockCallResult) {
  const s = setup(answer);
  await s.session.completeLogin(pair(0), USER);
  await s.session.lock();
  return s;
}

describe('online unlock with the server PIN', () => {
  it('sends the stored token and the PIN once, stores the rotated token, starts the session', async () => {
    const s = await locked();
    await expect(s.session.unlockWithPin(PIN)).resolves.toEqual({ kind: 'ok' });
    expect(s.unlockCalls).toEqual([{ token: 'chm_rt_refresh0', pin: PIN }]);
    expect(s.session.tokens.getAccessToken()).toBe('chm_at_access9');
    await expect(s.vault.load()).resolves.toEqual({ kind: 'ok', refreshToken: 'chm_rt_refresh9' });
  });

  it('a wrong PIN is refused, stays locked and keeps the token (never retried)', async () => {
    const s = await locked(() => apiError(400, 'invalid_pin', { attemptsLeft: 4 }));
    const outcome = await s.session.unlockWithPin('802461');
    expect(outcome).toMatchObject({ kind: 'refused', error: { code: 'invalid_pin', attemptsLeft: 4 } });
    expect(s.unlockCalls).toHaveLength(1);
    expect(s.session.tokens.hasSession()).toBe(false);
    await expect(s.vault.load()).resolves.toEqual({ kind: 'locked' });
    await expect(s.session.hasStoredSession()).resolves.toBe(true);
  });

  it.each([
    ['a lockout', apiError(429, 'pin_locked', { retryAfter: 900 })],
    ['a server error', apiError(503, 'service_unavailable')],
    ['a rate limit', apiError(429, 'rate_limited', { retryAfter: 30 })],
    ['a code needed', apiError(403, 'step_up_required')],
  ])('%s is a server answer, never "offline"', async (_name, answer) => {
    const s = await locked(() => answer);
    const outcome = await s.session.unlockWithPin(PIN);
    expect(outcome.kind).toBe('refused');
  });

  it('no HTTP answer (failed or timed out) is offline', async () => {
    const s = await locked();
    s.net.online = false;
    await expect(s.session.unlockWithPin(PIN)).resolves.toEqual({ kind: 'offline' });
  });

  it.each(['session_expired', 'session_revoked', 'refresh_reused', 'invalid_token'] as const)(
    'an ended session (%s) wipes and signs out',
    async (code) => {
      const s = await locked(() => apiError(401, code));
      await expect(s.session.unlockWithPin(PIN)).resolves.toEqual({ kind: 'signed_out' });
      expect(s.signedOut).toEqual([code]);
      await expect(s.session.hasStoredSession()).resolves.toBe(false);
    },
  );
});

describe('offline (D-M4-24)', () => {
  it('the PIN needs a connection: no unlock, nothing in memory, the token kept', async () => {
    const s = await locked();
    s.net.online = false;
    await expect(s.session.unlockWithPin(PIN)).resolves.toEqual({ kind: 'offline' });
    expect(s.session.tokens.hasSession()).toBe(false);
    await expect(s.session.hasStoredSession()).resolves.toBe(true);
    expect(s.refreshCalls).toEqual([]);
  });

  it('the session has no way to open with the phone screen lock', () => {
    const s = setup();
    for (const removed of ['unlockOffline', 'hasScreenLock', 'isOfflineUnlocked', 'onBackOnline']) {
      expect((s.session as unknown as Record<string, unknown>)[removed]).toBeUndefined();
    }
  });
});

describe('lock hygiene', () => {
  it('lock drops the access token and cancels in-flight authenticated requests', async () => {
    const s = setup();
    await s.session.completeLogin(pair(0), USER);
    expect(s.session.tokens.getAccessToken()).toBe('chm_at_access0');
    await s.session.lock();
    expect(s.session.tokens.getAccessToken()).toBeNull();
    expect(s.requests.abort).toHaveBeenCalled();
  });

  it('sign-out cancels in-flight authenticated requests too', async () => {
    const s = setup();
    await s.session.completeLogin(pair(0), USER);
    s.requests.abort.mockClear();
    await s.session.logout();
    expect(s.requests.abort).toHaveBeenCalled();
  });
});

describe('first launch after a (re)install', () => {
  function withMarker(store: MemoryKeyValueStore, vault: FakeVault, identity: MemoryDeviceIdentityStore) {
    return new Session({
      vault,
      identity,
      callRefresh: async () => ({ kind: 'network' }),
      callUnlock: async () => ({ kind: 'network' }),
      probe: async () => false,
      installMarker: keyValueMarker(store),
      newInstallationId: () => '11111111-aaaa-4bbb-8ccc-000000000001',
      onSignedOut: () => undefined,
    });
  }

  it('wipes credentials that outlived the app (iOS Keychain), once', async () => {
    const vault = new FakeVault();
    const identity = new MemoryDeviceIdentityStore();
    // Credentials left behind by the previous installation:
    await vault.store('chm_rt_stale', { userId: USER, installationId: 'old-install-01' });
    await identity.setInstallationId('old-install-01');
    await identity.setUserId(USER);
    const store = new MemoryKeyValueStore();
    const session = withMarker(store, vault, identity);
    await expect(session.start()).resolves.toBe(false);
    await expect(vault.peek({ userId: USER, installationId: 'old-install-01' })).resolves.toEqual({
      kind: 'empty',
    });
    expect(await identity.getInstallationId()).toBeNull();
  });

  it('a later launch keeps the stored session', async () => {
    const vault = new FakeVault();
    const identity = new MemoryDeviceIdentityStore();
    const store = new MemoryKeyValueStore();
    const session = withMarker(store, vault, identity);
    await session.start();
    await session.completeLogin(pair(0), USER);
    await expect(withMarker(store, vault, identity).start()).resolves.toBe(true);
  });
});

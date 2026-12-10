import { FakeBiometricUnlock } from '../biometricKey';
import { FakeVault } from '../dev/fakeVault';
import { MemoryDeviceIdentityStore } from '../deviceIdentity';
import { keyValueMarker } from '../firstRun';
import { MemoryKeyValueStore } from '../keyValue';
import { Session } from '../session';
import type { RefreshCallResult } from '../tokenManager';

const USER = '66af8a0f-1830-42fc-90c3-b5864ac56033';
const PROMPT = 'Unlock Chama';

const pair = (n: number) => ({
  session_id: 'abbe778d-812f-4251-bc99-1934ee33aebb',
  access_token: `chm_at_access${n}`,
  access_expires_in: 900,
  refresh_token: `chm_rt_refresh${n}`,
  refresh_expires_in: 2592000,
});

function setup(refresh: () => RefreshCallResult = () => ({ kind: 'ok', pair: pair(5) })) {
  const vault = new FakeVault();
  const identity = new MemoryDeviceIdentityStore();
  const biometric = new FakeBiometricUnlock();
  const calls = { unlock: 0, probe: 0 };
  const session = new Session({
    vault,
    identity,
    biometric,
    callRefresh: async () => refresh(),
    callUnlock: async () => {
      calls.unlock += 1;
      return { kind: 'network' };
    },
    probe: async () => {
      calls.probe += 1;
      return false;
    },
    newInstallationId: () => '11111111-aaaa-4bbb-8ccc-000000000001',
    onSignedOut: () => undefined,
    now: () => 0,
    sleep: async () => undefined,
  });
  return { vault, identity, biometric, session, calls };
}

async function lockedWithBiometrics(refresh?: () => RefreshCallResult) {
  const s = setup(refresh);
  await s.session.completeLogin(pair(0), USER);
  s.biometric.enabled = true;
  await s.session.lock();
  return s;
}

describe('biometric unlock', () => {
  it('reading the key unlocks: refresh token in memory, no device prompt, no server call', async () => {
    const s = await lockedWithBiometrics();
    const prompts = s.vault.prompts;
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'ok' });
    expect(s.session.tokens.hasSession()).toBe(true);
    expect(s.session.tokens.getAccessToken()).toBeNull();
    expect(s.vault.prompts).toBe(prompts);
    expect(s.calls).toEqual({ unlock: 0, probe: 0 }); // works offline too
    expect(s.session.isOfflineUnlocked()).toBe(false); // a full unlock: refresh works when online
  });

  it('a failed or cancelled read stays locked and keeps the setting', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['failed'];
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'failed' });
    expect(s.session.tokens.hasSession()).toBe(false);
    expect(s.biometric.enabled).toBe(true);
  });

  it('an invalidated key (biometrics changed or removed) turns the setting off and deletes the key', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['invalidated'];
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'invalidated' });
    expect(s.biometric.enabled).toBe(false);
    expect(s.biometric.disables).toBe(1);
    await expect(s.session.hasStoredSession()).resolves.toBe(true); // the PIN still works
  });

  it('a removed screen lock turns biometrics off and asks for a lock, without reading the key', async () => {
    const s = await lockedWithBiometrics();
    s.vault.prompt = 'no_screen_lock';
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'no_screen_lock' });
    expect(s.biometric.reads).toBe(0);
    expect(s.biometric.enabled).toBe(false);
  });

  it('a screen lock removed while using the PIN path turns biometrics off too', async () => {
    const s = await lockedWithBiometrics();
    s.vault.prompt = 'no_screen_lock';
    await expect(s.session.unlockWithPin('275931')).resolves.toEqual({ kind: 'no_screen_lock' });
    expect(s.biometric.enabled).toBe(false);
  });
});

describe('the unlock key is deleted', () => {
  it('on sign-out (this device or everywhere: both end in the local logout)', async () => {
    const s = setup();
    await s.session.completeLogin(pair(0), USER);
    s.biometric.enabled = true;
    await s.session.logout();
    expect(s.biometric.enabled).toBe(false);
  });

  it.each(['session_expired', 'session_revoked', 'refresh_reused'] as const)(
    'when the session ends (%s, the 90-day cap included)',
    async (code) => {
      const s = setup(() => ({ kind: 'api', error: { kind: 'api', status: 401, code } }));
      await s.session.completeLogin({ ...pair(0), access_token: 'chm_at_x' }, USER);
      s.biometric.enabled = true;
      s.session.tokens.clear();
      s.session.tokens.startSession({ refreshToken: 'chm_rt_refresh0', accessToken: null });
      await s.session.tokens.refresh();
      expect(s.biometric.enabled).toBe(false);
    },
  );

  it('on the first launch after a reinstall', async () => {
    const vault = new FakeVault();
    const identity = new MemoryDeviceIdentityStore();
    const biometric = new FakeBiometricUnlock();
    biometric.enabled = true; // left behind in the Keychain by the previous installation
    const session = new Session({
      vault,
      identity,
      biometric,
      installMarker: keyValueMarker(new MemoryKeyValueStore()),
      callRefresh: async () => ({ kind: 'network' }),
      callUnlock: async () => ({ kind: 'network' }),
      probe: async () => false,
      newInstallationId: () => '11111111-aaaa-4bbb-8ccc-000000000001',
      onSignedOut: () => undefined,
    });
    await session.start();
    expect(biometric.enabled).toBe(false);
  });
});

describe('opt-in', () => {
  it('is offered once, only with strong biometrics, never when already on', async () => {
    const s = setup();
    s.biometric.isAvailable = false;
    await expect(s.session.shouldOfferBiometric()).resolves.toBe(false);
    s.biometric.isAvailable = true;
    await expect(s.session.shouldOfferBiometric()).resolves.toBe(true);
    await s.session.markBiometricOffered();
    await expect(s.session.shouldOfferBiometric()).resolves.toBe(false);
  });

  it('turning on needs a successful biometric read; turning off deletes the key', async () => {
    const s = setup();
    s.biometric.answers = ['failed'];
    await expect(s.session.enableBiometric(PROMPT)).resolves.toBe('failed');
    await expect(s.session.biometricEnabled()).resolves.toBe(false);
    await expect(s.session.enableBiometric(PROMPT)).resolves.toBe('ok');
    await expect(s.session.biometricEnabled()).resolves.toBe(true);
    await s.session.disableBiometric();
    await expect(s.session.biometricEnabled()).resolves.toBe(false);
  });

  it('devices without strong biometrics cannot turn it on', async () => {
    const s = setup();
    s.biometric.isAvailable = false;
    await expect(s.session.enableBiometric(PROMPT)).resolves.toBe('unavailable');
  });
});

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
  it('reading the key unlocks: refresh token in memory, no server call (works offline)', async () => {
    const s = await lockedWithBiometrics();
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'ok' });
    expect(s.session.tokens.hasSession()).toBe(true);
    expect(s.session.tokens.getAccessToken()).toBeNull();
    expect(s.biometric.reads).toBe(1);
    expect(s.calls).toEqual({ unlock: 0, probe: 0 });
  });

  it('a failed or cancelled read stays locked and keeps the setting', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['failed'];
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'failed' });
    expect(s.session.tokens.hasSession()).toBe(false);
    expect(s.biometric.enabled).toBe(true);
  });

  it('an invalidated key (fingerprints changed or removed): off, remembered, the PIN still works', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['invalidated'];
    await expect(s.session.unlockWithBiometric(PROMPT)).resolves.toEqual({ kind: 'invalidated' });
    expect(s.biometric.enabled).toBe(false);
    expect(s.biometric.changed).toBe(true);
    expect(s.session.tokens.hasSession()).toBe(false);
    await expect(s.session.hasStoredSession()).resolves.toBe(true);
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

describe('on by default (D-M4-23, D-M4-26)', () => {
  it('after the PIN is created: shown without a second PIN', async () => {
    const s = setup();
    await expect(s.session.biometricOffer('pin_set')).resolves.toBe('new_pin');
  });

  it('after a code sign-in with a PIN set earlier: shown, and turning on asks for the PIN', async () => {
    const s = setup();
    await expect(s.session.biometricOffer('sign_in')).resolves.toBe('sign_in');
  });

  it('a PIN unlock alone shows nothing', async () => {
    const s = setup();
    await expect(s.session.biometricOffer('pin_unlock')).resolves.toBeNull();
  });

  it('never without strong biometrics, never when already on', async () => {
    const s = setup();
    s.biometric.isAvailable = false;
    await expect(s.session.biometricOffer('pin_set')).resolves.toBeNull();
    s.biometric.isAvailable = true;
    s.biometric.enabled = true;
    await expect(s.session.biometricOffer('sign_in')).resolves.toBeNull();
  });

  it('after the fingerprints changed, the PIN unlock offers it again; turning on clears that', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['invalidated'];
    await s.session.unlockWithBiometric(PROMPT);
    await expect(s.session.biometricOffer('pin_unlock')).resolves.toBe('changed');
    await expect(s.session.enableBiometric(PROMPT)).resolves.toBe('ok');
    await expect(s.session.biometricOffer('pin_unlock')).resolves.toBeNull();
  });

  it('"Use PIN only" after a change forgets it: not offered again on the next PIN unlock', async () => {
    const s = await lockedWithBiometrics();
    s.biometric.answers = ['invalidated'];
    await s.session.unlockWithBiometric(PROMPT);
    await s.session.disableBiometric();
    await expect(s.session.biometricOffer('pin_unlock')).resolves.toBeNull();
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

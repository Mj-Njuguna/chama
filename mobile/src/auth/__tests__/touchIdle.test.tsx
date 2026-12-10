import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';

import type { LoginResponse } from '../../features/login/loginApi';
import { FakeVault } from '../dev/fakeVault';
import { MemoryDeviceIdentityStore } from '../deviceIdentity';
import { TOUCH_IDLE_CHECK_MS, TOUCH_IDLE_MS } from '../idle';
import { Session } from '../session';
import type { SessionApi } from '../sessionApi';
import { SessionProvider, useSession } from '../SessionProvider';
import { createSignedOutChannel } from '../signedOutChannel';

const USER = '66af8a0f-1830-42fc-90c3-b5864ac56033';

const login = {
  session_id: 'abbe778d-812f-4251-bc99-1934ee33aebb',
  access_token: 'chm_at_access0',
  access_expires_in: 900,
  refresh_token: 'chm_rt_refresh0',
  refresh_expires_in: 2592000,
  is_new_user: false,
  user: { id: USER },
  memberships: [],
} as unknown as LoginResponse;

function Probe() {
  const { state, completeLogin } = useSession();
  return (
    <>
      <Text testID="status">{state.status}</Text>
      <Pressable testID="sign-in" onPress={() => void completeLogin(login)} />
    </>
  );
}

async function setup() {
  jest.useFakeTimers();
  let now = 0;
  const clock = () => now;
  const session = new Session({
    vault: new FakeVault(),
    identity: new MemoryDeviceIdentityStore(),
    callRefresh: async () => ({ kind: 'network' }),
    callUnlock: async () => ({ kind: 'network' }),
    probe: async () => false,
    newInstallationId: () => '11111111-aaaa-4bbb-8ccc-000000000001',
    onSignedOut: () => undefined,
  });
  const sessionApi = {
    me: async () => ({ ok: false, status: 0, offline: true }),
    logout: async () => ({ ok: true, status: 204, data: null }),
    logoutAll: async () => ({ ok: true, status: 204, data: null }),
  } as unknown as SessionApi;
  await render(
    <SessionProvider
      session={session}
      sessionApi={sessionApi}
      signedOut={createSignedOutChannel()}
      clock={clock}
    >
      <Probe />
    </SessionProvider>,
  );
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
  });
  await fireEvent.press(screen.getByTestId('sign-in'));
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
  });
  expect(screen.getByTestId('status').props.children).toBe('signed_in');
  return {
    async advance(ms: number) {
      now += ms;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(TOUCH_IDLE_CHECK_MS);
      });
    },
    async touch() {
      await fireEvent(screen.getByTestId('session-root'), 'startShouldSetResponderCapture');
    },
    status: () => screen.getByTestId('status').props.children as string,
  };
}

afterEach(() => jest.useRealTimers());

describe('lock after 5 minutes without a touch while open', () => {
  it('locks once 5 minutes pass with no touch', async () => {
    const app = await setup();
    await app.advance(TOUCH_IDLE_MS - TOUCH_IDLE_CHECK_MS - 1);
    expect(app.status()).toBe('signed_in');
    await app.advance(TOUCH_IDLE_CHECK_MS + 1);
    expect(app.status()).toBe('locked');
  });

  it('any touch resets the timer', async () => {
    const app = await setup();
    await app.advance(4 * 60 * 1000);
    await app.touch();
    await app.advance(4 * 60 * 1000);
    expect(app.status()).toBe('signed_in');
    await app.advance(60 * 1000);
    expect(app.status()).toBe('locked');
  });

  it('the touch observer never takes the touch from what was pressed', async () => {
    await setup();
    const root = screen.getByTestId('session-root');
    expect(root.props.onStartShouldSetResponderCapture()).toBe(false);
    expect(root.props.onMoveShouldSetResponderCapture()).toBe(false);
  });
});

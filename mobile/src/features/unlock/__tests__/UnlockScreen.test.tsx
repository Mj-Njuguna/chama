import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { ApiError } from '../../../api/errors';
import type { OfflineUnlockOutcome, PinUnlockOutcome } from '../../../auth/session';
import { UnlockScreen } from '../UnlockScreen';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const refused = (code: ApiError['code'], extra: Partial<ApiError> = {}): PinUnlockOutcome => ({
  kind: 'refused',
  error: { kind: 'api', status: 400, code, ...extra },
});

async function renderScreen({
  online = true,
  pin = async (): Promise<PinUnlockOutcome> => ({ kind: 'ok' }),
  offline = async (): Promise<OfflineUnlockOutcome> => ({ kind: 'ok' }),
  backOnline = false,
} = {}) {
  const props = {
    backOnline,
    reachable: jest.fn(async () => online),
    unlockWithPin: jest.fn(pin),
    unlockOffline: jest.fn(offline),
    signInWithCode: jest.fn(async () => undefined),
  };
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <UnlockScreen {...props} />
    </SafeAreaProvider>,
  );
  return { props };
}

async function typePin(digits: string) {
  for (const d of digits) await fireEvent.press(screen.getByRole('button', { name: d }));
}

describe('UnlockScreen', () => {
  it('online: PIN entry, and never the phone screen lock', async () => {
    const { props } = await renderScreen();
    expect(await screen.findByTestId('unlock')).toBeTruthy();
    expect(screen.queryByTestId('unlock-use-screen-lock')).toBeNull();
    await typePin('275931');
    expect(props.unlockWithPin).toHaveBeenCalledWith('275931');
    expect(props.unlockOffline).not.toHaveBeenCalled();
  });

  it('offline on arrival: says so and offers the phone screen lock', async () => {
    const { props } = await renderScreen({ online: false });
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
    expect(screen.getByText(/need a connection and your PIN/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('unlock-use-screen-lock'));
    expect(props.unlockOffline).toHaveBeenCalledTimes(1);
  });

  it('a PIN try with no answer switches to the offline screen', async () => {
    await renderScreen({ pin: async () => ({ kind: 'offline' }) });
    await screen.findByTestId('unlock');
    await typePin('275931');
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
  });

  it('if the server answers when the screen lock is chosen, it goes back to the PIN', async () => {
    await renderScreen({ online: false, offline: async () => ({ kind: 'online' }) });
    await fireEvent.press(await screen.findByTestId('unlock-use-screen-lock'));
    expect(await screen.findByTestId('unlock')).toBeTruthy();
    expect(screen.queryByTestId('unlock-use-screen-lock')).toBeNull();
    expect(screen.getByText(/You are online/)).toBeTruthy();
  });

  it('a wrong PIN shows the tries left and keeps the keypad', async () => {
    await renderScreen({ pin: async () => refused('invalid_pin', { attemptsLeft: 3 }) });
    await screen.findByTestId('unlock');
    await typePin('802461');
    expect(screen.getByText(/Tries left before a pause: 3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '1' })).toBeTruthy();
  });

  it('a lockout says sensitive actions are locked too and offers "Sign in with a code"', async () => {
    const { props } = await renderScreen({
      pin: async () => refused('pin_locked', { status: 429, retryAfter: 900 }),
    });
    await screen.findByTestId('unlock');
    await typePin('802461');
    expect(screen.getByText(/Approvals, payments, exports and pledges are locked too/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '1' })).toBeNull(); // no keypad
    expect(screen.queryByTestId('unlock-use-screen-lock')).toBeNull(); // a lockout is not offline
    await fireEvent.press(screen.getByTestId('unlock-sign-in-with-code'));
    expect(props.signInWithCode).toHaveBeenCalled();
  });

  it('a server error is not offline: it stays on the PIN screen', async () => {
    await renderScreen({ pin: async () => refused('service_unavailable', { status: 503 }) });
    await screen.findByTestId('unlock');
    await typePin('275931');
    expect(screen.getByText('Something went wrong. Please try again.')).toBeTruthy();
    expect(screen.queryByTestId('unlock-offline')).toBeNull();
  });

  it('after an offline unlock, coming back online explains why the PIN is needed', async () => {
    await renderScreen({ backOnline: true });
    expect(await screen.findByText('You are back online. Enter your PIN to continue.')).toBeTruthy();
  });
});

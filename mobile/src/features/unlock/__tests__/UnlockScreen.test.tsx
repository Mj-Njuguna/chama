import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { ApiError } from '../../../api/errors';
import type { BiometricUnlockOutcome, OfflineUnlockOutcome, PinUnlockOutcome } from '../../../auth/session';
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

describe('UnlockScreen with biometrics on', () => {
  async function renderBio(answers: BiometricUnlockOutcome['kind'][], online = true) {
    const unlockWithBiometric = jest.fn(async (): Promise<BiometricUnlockOutcome> => ({
      kind: answers.shift() ?? 'ok',
    }));
    const props = {
      backOnline: false,
      reachable: jest.fn(async () => online),
      unlockWithPin: jest.fn(async (): Promise<PinUnlockOutcome> => ({ kind: 'ok' })),
      unlockOffline: jest.fn(async (): Promise<OfflineUnlockOutcome> => ({ kind: 'ok' })),
      signInWithCode: jest.fn(async () => undefined),
      biometricEnabled: async () => true,
      unlockWithBiometric,
    };
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <UnlockScreen {...props} />
      </SafeAreaProvider>,
    );
    return props;
  }

  it('tries biometrics first, once, on arrival', async () => {
    const props = await renderBio(['failed']);
    expect(await screen.findByTestId('unlock-biometric')).toBeTruthy();
    expect(props.unlockWithBiometric).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Not recognised. Tries left: 2.')).toBeTruthy();
    expect(props.reachable).not.toHaveBeenCalled();
  });

  it('after 3 failures or cancels, online: the PIN', async () => {
    const props = await renderBio(['failed', 'failed', 'failed']);
    await screen.findByTestId('unlock-biometric');
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    expect(await screen.findByTestId('unlock')).toBeTruthy();
    expect(screen.getByText('Fingerprint or face did not work. Enter your PIN instead.')).toBeTruthy();
    expect(props.unlockWithBiometric).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('unlock-use-screen-lock')).toBeNull();
  });

  it('after 3 failures, offline: the phone screen lock (offline only)', async () => {
    await renderBio(['failed', 'failed', 'failed'], false);
    await screen.findByTestId('unlock-biometric');
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
    expect(screen.getByTestId('unlock-use-screen-lock')).toBeTruthy();
  });

  it('an invalidated key says the setting was turned off and goes to the PIN', async () => {
    await renderBio(['invalidated']);
    expect(await screen.findByTestId('unlock')).toBeTruthy();
    expect(
      screen.getByText(/was turned off because the fingerprints or faces on this phone changed/),
    ).toBeTruthy();
  });
});

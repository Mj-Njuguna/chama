import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { ApiError } from '../../../api/errors';
import type { BiometricUnlockOutcome, PinUnlockOutcome } from '../../../auth/session';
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
} = {}) {
  const props = {
    reachable: jest.fn(async () => online),
    unlockWithPin: jest.fn(pin),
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
    expect(screen.queryByText(/screen lock/i)).toBeNull();
    await typePin('275931');
    expect(props.unlockWithPin).toHaveBeenCalledWith('275931');
  });

  it('offline on arrival: the PIN needs a connection; only "Try again", never the phone lock', async () => {
    const { props } = await renderScreen({ online: false });
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
    expect(screen.getByText('Your PIN needs an internet connection. Connect, then try again.')).toBeTruthy();
    expect(screen.queryByText(/screen lock/i)).toBeNull();
    expect(screen.queryByTestId('unlock-offline-biometric')).toBeNull();
    props.reachable.mockResolvedValue(true);
    await fireEvent.press(screen.getByTestId('unlock-offline-retry'));
    expect(await screen.findByTestId('unlock')).toBeTruthy();
  });

  it('a PIN try with no answer switches to the offline screen', async () => {
    await renderScreen({ pin: async () => ({ kind: 'offline' }) });
    await screen.findByTestId('unlock');
    await typePin('275931');
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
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
    expect(screen.queryByTestId('unlock-offline')).toBeNull(); // a lockout is not offline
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
});

describe('UnlockScreen with biometrics on', () => {
  async function renderBio(answers: BiometricUnlockOutcome['kind'][], online = true) {
    const unlockWithBiometric = jest.fn(async (): Promise<BiometricUnlockOutcome> => ({
      kind: answers.shift() ?? 'ok',
    }));
    const props = {
      reachable: jest.fn(async () => online),
      unlockWithPin: jest.fn(async (): Promise<PinUnlockOutcome> => ({ kind: 'ok' })),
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
    expect(screen.queryByText(/screen lock/i)).toBeNull();
  });

  it('after 3 failures, offline: says the PIN needs a connection; biometrics can be tried again', async () => {
    const props = await renderBio(['failed', 'failed', 'failed', 'ok'], false);
    await screen.findByTestId('unlock-biometric');
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    await fireEvent.press(screen.getByTestId('unlock-use-biometric'));
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
    expect(
      screen.getByText('Fingerprint or face did not work. Connect to the internet to unlock with your PIN.'),
    ).toBeTruthy();
    expect(screen.queryByText(/screen lock/i)).toBeNull();
    await fireEvent.press(screen.getByTestId('unlock-offline-biometric'));
    expect(props.unlockWithBiometric).toHaveBeenCalledTimes(4);
  });

  it('an invalidated key says why and asks for the PIN (D-M4-26)', async () => {
    await renderBio(['invalidated']);
    expect(await screen.findByTestId('unlock')).toBeTruthy();
    expect(
      screen.getByText(
        'The fingerprints or faces on this phone changed. For your safety, enter your PIN to continue.',
      ),
    ).toBeTruthy();
  });

  it('an invalidated key while offline offers no biometric button', async () => {
    await renderBio(['invalidated'], false);
    expect(await screen.findByTestId('unlock-offline')).toBeTruthy();
    expect(screen.queryByTestId('unlock-offline-biometric')).toBeNull();
  });
});

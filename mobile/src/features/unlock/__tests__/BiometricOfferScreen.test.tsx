import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { BiometricOffer } from '../../../auth/session';
import { BiometricOfferScreen } from '../BiometricOfferScreen';
import type { EnableBiometricResult } from '../useEnableBiometric';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

async function renderOffer(result: EnableBiometricResult, offer: BiometricOffer = 'new_pin') {
  const onDone = jest.fn();
  const turnOn = jest.fn(async () => result);
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <BiometricOfferScreen offer={offer} turnOn={turnOn} onDone={onDone} />
    </SafeAreaProvider>,
  );
  return { onDone, turnOn };
}

describe('BiometricOfferScreen (on by default)', () => {
  it('tells the user it is on, that the PIN is the fallback and where to turn it off', async () => {
    await renderOffer('ok');
    expect(screen.getByText('Fingerprint unlock is on')).toBeTruthy();
    expect(screen.getByText(/use your PIN/)).toBeTruthy();
    expect(screen.getByText(/turn this off in Profile/)).toBeTruthy();
    expect(screen.getByText(/still ask for your PIN/)).toBeTruthy();
  });

  it('continue: one biometric touch turns it on', async () => {
    const { onDone, turnOn } = await renderOffer('ok');
    await fireEvent.press(screen.getByRole('button', { name: /Continue/ }));
    expect(turnOn).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(false);
  });

  it('PIN prompt cancelled (returning sign-in): stays, no error', async () => {
    const { onDone } = await renderOffer('cancelled', 'sign_in');
    await fireEvent.press(screen.getByRole('button', { name: /Continue/ }));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByText(/was not turned on/)).toBeNull();
  });

  it('biometric read failed: says so and stays', async () => {
    const { onDone } = await renderOffer('failed');
    await fireEvent.press(screen.getByRole('button', { name: /Continue/ }));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText(/was not turned on/)).toBeTruthy();
  });

  it('use PIN only: done, setting off, no biometric read', async () => {
    const { onDone, turnOn } = await renderOffer('ok');
    await fireEvent.press(screen.getByRole('button', { name: 'Use PIN only' }));
    expect(onDone).toHaveBeenCalledWith(true);
    expect(turnOn).not.toHaveBeenCalled();
  });

  it('after the fingerprints changed: says why and offers to turn it on again', async () => {
    const { onDone } = await renderOffer('ok', 'changed');
    expect(screen.getByText(/fingerprints or faces on this phone changed/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Turn on again/ }));
    expect(onDone).toHaveBeenCalledWith(false);
  });
});

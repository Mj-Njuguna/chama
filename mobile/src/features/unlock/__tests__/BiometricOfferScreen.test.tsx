import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { BiometricOfferScreen } from '../BiometricOfferScreen';
import type { EnableBiometricResult } from '../useEnableBiometric';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

async function renderOffer(result: EnableBiometricResult) {
  const onDone = jest.fn();
  const turnOn = jest.fn(async () => result);
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <BiometricOfferScreen turnOn={turnOn} onDone={onDone} />
    </SafeAreaProvider>,
  );
  return { onDone, turnOn };
}

describe('BiometricOfferScreen', () => {
  it('says sensitive actions still need the PIN', async () => {
    await renderOffer('ok');
    expect(screen.getByText(/still ask for your PIN/)).toBeTruthy();
  });

  it('turned on: done', async () => {
    const { onDone } = await renderOffer('ok');
    await fireEvent.press(screen.getByRole('button', { name: /Turn on/ }));
    expect(onDone).toHaveBeenCalled();
  });

  it('PIN prompt cancelled: stays, no error', async () => {
    const { onDone } = await renderOffer('cancelled');
    await fireEvent.press(screen.getByRole('button', { name: /Turn on/ }));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByText(/was not turned on/)).toBeNull();
  });

  it('biometric read failed: says so', async () => {
    const { onDone } = await renderOffer('failed');
    await fireEvent.press(screen.getByRole('button', { name: /Turn on/ }));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByText(/was not turned on/)).toBeTruthy();
  });

  it('not now: done (never offered again)', async () => {
    const { onDone, turnOn } = await renderOffer('ok');
    await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
    expect(onDone).toHaveBeenCalled();
    expect(turnOn).not.toHaveBeenCalled();
  });
});

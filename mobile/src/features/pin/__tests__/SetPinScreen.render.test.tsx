import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { SetPinScreen } from '../SetPinScreen';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

it('shows the rejection after a mismatch', async () => {
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <SetPinScreen setPin={jest.fn()} runWithStepUp={jest.fn()} onDone={jest.fn()} />
    </SafeAreaProvider>,
  );
  for (const k of ['1', '2', '3', '4', '5', '6', '1', '2', '3', '4', '5', '7']) {
    await fireEvent.press(screen.getByRole('button', { name: k }));
  }
  expect(screen.getByText(/were different/)).toBeTruthy();
});

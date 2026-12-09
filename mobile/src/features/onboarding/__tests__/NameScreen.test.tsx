import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { AuthedResult } from '../../../auth/tokenManager';
import { NameScreen, nameProblem } from '../NameScreen';
import type { Me } from '../onboardingApi';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
const me = { user: { display_name: 'Wanjiku Kamau' } } as unknown as Me;

async function show(
  suggested: string | null,
  setName: (name: string) => Promise<AuthedResult<Me>> = async () => ({ ok: true, status: 200, data: me }),
) {
  const onMe = jest.fn();
  const spy = jest.fn(setName);
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <NameScreen suggested={suggested} setName={spy} onMe={onMe} />
    </SafeAreaProvider>,
  );
  return { onMe, setName: spy };
}

it('offers the roster name and saves it trimmed', async () => {
  const { onMe, setName } = await show('  Wanjiku Kamau ');
  expect(screen.getByTestId('name-input').props.value).toBe('  Wanjiku Kamau ');
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  expect(setName).toHaveBeenCalledWith('Wanjiku Kamau');
  expect(onMe).toHaveBeenCalledWith(me);
});

it('refuses an empty name without calling the server', async () => {
  const { setName } = await show(null);
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  expect(setName).not.toHaveBeenCalled();
  expect(screen.getByText('Enter your name.')).toBeTruthy();
});

it('shows the server refusing the name on the field', async () => {
  const { onMe } = await show(null, async () => ({
    ok: false,
    status: 400,
    error: { kind: 'api', status: 400, code: 'validation_error' },
  }));
  await fireEvent.changeText(screen.getByTestId('name-input'), 'Wanjiku');
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  expect(onMe).not.toHaveBeenCalled();
  expect(screen.getByText(/characters that cannot be used/)).toBeTruthy();
});

it('says when it needs a connection', async () => {
  await show('Wanjiku', async () => ({ ok: false, status: 0, offline: true }));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByTestId('name-message')).toHaveTextContent(/internet connection/);
});

describe('nameProblem', () => {
  it('follows the server rule: 1 to 50 characters after trimming', () => {
    expect(nameProblem('   ')).toBe('name.error.required');
    expect(nameProblem('a'.repeat(50))).toBeNull();
    expect(nameProblem(` ${'a'.repeat(50)} `)).toBeNull();
    expect(nameProblem('a'.repeat(51))).toBe('name.error.tooLong');
  });
});

import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { colors } from '../../theme';

import {
  AppHeader,
  Banner,
  Button,
  CodeField,
  Dialog,
  EmptyState,
  Keypad,
  ListRow,
  PhoneField,
  PinDots,
  Screen,
  Skeleton,
  TextField,
  Toggle,
} from '..';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

describe('Button', () => {
  it.each(['primary', 'secondary', 'quiet', 'destructive'] as const)('%s presses', async (variant) => {
    const onPress = jest.fn();
    await render(<Button label="Continue" variant={variant} onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('disabled: says so and ignores presses', async () => {
    const onPress = jest.fn();
    await render(<Button label="Continue" disabled onPress={onPress} />);
    const button = screen.getByRole('button', { name: 'Continue' });
    expect(button).toBeDisabled();
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('busy: keeps its name, shows a spinner and ignores presses', async () => {
    const onPress = jest.fn();
    await render(<Button label="Continue" busy onPress={onPress} testID="go" />);
    const button = screen.getByRole('button', { name: 'Continue' });
    expect(button).toBeBusy();
    expect(button).toBeDisabled();
    expect(screen.getByTestId('go-busy')).toBeTruthy();
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('fields', () => {
  it('shows the hint, then the error with an icon instead of it', async () => {
    const { rerender } = await render(
      <TextField label="Your name" value="" onChangeText={jest.fn()} hint="As on your ID" testID="f" />,
    );
    expect(screen.getByText('As on your ID')).toBeTruthy();
    await rerender(
      <TextField
        label="Your name"
        value=""
        onChangeText={jest.fn()}
        hint="As on your ID"
        error="Enter your name"
        testID="f"
      />,
    );
    expect(screen.queryByText('As on your ID')).toBeNull();
    expect(screen.getByText('Enter your name')).toBeTruthy();
    expect(screen.getByTestId('f').props.accessibilityHint).toBe('Enter your name');
  });

  it('phone field uses the phone keypad and passes typing through', async () => {
    const onChange = jest.fn();
    await render(<PhoneField label="Phone number" value="" onChangeText={onChange} testID="p" />);
    expect(screen.getByTestId('p').props.keyboardType).toBe('phone-pad');
    await fireEvent.changeText(screen.getByTestId('p'), '0712');
    expect(onChange).toHaveBeenCalledWith('0712');
  });

  it('code field draws one box per digit over a real input', async () => {
    const onChange = jest.fn();
    await render(<CodeField label="Code" value="42" onChangeText={onChange} testID="c" />);
    expect(screen.getByLabelText('Code').props.maxLength).toBe(6);
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('c'), '424242');
    expect(onChange).toHaveBeenCalledWith('424242');
  });
});

describe('PIN', () => {
  it('dots announce progress, never digits', async () => {
    await render(<PinDots count={2} total={6} label="2 of 6 digits entered" testID="dots" />);
    expect(screen.getByTestId('dots').props.accessibilityLabel).toBe('2 of 6 digits entered');
  });

  it('keypad sends digits and del', async () => {
    const onKey = jest.fn();
    await render(<Keypad onKey={onKey} />);
    await fireEvent.press(screen.getByRole('button', { name: '7' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(onKey.mock.calls).toEqual([['7'], ['del']]);
  });

  it('a disabled keypad ignores presses', async () => {
    const onKey = jest.fn();
    await render(<Keypad onKey={onKey} disabled />);
    await fireEvent.press(screen.getByRole('button', { name: '7' }));
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe('Banner', () => {
  it('errors are alerts with an icon, not colour alone', async () => {
    await render(<Banner tone="error" message="That code is wrong" testID="b" />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('b')).toHaveTextContent(/That code is wrong/);
    expect(screen.getByTestId('banner-icon-error', { includeHiddenElements: true })).toBeTruthy();
  });

  it.each(['info', 'success', 'warning', 'offline'] as const)('%s has its own icon', async (tone) => {
    await render(<Banner tone={tone} message="Note" />);
    expect(screen.getByTestId(`banner-icon-${tone}`, { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can carry an action', async () => {
    const onPress = jest.fn();
    await render(<Banner tone="offline" message="Offline" action={{ label: 'Try again', onPress }} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onPress).toHaveBeenCalled();
  });
});

describe('Dialog', () => {
  it('confirms and cancels', async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    await render(
      <Dialog
        visible
        title="Decline?"
        body="You can be invited again."
        confirmLabel="Decline"
        cancelLabel="Back"
        destructive
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole('header', { name: 'Decline?' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Decline' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onConfirm).toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('lists and states', () => {
  it('a pressable row is a button named by its title and subtitle', async () => {
    const onPress = jest.fn();
    await render(<ListRow title="Umoja Savers" subtitle="Chair" onPress={onPress} selected />);
    const row = screen.getByRole('button', { name: 'Umoja Savers, Chair' });
    expect(row).toBeSelected();
    await fireEvent.press(row);
    expect(onPress).toHaveBeenCalled();
  });

  it('empty state shows its words and action', async () => {
    const onPress = jest.fn();
    await render(
      <EmptyState icon="inbox" body="No invitations" action={{ label: 'Back', onPress }} testID="e" />,
    );
    expect(screen.getByTestId('e')).toHaveTextContent(/No invitations/);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(onPress).toHaveBeenCalled();
  });

  it('skeleton is announced by its label', async () => {
    await render(<Skeleton label="Loading…" />);
    expect(screen.getByLabelText('Loading…')).toBeTruthy();
  });

  it('screen renders its body and footer', async () => {
    await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <Screen testID="s" footer={<Button label="Next" onPress={jest.fn()} />}>
          <TextField label="Name" value="" onChangeText={jest.fn()} />
        </Screen>
      </SafeAreaProvider>,
    );
    expect(screen.getByTestId('s')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
  });
});

describe('AppHeader', () => {
  const props = {
    title: 'Umoja Savers',
    subtitle: 'Chair',
    titleLabel: 'Umoja Savers. Switch chama',
    onTitlePress: jest.fn(),
    initials: 'GW',
    onAvatarPress: jest.fn(),
  };

  it('shows the pending dot only when asked, and says it in words', async () => {
    const { rerender } = await render(<AppHeader {...props} avatarLabel="Profile, 1 invitation" dot />);
    expect(screen.getByTestId('pending-dot')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Profile, 1 invitation' })).toBeTruthy();
    await rerender(<AppHeader {...props} avatarLabel="Profile" dot={false} />);
    expect(screen.queryByTestId('pending-dot')).toBeNull();
  });

  it('opens the switcher and the profile', async () => {
    await render(<AppHeader {...props} avatarLabel="Profile" dot={false} />);
    await fireEvent.press(screen.getByTestId('open-switcher'));
    await fireEvent.press(screen.getByTestId('open-profile'));
    expect(props.onTitlePress).toHaveBeenCalled();
    expect(props.onAvatarPress).toHaveBeenCalled();
  });
});

describe('Toggle', () => {
  it('is named by its label, reports changes and uses the theme colours', async () => {
    const onValueChange = jest.fn();
    await render(<Toggle label="Remind me" value={false} onValueChange={onValueChange} testID="t" />);
    const toggle = screen.getByLabelText('Remind me');
    await fireEvent(toggle, 'valueChange', true);
    expect(onValueChange).toHaveBeenCalledWith(true);
    const { props } = screen.getByTestId('t');
    expect(props.thumbTintColor).toBe(colors.textPrimary);
    expect(props.onTintColor).toBe(colors.primary);
  });

  it('can be disabled', async () => {
    await render(<Toggle label="Remind me" value onValueChange={jest.fn()} disabled />);
    // The native switch takes `disabled` directly (no accessibilityState in the test renderer).
    expect(screen.getByLabelText('Remind me').props.disabled).toBe(true);
  });
});

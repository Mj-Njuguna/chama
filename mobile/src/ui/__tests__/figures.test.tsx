import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { uiPreferenceStorage } from '../../lib/uiPreferences';
import {
  CountBadge,
  FIGURE_PRIVACY_STORE_NAME,
  MiniFigure,
  MoneyHero,
  StatusPill,
  Timeline,
  useFigurePrivacy,
} from '..';

/** Settle the store as after start-up: the saved choice has been read. */
async function ready(hidden = false) {
  await act(async () => {
    useFigurePrivacy.setState({ hidden, ready: true });
  });
}

beforeEach(async () => {
  await uiPreferenceStorage.removeItem(FIGURE_PRIVACY_STORE_NAME);
  await ready(false);
});

describe('MoneyHero and the eye toggle (D-UI-07)', () => {
  it('shows the figure with a crossed-out eye that offers to hide it', async () => {
    await render(<MoneyHero label="My savings" value="KES 48,500" testID="hero" />);
    expect(screen.getByText('KES 48,500')).toBeTruthy();
    expect(screen.getByLabelText('My savings: KES 48,500')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide amounts' })).toBeTruthy();
  });

  it('hides: no digits on screen or for screen readers, and the eye offers to show', async () => {
    await render(
      <MoneyHero label="My savings" value="KES 48,500" testID="hero">
        <MiniFigure label="Loan balance" value="KES 36,000" icon="handshake" onPress={jest.fn()} />
      </MoneyHero>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Hide amounts' }));

    expect(screen.queryByText('KES 48,500')).toBeNull();
    expect(screen.queryByText('KES 36,000')).toBeNull();
    expect(screen.queryByLabelText(/48,500|36,000/)).toBeNull();
    expect(screen.getByLabelText('My savings: Amount hidden')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Loan balance: Amount hidden' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show amounts' })).toBeTruthy();
  });

  it('shows again on the second tap', async () => {
    await render(<MoneyHero label="My savings" value="KES 48,500" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Hide amounts' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Show amounts' }));
    expect(screen.getByText('KES 48,500')).toBeTruthy();
  });

  it('is one setting for the whole app: every hero follows it', async () => {
    await render(
      <>
        <MoneyHero label="My savings" value="KES 48,500" />
        <MoneyHero label="You can borrow up to" value="KES 109,500" />
      </>,
    );
    await fireEvent.press(screen.getAllByRole('button', { name: 'Hide amounts' })[0]!);
    expect(screen.queryByText(/KES \d/)).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Show amounts' })).toHaveLength(2);
  });

  it('keeps figures hidden until the saved choice has been read', async () => {
    await act(async () => {
      useFigurePrivacy.setState({ hidden: false, ready: false });
    });
    await render(<MoneyHero label="My savings" value="KES 48,500" />);
    expect(screen.queryByText('KES 48,500')).toBeNull();
  });

  it('remembers the choice on the phone and forgets it on reset (sign-out)', async () => {
    await act(async () => {
      useFigurePrivacy.getState().toggle();
    });
    expect(JSON.parse((await uiPreferenceStorage.getItem(FIGURE_PRIVACY_STORE_NAME)) ?? '{}')).toMatchObject({
      state: { hidden: true },
    });
    await act(async () => {
      useFigurePrivacy.getState().reset();
    });
    expect(useFigurePrivacy.getState().hidden).toBe(false);
  });
});

describe('status components', () => {
  it('StatusPill is named by its words', async () => {
    await render(<StatusPill tone="danger" label="Overdue" testID="p" />);
    expect(screen.getByLabelText('Overdue')).toBeTruthy();
  });

  it('CountBadge reads its label, not just the number', async () => {
    await render(<CountBadge count={2} label="2 loan approvals waiting" />);
    expect(screen.getByLabelText('2 loan approvals waiting')).toBeTruthy();
  });

  it('Timeline reads each step with its status in words', async () => {
    await render(
      <Timeline
        testID="tl"
        steps={[
          { key: 'submitted', title: 'Submitted', detail: 'Mon 1 Dec · You', status: 'done' },
          { key: 'review', title: 'Treasurer review', status: 'current' },
          { key: 'chair', title: 'Chair approval', status: 'pending' },
        ]}
      />,
    );
    expect(screen.getByLabelText('Submitted. Done. Mon 1 Dec · You')).toBeTruthy();
    expect(screen.getByLabelText('Treasurer review. In progress')).toBeTruthy();
    expect(screen.getByLabelText('Chair approval. Not reached yet')).toBeTruthy();
  });
});

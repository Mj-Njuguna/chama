import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { MessageKey } from '../../../i18n';
import type { MeMembership } from '../../chamas/chamaApi';
import { InvitationsScreen } from '../InvitationsScreen';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const umoja: MeMembership = {
  chama_id: 'c0a8b5c2-1111-4aaa-8bbb-000000000001',
  chama_name: 'Umoja Savers',
  role: 'member',
  status: 'invited',
};
const tujenge: MeMembership = {
  ...umoja,
  chama_id: 'c0a8b5c2-1111-4aaa-8bbb-000000000002',
  chama_name: 'Tujenge',
};

async function show(
  over: Partial<Parameters<typeof InvitationsScreen>[0]> = {},
  answers: { accept?: MessageKey | null; decline?: MessageKey | null } = {},
) {
  const accept = jest.fn(async () => answers.accept ?? null);
  const decline = jest.fn(async () => answers.decline ?? null);
  const onClose = jest.fn();
  const onRetry = jest.fn();
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <InvitationsScreen
        invites={[umoja, tujenge]}
        loading={false}
        loadFailed={null}
        onRetry={onRetry}
        actions={{ accept, decline }}
        onClose={onClose}
        closeLabel="invitations.later"
        {...over}
      />
    </SafeAreaProvider>,
  );
  return { accept, decline, onClose, onRetry };
}

it('lists each invitation with the chama and role', async () => {
  await show();
  expect(screen.getByText('Umoja Savers')).toBeTruthy();
  expect(screen.getByText('Tujenge')).toBeTruthy();
  expect(screen.getAllByText('Invited as Member')).toHaveLength(2);
});

it('joining shows the terms, keeps the M-Pesa prompt on by default and accepts', async () => {
  const { accept } = await show();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Join' })[0]!);
  expect(screen.getByRole('header', { name: 'Join Umoja Savers' })).toBeTruthy();
  expect(screen.getByText(/its officials can see them/)).toBeTruthy();
  expect(screen.getByTestId('invitation-stk').props.value).toBe(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Join Umoja Savers' }));
  expect(accept).toHaveBeenCalledWith(umoja.chama_id, true);
});

it('sends the M-Pesa prompt choice when turned off', async () => {
  const { accept } = await show();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Join' })[1]!);
  await fireEvent(screen.getByTestId('invitation-stk'), 'valueChange', false);
  await fireEvent.press(screen.getByRole('button', { name: 'Join Tujenge' }));
  expect(accept).toHaveBeenCalledWith(tujenge.chama_id, false);
});

it('declining asks first, then declines', async () => {
  const { decline } = await show();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Decline' })[0]!);
  expect(screen.getByRole('header', { name: 'Decline the invitation to Umoja Savers?' })).toBeTruthy();
  expect(decline).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Decline invitation' }));
  expect(decline).toHaveBeenCalledWith(umoja.chama_id);
});

it('says when an invitation was withdrawn and goes back to the list', async () => {
  await show({}, { accept: 'invitations.gone' });
  await fireEvent.press(screen.getAllByRole('button', { name: 'Join' })[0]!);
  await fireEvent.press(screen.getByRole('button', { name: 'Join Umoja Savers' }));
  expect(screen.getByTestId('invitations-message')).toHaveTextContent(/no longer available/);
  expect(screen.getByTestId('invitations')).toBeTruthy();
});

it('stays on the join step when offline', async () => {
  await show({}, { accept: 'common.needsConnection' });
  await fireEvent.press(screen.getAllByRole('button', { name: 'Join' })[0]!);
  await fireEvent.press(screen.getByRole('button', { name: 'Join Umoja Savers' }));
  expect(screen.getByTestId('invitation-join')).toBeTruthy();
  expect(screen.getByTestId('invitations-message')).toHaveTextContent(/internet connection/);
});

it('has an empty state', async () => {
  await show({ invites: [] });
  expect(screen.getByTestId('invitations-empty')).toBeTruthy();
});

it('has a loading state', async () => {
  await show({ invites: [], loading: true });
  expect(screen.getByLabelText('Loading…')).toBeTruthy();
});

it('has an error state with a retry', async () => {
  const { onRetry } = await show({ invites: [], loadFailed: 'common.offlineEmpty' });
  expect(screen.getByText(/You are offline/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalled();
});

it('"Not now" closes', async () => {
  const { onClose } = await show();
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  expect(onClose).toHaveBeenCalled();
});

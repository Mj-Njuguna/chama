import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { AuthedResult } from '../../../auth/tokenManager';
import { ConsentScreen, consentOutcome } from '../ConsentScreen';
import type { Me } from '../onboardingApi';

const metrics = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

const required = (over: Partial<{ policyVersion: string; firstTime: boolean }> = {}) => ({
  kind: 'required' as const,
  policyVersion: '2026-12-09',
  policyUrl: 'https://example.test/privacy',
  firstTime: true,
  ...over,
});

const me = { user: { display_name: null } } as unknown as Me;
const ok = (data: Me = me): AuthedResult<Me> => ({ ok: true, status: 200, data });
const conflict = (reason: string): AuthedResult<Me> =>
  ({
    ok: false,
    status: 409,
    error: { kind: 'api', status: 409, code: 'state_conflict', reason },
  }) as AuthedResult<Me>;

async function show(ui: ReactElement) {
  await render(<SafeAreaProvider initialMetrics={metrics}>{ui}</SafeAreaProvider>);
}

function props(over: Partial<Parameters<typeof ConsentScreen>[0]> = {}) {
  return {
    consent: required(),
    accept: jest.fn(async () => ok()),
    reloadMe: jest.fn(async () => ok()),
    onMe: jest.fn(),
    onDecline: jest.fn(async () => undefined),
    openUrl: jest.fn(async () => undefined),
    ...over,
  };
}

it('welcomes a new account and shows the version from the server', async () => {
  await show(<ConsentScreen {...props()} />);
  expect(screen.getByRole('header', { name: 'Welcome to Chama' })).toBeTruthy();
  expect(screen.getByTestId('consent-version')).toHaveTextContent('Policy version 2026-12-09');
});

it('says the policy changed for a returning user', async () => {
  await show(<ConsentScreen {...props({ consent: required({ firstTime: false }) })} />);
  expect(screen.getByRole('header', { name: 'Our privacy policy has changed' })).toBeTruthy();
});

it('accepts exactly the version it was given and moves on', async () => {
  const p = props();
  await show(<ConsentScreen {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'I agree' }));
  expect(p.accept).toHaveBeenCalledWith('2026-12-09');
  expect(p.onMe).toHaveBeenCalledWith(me);
});

it('re-reads /me and shows a notice when the policy changed meanwhile', async () => {
  const fresh = { user: {} } as unknown as Me;
  const p = props({
    accept: jest.fn(async () => conflict('policy_version_changed')),
    reloadMe: jest.fn(async () => ok(fresh)),
  });
  await show(<ConsentScreen {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'I agree' }));
  expect(p.reloadMe).toHaveBeenCalled();
  expect(p.onMe).toHaveBeenCalledWith(fresh);
  expect(screen.getByTestId('consent-message')).toHaveTextContent(/updated while you were reading/);
});

it('says when it needs a connection and stays on the screen', async () => {
  const p = props({ accept: jest.fn(async () => ({ ok: false, status: 0, offline: true }) as const) });
  await show(<ConsentScreen {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'I agree' }));
  expect(p.onMe).not.toHaveBeenCalled();
  expect(screen.getByTestId('consent-message')).toHaveTextContent(/internet connection/);
});

it('"Not now" signs out on this phone', async () => {
  const p = props();
  await show(<ConsentScreen {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
  expect(p.onDecline).toHaveBeenCalled();
  expect(p.accept).not.toHaveBeenCalled();
});

it('opens the policy link from the server', async () => {
  const p = props();
  await show(<ConsentScreen {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Read the full privacy policy' }));
  expect(p.openUrl).toHaveBeenCalledWith('https://example.test/privacy');
});

describe('consentOutcome', () => {
  it('maps every answer', () => {
    expect(consentOutcome(ok())).toBe('done');
    expect(consentOutcome(conflict('policy_version_changed'))).toBe('version_changed');
    expect(consentOutcome(conflict('something_else'))).toBe('consent.failed');
    expect(consentOutcome({ ok: false, status: 0, offline: true })).toBe('common.needsConnection');
    expect(consentOutcome({ ok: false, status: 0, signedOut: 'session_expired' })).toBe('consent.failed');
  });
});

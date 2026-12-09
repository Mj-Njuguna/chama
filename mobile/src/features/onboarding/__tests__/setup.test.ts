import type { Schemas } from '../../../api/client';
import { CHECKING, setupFromMe, setupStep, setupUnreadable } from '../setup';

type Me = Schemas['Me'];

const me = (over: Partial<Me> = {}, privacy: Partial<Me['privacy']> = {}): Me => ({
  user: { id: '66af8a0f-1830-42fc-90c3-b5864ac56033', phone: '+254712000001', display_name: 'Wanjiku' },
  session_id: 'abbe778d-812f-4251-bc99-1934ee33aebb',
  session_started_at: '2026-12-09T08:00:00Z',
  device_id: '11111111-aaaa-4bbb-8ccc-000000000001',
  active_chama_id: null,
  role: null,
  member_code: null,
  memberships: [],
  has_pin: true,
  permissions: [],
  privacy: {
    policy_version: '2026-12-09',
    policy_url: 'https://example.test/privacy',
    accepted_version: '2026-12-09',
    consent_required: false,
    ...privacy,
  },
  suggested_name: null,
  ...over,
});

describe('setupFromMe', () => {
  it('passes the version and link through exactly as the server sent them', () => {
    const setup = setupFromMe(me({}, { consent_required: true, accepted_version: null }));
    expect(setup.consent).toEqual({
      kind: 'required',
      policyVersion: '2026-12-09',
      policyUrl: 'https://example.test/privacy',
      firstTime: true,
    });
  });

  it('marks a changed policy as not first time', () => {
    const setup = setupFromMe(
      me({}, { consent_required: true, policy_version: '2027-03-01', accepted_version: '2026-12-09' }),
    );
    expect(setup.consent).toMatchObject({ kind: 'required', policyVersion: '2027-03-01', firstTime: false });
  });

  it('asks for a name when there is none, offering the roster name', () => {
    const setup = setupFromMe(
      me({ user: { id: 'x', phone: '+254712000001', display_name: null }, suggested_name: 'W. Kamau' }),
    );
    expect(setup.name).toEqual({ kind: 'missing', suggested: 'W. Kamau' });
  });
});

describe('setupStep', () => {
  const done = setupFromMe(me());

  it('goes consent, then name, then PIN, then the app', () => {
    const all = setupFromMe(
      me(
        { user: { id: 'x', phone: '+254712000001', display_name: null }, has_pin: false },
        { consent_required: true, accepted_version: null },
      ),
    );
    expect(setupStep(all)).toBe('consent');
    expect(setupStep({ ...all, consent: { kind: 'ok' } })).toBe('name');
    expect(setupStep({ ...all, consent: { kind: 'ok' }, name: { kind: 'set' } })).toBe('pin');
    expect(setupStep(done)).toBe('app');
  });

  it('a returning user with everything done goes straight to the app', () => {
    expect(setupStep(done)).toBe('app');
  });

  it('waits while /me is being read, and blocks nothing it could not read', () => {
    expect(setupStep(CHECKING)).toBe('loading');
    expect(setupStep(setupUnreadable(CHECKING))).toBe('app');
  });

  it('keeps what was already known when a later read fails', () => {
    const required = setupFromMe(me({}, { consent_required: true }));
    expect(setupUnreadable(required).consent.kind).toBe('required');
  });
});

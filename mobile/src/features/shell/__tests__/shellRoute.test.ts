import { initials } from '../SignedInApp';
import { shellRoute } from '../shellRoute';

const base = {
  overlay: 'none' as const,
  pendingInvites: 0,
  invitesSeen: false,
  activeChamas: 1,
  hasCurrent: true,
};

describe('shellRoute', () => {
  it('shows pending invitations first to someone with no chama', () => {
    expect(shellRoute({ ...base, pendingInvites: 1, activeChamas: 0, hasCurrent: false })).toBe(
      'invitations',
    );
  });

  it('shows pending invitations first to someone who already has chamas', () => {
    expect(shellRoute({ ...base, pendingInvites: 2 })).toBe('invitations');
  });

  it('after "Not now" (or the last one answered) continues to normal routing', () => {
    expect(shellRoute({ ...base, pendingInvites: 1, invitesSeen: true })).toBe('app');
    expect(
      shellRoute({ ...base, pendingInvites: 1, invitesSeen: true, activeChamas: 0, hasCurrent: false }),
    ).toBe('create');
  });

  it('keeps invitations reachable from the profile', () => {
    expect(shellRoute({ ...base, overlay: 'invitations', invitesSeen: true })).toBe('invitations');
    expect(shellRoute({ ...base, overlay: 'profile' })).toBe('profile');
  });

  it('without invitations: create, then pick, then the app', () => {
    expect(shellRoute({ ...base, activeChamas: 0, hasCurrent: false })).toBe('create');
    expect(shellRoute({ ...base, hasCurrent: false })).toBe('switcher');
    expect(shellRoute(base)).toBe('app');
  });
});

describe('initials', () => {
  it('takes up to two initials, or a neutral mark without a name', () => {
    expect(initials('Achieng Otieno Wanjiru')).toBe('AO');
    expect(initials('  wanjiku ')).toBe('W');
    expect(initials(null)).toBe('•');
    expect(initials('   ')).toBe('•');
  });
});

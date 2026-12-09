/** What the signed-in shell shows on top of the tabs. */
export type Overlay = 'none' | 'switcher' | 'create' | 'invitations' | 'profile' | 'changeName';

export type ShellRoute = 'invitations' | 'profile' | 'changeName' | 'create' | 'switcher' | 'app';

/**
 * Which screen the signed-in shell shows. Pending invitations come first after sign-in, before
 * "Start a chama" or the chama picker, whether or not the person already has chamas; once seen
 * (joined, declined or "Not now") they stay reachable from the profile.
 */
export function shellRoute({
  overlay,
  pendingInvites,
  invitesSeen,
  activeChamas,
  hasCurrent,
}: {
  overlay: Overlay;
  pendingInvites: number;
  invitesSeen: boolean;
  activeChamas: number;
  /** The server's active chama is one of the active memberships. */
  hasCurrent: boolean;
}): ShellRoute {
  if (overlay === 'invitations' || overlay === 'profile' || overlay === 'changeName') return overlay;
  if (pendingInvites > 0 && !invitesSeen) return 'invitations';
  if (overlay === 'create' || activeChamas === 0) return 'create';
  if (overlay === 'switcher' || !hasCurrent) return 'switcher';
  return 'app';
}

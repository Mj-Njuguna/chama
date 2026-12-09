import type { Schemas } from '../../api/client';

type Me = Schemas['Me'];

/** Privacy consent, from GET /me. `unknown`: /me could not be read (offline); nothing is blocked
 * here, and the server still refuses chama calls until consent is current. */
export type ConsentState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ok' }
  | { readonly kind: 'unknown' }
  | {
      readonly kind: 'required';
      /** Shown and sent back exactly as the server gave them; never a copy in the app. */
      readonly policyVersion: string;
      readonly policyUrl: string;
      /** Never accepted any version: welcome wording. Otherwise: "the policy changed". */
      readonly firstTime: boolean;
    };

/** The user's display name, from GET /me. */
export type NameState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'set' }
  | { readonly kind: 'unknown' }
  /** No name yet: ask once, with the roster name an official entered as the default. */
  | { readonly kind: 'missing'; readonly suggested: string | null };

export type PinState = 'checking' | 'set' | 'missing' | 'unknown';

export type Setup = { readonly consent: ConsentState; readonly name: NameState; readonly pin: PinState };

export const CHECKING: Setup = { consent: { kind: 'checking' }, name: { kind: 'checking' }, pin: 'checking' };

/** What GET /me says still has to be done. */
export function setupFromMe(me: Me): Setup {
  const { privacy } = me;
  return {
    consent: privacy.consent_required
      ? {
          kind: 'required',
          policyVersion: privacy.policy_version,
          policyUrl: privacy.policy_url,
          firstTime: privacy.accepted_version === null,
        }
      : { kind: 'ok' },
    name:
      me.user.display_name !== null && me.user.display_name.trim() !== ''
        ? { kind: 'set' }
        : { kind: 'missing', suggested: me.suggested_name },
    pin: me.has_pin ? 'set' : 'missing',
  };
}

/** /me could not be read: whatever was still being checked becomes unknown (not blocking). */
export function setupUnreadable(setup: Setup): Setup {
  return {
    consent: setup.consent.kind === 'checking' ? { kind: 'unknown' } : setup.consent,
    name: setup.name.kind === 'checking' ? { kind: 'unknown' } : setup.name,
    pin: setup.pin === 'checking' ? 'unknown' : setup.pin,
  };
}

export type SetupStep = 'loading' | 'consent' | 'name' | 'pin' | 'app';

/**
 * Which screen a signed-in user sees. The order is fixed: consent (nothing is processed for a
 * chama before it), then the name, then the PIN, then the app (invitations and chama routing).
 * Every step is decided from the server's answer, so setup resumes where it stopped.
 */
export function setupStep(setup: Setup): SetupStep {
  if (setup.consent.kind === 'checking') return 'loading';
  if (setup.consent.kind === 'required') return 'consent';
  if (setup.name.kind === 'checking') return 'loading';
  if (setup.name.kind === 'missing') return 'name';
  if (setup.pin === 'checking') return 'loading';
  if (setup.pin === 'missing') return 'pin';
  return 'app';
}

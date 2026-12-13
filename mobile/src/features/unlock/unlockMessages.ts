import type { ApiError } from '../../api/errors';
import { t } from '../../i18n';
import { formatWait } from '../login/messages';

export type UnlockErrorView = {
  readonly message: string;
  /** Seconds before another PIN try is allowed (the keypad stays disabled meanwhile). */
  readonly waitSeconds?: number;
  /** The PIN cannot open the app now: offer "Sign in with a code". */
  readonly needsCode?: boolean;
};

/**
 * Plain-language view of a refused POST /auth/unlock. Switches on `code` only. A server answer is
 * never "offline": a lockout, a 4xx or a 5xx keeps the PIN screen (not the offline screen).
 */
export function unlockErrorView(error: ApiError): UnlockErrorView {
  const wait = error.retryAfter;
  switch (error.code) {
    case 'invalid_pin':
      return {
        message:
          error.attemptsLeft === undefined
            ? t('stepUp.pin.invalid')
            : t('stepUp.pin.invalidLeft', { count: error.attemptsLeft }),
      };
    case 'pin_locked':
      // The PIN is shared with sensitive actions; after a lock the next PIN try needs a code.
      return wait === undefined
        ? { message: t('unlock.pin.lockedUnknown'), needsCode: true }
        : { message: t('unlock.pin.locked', { time: formatWait(wait) }), waitSeconds: wait, needsCode: true };
    case 'rate_limited':
      return wait === undefined
        ? { message: t('login.error.rate_limited_unknown') }
        : { message: t('stepUp.rateLimited', { time: formatWait(wait) }), waitSeconds: wait };
    case 'step_up_required':
      return { message: t('unlock.needsCode'), needsCode: true };
    case 'pin_not_set':
      return { message: t('unlock.noPin'), needsCode: true };
    default:
      return { message: t('unlock.failed') };
  }
}

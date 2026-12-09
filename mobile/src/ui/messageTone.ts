import type { MessageKey } from '../i18n';
import type { BannerTone } from './Feedback';

const OFFLINE: ReadonlySet<MessageKey> = new Set<MessageKey>([
  'common.needsConnection',
  'common.offline',
  'common.offlineEmpty',
  'login.error.offline',
]);

/** Being offline is a state, not an error: it gets the neutral offline banner. */
export function toneFor(key: MessageKey): BannerTone {
  return OFFLINE.has(key) ? 'offline' : 'error';
}

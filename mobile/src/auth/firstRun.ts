import { Platform, Settings } from 'react-native';

import type { KeyValueStore } from './keyValue';

/**
 * "This installation has started before." Stored where an uninstall deletes it, so the first
 * launch after a (re)install can wipe stale credentials that outlived the app.
 *
 * Why it matters: the iOS Keychain survives an uninstall, so a reinstalled app would otherwise
 * find the old refresh token and unlock key. On Android, secure-store data and its Keystore keys
 * are deleted with the app (and backups are off), so the marker can live beside them.
 */
export interface InstallMarker {
  isSet(): Promise<boolean>;
  set(): Promise<void>;
}

const KEY = 'chm.installed.v1';

/** iOS: NSUserDefaults through React Native's Settings (deleted with the app). */
export const userDefaultsMarker: InstallMarker = {
  async isSet() {
    return Settings.get(KEY) === 1;
  },
  async set() {
    Settings.set({ [KEY]: 1 });
  },
};

/** Android and tests: a key in the given store. */
export function keyValueMarker(store: KeyValueStore): InstallMarker {
  return {
    async isSet() {
      return (await store.get(KEY)) === '1';
    },
    set: () => store.set(KEY, '1'),
  };
}

export function platformInstallMarker(store: KeyValueStore): InstallMarker {
  return Platform.OS === 'ios' ? userDefaultsMarker : keyValueMarker(store);
}

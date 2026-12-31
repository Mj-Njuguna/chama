import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Storage for UI-only preferences: how the app is drawn on this phone (today only the eye
 * toggle, D-UI-07). Never figures, balances, tokens, PIN-gated data or anything about other
 * members; those either stay on the server or go through src/auth (secure store). Preferences are
 * reset on sign-out and removed with the app.
 */
export const uiPreferenceStorage = {
  getItem: (key: string): Promise<string | null> => AsyncStorage.getItem(key),
  setItem: (key: string, value: string): Promise<void> => AsyncStorage.setItem(key, value),
  removeItem: (key: string): Promise<void> => AsyncStorage.removeItem(key),
};

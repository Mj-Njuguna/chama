import type { ConfigContext, ExpoConfig } from 'expo/config';

// Public build-time config only (EXPO_PUBLIC_*). Never put secrets here: the bundle is public.
// Runtime values are read and validated in src/config, never in feature code.
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Chama',
  slug: 'chama',
  version: '0.1.0',
  scheme: 'chama',
  orientation: 'portrait',
  icon: './assets/icon.png',
  ios: { bundleIdentifier: 'app.chama.mobile' },
  android: {
    package: 'app.chama.mobile',
    // No Google Drive / device-transfer backup of app data: secure-store ciphertext and
    // preferences must never be restored onto another install.
    allowBackup: false,
    // Placeholder mark on Graphite (brand.graphite in src/theme/colors.ts). Replace the
    // assets with the real logo when it exists.
    adaptiveIcon: {
      backgroundColor: '#24272C',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    'expo-router',
    './plugins/withCleartextPolicy',
    // Android 12+ device-to-device transfer ignores allowBackup; exclude all app data.
    './plugins/withDataExtractionRules',
    // Launch screen on Graphite with the placeholder mark (no extra dependency).
    './plugins/withBrandSplash',
    // Blank app-switcher preview (Android 13+ API; FLAG_SECURE while paused before that).
    './plugins/withSecureRecents',
    ['expo-local-authentication', { faceIDPermission: 'Allow Chama to use Face ID to unlock the app.' }],
  ],
  experiments: { typedRoutes: true },
});

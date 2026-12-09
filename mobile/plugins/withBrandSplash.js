/**
 * Config plugin: the Android launch screen uses the brand (no extra dependency).
 *
 * The template's launch theme uses @drawable/splashscreen_logo as the whole window background
 * (stretched). This writes a layer-list instead: Graphite, with the placeholder mark
 * (assets/splash-icon.png, 288 px = 96 dp at xxhdpi) centred and unscaled, and gives Android 12+
 * the same background for its system splash. Colours mirror src/theme/colors.ts.
 * A full splash (expo-splash-screen) needs a new dependency and the owner's approval.
 */
const fs = require('fs');
const path = require('path');
const { withAndroidColors, withAndroidStyles, withDangerousMod } = require('expo/config-plugins');

const GRAPHITE = '#24272C';
const EMBER = '#A8211B';
const LAYERS = `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/splashscreen_background"/>
  <item><bitmap android:gravity="center" android:src="@drawable/splash_brand_logo"/></item>
</layer-list>
`;

function setColor(colors, name, value) {
  const list = colors.resources.color ?? [];
  const found = list.find((c) => c.$.name === name);
  if (found) found._ = value;
  else list.push({ $: { name }, _: value });
  colors.resources.color = list;
}

function setItem(style, name, value) {
  const items = style.item ?? [];
  const found = items.find((i) => i.$.name === name);
  if (found) found._ = value;
  else items.push({ $: { name }, _: value });
  style.item = items;
}

module.exports = function withBrandSplash(config) {
  config = withAndroidColors(config, (mod) => {
    setColor(mod.modResults, 'splashscreen_background', GRAPHITE);
    setColor(mod.modResults, 'colorPrimary', EMBER);
    return mod;
  });
  config = withAndroidStyles(config, (mod) => {
    const splash = mod.modResults.resources.style?.find((s) => s.$.name === 'Theme.App.SplashScreen');
    if (splash === undefined) {
      throw new Error('withBrandSplash: styles.xml has no Theme.App.SplashScreen');
    }
    setItem(splash, 'android:windowBackground', '@drawable/splash_brand');
    setItem(splash, 'android:windowSplashScreenBackground', '@color/splashscreen_background');
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    (mod) => {
      const source = path.join(mod.modRequest.projectRoot, 'assets', 'splash-icon.png');
      const res = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res');
      fs.mkdirSync(path.join(res, 'drawable-xxhdpi'), { recursive: true });
      fs.copyFileSync(source, path.join(res, 'drawable-xxhdpi', 'splash_brand_logo.png'));
      fs.mkdirSync(path.join(res, 'drawable'), { recursive: true });
      fs.writeFileSync(path.join(res, 'drawable', 'splash_brand.xml'), LAYERS);
      return mod;
    },
  ]);
};

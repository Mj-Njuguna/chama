/**
 * Config plugin: blank the app-switcher (recents) preview on Android.
 *
 * - Android 13+ (API 33): Activity.setRecentsScreenshotEnabled(false): the system shows a blank
 *   card instead of a screenshot. In-app screenshots keep working.
 * - Older Android: FLAG_SECURE is set while the activity is paused (when the recents snapshot
 *   is taken) and cleared on resume, so in-app screenshots still work while the app is open.
 *
 * iOS has no equivalent flag; the app covers itself while inactive (src/ui/PrivacyCover.tsx).
 */
const { withMainActivity } = require('expo/config-plugins');

const MARK = '// chama: secure recents';

function addImport(src, line) {
  return src.includes(line) ? src : src.replace(/^(package .+\n)/m, `$1\n${line}`);
}

module.exports = function withSecureRecents(config) {
  return withMainActivity(config, (mod) => {
    if (mod.modResults.language !== 'kt') {
      throw new Error('withSecureRecents: MainActivity must be Kotlin');
    }
    let src = mod.modResults.contents;
    if (src.includes(MARK)) return mod;
    src = addImport(src, 'import android.view.WindowManager');
    src = addImport(src, 'import android.os.Build');
    const onCreate = /super\.onCreate\((null|savedInstanceState)\)\n/;
    if (!onCreate.test(src)) throw new Error('withSecureRecents: no super.onCreate in MainActivity');
    src = src.replace(
      onCreate,
      (call) =>
        `${call}    ${MARK}\n` + '    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)\n',
    );
    const lastBrace = src.lastIndexOf('}');
    src =
      src.slice(0, lastBrace) +
      `
  ${MARK}: before API 33, hide the recents snapshot with FLAG_SECURE while paused.
  override fun onPause() {
    if (Build.VERSION.SDK_INT < 33) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    if (Build.VERSION.SDK_INT < 33) window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
  }
` +
      src.slice(lastBrace);
    mod.modResults.contents = src;
    return mod;
  });
};

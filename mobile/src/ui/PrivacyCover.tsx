import { useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';

import { t } from '../i18n';
import { colors } from '../theme';
import { Wordmark } from './Layout';

/**
 * iOS: covers the app while it is not active, so the app-switcher snapshot shows the brand
 * instead of chama records. (Android blanks its recents card natively: plugins/withSecureRecents.)
 */
export function PrivacyCover() {
  const [covered, setCovered] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const subscription = AppState.addEventListener('change', (next) => setCovered(next !== 'active'));
    return () => subscription.remove();
  }, []);

  if (!covered) return null;
  return (
    <View style={styles.cover} pointerEvents="none" testID="privacy-cover">
      <Wordmark label={t('app.name')} />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

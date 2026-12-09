import { Linking } from 'react-native';

import { t } from '../../i18n';
import { Button, Heading, HeroIcon, Screen, Text } from '../../ui';

/** S2, no screen lock: the app is blocked until the device has one. */
export function NoScreenLockScreen({ onRetry }: { onRetry: () => Promise<void> }) {
  return (
    <Screen
      testID="no-screen-lock"
      centered
      footer={
        <>
          <Button label={t('lock.openSettings')} onPress={() => void Linking.openSettings()} />
          <Button variant="quiet" label={t('lock.retry')} onPress={() => void onRetry()} />
        </>
      }
    >
      <HeroIcon name="phonelink-lock" />
      <Heading level="display">{t('lock.noScreenLock.title')}</Heading>
      <Text>{t('lock.noScreenLock')}</Text>
    </Screen>
  );
}

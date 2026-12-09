import { useEffect, useRef, useState } from 'react';

import { t } from '../../i18n';
import { Button, Heading, HeroIcon, Screen, Text } from '../../ui';

/**
 * S2 Unlock. Shows the system prompt (biometrics or screen lock) once on arrival; after a cancel
 * the app stays here, locked, with a button to try again. Never renders signed-in content.
 */
export function UnlockScreen({ cancelled, onUnlock }: { cancelled: boolean; onUnlock: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const prompted = useRef(false);

  async function unlock(): Promise<void> {
    setBusy(true);
    try {
      await onUnlock();
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (prompted.current || cancelled) return;
    prompted.current = true;
    void unlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prompt once on arrival only
  }, []);

  return (
    <Screen
      testID="unlock"
      centered
      footer={<Button label={t('unlock.button')} busy={busy} onPress={() => void unlock()} />}
    >
      <HeroIcon name="lock-outline" />
      <Heading level="display">{t('unlock.title')}</Heading>
      <Text tone="secondary">{t(cancelled ? 'unlock.cancelled' : 'unlock.explain')}</Text>
    </Screen>
  );
}

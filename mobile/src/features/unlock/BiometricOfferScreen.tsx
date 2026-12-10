import { useState } from 'react';

import { t } from '../../i18n';
import { Banner, Button, Heading, HeroIcon, Screen, Text } from '../../ui';
import { type EnableBiometricResult, useEnableBiometric } from './useEnableBiometric';

/**
 * Shown once after the PIN is set, only where strong biometrics are enrolled. "Turn on" asks for
 * the PIN (checked by the server) and one biometric read; "Not now" ends the offer for good.
 */
export function BiometricOfferScreen({
  turnOn,
  onDone,
}: {
  turnOn: () => Promise<EnableBiometricResult>;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function accept(): Promise<void> {
    setBusy(true);
    try {
      const result = await turnOn();
      if (result === 'ok') onDone();
      else if (result !== 'cancelled') setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen
      testID="biometric-offer"
      centered
      footer={
        <>
          <Button
            label={t('biometric.offer.turnOn')}
            icon="fingerprint"
            busy={busy}
            onPress={() => void accept()}
          />
          <Button variant="quiet" label={t('biometric.offer.notNow')} disabled={busy} onPress={onDone} />
        </>
      }
    >
      <HeroIcon name="fingerprint" />
      <Heading level="display">{t('biometric.offer.title')}</Heading>
      <Text tone="secondary">{t('biometric.offer.body')}</Text>
      {failed ? <Banner tone="error" message={t('biometric.failed')} /> : null}
    </Screen>
  );
}

/** The offer wired to the real PIN prompt and key. */
export function BiometricOffer({ onDone }: { onDone: () => void }) {
  const turnOn = useEnableBiometric();
  return <BiometricOfferScreen turnOn={turnOn} onDone={onDone} />;
}

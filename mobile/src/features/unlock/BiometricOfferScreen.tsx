import { useState } from 'react';

import type { BiometricOffer as Offer } from '../../auth/session';
import { t } from '../../i18n';
import { Banner, Button, Heading, HeroIcon, Screen, Text } from '../../ui';
import { type EnableBiometricResult, useEnableBiometric } from './useEnableBiometric';

/**
 * Biometrics on by default (D-M4-23): shown once setup is done after a code sign-in, only where
 * strong biometrics are enrolled. It tells the user fingerprint unlock is on; "Continue" makes
 * the key with one biometric touch, "Use PIN only" turns it off. After the fingerprints or faces
 * changed (D-M4-26) it says why and offers to turn it on again.
 */
export function BiometricOfferScreen({
  offer,
  turnOn,
  onDone,
}: {
  offer: Offer;
  turnOn: () => Promise<EnableBiometricResult>;
  /** `pinOnly`: the user chose the PIN only (the setting stays off). */
  onDone: (pinOnly: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const changed = offer === 'changed';

  async function accept(): Promise<void> {
    setBusy(true);
    try {
      const result = await turnOn();
      if (result === 'ok') onDone(false);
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
            label={t(changed ? 'biometric.changed.turnOn' : 'biometric.on.continue')}
            icon="fingerprint"
            busy={busy}
            onPress={() => void accept()}
          />
          <Button
            variant="quiet"
            label={t('biometric.on.pinOnly')}
            disabled={busy}
            onPress={() => onDone(true)}
          />
        </>
      }
    >
      <HeroIcon name="fingerprint" />
      <Heading level="display">{t(changed ? 'biometric.changed.title' : 'biometric.on.title')}</Heading>
      <Text tone="secondary">{t(changed ? 'biometric.changed.body' : 'biometric.on.body')}</Text>
      {failed ? <Banner tone="error" message={t('biometric.failed')} /> : null}
    </Screen>
  );
}

/** The screen wired to the real key; the PIN is asked first only after a returning sign-in. */
export function BiometricOffer({ offer, onDone }: { offer: Offer; onDone: (pinOnly: boolean) => void }) {
  const enable = useEnableBiometric();
  return <BiometricOfferScreen offer={offer} turnOn={() => enable(offer === 'sign_in')} onDone={onDone} />;
}

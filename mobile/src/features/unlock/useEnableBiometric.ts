import { useCallback } from 'react';

import { useSession } from '../../auth/SessionProvider';
import { useConfirmPin } from '../../auth/StepUpProvider';
import { t } from '../../i18n';

export type EnableBiometricResult = 'ok' | 'failed' | 'unavailable' | 'cancelled';

/**
 * Turning biometric unlock on: one successful biometric read of a new key, after the PIN
 * checked by the server (POST /auth/step-up/pin, shared lockout) when `askPin` is set.
 *
 * `askPin` is false only where the server has just accepted this user's PIN in this session:
 * right after the PIN was created, or right after a PIN unlock (see BiometricOffer). Profile and
 * a returning code sign-in always ask for it.
 */
export function useEnableBiometric(): (askPin: boolean) => Promise<EnableBiometricResult> {
  const { session } = useSession();
  const confirmPin = useConfirmPin();
  return useCallback(
    async (askPin) => {
      if (askPin && (await confirmPin('biometric.confirmPin')) !== 'verified') return 'cancelled';
      return session.enableBiometric(t('unlock.biometric.prompt'));
    },
    [confirmPin, session],
  );
}

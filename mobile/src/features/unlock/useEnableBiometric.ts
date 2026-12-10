import { useCallback } from 'react';

import { useSession } from '../../auth/SessionProvider';
import { useConfirmPin } from '../../auth/StepUpProvider';
import { t } from '../../i18n';

export type EnableBiometricResult = 'ok' | 'failed' | 'unavailable' | 'cancelled';

/**
 * Turning biometric unlock on needs BOTH the PIN, checked by the server
 * (POST /auth/step-up/pin, shared lockout), and one successful biometric read of the new key.
 */
export function useEnableBiometric(): () => Promise<EnableBiometricResult> {
  const { session } = useSession();
  const confirmPin = useConfirmPin();
  return useCallback(async () => {
    if ((await confirmPin('biometric.confirmPin')) !== 'verified') return 'cancelled';
    return session.enableBiometric(t('unlock.biometric.prompt'));
  }, [confirmPin, session]);
}

import { useCallback, useEffect, useState } from 'react';

import { useSession } from '../../auth/SessionProvider';
import { t } from '../../i18n';
import { useEnableBiometric } from '../unlock/useEnableBiometric';

export type BiometricSetting = {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onChange: (on: boolean) => void;
};

/**
 * The profile switch. `null` when the device has no strong biometrics (no opt-in is shown).
 * On: the server-checked PIN plus one biometric read. Off: the key is deleted.
 */
export function useBiometricSetting(): BiometricSetting | null {
  const { session } = useSession();
  const enable = useEnableBiometric();
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([session.biometricAvailable(), session.biometricEnabled()]).then(([a, e]) => {
      if (!live) return;
      setAvailable(a || e); // keep the switch visible to turn it off
      setEnabled(e);
    });
    return () => {
      live = false;
    };
  }, [session]);

  const onChange = useCallback(
    (on: boolean) => {
      setBusy(true);
      setError(null);
      void (async () => {
        try {
          if (on) {
            const result = await enable(true);
            setEnabled(result === 'ok');
            if (result === 'failed' || result === 'unavailable') setError(t('biometric.failed'));
          } else {
            await session.disableBiometric();
            setEnabled(false);
          }
        } finally {
          setBusy(false);
        }
      })();
    },
    [enable, session],
  );

  return available ? { enabled, busy, error, onChange } : null;
}

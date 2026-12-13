import { useCallback } from 'react';

import { useAppServices } from '../src/auth/AppServicesContext';
import { useSession } from '../src/auth/SessionProvider';
import { useStepUp } from '../src/auth/StepUpProvider';
import { signedOutMessageKey } from '../src/auth/signedOut';
import type { AuthedCall } from '../src/auth/tokenManager';
import { LoginFlow } from '../src/features/login/LoginFlow';
import { ConsentScreen } from '../src/features/onboarding/ConsentScreen';
import { NameScreen } from '../src/features/onboarding/NameScreen';
import { setupStep } from '../src/features/onboarding/setup';
import { SetPinScreen } from '../src/features/pin/SetPinScreen';
import { SignedInApp } from '../src/features/shell/SignedInApp';
import { BiometricOffer } from '../src/features/unlock/BiometricOfferScreen';
import { UnlockScreen } from '../src/features/unlock/UnlockScreen';
import { t } from '../src/i18n';
import { Loading } from '../src/ui';

/** Renders exactly one screen per auth state; signed-in content only in `signed_in`. */
export default function Index() {
  const {
    state,
    session,
    completeLogin,
    unlockWithPin,
    reachable,
    signInWithCode,
    unlockWithBiometric,
    offerBiometric,
    finishBiometricOffer,
    logout,
    pinSet,
    applyMe,
  } = useSession();
  const { loginApi, devReadCode, chamaApi, m2Api, loansApi, stepUpApi, sessionApi, onboardingApi } =
    useAppServices();
  const runWithStepUp = useStepUp();
  const callAuthed = useCallback(<T,>(call: AuthedCall<T>) => session.tokens.callAuthed(call), [session]);

  switch (state.status) {
    case 'starting':
      return <Loading label={t('common.checking')} />;
    case 'locked':
      return (
        <UnlockScreen
          reachable={reachable}
          unlockWithPin={unlockWithPin}
          signInWithCode={signInWithCode}
          biometricEnabled={() => session.biometricEnabled()}
          unlockWithBiometric={unlockWithBiometric}
        />
      );
    case 'signed_in': {
      // First-time setup, in order: privacy consent, name, server PIN (features/onboarding/setup).
      const { setup } = state;
      switch (setupStep(setup)) {
        case 'loading':
          return <Loading label={t('common.checking')} />;
        case 'consent':
          if (setup.consent.kind !== 'required') return null;
          return (
            <ConsentScreen
              consent={setup.consent}
              accept={(version) => callAuthed(onboardingApi.acceptConsent(version))}
              reloadMe={() => callAuthed(sessionApi.me)}
              onMe={applyMe}
              onDecline={() => logout('this_device')}
            />
          );
        case 'name':
          return (
            <NameScreen
              suggested={setup.name.kind === 'missing' ? setup.name.suggested : null}
              setName={(name) => callAuthed(onboardingApi.setName(name))}
              onMe={applyMe}
            />
          );
        case 'pin':
          return <SetPinScreen setPin={stepUpApi.setPin} runWithStepUp={runWithStepUp} onDone={pinSet} />;
        case 'app':
          break;
      }
      // Biometrics on by default once setup is done, where strong biometrics are enrolled.
      if (offerBiometric !== null) {
        return (
          <BiometricOffer offer={offerBiometric} onDone={(pinOnly) => void finishBiometricOffer(pinOnly)} />
        );
      }
      return (
        <SignedInApp
          api={chamaApi}
          m2={m2Api}
          loans={loansApi}
          callAuthed={callAuthed}
          runWithStepUp={runWithStepUp}
          onLogout={logout}
          setName={(name) => callAuthed(onboardingApi.setName(name))}
        />
      );
    }
    case 'signed_out': {
      const noticeKey = state.reason === null ? null : signedOutMessageKey(state.reason);
      return (
        <LoginFlow
          api={loginApi}
          installationId={() => session.installationId()}
          completeLogin={completeLogin}
          {...(noticeKey === null ? {} : { notice: t(noticeKey) })}
          {...(devReadCode === undefined ? {} : { devReadCode })}
        />
      );
    }
  }
}

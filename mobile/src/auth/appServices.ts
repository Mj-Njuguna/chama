import { createApiClient } from '../api/client';
import { createM2Client } from '../api/m2Client';
import { AuthedRequestScope, scopedFetch } from '../api/requestScope';
import { type ChamaApi, createChamaApi } from '../features/chamas/chamaApi';
import { createLoansApi, type LoansApi } from '../features/loans/api';
import { createLoginApi, type LoginApi } from '../features/login/loginApi';
import { createM2Api, type M2Api } from '../features/m2/m2Api';
import { createOnboardingApi, type OnboardingApi } from '../features/onboarding/onboardingApi';
import { type ConsentChannel, createConsentChannel } from './consentChannel';
import { createDeviceStorage, type DeviceStorage } from './createVault';
import type { MonotonicClock } from './monotonicClock';
import { newInstallationId } from './newInstallationId';
import { makeRefreshCall } from './refreshCall';
import { Session } from './session';
import { createSessionApi, type SessionApi } from './sessionApi';
import { createSignedOutChannel, type SignedOutChannel } from './signedOutChannel';
import { createStepUpApi, type StepUpApi } from './stepUpApi';
import { makeReachabilityProbe, makeUnlockCall } from './unlockApi';

export type AppServices = {
  readonly session: Session;
  readonly signedOut: SignedOutChannel;
  /** Fires when any authenticated call is refused with `consent_required`. */
  readonly consentRequired: ConsentChannel;
  readonly loginApi: LoginApi;
  readonly onboardingApi: OnboardingApi;
  readonly sessionApi: SessionApi;
  readonly stepUpApi: StepUpApi;
  readonly chamaApi: ChamaApi;
  /** Phase-2 calls (payments, cycles, ledger views, waivers, feed). */
  readonly m2Api: M2Api;
  /** Phase-3 lending calls (DRAFT contract until the schema has them). */
  readonly loansApi: LoansApi;
  /** Idle re-lock clock (monotonic). */
  readonly clock: MonotonicClock;
  /** Development builds only (fake OTP outbox). */
  readonly devReadCode?: (phoneE164: string) => Promise<string | null>;
  /** Development builds only: the newest step-up code for the signed-in user's own number. */
  readonly devReadStepUpCode?: () => Promise<string | null>;
};

/** Composition root. `storage` is injectable for tests. */
export function createAppServices(
  apiBaseUrl: string,
  storage: DeviceStorage = createDeviceStorage(),
): AppServices {
  // Every authenticated request is cancelled when the app locks or the session ends.
  const requests = new AuthedRequestScope();
  const fetchImpl = scopedFetch(requests, (input, init) => fetch(input, init));
  const client = createApiClient(apiBaseUrl, fetchImpl);
  const signedOut = createSignedOutChannel();
  const consentRequired = createConsentChannel();
  const { vault, identity, clock, installMarker, biometric } = storage;
  const session = new Session({
    vault,
    identity,
    callRefresh: makeRefreshCall(client),
    callUnlock: makeUnlockCall(client),
    probe: makeReachabilityProbe(apiBaseUrl),
    requests,
    installMarker,
    biometric,
    newInstallationId: () => newInstallationId(),
    onSignedOut: signedOut.emit,
    onConsentRequired: consentRequired.emit,
  });
  const sessionApi = createSessionApi(client);
  const services: AppServices = {
    session,
    signedOut,
    consentRequired,
    loginApi: createLoginApi(client),
    onboardingApi: createOnboardingApi(client),
    sessionApi,
    stepUpApi: createStepUpApi(client),
    chamaApi: createChamaApi(client),
    m2Api: createM2Api(createM2Client(apiBaseUrl, fetchImpl)),
    loansApi: createLoansApi(createM2Client(apiBaseUrl, fetchImpl)),
    clock,
  };
  if (__DEV__) {
    // Dev-only: removed from release bundles with the `__DEV__` branch.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readOutboxCode } = require('../dev/otpOutbox') as typeof import('../dev/otpOutbox');
    // Dev-only sample loans until the backend serves /chama/loans (opt-in, git-ignored env file).
    const loansApi =
      process.env.EXPO_PUBLIC_DEV_LOAN_FIXTURES === '1'
        ? // eslint-disable-next-line @typescript-eslint/no-require-imports
          (require('../dev/loanFixtures') as typeof import('../dev/loanFixtures')).createFixtureLoansApi()
        : services.loansApi;
    return {
      ...services,
      loansApi,
      devReadCode: (phone) => readOutboxCode(apiBaseUrl, phone),
      devReadStepUpCode: async () => {
        // The phone stays inside this dev-only helper; screens never see it.
        const me = await session.tokens.callAuthed(sessionApi.me);
        return me.ok ? readOutboxCode(apiBaseUrl, me.data.user.phone) : null;
      },
    };
  }
  return services;
}

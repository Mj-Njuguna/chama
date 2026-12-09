import type { ApiClient, Schemas } from '../../api/client';
import { bearer, runCall } from '../../auth/apiCall';
import type { AuthedCall } from '../../auth/tokenManager';

export type Me = Schemas['Me'];

/** First-time setup calls. Both answer with the updated GET /me body. */
export type OnboardingApi = {
  /** Accept the privacy policy version the user was shown (from GET /me, never a copy). */
  readonly acceptConsent: (policyVersion: string) => AuthedCall<Me>;
  /** Set the user's own display name; the server trims and checks it (1 to 50 characters). */
  readonly setName: (displayName: string) => AuthedCall<Me>;
};

export function createOnboardingApi(client: ApiClient): OnboardingApi {
  return {
    acceptConsent: (policyVersion) => (token) =>
      runCall(() =>
        client.POST('/api/v1/me/consent', {
          headers: bearer(token),
          body: { policy_version: policyVersion },
        }),
      ),
    setName: (displayName) => (token) =>
      runCall(() =>
        client.PATCH('/api/v1/me', { headers: bearer(token), body: { display_name: displayName } }),
      ),
  };
}

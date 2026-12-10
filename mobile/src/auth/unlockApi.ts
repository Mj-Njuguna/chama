import type { ApiClient, Schemas } from '../api/client';
import { type ApiError, toApiError } from '../api/errors';
import { withTimeout } from '../api/requestScope';

/** How long an unlock or reachability check may take before the app treats it as offline. */
export const UNLOCK_TIMEOUT_MS = 12_000;
export const PROBE_TIMEOUT_MS = 6_000;

/** The raw outcome of POST /auth/unlock. `network`: no HTTP answer (failed or timed out). */
export type UnlockCallResult =
  | { readonly kind: 'ok'; readonly pair: Schemas['TokenPair'] }
  | { readonly kind: 'api'; readonly error: ApiError }
  | { readonly kind: 'network' };

/**
 * POST /auth/unlock {refresh_token, pin}: the server checks the PIN, then refreshes. Never
 * retried automatically: a retry would spend another PIN attempt. Neither value is logged.
 */
export function makeUnlockCall(
  client: ApiClient,
  timeoutMs: number = UNLOCK_TIMEOUT_MS,
): (refreshToken: string, pin: string) => Promise<UnlockCallResult> {
  return async (refreshToken, pin) => {
    try {
      const { data, error, response } = await withTimeout(timeoutMs, (signal) =>
        client.POST('/api/v1/auth/unlock', { body: { refresh_token: refreshToken, pin }, signal }),
      );
      if (data !== undefined) return { kind: 'ok', pair: data };
      return { kind: 'api', error: toApiError(response.status, error) };
    } catch {
      return { kind: 'network' };
    }
  };
}

/**
 * Is the server reachable? True for ANY HTTP answer, including errors: a 5xx or a lockout is a
 * server answer, never "offline". False only when the request fails or times out.
 */
export function makeReachabilityProbe(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  timeoutMs: number = PROBE_TIMEOUT_MS,
): () => Promise<boolean> {
  return async () => {
    try {
      await withTimeout(timeoutMs, (signal) =>
        fetchImpl(`${apiBaseUrl}/healthz`, { method: 'GET', signal, cache: 'no-store' }),
      );
      return true;
    } catch {
      return false;
    }
  };
}

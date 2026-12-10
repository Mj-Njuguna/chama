/**
 * Cancels in-flight AUTHENTICATED requests when the app locks or the session ends.
 *
 * Every request that carries an `Authorization` header is tied to the scope's current signal;
 * `abort()` cancels all of them at once and starts a fresh signal for the next session. Requests
 * without the header (sign-in, refresh, unlock, health) are never cancelled here: an in-flight
 * refresh must finish so its rotated token is stored (see TokenManager.closeForLock).
 */
export class AuthedRequestScope {
  private controller = new AbortController();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  abort(): void {
    this.controller.abort();
    this.controller = new AbortController();
  }
}

function hasAuthorization(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  if (init?.headers !== undefined && new Headers(init.headers).has('Authorization')) return true;
  return typeof input === 'object' && 'headers' in input && input.headers.has('Authorization');
}

/** `fetch` that ties authenticated requests to `scope` (and keeps any signal the caller set). */
export function scopedFetch(scope: AuthedRequestScope, base: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    if (!hasAuthorization(input, init)) return base(input, init);
    const scopeSignal = scope.signal;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (scopeSignal.aborted) abort();
    scopeSignal.addEventListener('abort', abort);
    const own = init?.signal ?? (typeof input === 'object' && 'signal' in input ? input.signal : null);
    own?.addEventListener('abort', abort);
    return base(input, { ...init, signal: controller.signal }).finally(() => {
      scopeSignal.removeEventListener('abort', abort);
      own?.removeEventListener('abort', abort);
    });
  };
}

/**
 * Runs `request` with its own abort signal that fires after `ms`. A timeout rejects like a lost
 * connection, so callers classify it as "no answer" (offline), never as a server answer.
 */
export async function withTimeout<T>(ms: number, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

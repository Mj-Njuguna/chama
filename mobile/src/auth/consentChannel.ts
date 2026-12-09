type Listener = () => void;

/**
 * Connects `TokenManager.onConsentRequired` (created before React) to the SessionProvider: any
 * authenticated call refused with `consent_required` sends the user to the consent screen.
 */
export function createConsentChannel() {
  const listeners = new Set<Listener>();
  return {
    emit(): void {
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type ConsentChannel = ReturnType<typeof createConsentChannel>;

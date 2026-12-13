import AsyncStorage from '@react-native-async-storage/async-storage';
import { dehydrate, hydrate, type Query, type QueryClient } from '@tanstack/react-query';

/**
 * Offline read cache (item 13, D-M4-10).
 *
 * Only an allowlist of non-sensitive reads is written to the phone, so the app can show them when
 * there is no connection: the chama rules, the current cycle and the home summary (the user's own
 * figures). Never stored: anything behind the PIN, other members' details or phone numbers,
 * statements, cashbook, payments, security log, devices, or the feed.
 *
 * Wiped on every sign-out and session end (the signed-out channel). Uninstalling the app removes
 * it with the app's storage. Entries older than MAX_AGE_MS are ignored. Queries refetch as soon as
 * the server answers, so cached values are only ever shown until fresh ones arrive.
 */
export const PERSISTED_QUERIES: ReadonlySet<string> = new Set(['constitution', 'cycle', 'chama-home']);
export const MAX_AGE_MS = 7 * 24 * 3600_000;
const KEY = 'chm.offline-cache.v1';
const VERSION = 1;

export interface CacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type Saved = { readonly version: number; readonly savedAt: number; readonly state: unknown };

export function isPersisted(query: Pick<Query, 'queryKey'>): boolean {
  const head = query.queryKey[0];
  return typeof head === 'string' && PERSISTED_QUERIES.has(head);
}

export function createOfflineCache(storage: CacheStorage = AsyncStorage, now: () => number = Date.now) {
  return {
    /** Write the allowlisted, successful queries. Best effort: a failure keeps the old copy. */
    async save(client: QueryClient): Promise<void> {
      const state = dehydrate(client, {
        shouldDehydrateQuery: (q) => q.state.status === 'success' && isPersisted(q),
      });
      const saved: Saved = { version: VERSION, savedAt: now(), state };
      try {
        await storage.setItem(KEY, JSON.stringify(saved));
      } catch {
        // storage full or unavailable: the cache is a convenience only
      }
    },
    /** Load a recent, well-formed copy into the client; anything else is deleted. */
    async restore(client: QueryClient): Promise<boolean> {
      let raw: string | null = null;
      try {
        raw = await storage.getItem(KEY);
      } catch {
        return false;
      }
      if (raw === null) return false;
      try {
        const saved = JSON.parse(raw) as Partial<Saved>;
        if (
          saved.version !== VERSION ||
          typeof saved.savedAt !== 'number' ||
          now() - saved.savedAt > MAX_AGE_MS
        ) {
          await this.clear();
          return false;
        }
        hydrate(client, saved.state as Parameters<typeof hydrate>[1]);
        return true;
      } catch {
        await this.clear();
        return false;
      }
    },
    async clear(): Promise<void> {
      try {
        await storage.removeItem(KEY);
      } catch {
        // nothing to do
      }
    },
  };
}

export type OfflineCache = ReturnType<typeof createOfflineCache>;

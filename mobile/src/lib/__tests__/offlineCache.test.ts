import { QueryClient } from '@tanstack/react-query';

import { type CacheStorage, createOfflineCache, MAX_AGE_MS } from '../offlineCache';

function memoryStorage(): CacheStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
    removeItem: async (k) => {
      data.delete(k);
    },
  };
}

function clientWith(entries: [unknown[], unknown][]): QueryClient {
  const client = new QueryClient();
  for (const [key, data] of entries) client.setQueryData(key, data);
  return client;
}

describe('offline read cache (D-M4-10)', () => {
  it('writes only the allowlisted reads, never the home summary, other members, statements or the cashbook', async () => {
    const storage = memoryStorage();
    const cache = createOfflineCache(storage, () => 1_000);
    await cache.save(
      clientWith([
        [['constitution', 'c1'], { due_day: 5 }],
        [['cycle', 'c1'], { due_date: '2026-12-05' }],
        [['chama-home', 'c1'], { savings_minor: 100 }],
        [['members', 'c1'], { members: [{ phone: '+254712000111' }] }],
        [['statement', 'c1'], { entries: [] }],
        [['cashbook', 'c1'], { balance_minor: 9 }],
        [['security-events', 'c1'], { events: [] }],
      ]),
    );
    const stored = [...storage.data.values()].join('');
    expect(stored).toContain('due_day');
    expect(stored).not.toContain('savings_minor');
    expect(stored).not.toContain('+254712000111');
    expect(stored).not.toContain('balance_minor');
    expect(stored).not.toContain('security-events');

    const fresh = new QueryClient();
    await expect(createOfflineCache(storage, () => 2_000).restore(fresh)).resolves.toBe(true);
    expect(fresh.getQueryData(['constitution', 'c1'])).toEqual({ due_day: 5 });
    expect(fresh.getQueryData(['members', 'c1'])).toBeUndefined();
    expect(fresh.getQueryData(['chama-home', 'c1'])).toBeUndefined();
  });

  it('an earlier copy holding the home summary is deleted, never restored', async () => {
    const storage = memoryStorage();
    const legacy = createOfflineCache(storage, () => 0);
    await legacy.save(clientWith([[['cycle', 'c1'], { x: 1 }]]));
    const value = storage.data.get('chm.offline-cache.v2') ?? '';
    storage.data.clear();
    storage.data.set('chm.offline-cache.v1', value.replace('"version":2', '"version":1'));
    const fresh = new QueryClient();
    await expect(createOfflineCache(storage, () => 0).restore(fresh)).resolves.toBe(false);
    expect(storage.data.size).toBe(0);
  });

  it('a copy older than the limit is ignored and deleted', async () => {
    const storage = memoryStorage();
    await createOfflineCache(storage, () => 0).save(clientWith([[['cycle', 'c1'], { x: 1 }]]));
    const fresh = new QueryClient();
    await expect(createOfflineCache(storage, () => MAX_AGE_MS + 1).restore(fresh)).resolves.toBe(false);
    expect(fresh.getQueryData(['cycle', 'c1'])).toBeUndefined();
    expect(storage.data.size).toBe(0);
  });

  it('corrupt or other-version data is ignored and deleted', async () => {
    for (const raw of ['not json', JSON.stringify({ version: 99, savedAt: 0, state: {} })]) {
      const storage = memoryStorage();
      storage.data.set('chm.offline-cache.v2', raw);
      await expect(createOfflineCache(storage, () => 0).restore(new QueryClient())).resolves.toBe(false);
      expect(storage.data.size).toBe(0);
    }
  });

  it('clear removes the copy (sign-out, session end)', async () => {
    const storage = memoryStorage();
    const cache = createOfflineCache(storage);
    await cache.save(clientWith([[['constitution', 'c1'], { a: 1 }]]));
    expect(storage.data.size).toBe(1);
    await cache.clear();
    expect(storage.data.size).toBe(0);
  });
});

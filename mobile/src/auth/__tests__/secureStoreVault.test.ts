import { MemoryKeyValueStore } from '../keyValue';
import { SecureStoreVault } from '../secureStoreVault';

const ME = { userId: 'user-1', installationId: 'install-1' };
const OTHER = { userId: 'user-2', installationId: 'install-1' };

function setup() {
  const storage = new MemoryKeyValueStore();
  return { storage, vault: new SecureStoreVault(storage) };
}

describe('SecureStoreVault', () => {
  it('the first store after a sign-in writes without any prompt; rotation stores again', async () => {
    const { vault } = setup();
    await expect(vault.store('chm_rt_1', ME)).resolves.toEqual({ kind: 'ok' });
    await expect(vault.store('chm_rt_2', ME)).resolves.toEqual({ kind: 'ok' });
    await expect(vault.load()).resolves.toEqual({ kind: 'ok', refreshToken: 'chm_rt_2' });
  });

  it('after lock nothing loads or stores until it is opened', async () => {
    const { vault } = setup();
    await vault.store('chm_rt_1', ME);
    await vault.lock();
    await expect(vault.load()).resolves.toEqual({ kind: 'locked' });
    await expect(vault.store('chm_rt_2', ME)).resolves.toEqual({ kind: 'locked' });
    await expect(vault.peek(ME)).resolves.toEqual({ kind: 'ok', refreshToken: 'chm_rt_1' });
    await expect(vault.load()).resolves.toEqual({ kind: 'locked' }); // peek opens nothing
    await expect(vault.open(ME)).resolves.toBe('ok');
    await expect(vault.load()).resolves.toEqual({ kind: 'ok', refreshToken: 'chm_rt_1' });
  });

  it('a token stored for one user never opens for another', async () => {
    const { vault } = setup();
    await vault.store('chm_rt_1', ME);
    await vault.lock();
    await expect(vault.open(OTHER)).resolves.toBe('unreadable');
    await expect(vault.load()).resolves.toEqual({ kind: 'locked' });
  });

  it('corrupt stored data is unreadable; wipe removes it', async () => {
    const { vault, storage } = setup();
    await storage.set('chm.vault.refresh', 'not json');
    await expect(vault.peek(ME)).resolves.toEqual({ kind: 'unreadable' });
    await vault.wipe();
    await expect(vault.peek(ME)).resolves.toEqual({ kind: 'empty' });
    expect(storage.data.size).toBe(0);
  });
});

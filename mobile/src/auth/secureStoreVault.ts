import type { KeyValueStore } from './keyValue';
import type { LoadResult, PeekResult, SecureVault, StoreResult, VaultBinding } from './vault';

const TOKEN_KEY = 'chm.vault.refresh';

type Stored = { readonly token: string; readonly userId: string; readonly installationId: string };

/**
 * The refresh-token vault over expo-secure-store (encrypted at rest with a Keystore key on
 * Android, the Keychain on iOS, this device only). It never prompts and never needs the phone's
 * screen lock: the app opens it only after a biometric read or a server-accepted PIN (Session).
 * See vault.ts for the contract and what this does and does not protect.
 */
export class SecureStoreVault implements SecureVault {
  private opened = false;

  constructor(private readonly storage: KeyValueStore) {}

  async peek(binding: VaultBinding): Promise<PeekResult> {
    const stored = await this.read();
    if (stored === 'empty') return { kind: 'empty' };
    if (stored === 'unreadable' || !sameBinding(stored, binding)) return { kind: 'unreadable' };
    return { kind: 'ok', refreshToken: stored.token };
  }

  async open(binding: VaultBinding): Promise<PeekResult['kind']> {
    const peeked = await this.peek(binding);
    if (peeked.kind === 'ok') this.opened = true;
    return peeked.kind;
  }

  async load(): Promise<LoadResult> {
    const stored = await this.read();
    if (stored === 'empty') return { kind: 'empty' };
    if (stored === 'unreadable') return { kind: 'unreadable' };
    if (!this.opened) return { kind: 'locked' };
    return { kind: 'ok', refreshToken: stored.token };
  }

  async store(refreshToken: string, binding: VaultBinding): Promise<StoreResult> {
    const stored = await this.read();
    if (stored === 'empty' || stored === 'unreadable') {
      // First store after a sign-in.
      await this.write(refreshToken, binding);
      this.opened = true;
      return { kind: 'ok' };
    }
    if (!this.opened || !sameBinding(stored, binding)) return { kind: 'locked' };
    await this.write(refreshToken, binding);
    return { kind: 'ok' };
  }

  async lock(): Promise<void> {
    this.opened = false;
  }

  async wipe(): Promise<void> {
    this.opened = false;
    await this.storage.delete(TOKEN_KEY);
  }

  private async read(): Promise<Stored | 'empty' | 'unreadable'> {
    const raw = await this.storage.get(TOKEN_KEY);
    if (raw === null) return 'empty';
    try {
      const value = JSON.parse(raw) as Partial<Stored>;
      if (
        typeof value.token === 'string' &&
        typeof value.userId === 'string' &&
        typeof value.installationId === 'string'
      ) {
        return { token: value.token, userId: value.userId, installationId: value.installationId };
      }
    } catch {
      // fall through
    }
    return 'unreadable';
  }

  private write(token: string, binding: VaultBinding): Promise<void> {
    const value: Stored = { token, userId: binding.userId, installationId: binding.installationId };
    return this.storage.set(TOKEN_KEY, JSON.stringify(value));
  }
}

function sameBinding(a: VaultBinding, b: VaultBinding): boolean {
  return a.userId === b.userId && a.installationId === b.installationId;
}

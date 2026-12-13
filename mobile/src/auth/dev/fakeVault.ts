import type { LoadResult, PeekResult, SecureVault, StoreResult, VaultBinding } from '../vault';

/** TESTS ONLY. Keeps the refresh token in JavaScript memory. Never prompts (like the real one). */
export class FakeVault implements SecureVault {
  private stored: { token: string; binding: VaultBinding } | null = null;
  private opened = false;
  /** Simulates data that can no longer be decrypted: stored data becomes unreadable. */
  invalidated = false;

  /** Number of token reads (PIN unlock, step 1). */
  peeks = 0;

  async peek(binding: VaultBinding): Promise<PeekResult> {
    this.peeks += 1;
    if (this.stored === null) return { kind: 'empty' };
    if (this.invalidated || !sameBinding(this.stored.binding, binding)) return { kind: 'unreadable' };
    return { kind: 'ok', refreshToken: this.stored.token };
  }

  async open(binding: VaultBinding): Promise<PeekResult['kind']> {
    const peeked = await this.peek(binding);
    if (peeked.kind === 'ok') this.opened = true;
    return peeked.kind;
  }

  async load(): Promise<LoadResult> {
    if (this.stored === null) return { kind: 'empty' };
    if (this.invalidated) return { kind: 'unreadable' };
    if (!this.opened) return { kind: 'locked' };
    return { kind: 'ok', refreshToken: this.stored.token };
  }

  async store(refreshToken: string, binding: VaultBinding): Promise<StoreResult> {
    if (this.stored === null || this.invalidated) {
      this.invalidated = false;
      this.stored = { token: refreshToken, binding };
      this.opened = true;
      return { kind: 'ok' };
    }
    if (!this.opened || !sameBinding(this.stored.binding, binding)) return { kind: 'locked' };
    this.stored = { token: refreshToken, binding };
    return { kind: 'ok' };
  }

  async lock(): Promise<void> {
    this.opened = false;
  }

  async wipe(): Promise<void> {
    this.stored = null;
    this.opened = false;
    this.invalidated = false;
  }
}

function sameBinding(a: VaultBinding, b: VaultBinding): boolean {
  return a.userId === b.userId && a.installationId === b.installationId;
}

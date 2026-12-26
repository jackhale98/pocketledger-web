// The GitHub sign-in of one vault: the tokens of a GitHub App, or a personal access
// token pasted by hand. An app's token lasts eight hours and its refresh token works
// once, so a renewal is done under a lock, by one tab, and is stored before it is used.

import { RemoteAuthError, type VaultStore } from '$lib/contracts/storage';
import { refreshGitHubToken, SignInError, type OAuthTokens } from '$lib/auth/oauth';
import { vaultSecretKey } from '$lib/store/db';
import { githubSecretKey } from './providers';

export const githubSignInKey = (vaultId: string) => vaultSecretKey(vaultId, 'github');

export interface GitHubSessionOptions {
  store: VaultStore;
  vaultId: string;
  /** The worker that adds the client secret; without one a token can't be renewed. */
  worker?: string | undefined;
  fetcher?: typeof fetch;
  now?: () => number;
  /** Renew this long before expiry (default 5 min). */
  marginMs?: number;
  /** Defaults to `navigator.locks`. */
  locks?: Pick<LockManager, 'request'> | undefined;
}

const signedOut = () => new RemoteAuthError('GitHub signed you out. Sign in again to carry on syncing.');

export class GitHubSession {
  readonly #o: GitHubSessionOptions;
  #renewing: Promise<string> | null = null;

  constructor(options: GitHubSessionOptions) {
    this.#o = options;
  }

  /** The app's tokens; null when the vault uses a personal access token. Always read afresh: another tab may have renewed them. */
  async tokens(): Promise<OAuthTokens | null> {
    const raw = await this.#o.store.getSecret(githubSignInKey(this.#o.vaultId));
    return raw ? (JSON.parse(raw) as OAuthTokens) : null;
  }

  /** Signing in replaces a pasted token. */
  async save(tokens: OAuthTokens): Promise<void> {
    await this.#o.store.setSecret(githubSignInKey(this.#o.vaultId), JSON.stringify(tokens));
    await this.#o.store.setSecret(githubSecretKey(this.#o.vaultId), null);
  }

  async savePersonalToken(token: string): Promise<void> {
    await this.#o.store.setSecret(githubSecretKey(this.#o.vaultId), token);
    await this.#o.store.setSecret(githubSignInKey(this.#o.vaultId), null);
  }

  /** A usable token. `refused`: the one GitHub just answered 401 to, so it won't be handed out again. */
  token = async (refused?: string): Promise<string | null> => {
    const t = await this.tokens();
    if (!t) return (await this.#o.store.getSecret(githubSecretKey(this.#o.vaultId))) ?? null;
    if (this.#usable(t, refused)) return t.accessToken;
    this.#renewing ??= this.#renew(refused).finally(() => (this.#renewing = null));
    return this.#renewing;
  };

  #now() {
    return (this.#o.now ?? Date.now)();
  }

  #usable(t: OAuthTokens, refused?: string): boolean {
    return t.accessToken !== refused && (t.expiresAt === null || t.expiresAt - (this.#o.marginMs ?? 300_000) > this.#now());
  }

  async #renew(refused?: string): Promise<string> {
    const locks = this.#o.locks ?? (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
    const run = async (): Promise<string> => {
      const t = await this.tokens();
      if (!t) throw signedOut();
      if (this.#usable(t, refused)) return t.accessToken; // another tab was first
      if (!t.refreshToken) throw signedOut();
      try {
        if (!this.#o.worker) throw new Error('GitHub sign-in isn’t set up on this site any more, so your sign-in can’t be renewed.');
        const next = await refreshGitHubToken({ worker: this.#o.worker, refreshToken: t.refreshToken }, this.#o.fetcher, this.#now());
        await this.save(next);
        return next.accessToken;
      } catch (e) {
        if (e instanceof SignInError && e.code === 'bad_refresh_token') throw signedOut();
        // Not reachable just now is not signed out, and a token near its end still works.
        if (t.accessToken !== refused && t.expiresAt !== null && t.expiresAt > this.#now()) return t.accessToken;
        throw e;
      }
    };
    return locks ? (locks.request(`pocketledger:github:${this.#o.vaultId}`, run) as Promise<string>) : run();
  }
}

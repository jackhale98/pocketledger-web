// Signing in with a GitHub App: tokens that expire, refresh tokens that work once.
import { describe, expect, it } from 'vitest';
import { RemoteAuthError } from '$lib/contracts/storage';
import { isPublic, listRepos, installUrl } from '$lib/git/github-repos';
import { GitHubRestProvider } from '$lib/git/github-rest';
import { githubSignInKey, GitHubSession, type GitHubSessionOptions } from '$lib/git/github-session';
import { githubSecretKey } from '$lib/git/providers';
import { MemoryVaultStore } from '$lib/store/memory';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const HOUR = 3_600_000;

/** GitHub behind the worker: each refresh token is good for one use. */
function fakeWorker() {
  let n = 1;
  const state = { valid: 'r1', calls: 0, answer: null as (() => Response) | null };
  const fetcher = (async (_url: string, init: RequestInit) => {
    state.calls++;
    await new Promise((r) => setTimeout(r, 5));
    if (state.answer) return state.answer();
    const { refresh_token } = JSON.parse(init.body as string) as { refresh_token: string };
    if (refresh_token !== state.valid) return json({ error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' });
    n++;
    state.valid = `r${n}`;
    return json({ access_token: `a${n}`, refresh_token: state.valid, expires_in: 28800 });
  }) as unknown as typeof fetch;
  return { state, fetcher };
}
/** `navigator.locks`, for two tabs in one test. */
function fakeLocks() {
  const queue = new Map<string, Promise<unknown>>();
  return {
    request: (name: string, fn: () => Promise<unknown>) => {
      const next = (queue.get(name) ?? Promise.resolve()).catch(() => {}).then(fn);
      queue.set(name, next);
      return next;
    },
  } as unknown as LockManager;
}

async function signedIn(over: Partial<GitHubSessionOptions> = {}) {
  const store = new MemoryVaultStore();
  const worker = fakeWorker();
  const clock = { now: 0 };
  const open = () => new GitHubSession({ store, vaultId: 'v', worker: 'https://worker.example', fetcher: worker.fetcher, now: () => clock.now, locks: fakeLocks(), ...over });
  const session = open();
  await session.save({ accessToken: 'a1', refreshToken: 'r1', expiresAt: 8 * HOUR });
  return { store, session, open, worker: worker.state, clock };
}

describe('GitHubSession', () => {
  it('uses a pasted token as it is, until someone signs in', async () => {
    const { store, session } = await signedIn();
    await session.savePersonalToken('github_pat_x');
    expect(await session.token()).toBe('github_pat_x');
    expect(await store.getSecret(githubSignInKey('v'))).toBeFalsy();
    await session.save({ accessToken: 'a1', refreshToken: 'r1', expiresAt: null });
    expect(await session.token()).toBe('a1');
    expect(await store.getSecret(githubSecretKey('v'))).toBeFalsy();
  });

  it('renews shortly before expiry and keeps the new refresh token', async () => {
    const { session, open, worker, clock } = await signedIn();
    expect(await session.token()).toBe('a1');
    expect(worker.calls).toBe(0);
    clock.now = 8 * HOUR - 60_000;
    expect(await session.token()).toBe('a2');
    clock.now = 17 * HOUR;
    expect(await open().token()).toBe('a3');
  });

  it('renews once for many requests and for two tabs: a refresh token works only once', async () => {
    const locks = fakeLocks();
    const { open, worker, clock } = await signedIn({ locks });
    clock.now = 9 * HOUR;
    const [one, two] = [open(), open()];
    expect(await Promise.all([one.token(), one.token(), two.token(), two.token()])).toEqual(['a2', 'a2', 'a2', 'a2']);
    expect(worker.calls).toBe(1);
  });

  it('asks to sign in again only when GitHub says the refresh token is no good', async () => {
    const { session, worker, clock } = await signedIn();
    clock.now = 9 * HOUR;
    worker.valid = 'something else';
    await expect(session.token()).rejects.toBeInstanceOf(RemoteAuthError);

    const off = await signedIn();
    off.clock.now = 9 * HOUR;
    off.worker.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(off.session.token()).rejects.toBeInstanceOf(TypeError);
    // Nothing was thrown away: it works once the connection is back.
    off.worker.answer = null;
    expect(await off.session.token()).toBe('a2');
  });

  it('keeps using a token near its end while it can’t be renewed', async () => {
    const { session, worker, clock } = await signedIn();
    clock.now = 8 * HOUR - 60_000;
    worker.answer = () => new Response('GitHub sign-in is not configured on this worker', { status: 501 });
    expect(await session.token()).toBe('a1');
    await expect(session.token('a1')).rejects.toThrow('501');
  });

  it('a request GitHub refuses is sent once more with a renewed token', async () => {
    const { session, worker } = await signedIn();
    const sent: string[] = [];
    let good = 'a2';
    const api = (async (_url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization!;
      sent.push(auth);
      return auth === `Bearer ${good}` ? json({ object: { sha: 'head' } }) : json({ message: 'Bad credentials' }, 401);
    }) as unknown as typeof fetch;
    const provider = GitHubRestProvider.fromRemote({ url: 'https://github.com/me/ledger.git', branch: 'main' }, session.token, api);
    expect(await provider.revision()).toBe('head');
    expect(sent).toEqual(['Bearer a1', 'Bearer a2']);
    // Refused again and again: one retry, then ask the person.
    good = 'never';
    await expect(provider.revision()).rejects.toBeInstanceOf(RemoteAuthError);
    expect(sent).toHaveLength(4);
    expect(worker.calls).toBe(2);
  });
});

describe('listRepos', () => {
  const repo = (full_name: string, over: object = {}) => ({ full_name, name: full_name.split('/')[1], default_branch: 'main', private: true, pushed_at: '2026-01-01', permissions: { push: true }, ...over });

  it('lists what the app was given, own and shared, newest first', async () => {
    const urls: string[] = [];
    const api = (async (url: string) => {
      const u = new URL(url);
      urls.push(u.pathname + u.search);
      if (u.pathname === '/user/installations') return json({ installations: [{ id: 1 }, { id: 2 }, { id: 3, suspended_at: '2026-01-01' }] });
      if (u.pathname.includes('/1/')) return json({ repositories: [repo('me/old'), repo('me/archived', { archived: true })] });
      return json({ repositories: [repo('partner/home', { pushed_at: '2026-06-01', default_branch: 'trunk' }), repo('club/books', { pushed_at: '2025-01-01', private: false, permissions: { push: false } })] });
    }) as unknown as typeof fetch;
    expect(await listRepos('t', api)).toEqual([
      { slug: 'partner/home', name: 'home', branch: 'trunk', private: true, canWrite: true },
      { slug: 'me/old', name: 'old', branch: 'main', private: true, canWrite: true },
      { slug: 'club/books', name: 'books', branch: 'main', private: false, canWrite: false },
    ]);
    expect(urls.some((u) => u.includes('/3/'))).toBe(false);
  });

  it('reads every page', async () => {
    const api = (async (url: string) => {
      const u = new URL(url);
      if (u.pathname === '/user/installations') return json({ installations: [{ id: 1 }] });
      const page = Number(u.searchParams.get('page'));
      return json({ repositories: Array.from({ length: page === 1 ? 100 : 3 }, (_, i) => repo(`me/r${page}-${i}`)) });
    }) as unknown as typeof fetch;
    expect(await listRepos('t', api)).toHaveLength(103);
  });

  it('says so when the sign-in has run out, or GitHub has another problem', async () => {
    await expect(listRepos('t', (async () => json({}, 401)) as unknown as typeof fetch)).rejects.toBeInstanceOf(RemoteAuthError);
    await expect(listRepos('t', (async () => json({ message: 'down' }, 503)) as unknown as typeof fetch)).rejects.toThrow('down');
  });

  it('asks whether a repository is public, and takes nothing for granted', async () => {
    const urls: string[] = [];
    const says = (body: object, status = 200) => (async (url: string) => (urls.push(url), json(body, status))) as unknown as typeof fetch;
    expect(await isPublic('t', 'me/led ger', says({ private: true }))).toBe(false);
    expect(urls).toEqual(['https://api.github.com/repos/me/led%20ger']);
    expect(await isPublic('t', 'me/site', says({ private: false }))).toBe(true);
    expect(await isPublic('t', 'me/site', says({}))).toBe(true);
    await expect(isPublic('t', 'me/none', says({ message: 'Not Found' }, 404))).rejects.toThrow('me/none not found');
    await expect(isPublic('t', 'me/x', says({ message: 'down' }, 503))).rejects.toThrow('down');
    await expect(isPublic('t', 'me/x', says({}, 401))).rejects.toBeInstanceOf(RemoteAuthError);
  });

  it('knows where repositories are chosen', () => {
    expect(installUrl('my-app')).toBe('https://github.com/apps/my-app/installations/new');
  });
});

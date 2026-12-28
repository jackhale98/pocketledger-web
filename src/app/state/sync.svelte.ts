// Sync controller: connects the open vault to its provider (Dropbox, GitHub, git
// via proxy, or a folder on disk), schedules syncs, validates merges with
// hledger, and keeps one editing tab per vault.

import { RemoteAuthError, RemoteGone, type FileConflict, type GitRemote, type StoredFile, type SyncProvider, type SyncResult, type VaultRecord } from '$lib/contracts/storage';
import { namedByInclude } from '$lib/journal/close';
import { VaultSyncEngine, SyncScheduler, pendingCount, updateFile } from '$lib/sync';
import { FolderPermissionError, FolderProvider } from '$lib/fsa/provider';
import { takeSignInResult } from '$lib/auth';
import { DropboxProvider, DropboxSession } from '$lib/dropbox';
// Not from '$lib/git': its index brings the git library along, which only proxied repositories need.
import { GitHubRestProvider } from '$lib/git/github-rest';
import { GitHubSession } from '$lib/git/github-session';
import type { Change, GitHubWorkspace, Settled } from '$lib/git/github-workspace';
import type { IsoGitWorkspace } from '$lib/git/workspace';
import { TabCoordinator } from '$lib/pwa/tabs';
import { authConfig, dropboxAppKey } from '$lib/config';
import { belongsTo, hasEnding, makeSnapshot } from '$lib/vault';
import { persistStorage } from '$lib/pwa/register';
import { app } from './app.svelte';
import { router } from './router.svelte';
import { toasts } from './toast.svelte';

class SyncState {
  /**
   * `gone`: the remote folder or branch is empty or missing. `permission`: the folder on disk needs a click to
   * reopen. `signin`: Dropbox or GitHub refused the sign-in or token.
   */
  status = $state<'idle' | 'syncing' | 'error' | 'offline' | 'gone' | 'permission' | 'signin'>('idle');
  pending = $state(0);
  lastSync = $state<number | null>(null);
  message = $state('');
  conflicts = $state.raw<FileConflict[]>([]);
  invalid = $state.raw<{ path: string; message: string }[]>([]);
  /** By hand: what is not committed, and commits to push and to pull. */
  git = $state.raw<{ changed: { path: string; status: string }[]; ahead: number; behind: number } | null>(null);

  /** What is left to do, in words. */
  get waiting(): string[] {
    const g = this.git;
    const all = [[g?.changed.length, 'to commit'], [g?.behind, 'to pull'], [g?.ahead, 'to push'], [this.pending, 'to upload']] as const;
    return all.flatMap(([n, what]) => (n ? [`${n} ${what}`] : []));
  }
  /** Nothing gets any further before the person looks at it. */
  get stuck(): boolean {
    return ['error', 'signin', 'gone', 'permission'].includes(this.status) || !!this.conflicts.length || !!this.invalid.length;
  }
}
export const syncState = new SyncState();

let tabs: TabCoordinator | null = null;
let scheduler: SyncScheduler | null = null;
let engine: VaultSyncEngine | null = null;
let provider: SyncProvider | null = null;
/** By hand: over GitHub's API, or a clone (another host, through a proxy). */
let gitWs: GitHubWorkspace | IsoGitWorkspace | null = null;
let currentVault: string | null = null;

/** How a journal syncs with its repository. */
const way = (v: VaultRecord | null | undefined) => (v?.remote?.kind === 'github' ? v.remote.transport : null);
/** One conversation with the remote at a time, across tabs. */
const locked = <T>(vaultId: string, fn: () => Promise<T>) => tabs!.withSyncLock(vaultId, fn);

async function validate(files: Record<string, string>, vault: VaultRecord) {
  if (!app.engine) return [];
  const errs = await app.engine.check(makeSnapshot(files, vault.rootFile));
  return errs.map((e) => ({ path: e.file ?? vault.rootFile, message: e.message }));
}

export const githubSession = (vaultId: string) => new GitHubSession({ store: app.getStore()!, vaultId, worker: authConfig().worker });

/** Back from signing in again for this journal: its new tokens take the place of the refused ones. */
async function acceptSignIn(vault: VaultRecord) {
  const back = takeSignInResult({}, vault.id);
  if (!back) return;
  if (back.provider === 'github') await githubSession(vault.id).save(back.tokens);
  else await new DropboxSession({ store: app.getStore()!, vaultId: vault.id, appKey: dropboxAppKey() ?? '' }).save(back.tokens);
}

async function refreshPending() {
  const store = app.getStore();
  // A journal kept only on this device has nowhere to upload to; by hand, nothing uploads by itself.
  const v = app.vault;
  const uploads = v && v.provider !== 'demo' && v.provider !== 'local' && (!way(v) || way(v) === 'rest');
  syncState.pending = store && uploads ? await pendingCount(store, v.id) : 0;
}

function report(r: Pick<SyncResult, 'conflicts' | 'invalid' | 'duplicates'>) {
  syncState.lastSync = Date.now();
  syncState.conflicts = r.conflicts;
  syncState.invalid = r.invalid;
  const action = { label: 'Open Sync', run: () => router.go('sync') };
  if (r.conflicts.length) toasts.show('The same entry was changed in two places. Choose which to keep.', { tone: 'error', action });
  else if (r.invalid.length) toasts.show('Changes from elsewhere leave the journal with an error, so uploads are paused.', { tone: 'error', action });
  for (const d of r.duplicates) {
    const title = d.text.split('\n')[0]!.replace(/\s*[;|].*$/, '');
    toasts.show(`“${title}” was added in two places and kept once.`, {
      ms: 12000,
      action: { label: 'Keep both', run: () => void keepBoth(d) },
    });
  }
}

/** The person says an entry added on two devices really happened twice. */
async function keepBoth({ path, text }: { path: string; text: string }) {
  const cur = app.files[path];
  if (cur == null) return;
  try {
    await app.applyPatches([{ op: 'append', file: path, text }], 'keep both entries');
  } catch (e) {
    toasts.show((e as Error).message, { tone: 'error' });
  }
}

/** Run one sync for the open vault now. */
export async function syncNow(): Promise<boolean> {
  const vault = app.vault;
  const store = app.getStore();
  if (!vault || !store || !engine || !provider || !tabs) return false;
  if (!navigator.onLine && vault.provider !== 'fsa') {
    syncState.status = 'offline';
    return false;
  }
  syncState.status = 'syncing';
  try {
    const r = await locked(vault.id, async () => {
      const now = await store.getVault(vault.id);
      if (!now || way(now) === way(vault)) return engine!.sync(vault, provider!);
      // Another tab commits by hand now, so nothing may upload by itself here.
      if (app.vault?.id === vault.id) app.vault = now;
      return null;
    });
    if (!r || app.vault?.id !== vault.id) {
      if (app.vault?.id === vault.id) syncState.status = 'idle';
      return false; // another tab is syncing this vault, or another journal was opened
    }
    report(r);
    if (vault.conflicted !== app.vault.conflicted) await app.updateVault({ conflicted: !!vault.conflicted });
    if (r.pulled.length || r.deleted.length) await app.reloadFromStore();
    if (r.refused.length) {
      const f = r.refused[0]!;
      syncState.status = 'error';
      syncState.message = `${f.path} could not be uploaded${f.message ? `: ${f.message}` : ''}. It is saved here and will be tried again.`;
    } else {
      syncState.status = 'idle';
      syncState.message = '';
    }
    return !!(r.pulled.length || r.pushed.length || r.deleted.length);
  } catch (e) {
    if (app.vault?.id !== vault.id) return false;
    syncState.status = e instanceof RemoteGone ? 'gone' : e instanceof FolderPermissionError ? 'permission' : e instanceof RemoteAuthError ? 'signin' : 'error';
    syncState.message = (e as Error).message;
    return false;
  } finally {
    await refreshPending();
  }
}

/** The remote is empty or missing and the person wants this device's files there again. */
export async function uploadAgain() {
  if (!engine || !app.vault) return;
  await engine.reupload(app.vault.id);
  await syncNow();
}

/** Files as a clone has them, for this browser's storage. */
export const fromClone = (vaultId: string, files: Record<string, string>): StoredFile[] =>
  Object.entries(files).map(([path, text]) => ({ vaultId, path, text, base: text, baseRev: null, dirty: false, modifiedAt: Date.now() }));

/** Other endings belong to the journal from now on: fetch the files that adds, and let go of those it leaves out. */
export async function changeEndings(endings: string[]) {
  const store = app.getStore();
  if (!app.vault || !store) return;
  const { id, addTarget, endings: before = [] } = app.vault;
  await app.updateVault({ endings });
  const belongs = belongsTo(app.vault);
  const named = namedByInclude(app.files);
  const left = before.filter((e) => !endings.includes(e));
  for (const f of await store.listFiles(id))
    if (hasEnding(f.path, left) && !belongs(f.path) && !named(f.path) && f.path !== addTarget)
      await updateFile(store, id, f.path, (cur) => (cur && !cur.dirty ? null : undefined));
  if (gitWs && !('readFiles' in gitWs)) await gitWs.adopt();
  else if (gitWs) {
    const files = Object.entries(await gitWs.readFiles()).filter(([p]) => app.files[p] == null);
    await store.putFiles(fromClone(id, Object.fromEntries(files)));
  } else await syncNow();
  await app.reloadFromStore();
}

/** A new access token for a journal whose old one stopped working. */
export async function replaceToken(token: string) {
  if (!app.vault) return;
  await githubSession(app.vault.id).savePersonalToken(token);
  await (gitWs ? refreshGit(true) : syncNow());
}

/** Ask the browser for the folder again (needs a click). */
export async function allowFolder() {
  if (provider instanceof FolderProvider && (await provider.ask())) await syncNow();
}

function stopProvider() {
  scheduler?.stop();
  scheduler = null;
  engine = null;
  provider = null;
  gitWs = null;
  syncState.git = null;
  syncState.lastSync = null;
  syncState.conflicts = [];
  syncState.invalid = [];
}

const attached = (v: VaultRecord) => `${v.id} ${way(v) ?? ''}`;

/** Commits by hand for a repository on GitHub. */
async function byHand(vault: VaultRecord): Promise<GitHubWorkspace> {
  const { GitHubWorkspace } = await import('$lib/git/github-workspace');
  return new GitHubWorkspace({
    store: app.getStore()!,
    vaultId: vault.id,
    branch: vault.remote?.kind === 'github' ? vault.remote.branch : '',
    api: onGitHub(vault),
    validate: (files) => validate(files, vault),
    belongs: (p) => belongsTo(app.vault?.id === vault.id ? app.vault : vault)(p),
  });
}
const onGitHub = (vault: VaultRecord) => GitHubRestProvider.fromRemote(vault.remote as GitRemote, githubSession(vault.id).token);

/** Bring this device and GitHub in step one last time, and leave everything after that to the person. */
export async function beginByHand(vault: VaultRecord) {
  const ws = await byHand(vault);
  const engine = new VaultSyncEngine({ store: app.getStore()!, validate });
  for (let i = 0; i < 3; i += 1) {
    await engine.sync({ ...vault }, onGitHub(vault));
    if (await ws.begin()) return;
  }
  throw new Error('Some changes are not on GitHub yet. Let them sync first, then try again.');
}

/** Change between saving every change by itself and committing by hand. */
export async function setByHand(on: boolean) {
  const vault = app.vault;
  if (vault?.remote?.kind !== 'github') return;
  scheduler?.stop();
  try {
    const done = await locked(vault.id, async () => {
      if (on) await beginByHand(vault);
      else {
        const ws = await byHand(vault);
        if (await ws.kept()) {
          await ws.fetch();
          if ((await ws.aheadBehind()).ahead) throw new Error('Push your commits first.');
          await ws.end();
        } else await new VaultSyncEngine({ store: app.getStore()! }).reupload(vault.id); // nobody knows what was pushed: ask where files differ
      }
      if (app.vault?.id !== vault.id) return false; // another journal was opened meanwhile
      // What hledger can't read stays here until it can (Automatic checks this).
      await app.updateVault({ remote: { ...vault.remote!, transport: on ? 'api' : 'rest' } as GitRemote, conflicted: !on && app.loadErrors.length > 0 });
      return true;
    });
    if (done) toasts.show(on ? 'From now on you commit, pull and push' : 'From now on every change is saved to GitHub by itself', { tone: 'ok' });
  } catch (e) {
    toasts.show((e as Error).message, { tone: 'error' });
    scheduler?.start();
  }
  await app.reloadFromStore();
}

async function attach(vault: VaultRecord) {
  stopProvider();
  currentVault = attached(vault);
  tabs?.open(vault.id);
  const store = app.getStore();
  if (!store) return;
  await refreshPending();
  try {
    await acceptSignIn(vault);
    if (vault.provider === 'fsa') {
      const dir = await store.getSetting<FileSystemDirectoryHandle>(`fsa:${vault.id}`);
      if (!dir) throw new Error('This browser no longer remembers the folder. Open it again from Settings.');
      provider = new FolderProvider(dir);
    } else if (vault.provider === 'dropbox') {
      provider = DropboxProvider.forVault(vault, store, { appKey: dropboxAppKey() ?? '' });
    } else if (way(vault) === 'rest') {
      provider = onGitHub(vault);
    } else if (way(vault) === 'api') {
      gitWs = await byHand(vault);
      await refreshGit(true);
      return;
    } else if (vault.provider === 'github') {
      const { openGitWorkspace } = await import('$lib/git/browser');
      gitWs = openGitWorkspace(vault, () => githubSession(vault.id).token(), {
        validate: (files) => validate(files, vault),
        // Files made here count too, whatever they are called.
        include: (p) => belongsTo(app.vault?.id === vault.id ? app.vault : vault)(p) || (app.vault?.id === vault.id && app.files[p] != null),
      });
      await refreshGit(true);
      return;
    } else return;
    engine = new VaultSyncEngine({ store, validate });
    scheduler = new SyncScheduler({
      run: syncNow,
      ...(vault.provider === 'fsa' ? { debounceMs: 0, isOnline: () => true } : {}),
      onError: (e) => {
        syncState.status = 'error';
        syncState.message = (e as Error).message;
      },
    });
    scheduler.start();
  } catch (e) {
    syncState.status = 'error';
    syncState.message = (e as Error).message;
  }
}

// ------------------------------------------------------------------ by hand

/** Update the git status; with `fetch`, first ask the remote what is new. */
export async function refreshGit(fetch = false) {
  if (!gitWs) return;
  const ws = gitWs;
  try {
    if (fetch && navigator.onLine) await locked(app.vault!.id, async () => void (await ws.fetch()));
    const [changed, ab] = await Promise.all([ws.status(), ws.aheadBehind()]);
    if (ws === gitWs) syncState.git = { changed, ...ab };
    if (!fetch || ws !== gitWs) return;
    if (navigator.onLine) syncState.lastSync = Date.now();
    syncState.message = '';
    if (syncState.status === 'signin' || syncState.status === 'error') syncState.status = 'idle';
  } catch (e) {
    if (ws === gitWs) gitFailed(e);
  }
}
function gitFailed(e: unknown) {
  const offline = !navigator.onLine && e instanceof TypeError; // how fetch fails
  syncState.status = offline ? 'offline' : e instanceof RemoteAuthError ? 'signin' : 'error';
  syncState.message = offline ? 'You are offline. Commits wait here until you can push them.' : (e as Error).message;
}

// ---- what changed, for the person to look at

/** Files changed here and not committed, or not uploaded yet, as they were and as they are. */
export async function changedHere(): Promise<Change[]> {
  const store = app.getStore();
  if (!store || !app.vault) return [];
  if (gitWs && 'readFiles' in gitWs) {
    const ws = gitWs;
    return Promise.all((await ws.status()).map(async ({ path }) => ({ path, ...(await ws.diff(path)) })));
  }
  const files = await store.listFiles(app.vault.id);
  return files.filter((f) => f.dirty).map((f) => ({ path: f.path, before: f.base, after: f.deleted ? null : f.text }));
}
/** The commits not pushed yet. Null for a clone, which can't say. */
export const unpushed = async () => (gitWs && 'commits' in gitWs ? gitWs.commits() : null);
/** What a pull would bring. Null for a clone. */
export const incoming = async () => (gitWs && 'incoming' in gitWs ? gitWs.incoming() : null);
/** The newest commit seen on GitHub, to tell whether what `incoming` said is old. */
export const newest = async () => (gitWs && 'newest' in gitWs ? gitWs.newest() : null);

export async function gitCommit(message: string) {
  if (!gitWs || !syncState.git) return;
  try {
    await gitWs.commit(syncState.git.changed.map((c) => c.path), message);
  } catch (e) {
    gitFailed(e);
  }
  await refreshGit();
}
/** Conflicts settled so far; the merge completes once every file has one. */
let settled: Settled = new Map();

export async function gitPull(resolutions?: Settled) {
  if (!gitWs || !app.vault) return;
  const { id } = app.vault;
  const ws = gitWs;
  syncState.status = 'syncing';
  try {
    await locked(id, () => ('readFiles' in ws ? pullClone(ws, resolutions) : pullHere(ws, resolutions)));
    syncState.status = 'idle';
    syncState.message = '';
  } catch (e) {
    gitFailed(e);
  }
  await refreshGit();
}
async function pullHere(ws: GitHubWorkspace, resolutions?: Settled) {
  await ws.fetch();
  const r = await ws.pull(resolutions);
  if (!r.conflicts.length) settled = new Map();
  report(r);
  if (!r.updated.length) return;
  await app.reloadFromStore();
  tabs?.changed(r.updated);
}
async function pullClone(ws: IsoGitWorkspace, resolutions?: Settled) {
  if (!resolutions) await ws.fetch();
  const texts = resolutions && new Map([...resolutions].map(([path, s]) => [path, s.text]));
  // Merging rewrites the working tree: hold saves for that moment, not for the download.
  const { r, before, after } = await app.exclusive(async () => {
    const before = await ws.readFiles();
    const r = await ws.pull(texts, undefined, { fetched: true });
    return { r, before, after: r.updated.length ? await ws.readFiles() : before };
  });
  if (!resolutions || !r.conflicts.length) settled = new Map();
  report({ ...r, duplicates: [] });
  if (r.updated.length) await app.commitFiles(after, 'pull', { allowUndo: false, skipValidation: true, base: before });
}
export async function gitPush() {
  if (!gitWs || !app.vault) return;
  const { id } = app.vault;
  const ws = gitWs;
  syncState.status = 'syncing';
  try {
    const r = await locked(id, () => ws.push());
    if (!r?.ok) throw new Error(r?.message ?? 'Push failed');
    syncState.status = 'idle';
    syncState.message = '';
    syncState.invalid = [];
    toasts.show(way(app.vault) === 'api' ? 'Pushed to GitHub' : 'Pushed', { tone: 'ok' });
  } catch (e) {
    gitFailed(e);
  }
  await refreshGit();
}

// ------------------------------------------------------------------ start

export function startSync() {
  if (typeof window === 'undefined') return;
  const online = () => {
    if (!navigator.onLine) syncState.status = 'offline';
    else if (syncState.status === 'offline') syncState.status = 'idle';
  };
  window.addEventListener('online', online);
  window.addEventListener('offline', online);
  online();

  tabs = new TabCoordinator({
    onRole: (role) => (app.readOnly = role === 'follower'),
    onChanged: () => void app.reloadFromStore().then(() => refreshGit()),
  });
  window.addEventListener('pl:edit-here', () => {
    tabs?.editHere();
    void refreshGit();
  });

  app.onSaved = async (_vault, paths) => {
    void persistStorage();
    tabs?.changed(paths);
    if (gitWs) {
      // Awaited: the next save or pull must find the working tree up to date.
      if ('readFiles' in gitWs) await gitWs.writeFiles(paths.map((p) => ({ path: p, text: app.files[p] ?? null })));
      void refreshGit();
    } else scheduler?.saved();
    void refreshPending();
  };

  // Follow the open vault.
  $effect.root(() => {
    $effect(() => {
      const v = app.vault;
      if (!v || attached(v) === currentVault) return;
      if (v.provider === 'demo') {
        stopProvider();
        currentVault = attached(v);
        tabs?.leave();
        app.readOnly = false;
        syncState.pending = 0;
        return;
      }
      void attach(v);
    });
  });
}

/** hledger's opinion of a settled conflict, before it is stored. */
export function checkResolution(conflict: FileConflict, text: string) {
  return validate({ ...app.files, [conflict.path]: text }, app.vault!);
}

/** Record a settled conflict and carry on syncing (git: complete the merge). */
export async function resolveConflict(conflict: FileConflict, text: string) {
  if (!app.vault) return;
  if (gitWs) {
    settled.set(conflict.path, { conflict, text });
    syncState.conflicts = syncState.conflicts.filter((c) => c.path !== conflict.path);
    if (!syncState.conflicts.length) await gitPull(settled);
    return;
  }
  if (!engine) return;
  await engine.resolve(app.vault.id, conflict, text);
  app.vault = { ...app.vault, conflicted: true };
  syncState.conflicts = syncState.conflicts.filter((c) => c.path !== conflict.path);
  await app.reloadFromStore();
  await syncNow();
}

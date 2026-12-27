// Sync controller: connects the open vault to its provider (Dropbox, GitHub REST,
// git via proxy, or a folder on disk), schedules syncs, validates merges with
// hledger, and keeps one editing tab per vault.

import { RemoteAuthError, RemoteGone, type FileConflict, type StoredFile, type SyncProvider, type SyncResult, type VaultRecord } from '$lib/contracts/storage';
import { namedByInclude } from '$lib/journal/close';
import { VaultSyncEngine, SyncScheduler, pendingCount, updateFile } from '$lib/sync';
import { FolderPermissionError, FolderProvider } from '$lib/fsa/provider';
import { takeSignInResult } from '$lib/auth';
import { DropboxProvider, DropboxSession } from '$lib/dropbox';
// Not from '$lib/git': its index brings the git library along, which only proxied repositories need.
import { GitHubRestProvider } from '$lib/git/github-rest';
import { GitHubSession } from '$lib/git/github-session';
import type { IsoGitWorkspace } from '$lib/git/workspace';
import { TabCoordinator } from '$lib/pwa/tabs';
import { authConfig, dropboxAppKey } from '$lib/config';
import { belongsTo, hasEnding, makeSnapshot } from '$lib/vault';
import { persistStorage } from '$lib/pwa/register';
import { app } from './app.svelte';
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
  /** Git mode: uncommitted / unpushed state. */
  git = $state.raw<{ changed: { path: string; status: string }[]; ahead: number; behind: number } | null>(null);
}
export const syncState = new SyncState();

let tabs: TabCoordinator | null = null;
let scheduler: SyncScheduler | null = null;
let engine: VaultSyncEngine | null = null;
let provider: SyncProvider | null = null;
let gitWs: IsoGitWorkspace | null = null;
let currentVault: string | null = null;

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
  // A journal kept only on this device has nowhere to upload to.
  const v = app.vault;
  syncState.pending = store && v && v.provider !== 'demo' && v.provider !== 'local' ? await pendingCount(store, v.id) : 0;
}

function report(r: SyncResult) {
  syncState.lastSync = Date.now();
  syncState.conflicts = r.conflicts;
  syncState.invalid = r.invalid;
  if (r.conflicts.length) toasts.show('The same entry was changed in two places. Choose which to keep in Settings → Sync.', { tone: 'error' });
  else if (r.invalid.length) toasts.show('Changes from elsewhere leave the journal with an error, so uploads are paused. See Settings → Sync.', { tone: 'error' });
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
    const r = await tabs.withSyncLock(vault.id, () => engine!.sync(vault, provider!));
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
  if (gitWs) {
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
  syncState.conflicts = [];
  syncState.invalid = [];
}

async function attach(vault: VaultRecord) {
  stopProvider();
  currentVault = vault.id;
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
    } else if (vault.provider === 'github' && vault.remote?.kind === 'github' && vault.remote.transport === 'rest') {
      provider = GitHubRestProvider.fromRemote(vault.remote, githubSession(vault.id).token);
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

// ------------------------------------------------------------------ git mode

/** Update the git status; with `fetch`, first ask the remote what is new. */
export async function refreshGit(fetch = false) {
  if (!gitWs) return;
  const ws = gitWs;
  try {
    if (fetch && navigator.onLine) await ws.fetch();
    const [changed, ab] = await Promise.all([ws.status(), ws.aheadBehind()]);
    if (ws === gitWs) syncState.git = { changed, ...ab };
    if (!fetch || ws !== gitWs) return;
    syncState.message = '';
    if (syncState.status === 'signin') syncState.status = 'idle';
  } catch (e) {
    if (ws !== gitWs) return;
    syncState.message = (e as Error).message;
    if (e instanceof RemoteAuthError) syncState.status = 'signin';
  }
}
export function gitWorkspace(): IsoGitWorkspace | null {
  return gitWs;
}
export async function gitCommit(message: string) {
  if (!gitWs || !syncState.git) return;
  await gitWs.commit(syncState.git.changed.map((c) => c.path), message);
  await refreshGit();
}
/** Conflicts settled so far; the merge completes once every file has one. */
let settled = new Map<string, string>();

export async function gitPull(resolutions?: Map<string, string>) {
  if (!gitWs) return;
  const ws = gitWs;
  syncState.status = 'syncing';
  try {
    await ws.fetch();
    // Merging rewrites the working tree: hold saves for that moment, not for the download.
    const { r, before, after } = await app.exclusive(async () => {
      const before = await ws.readFiles();
      const r = await ws.pull(resolutions, undefined, { fetched: true });
      return { r, before, after: r.updated.length ? await ws.readFiles() : before };
    });
    if (!resolutions || !r.conflicts.length) settled = new Map();
    syncState.conflicts = r.conflicts;
    syncState.invalid = r.invalid;
    if (r.updated.length) await app.commitFiles(after, 'pull', { allowUndo: false, skipValidation: true, base: before });
    syncState.status = 'idle';
    syncState.message = '';
    if (r.conflicts.length) toasts.show('The same entry was changed in two places. Choose which to keep below.', { tone: 'error' });
  } catch (e) {
    syncState.status = 'error';
    syncState.message = (e as Error).message;
  }
  await refreshGit();
}
export async function gitPush() {
  if (!gitWs) return;
  syncState.status = 'syncing';
  const r = await gitWs.push().catch((e: Error) => ({ ok: false, message: e.message }));
  syncState.status = r.ok ? 'idle' : 'error';
  syncState.message = r.ok ? '' : (r.message ?? 'Push failed');
  if (r.ok) toasts.show('Pushed to GitHub', { tone: 'ok' });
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
    onChanged: () => void app.reloadFromStore(),
  });
  window.addEventListener('pl:edit-here', () => tabs?.editHere());

  app.onSaved = async (_vault, paths) => {
    void persistStorage();
    tabs?.changed(paths);
    if (gitWs) {
      // Awaited: the next save or pull must find the working tree up to date.
      await gitWs.writeFiles(paths.map((p) => ({ path: p, text: app.files[p] ?? null })));
      void refreshGit();
    } else scheduler?.saved();
    void refreshPending();
  };

  // Follow the open vault.
  $effect.root(() => {
    $effect(() => {
      const v = app.vault;
      if (!v || v.id === currentVault) return;
      if (v.provider === 'demo') {
        stopProvider();
        currentVault = v.id;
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
    settled.set(conflict.path, text);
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

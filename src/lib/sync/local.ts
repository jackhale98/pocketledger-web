// The local side of sync: how the app records edits so they upload later.
//
// Every save goes through `saveLocal`, which keeps the three-way merge base
// (`base`/`baseRev`) and sets the pending-upload flag (`dirty`). Because the
// flag lives in IndexedDB with the text, pending uploads survive going
// offline, closing the tab and reloading.

import type { StoredFile, VaultStore } from '$lib/contracts/storage';
import type { FileUpdate } from '$lib/store/db';

export interface LocalChange {
  path: string;
  /** New text, or `null` to delete the file. */
  text: string | null;
}

/** A store that can do an atomic read-modify-write (IdbVaultStore, MemoryVaultStore). */
export interface AtomicStore extends VaultStore {
  updateFile(
    vaultId: string,
    path: string,
    fn: (current: StoredFile | undefined) => FileUpdate,
  ): Promise<StoredFile | undefined>;
}

export function isAtomic(store: VaultStore): store is AtomicStore {
  return typeof (store as Partial<AtomicStore>).updateFile === 'function';
}

/** Read-modify-write one file, atomically when the store supports it. */
export async function updateFile(
  store: VaultStore,
  vaultId: string,
  path: string,
  fn: (current: StoredFile | undefined) => FileUpdate,
): Promise<StoredFile | undefined> {
  if (isAtomic(store)) return store.updateFile(vaultId, path, fn);
  const current = await store.getFile(vaultId, path);
  const next = fn(current);
  if (next === null) {
    await store.deleteFile(vaultId, path);
    return undefined;
  }
  if (next === undefined) return current;
  await store.putFiles([next]);
  return next;
}

/** The record after a local edit (pure; exported for tests). */
export function applyLocalEdit(
  current: StoredFile | undefined,
  vaultId: string,
  change: LocalChange,
  now: number,
): FileUpdate {
  if (change.text === null) {
    if (!current) return undefined;
    // Never synced: nothing to delete remotely, just forget it.
    if (current.baseRev === null) return null;
    return { ...current, text: '', deleted: true, dirty: true, modifiedAt: now };
  }
  if (!current) {
    return {
      vaultId,
      path: change.path,
      text: change.text,
      base: null,
      baseRev: null,
      dirty: true,
      modifiedAt: now,
    };
  }
  if (!current.deleted && current.text === change.text) return undefined;
  // Edited back to exactly what was last synced: nothing to upload.
  const dirty = current.baseRev === null || current.base !== change.text;
  const { deleted: _deleted, ...rest } = current;
  return { ...rest, text: change.text, dirty, modifiedAt: now };
}

/** Save edits from the app (autosave, new transactions, deletes). */
export async function saveLocal(
  store: VaultStore,
  vaultId: string,
  changes: LocalChange[],
  now: () => number = Date.now,
): Promise<void> {
  for (const change of changes) {
    await updateFile(store, vaultId, change.path, (cur) =>
      applyLocalEdit(cur, vaultId, change, now()),
    );
  }
}

/** The vault's current texts (tombstones left out), e.g. for an engine snapshot. */
export async function localTexts(store: VaultStore, vaultId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of await store.listFiles(vaultId)) if (!f.deleted) out[f.path] = f.text;
  return out;
}

/** How many files wait to be uploaded (or deleted remotely). */
export async function pendingCount(
  store: VaultStore,
  vaultId: string,
  include: (path: string) => boolean = () => true,
): Promise<number> {
  return (await store.listFiles(vaultId)).filter((f) => f.dirty && include(f.path)).length;
}

/**
 * Save edits only if the vault still holds exactly `latest` (the files the
 * edits were based on and hledger checked). Returns false, writing nothing,
 * when a sync or another tab got there first: rebase and try again.
 */
export async function saveIfUnchanged(
  store: VaultStore,
  vaultId: string,
  latest: Record<string, string>,
  changes: LocalChange[],
  now: () => number = Date.now,
): Promise<boolean> {
  if (!store.updateFiles) {
    const cur = await localTexts(store, vaultId);
    if (!sameTexts(cur, latest)) return false;
    await saveLocal(store, vaultId, changes, now);
    return true;
  }
  return store.updateFiles(vaultId, (files) => {
    const cur: Record<string, string> = {};
    for (const [p, f] of files) if (!f.deleted) cur[p] = f.text;
    if (!sameTexts(cur, latest)) return null;
    const out = new Map<string, StoredFile | null>();
    for (const c of changes) {
      const next = applyLocalEdit(files.get(c.path), vaultId, c, now());
      if (next !== undefined) out.set(c.path, next);
    }
    return out;
  });
}

function sameTexts(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

// ------------------------------------------------------------- recoverable copies

export interface RemovedFile {
  path: string;
  text: string;
  at: number;
}
const REMOVED = (vaultId: string) => `removed:${vaultId}`;
const KEEP = 20;

/** Keep a copy of a file that a sync is about to remove here. */
export async function keepRemoved(store: VaultStore, vaultId: string, path: string, text: string, at = Date.now()) {
  const list = (await store.getSetting<RemovedFile[]>(REMOVED(vaultId))) ?? [];
  await store.setSetting(REMOVED(vaultId), [{ path, text, at }, ...list.filter((f) => f.path !== path || f.text !== text)].slice(0, KEEP));
}
export async function removedFiles(store: VaultStore, vaultId: string): Promise<RemovedFile[]> {
  return (await store.getSetting<RemovedFile[]>(REMOVED(vaultId))) ?? [];
}
export async function forgetRemoved(store: VaultStore, vaultId: string, file: RemovedFile) {
  const list = await removedFiles(store, vaultId);
  await store.setSetting(REMOVED(vaultId), list.filter((f) => !(f.path === file.path && f.at === file.at)));
}

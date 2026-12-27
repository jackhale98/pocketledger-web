// A folder on disk (File System Access API) as a sync target, so it gets the
// same care as Dropbox or GitHub: edits made in another editor are merged, never
// overwritten, and a write only happens while the file is still the one we read.

import { RemoteConflict, RemoteNotFound, type RemoteEntry, type SyncProvider } from '$lib/contracts/storage';
import { assertVaultPath } from '$lib/sync/paths';
import { collectFiles, isLedgerFile, snapshotRevision } from '$lib/vault';

/** The browser wants the person to allow access again (it forgets after a restart). */
export class FolderPermissionError extends Error {
  constructor() {
    super('The browser needs your permission to use this folder again.');
    this.name = 'FolderPermissionError';
  }
}

type Permission = {
  queryPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};
type Entries = { entries(): AsyncIterable<[string, FileSystemHandle]> };

const rev = (text: string) => snapshotRevision({ text });

export class FolderProvider implements SyncProvider {
  readonly kind = 'fsa' as const;
  /** As of the last listing, for the check whether anything changed. */
  #wanted: (path: string) => boolean = isLedgerFile;
  constructor(readonly dir: FileSystemDirectoryHandle) {}

  async allowed(): Promise<boolean> {
    const p = this.dir as unknown as Permission;
    return !p.queryPermission || (await p.queryPermission({ mode: 'readwrite' })) === 'granted';
  }
  /** Must run from a click: browsers only ask in answer to one. */
  async ask(): Promise<boolean> {
    const p = this.dir as unknown as Permission;
    return !p.requestPermission || (await p.requestPermission({ mode: 'readwrite' })) === 'granted';
  }

  /** The files that belong to the journal, except in hidden folders. */
  async files(wanted = this.#wanted): Promise<Record<string, string>> {
    const found = await this.#found();
    return collectFiles([...found.keys()], async (p) => (await found.get(p)!.getFile()).text(), wanted);
  }
  /** Every file there is, whatever it is called. */
  async names(): Promise<string[]> {
    return [...(await this.#found()).keys()];
  }
  async #found(): Promise<Map<string, FileSystemFileHandle>> {
    if (!(await this.allowed())) throw new FolderPermissionError();
    const found = new Map<string, FileSystemFileHandle>();
    const walk = async (d: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, entry] of (d as unknown as Entries).entries()) {
        const path = prefix + name;
        if (entry.kind === 'directory') {
          if (!name.startsWith('.') && name !== 'node_modules') await walk(entry as FileSystemDirectoryHandle, path + '/');
        } else found.set(path, entry as FileSystemFileHandle);
      }
    };
    await walk(this.dir, '');
    return found;
  }

  async list(wanted = this.#wanted): Promise<RemoteEntry[]> {
    this.#wanted = wanted;
    return Object.entries(await this.files()).map(([path, text]) => ({ path, rev: rev(text) }));
  }

  async #locate(path: string, create = false): Promise<{ dir: FileSystemDirectoryHandle; name: string }> {
    const parts = assertVaultPath(path).split('/');
    let dir = this.dir;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
    return { dir, name: parts[parts.length - 1]! };
  }

  async #current(path: string): Promise<string | null> {
    try {
      const { dir, name } = await this.#locate(path);
      return await (await (await dir.getFileHandle(name)).getFile()).text();
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return null;
      throw e;
    }
  }

  async read(path: string) {
    const text = await this.#current(path);
    if (text === null) throw new RemoteNotFound(path);
    return { text, rev: rev(text) };
  }

  async write(path: string, text: string, expected: string | null) {
    const cur = await this.#current(path);
    if (expected ? cur === null || rev(cur) !== expected : cur !== null) throw new RemoteConflict(path);
    const { dir, name } = await this.#locate(path, true);
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(text);
    await w.close();
    return { rev: rev(text) };
  }

  async delete(path: string, expected: string | null) {
    const cur = await this.#current(path);
    if (cur === null) return;
    if (expected && rev(cur) !== expected) throw new RemoteConflict(path);
    const { dir, name } = await this.#locate(path);
    await dir.removeEntry(name);
  }

  async revision() {
    return snapshotRevision(await this.files());
  }
}

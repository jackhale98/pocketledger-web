// "By hand" on github.com: commit, pull and push with nothing but a token (D-042).
//
// Git's own endpoints are closed to web pages, but GitHub's API can read and make the same objects
// (commits, trees, blobs), and api.github.com is open to them. So the journal lives where Automatic keeps
// it, in the vault store, and only the commits differ:
//
//   StoredFile.text       the working copy            StoredFile.dirty   not committed yet
//   StoredFile.base       as last committed here      StoredFile.baseRev its git blob id
//   setting `git:<vault>` the commits not pushed yet, and the branch as last seen (State)
//
// A push makes those commits on GitHub one by one and then moves the branch, never by force.

import { RemoteError, RemoteGone, type FileConflict, type GitStatusEntry, type StoredFile, type VaultStore } from '$lib/contracts/storage';
import { namedByInclude } from '$lib/journal/close';
import type { ValidateHook } from '$lib/sync/engine';
import { keepRemoved } from '$lib/sync/local';
import { merge3 } from '$lib/sync/merge';
import type { GitHubRestProvider } from './github-rest';
import { UncommittedChangesError } from './errors';

type Point = { id: string; tree: string };
/** A commit on GitHub with its files: path → blob id. */
interface Commit extends Point {
  files: Record<string, string>;
  /** Files that are not plain ones: `100755` runs as a program, `120000` is a link. */
  modes: Record<string, string>;
}
interface LocalCommit {
  message: string;
  at: number;
  /** New texts (`null`: deleted), compared with the commit before, or for a merge with `onto`. */
  changes: Record<string, string | null>;
  /** The texts before, of files that no commit above `base` had changed. Only to show what changed. */
  old?: Record<string, string | null>;
  /** A merge: the commit on GitHub it brought in. */
  onto?: Point;
}
interface State {
  /** The newest commit on GitHub that is part of this copy. */
  base: Commit;
  /** The branch as last seen, and how many commits it is ahead of `base`. */
  remote: Commit;
  behind: number;
  /** What the first of `commits` follows. */
  from: Point;
  commits: LocalCommit[];
  /** A push of the first `count` commits whose answer never came. */
  pushing?: { id: string; count: number } | undefined;
}

export interface GitHubWorkspaceOptions {
  store: VaultStore;
  vaultId: string;
  branch: string;
  api: GitHubRestProvider;
  /** Which files belong to the journal by their name. */
  belongs: (path: string) => boolean;
  validate?: ((files: Record<string, string>) => ReturnType<ValidateHook>) | undefined;
  now?: () => number;
}

/** A file in two versions. `null`: it is not there; `undefined`: not known here. */
export interface Change {
  path: string;
  before: string | null | undefined;
  after: string | null;
}
/** A commit for the person to look at. */
export interface ShownCommit {
  message: string;
  at: number;
  /** Who made it, when that was not this device. */
  by?: string;
  merge?: boolean;
  files: Change[];
}

/** Conflicts as they were shown, each with the text the person chose. */
export type Settled = Map<string, { conflict: FileConflict; text: string }>;

export interface PullResult {
  updated: string[];
  conflicts: FileConflict[];
  invalid: { path: string; message: string }[];
  /** The same lines added on both sides, kept once. */
  duplicates: { path: string; text: string }[];
}

/** What the commits not pushed yet make of `base`: path → text (`null`: deleted). */
function ahead(s: State): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const c of s.commits) {
    if (c.onto) out.clear(); // a merge lists everything that differs from what it brought in, which is `base` now
    for (const [path, text] of Object.entries(c.changes)) out.set(path, text);
  }
  return out;
}

const BEHIND = 'GitHub has newer commits. Pull first, then push.';
/** Longer texts travel as a blob of their own. */
const INLINE = 1_000_000;

/** The id git gives a file with this text. */
export async function blobId(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class GitHubWorkspace {
  readonly #o: GitHubWorkspaceOptions;
  readonly #key: string;
  readonly #now: () => number;
  #who: { name: string; email: string } | undefined;
  /** Commits already on GitHub, for a push that is tried again: by their parent and time. */
  readonly #made = new Map<string, Point>();

  constructor(options: GitHubWorkspaceOptions) {
    this.#o = options;
    this.#key = `git:${options.vaultId}`;
    this.#now = options.now ?? Date.now;
  }

  // ---------------------------------------------------------------- state

  #files = () => this.#o.store.listFiles(this.#o.vaultId);
  #read = () => this.#o.store.getSetting<State>(this.#key);
  async #state(): Promise<State> {
    const s = await this.#read();
    if (!s) throw new Error('The commits kept on this device are missing. Switch to saving every change by itself, and back again.');
    return s;
  }
  #writing: Promise<unknown> = Promise.resolve();
  /** Change what is stored now, not what was read before a download. */
  #update(fn: (s: State) => State): Promise<void> {
    const run = this.#writing.then(async () => this.#o.store.setSetting(this.#key, fn(await this.#state())));
    this.#writing = run.catch(() => {});
    return run;
  }

  /** Whether the commits of this vault are still kept here. */
  kept = async () => !!(await this.#read());

  /** Take over from Automatic. Only when every file here is exactly the one on GitHub; false otherwise. */
  async begin(): Promise<boolean> {
    const now = await this.#commit(await this.#tip());
    const files = await this.#files();
    for (const f of files) {
      if (now.modes[f.path] === '120000') throw new Error(`${f.path} is a link to another file, which can't be committed by hand here. Use Automatic for this repository.`);
      if (f.dirty || f.deleted || now.files[f.path] !== f.baseRev) return false;
    }
    if (this.#missing(files, Object.keys(now.files), now.modes).length) return false;
    await this.#o.store.setSetting<State>(this.#key, { base: now, remote: now, behind: 0, from: { id: now.id, tree: now.tree }, commits: [] });
    return true;
  }

  /** Hand the files back to Automatic: they are what it left, or what was pushed since. */
  end = () => this.#o.store.setSetting(this.#key, undefined);

  /** Those of `paths` that belong to the journal and are not here. */
  #missing(files: StoredFile[], paths: string[], modes: Commit['modes']): string[] {
    const here = new Set(files.map((f) => f.path));
    const named = namedByInclude(Object.fromEntries(files.filter((f) => !f.deleted).map((f) => [f.path, f.text])));
    return paths.filter((p) => !here.has(p) && modes[p] !== '120000' && (this.#o.belongs(p) || named(p)));
  }

  /** Bring files that belong to the journal since an `include` line or an ending was added. */
  async adopt(): Promise<string[]> {
    const s = await this.#state();
    const mine = ahead(s);
    const paths = [...new Set([...Object.keys(s.base.files), ...mine.keys()])].filter((p) => mine.get(p) !== null);
    const added: string[] = [];
    for (;;) {
      const more = this.#missing(await this.#files(), paths, s.base.modes);
      if (!more.length) return added;
      for (const path of more) await this.#restore(path, mine.get(path) ?? (await this.#o.api.blob(s.base.files[path]!)), mine.has(path) ? null : s.base.files[path]!);
      added.push(...more);
    }
  }
  /** Put a file here as last committed, if it is not here. */
  async #restore(path: string, text: string, id: string | null) {
    const { store, vaultId } = this.#o;
    const file: StoredFile = { vaultId, path, text, base: text, baseRev: id ?? (await blobId(text)), dirty: false, modifiedAt: this.#now() };
    await store.updateFiles!(vaultId, (cur) => (cur.has(path) ? null : new Map([[path, file]])));
  }

  // ---------------------------------------------------------------- GitHub

  async #tip(): Promise<string> {
    const id = await this.#o.api.revision();
    if (id === 'empty') throw new RemoteGone((await this.#files()).length);
    return id;
  }
  async #commit(id: string): Promise<Commit> {
    const { tree } = await this.#o.api.request<{ tree: { sha: string } }>(`git/commits/${id}`);
    const all = await this.#o.api.request<{ tree: { path: string; type: string; sha: string; mode: string }[]; truncated?: boolean }>(`git/trees/${tree.sha}?recursive=1`);
    if (all.truncated) throw new RemoteError(200, 'this repository has too many files', 'GitHub');
    const blobs = all.tree.filter((e) => e.type === 'blob');
    return {
      id,
      tree: tree.sha,
      files: Object.fromEntries(blobs.map((e) => [e.path, e.sha])),
      modes: Object.fromEntries(blobs.filter((e) => e.mode !== '100644').map((e) => [e.path, e.mode])),
    };
  }
  /** Where `to` is, seen from `from`; null when GitHub has forgotten `from` (its history was rewritten). */
  async #compare(from: string, to: string): Promise<{ status: string; ahead_by: number } | null> {
    try {
      // The first page would list every changed file.
      return await this.#o.api.request(`compare/${from}...${to}?per_page=1&page=2`);
    } catch (e) {
      if (e instanceof RemoteError && e.status === 404) return null;
      throw e;
    }
  }

  /** Ask GitHub what is new. Touches no file here. */
  async fetch(): Promise<void> {
    const s = await this.#state();
    const id = await this.#tip();
    if (id !== s.remote.id) {
      const remote = await this.#commit(id);
      // A push whose answer got lost may have arrived after all.
      const sent = s.pushing;
      const arrived = sent && (id === sent.id || ['ahead', 'identical'].includes((await this.#compare(sent.id, id))?.status ?? ''));
      const base = arrived ? (id === sent.id ? remote : await this.#commit(sent.id)) : s.base;
      const behind = id === base.id ? 0 : Math.max(1, (await this.#compare(base.id, id))?.ahead_by ?? 1);
      await this.#update((cur) =>
        // A pull or push that ended meanwhile knows better.
        cur.base.id !== s.base.id || cur.remote.id !== s.remote.id || cur.pushing?.id !== sent?.id
          ? cur
          : {
              ...cur,
              remote,
              base,
              behind,
              pushing: undefined,
              ...(arrived ? { from: { id: base.id, tree: base.tree }, commits: cur.commits.slice(sent.count) } : {}),
            },
      );
    }
  }

  // ---------------------------------------------------------------- here

  /** Commits made here and not pushed, and commits on GitHub not pulled. */
  async aheadBehind(): Promise<{ ahead: number; behind: number }> {
    const s = await this.#state();
    return { ahead: s.commits.length, behind: s.behind };
  }

  async status(): Promise<GitStatusEntry[]> {
    return (await this.#files()).filter((f) => f.dirty).map((f) => ({ path: f.path, status: f.deleted ? 'deleted' : f.baseRev === null ? 'added' : 'modified' }));
  }
  async diff(path: string): Promise<{ before: string | null; after: string | null }> {
    const f = await this.#o.store.getFile(this.#o.vaultId, path);
    return { before: f?.baseRev != null ? f.base : null, after: f && !f.deleted ? f.text : null };
  }

  /** The commits not pushed yet, newest first, with what each of them changed. */
  async commits(): Promise<ShownCommit[]> {
    const s = await this.#state();
    const now = new Map<string, string | null>();
    const out: ShownCommit[] = [];
    for (const c of s.commits) {
      if (c.onto) now.clear();
      const files = Object.entries(c.changes).map(([path, after]) => ({ path, before: now.has(path) ? now.get(path) : c.old?.[path], after }));
      for (const f of files) now.set(f.path, f.after);
      // A merge repeats what the commits before it say.
      out.push({ message: c.message, at: c.at, ...(c.onto ? { merge: true, files: [] } : { files }) });
    }
    return out.reverse();
  }

  /** The newest commit seen on GitHub. */
  async newest(): Promise<string> {
    return (await this.#state()).remote.id;
  }

  /** What a pull would bring: the commits on GitHub, newest first, and how they change this journal's files. */
  async incoming(): Promise<{ at: string; commits: ShownCommit[]; files: Change[] }> {
    const { base, remote, ...s } = await this.#state();
    if (base.id === remote.id) return { at: remote.id, commits: [], files: [] };
    const { api } = this.#o;
    const here = new Map((await this.#files()).map((f) => [f.path, f]));
    const mine = ahead({ base, remote, ...s });
    const named = namedByInclude(Object.fromEntries([...here].map(([p, f]) => [p, f.text])));
    const paths = [...new Set([...Object.keys(base.files), ...Object.keys(remote.files)])]
      .filter((p) => base.files[p] !== remote.files[p] && remote.modes[p] !== '120000' && (here.has(p) || mine.has(p) || this.#o.belongs(p) || named(p)))
      .sort();
    const text = async (id: string | undefined, f?: StoredFile) => (!id ? null : f?.baseRev === id ? f.base! : api.blob(id));
    const files = await Promise.all(paths.map(async (path) => ({ path, before: await text(base.files[path], here.get(path)), after: await text(remote.files[path]) })));
    type Listed = { commits?: { commit: { message: string; author: { name: string; date: string } | null }; parents: unknown[] }[] };
    const { commits = [] } = await api.request<Listed>(`compare/${base.id}...${remote.id}?per_page=100`).catch((e: unknown): Listed => {
      if (e instanceof RemoteError && e.status === 404) return {}; // the history was rewritten
      throw e;
    });
    return {
      at: remote.id,
      files,
      commits: commits.map(({ commit: c, parents }) => ({ message: c.message, at: Date.parse(c.author?.date ?? ''), by: c.author?.name ?? '', merge: parents.length > 1, files: [] })).reverse(),
    };
  }

  async commit(paths: string[], message: string): Promise<void> {
    const files = (await this.#files()).filter((f) => f.dirty && paths.includes(f.path));
    if (!files.length) throw new Error('Nothing to commit');
    const changes = Object.fromEntries(files.map((f) => [f.path, f.deleted ? null : f.text]));
    const ids = new Map(await Promise.all(files.map(async (f) => [f.path, f.deleted ? null : await blobId(f.text)] as const)));
    // The commit first: cut short here, the files still show as changed. The other way round they'd never be pushed.
    await this.#update((s) => {
      const known = ahead(s);
      const old = Object.fromEntries(files.filter((f) => !known.has(f.path)).map((f) => [f.path, f.baseRev === null ? null : f.base]));
      return { ...s, commits: [...s.commits, { message: message.trim(), at: this.#now(), changes, old }] };
    });
    await this.#o.store.updateFiles!(this.#o.vaultId, (cur) => {
      const out = new Map<string, StoredFile | null>();
      for (const [path, text] of Object.entries(changes)) {
        const f = cur.get(path);
        if (!f) continue;
        // Edited again meanwhile: that part is the next change.
        if (text === null) out.set(path, f.deleted ? null : { ...f, base: null, baseRev: null, dirty: true });
        else out.set(path, { ...f, base: text, baseRev: ids.get(path)!, dirty: !!f.deleted || f.text !== text });
      }
      return out;
    });
  }

  // ---------------------------------------------------------------- pull

  /**
   * Bring in what `fetch` found. Without commits of one's own the files simply move on; with some, a merge
   * commit joins the two. Lines changed on both sides come back as `conflicts` and nothing changes: call
   * again with `settled`. A file with uncommitted edits is never touched.
   */
  async pull(settled?: Settled): Promise<PullResult> {
    for (;;) {
      const s = await this.#state();
      const r = await this.#merge(s, settled);
      if (r) return r;
      // Something was saved while downloading: look again.
    }
  }

  async #merge(s: State, settled?: Settled): Promise<PullResult | null> {
    const { base, remote } = s;
    const none: PullResult = { updated: [], conflicts: [], invalid: [], duplicates: [] };
    if (base.id === remote.id) return { ...none, updated: await this.adopt() };

    const mine = ahead(s);
    // Committed here and let go of since: without its text it would look deleted.
    for (const [path, text] of mine) if (text !== null) await this.#restore(path, text, null);
    const files = new Map((await this.#files()).map((f) => [f.path, f]));
    const texts = new Map<string, string>();
    const blob = async (id: string) => texts.get(id) ?? (texts.set(id, await this.#o.api.blob(id)), texts.get(id)!);

    /** What becomes of a file, when anything does. */
    const next = new Map<string, { text: string; id: string } | null>();
    const blocked: string[] = [];
    const { conflicts, duplicates } = none;
    const left = new Set([...Object.keys(base.files), ...Object.keys(remote.files)].filter((p) => base.files[p] !== remote.files[p] && remote.modes[p] !== '120000'));
    for (;;) {
      const now: Record<string, string> = {};
      for (const f of files.values()) if (f.base !== null) now[f.path] = f.base;
      for (const [p, n] of next) if (n) now[p] = n.text;
      const named = namedByInclude(now);
      const batch = [...left].filter((p) => files.has(p) || mine.has(p) || this.#o.belongs(p) || named(p)).sort();
      if (!batch.length) break;
      for (const path of batch) {
        left.delete(path);
        const f = files.get(path);
        const ours = f?.baseRev ?? undefined;
        const theirs = remote.files[path];
        const old = base.files[path];
        if (ours === theirs) continue;
        let to: { text: string; id: string } | null;
        if (ours === old || (ours === undefined && theirs)) to = theirs ? { text: await blob(theirs), id: theirs } : null;
        else if (!theirs) continue; // changed here, deleted there: an edit outlives a deletion, as in Automatic
        else {
          const [b, l, r] = [old ? await blob(old) : '', f!.base!, await blob(theirs)];
          const m = merge3(b, l, r);
          // A choice counts for the two versions it was made between, not for newer ones.
          const s = settled?.get(path);
          const chosen = s?.conflict.local === l && s.conflict.remote === r ? s.text : null;
          const text = chosen ?? (m.clean ? m.text : null);
          if (text === null) {
            conflicts.push({ path, base: old ? b : null, local: l, remote: r, merged: m.text });
            continue;
          }
          if (chosen === null) for (const t of m.duplicates) duplicates.push({ path, text: t });
          to = { text, id: text === r ? theirs : await blobId(text) };
          if (to.id === ours) continue;
        }
        if (f?.dirty) blocked.push(path);
        else next.set(path, to);
      }
    }
    if (blocked.length) throw new UncommittedChangesError(blocked);
    if (conflicts.length) return { ...none, conflicts, duplicates: [] };

    // The files first: cut short here, they are what GitHub has already and the next pull finds nothing to do.
    for (const [path, to] of next) if (!to && files.get(path)?.text.trim()) await keepRemoved(this.#o.store, this.#o.vaultId, path, files.get(path)!.text, this.#now());
    const { vaultId } = this.#o;
    const wrote = await this.#o.store.updateFiles!(vaultId, (cur) => {
      const same = (p: string) => cur.get(p)?.text === files.get(p)?.text && cur.get(p)?.dirty === files.get(p)?.dirty && cur.get(p)?.baseRev === files.get(p)?.baseRev;
      if (![...next.keys()].every(same)) return null;
      return new Map([...next].map(([path, to]) => [path, to && { vaultId, path, text: to.text, base: to.text, baseRev: to.id, dirty: false, modifiedAt: this.#now() }]));
    });
    if (!wrote) return null;

    const changes: LocalCommit['changes'] = {};
    for (const path of new Set([...mine.keys(), ...next.keys()])) {
      const f = files.get(path);
      const to = next.has(path) ? next.get(path)! : f?.baseRev != null ? { text: f.base!, id: f.baseRev } : null;
      if (to ? to.id !== remote.files[path] : remote.files[path]) changes[path] = to?.text ?? null;
    }
    const point = { id: remote.id, tree: remote.tree };
    const merged = s.commits.length > 0;
    await this.#update((cur) => {
      if (cur.commits.length !== s.commits.length) throw new Error('Something was committed during the pull. Pull again.');
      const rest = { ...cur, base: remote, behind: cur.remote.id === remote.id ? 0 : cur.behind };
      return merged ? { ...rest, commits: [...cur.commits, { message: `Merge origin/${this.#o.branch}`, at: this.#now(), changes, onto: point }] } : { ...rest, from: point };
    });
    const updated = [...new Set([...next.keys(), ...(await this.adopt())])];
    return { updated, conflicts, duplicates, invalid: merged ? await this.#check() : [] };
  }

  /** hledger's opinion of what is committed. */
  async #check() {
    if (!this.#o.validate) return [];
    const files = (await this.#files()).filter((f) => f.base !== null && f.baseRev !== null);
    return this.#o.validate(Object.fromEntries(files.map((f) => [f.path, f.base!])));
  }

  // ---------------------------------------------------------------- push

  async push(): Promise<{ ok: boolean; message?: string }> {
    // Also settles whether an earlier push arrived.
    await this.fetch();
    const s = await this.#state();
    const { api, branch } = this.#o;
    if (!s.commits.length) return { ok: true, message: 'Nothing to push' };
    if (s.remote.id !== s.base.id) return { ok: false, message: BEHIND };
    if (s.commits.some((c) => c.onto)) {
      const [first] = await this.#check();
      if (first) return { ok: false, message: `The merged journal has errors (${first.path}: ${first.message}). Fix and commit before pushing.` };
    }
    const who = await this.#author();
    let last = s.from;
    for (const c of s.commits) {
      const key = `${last.id} ${c.at}`;
      const made = this.#made.get(key);
      if (made) {
        last = made;
        continue;
      }
      const under = c.onto?.tree ?? last.tree;
      const tree = [];
      for (const [path, text] of Object.entries(c.changes)) {
        const mode = s.base.modes[path] === '100755' ? '100755' : '100644';
        const what =
          text === null ? { sha: null }
          : text === '' || text.length > INLINE ? { sha: (await api.request<{ sha: string }>('git/blobs', { content: text, encoding: 'utf-8' })).sha }
          : { content: text };
        tree.push({ path, mode, type: 'blob', ...what });
      }
      const sha = tree.length ? (await api.request<{ sha: string }>('git/trees', { base_tree: under, tree })).sha : under;
      const commit = await api.request<{ sha: string }>('git/commits', {
        message: c.message,
        tree: sha,
        parents: [last.id, ...(c.onto ? [c.onto.id] : [])],
        // Without one GitHub credits whoever the token belongs to, at the time of the push.
        ...(who ? { author: { ...who, date: `${new Date(c.at).toISOString().slice(0, 19)}Z` } } : {}),
      });
      this.#made.set(key, (last = { id: commit.sha, tree: sha }));
    }
    const count = s.commits.length;
    // Until here nobody can see any of it. Remembered first, in case the answer never comes.
    await this.#update((cur) => ({ ...cur, pushing: { id: last.id, count } }));
    try {
      await api.request(`git/refs/heads/${encodeURIComponent(branch)}`, { sha: last.id, force: false }, 'PATCH');
    } catch (e) {
      if (!(e instanceof RemoteError) || (e.status !== 409 && e.status !== 422)) throw e;
      if (!/fast.?forward/i.test(e.summary)) return { ok: false, message: `GitHub did not take the push: ${e.summary || `HTTP ${e.status}`}` };
      await this.fetch();
      return { ok: false, message: BEHIND };
    }
    const files = { ...s.base.files };
    for (const [path, text] of ahead(s)) text === null ? delete files[path] : (files[path] = await blobId(text));
    const now: Commit = { ...last, files, modes: s.base.modes };
    // Unless a fetch noticed first.
    await this.#update((cur) => (cur.pushing?.id !== last.id ? cur : { ...cur, base: now, remote: now, behind: 0, from: last, commits: cur.commits.slice(count), pushing: undefined }));
    return { ok: true };
  }

  /** The person the token belongs to, by the address GitHub gives everyone, so that their own stays private. */
  async #author() {
    return (this.#who ??= await this.#o.api
      .user()
      .then((u) => ({ name: u.name || u.login, email: `${u.id}+${u.login}@users.noreply.github.com` }))
      .catch(() => undefined));
  }
}

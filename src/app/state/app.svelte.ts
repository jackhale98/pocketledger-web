// Central app state: the engine, the open vault, its files, and the save pipeline.
//
// Save pipeline: a save is the difference between the files the person was
// looking at and the files they want. One at a time, it is replayed onto the
// newest stored files (a sync or another tab may have moved them on), checked
// by hledger, and written only if nothing changed meanwhile; otherwise it is
// replayed again. hledger's errors go back to the form, which keeps its draft.

import type { AccountInfo, AccountType, CommodityInfo, Engine, EngineError, JournalStats, Txn, VaultSnapshot } from '$lib/contracts/engine';
import type { Patch, TxnDraft } from '$lib/contracts/writer';
import type { VaultRecord, VaultStore } from '$lib/contracts/storage';
import { createEngineClient, EngineCallError, type EngineClient } from '$lib/engine/client';
import { makeSnapshot, guessRootFile, isEntryFile } from '$lib/vault';
import { isConfFile } from '$lib/vault/flags';
import { filesRead } from '$lib/journal/close';
import { demoFiles } from '$lib/vault/demo';
import { windowStart, WINDOW_TXNS } from '$lib/vault/window';
import { writer } from '$lib/journal/writer';
import { StorageSilent, vaultStore } from '$lib/store';
import { localTexts, rebase, saveIfUnchanged, type RebaseConflict } from '$lib/sync';
import { bookChoices, bookFilter, closingFilter, readBooks, scoped, tagValues, type Book } from '../lib/books';
import { capital, shortNames } from '../lib/names';
import { symbolOf, type Sym } from '../lib/symbols';
import { settings } from './settings.svelte';
import { toasts } from './toast.svelte';

export class SaveError extends Error {
  constructor(
    readonly errors: EngineError[],
    /** The same text was changed elsewhere since this edit began. */
    readonly conflicts: RebaseConflict[] = [],
    /** The newest files, when there were conflicts. */
    readonly latest: Record<string, string> = {},
  ) {
    super(errors[0]?.message ?? 'Save failed');
    this.name = 'SaveError';
  }
}

/** A change that can be taken back: only the files it touched, before and after it. */
interface UndoEntry {
  label: string;
  before: Record<string, string>;
  after: Record<string, string>;
}

export interface CommitOptions {
  allowUndo?: boolean;
  /** Save even if hledger can't read the result (only for text already in that state). */
  skipValidation?: boolean;
  /** The files `next` was made from, when that wasn't just now (long edits, uploads). */
  base?: Record<string, string>;
}

const DEMO_ID = 'demo';

/** Two years either side of today: wide enough to exercise every periodic rule's postings. */
function forecastWindow(today = new Date()) {
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  return `${iso(new Date(today.getFullYear() - 2, today.getMonth(), 1))}..${iso(new Date(today.getFullYear() + 2, today.getMonth(), 1))}`;
}
const LAST_VAULT = 'pl:lastVault';

const changedKeys = (a: Record<string, string>, b: Record<string, string>) => Object.keys({ ...a, ...b }).filter((p) => a[p] !== b[p]);
/** The same problem as before, give or take the line it sits on. */
const same = (a: EngineError[], b: EngineError[]) => {
  const key = (e: EngineError) => `${e.file ?? ''} ${e.message.replace(/\d+(-\d+)?(:\d+)?:/g, ':').replace(/^\s*\d+ \|/gm, '|')}`;
  return b.length > 0 && a.every((e) => b.some((o) => key(o) === key(e)));
};

export class AppState {
  engine = $state.raw<EngineClient | null>(null);
  engineStatus = $state<'starting' | 'ready' | 'error'>('starting');
  engineError = $state('');
  /** How much of hledger is here (%), while it is being downloaded. */
  engineDownload = $state<number | null>(null);
  /** Why the journal that was open last can't be opened. */
  startError = $state('');
  engineMs = $state(0);
  engineMode = $state<'cli' | 'reactor'>('cli');
  timings = $state.raw<{ args: string; ms: number }[]>([]);

  vaults = $state.raw<VaultRecord[]>([]);
  vault = $state.raw<VaultRecord | null>(null);
  files = $state.raw<Record<string, string>>({});
  /** Revision of the last snapshot hledger accepted. Views re-query when it changes. */
  revision = $state('');
  loading = $state(false);
  loadErrors = $state.raw<EngineError[]>([]);
  stats = $state.raw<JournalStats | null>(null);

  /** A recent window of transactions (all of them when txnsFrom is null). */
  txns = $state.raw<Txn[]>([]);
  /** First date in the window (inclusive); null = the whole journal is loaded. */
  txnsFrom = $state<string | null>(null);
  loadingOlder = $state(false);
  accounts = $state.raw<AccountInfo[]>([]);
  commodities = $state.raw<CommodityInfo[]>([]);
  payees = $state.raw<string[]>([]);

  undoStack = $state.raw<UndoEntry[]>([]);
  /** Another tab holds the edit lock. */
  readOnly = $state(false);
  /** Called after a successful local save (wired to the sync scheduler). */
  onSaved: ((vault: VaultRecord, paths: string[]) => void | Promise<void>) | null = null;

  private store: VaultStore | null = null;

  /** How this journal is split, if it is, and which part is on screen. */
  books = $derived.by(() => readBooks(this.vault?.books));
  bookValues = $state.raw<string[]>([]);
  bookChoices = $derived.by(() => bookChoices(this.books, this.bookValues));
  book = $state<Book>('');
  setBook(book: Book) {
    this.book = book;
    try {
      if (this.vault) localStorage.setItem(`pl:book:${this.vault.id}`, book);
    } catch {
      /* ignore */
    }
  }
  bookFilter = $derived.by(() => bookFilter(this.books, this.book));
  /** Year-end closing entries, left out of statements and budgets (see closingFilter). */
  closing = $state.raw<string[]>([]);
  /** What lists and reports ask: hledger, limited to the chosen books. A new one after every change to the journal. */
  view: Engine | null = $derived.by(() => (this.revision && this.engine ? scoped(this.engine, this.bookFilter, this.closing) : null));
  get bookName(): string {
    return this.book ? (this.bookChoices.find((c) => c.id === this.book)?.name ?? this.book.slice(1)) : '';
  }

  private names = $derived.by(() => shortNames(this.accounts.filter((a) => a.used || a.declared).map((a) => a.name)));
  /** An account's plain name ("groceries"), or its full name when the person prefers that. */
  private types = $derived(new Map(this.accounts.map((a) => [a.name, a.type])));
  /** Is there a statement to check this account against (a bank, a card, cash, a loan)? */
  onStatement = (account: string): boolean => {
    const type = this.types.get(account);
    return type ? 'ACL'.includes(type) : /^(assets?|liabilit(y|ies)|debts?)(:|$)/i.test(account);
  };
  short(account: string): string {
    return settings.v.fullNames ? account : (this.names.get(account) ?? account.split(':').pop()!);
  }
  /** The same name as a label of its own: "Groceries", and "Travel, cards" when another account ends in "travel" too. */
  label(account: string): string {
    return settings.v.fullNames ? account : capital(this.short(account).split(':').reverse().join(', '));
  }
  /** hledger's type for an account, or that of the nearest account above it. */
  typeOf(account: string): AccountType | null {
    for (let n = account; n; n = n.slice(0, Math.max(0, n.lastIndexOf(':')))) {
      const t = this.types.get(n);
      if (t) return t;
    }
    return null;
  }
  /** Your own money: a bank account, cash, a card, a loan. */
  isMoney = (account: string): boolean => {
    const t = this.typeOf(account);
    return t ? 'ACL'.includes(t) : /^(assets?|liabilit)/i.test(account);
  };
  symbol(account: string): Sym {
    return symbolOf(account, this.typeOf(account), settings.v.symbols[account]);
  }

  get snapshot(): VaultSnapshot | null {
    return this.vault ? makeSnapshot(this.files, this.vault.rootFile) : null;
  }
  get isDemo() {
    return this.vault?.provider === 'demo';
  }
  /** Changes upload on their own (Dropbox, GitHub direct, a folder), so they must be checked first. */
  get syncsItself() {
    const v = this.vault;
    return !!v && (v.provider === 'dropbox' || v.provider === 'fsa' || (v.remote?.kind === 'github' && v.remote.transport === 'rest'));
  }
  get ready() {
    return this.engineStatus === 'ready' && !!this.revision;
  }

  async start() {
    const base = import.meta.env.BASE_URL.replace(/\/?$/, '/');
    this.engine = createEngineClient({
      wasmUrl: `${base}${__ENGINE__.file}`,
      size: __ENGINE__.size,
      sha256: __ENGINE__.sha256,
      ...(__ENGINE__.reactor
        ? { reactor: { wasmUrl: `${base}${__ENGINE__.reactor.file}`, size: __ENGINE__.reactor.size, jsffiUrl: `${base}${__ENGINE__.reactor.jsffi}`, sha256: __ENGINE__.reactor.sha256 } }
        : {}),
      onProgress: (percent) => (this.engineDownload = percent),
      onTiming: (args, ms) => {
        this.timings = [{ args: args.filter((a, i) => !(i < 2 && (a === '-f' || args[i - 1] === '-f')) && a !== '--no-conf').join(' '), ms }, ...this.timings].slice(0, 40);
      },
    });
    this.engine.ready.then(
      ({ ms, mode }) => {
        this.engineMs = ms;
        this.engineMode = mode;
        this.engineStatus = 'ready';
      },
      (e: Error) => {
        this.engineStatus = 'error';
        this.engineError = e.message;
      },
    );
    let last: string | null = null;
    try {
      last = localStorage.getItem(LAST_VAULT);
    } catch {
      /* ignore */
    }
    try {
      this.store = vaultStore();
      this.vaults = await this.store.listVaults();
    } catch (e) {
      // Someone with a journal is told, not shown the demo as if theirs were gone.
      if (last && last !== DEMO_ID) return void (this.startError = (e as Error).message);
      if (!(e instanceof StorageSilent)) this.store = null; // no storage (private mode): demo only
    }
    const target = this.vaults.find((v) => v.id === last) ?? this.vaults[0];
    if (!target) return this.openDemo();
    try {
      await this.openVault(target.id);
    } catch (e) {
      this.startError = (e as Error).message;
    }
  }

  getStore(): VaultStore | null {
    return this.store;
  }

  async refreshVaults() {
    if (this.store) this.vaults = await this.store.listVaults();
  }

  async openDemo() {
    const files = demoFiles();
    const rec: VaultRecord = {
      id: DEMO_ID,
      name: 'Demo',
      provider: 'demo',
      rootFile: 'main.journal',
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
      books: { sets: [{ name: 'Freelance', query: 'acct:freelance' }], other: 'Personal' },
    };
    await this.setVault(rec, files);
  }

  async openVault(id: string) {
    if (id === DEMO_ID) return this.openDemo();
    if (!this.store) return this.openDemo();
    const rec = await this.store.getVault(id);
    if (!rec) return this.openDemo();
    const stored = await this.store.listFiles(id);
    const files: Record<string, string> = {};
    for (const f of stored) if (!f.deleted) files[f.path] = f.text;
    rec.lastOpenedAt = Date.now();
    await this.store.putVault(rec).catch(() => {}); // only the order of the list: a full device must not keep it shut
    await this.setVault(rec, files);
  }

  /** Create a vault from files (import, new journal, or a provider's first download). */
  async createVault(init: Omit<VaultRecord, 'id' | 'createdAt' | 'lastOpenedAt' | 'rootFile'> & { rootFile?: string }, files: Record<string, string>, opts: { synced?: boolean; prepare?: (rec: VaultRecord) => Promise<void> } = {}) {
    if (!this.store) throw new Error('This browser does not allow local storage, so only the demo is available.');
    const rootFile = init.rootFile ?? guessRootFile(files);
    if (!rootFile) throw new Error('No journal was found there.');
    const rec: VaultRecord = { ...init, rootFile, id: crypto.randomUUID(), createdAt: Date.now(), lastOpenedAt: Date.now() };
    await this.store.putVault(rec);
    await this.store.putFiles(
      Object.entries(files).map(([path, text]) => ({
        vaultId: rec.id,
        path,
        text,
        base: opts.synced ? text : null,
        baseRev: null,
        dirty: !opts.synced,
        modifiedAt: Date.now(),
      })),
    );
    await opts.prepare?.(rec);
    await this.refreshVaults();
    await this.setVault(rec, files);
    return rec;
  }

  async deleteVault(id: string) {
    if (!this.store) return;
    const rec = await this.store.getVault(id);
    await this.store.deleteVault(id);
    // Figures typed but not saved, which hold parts of the journal too.
    for (const what of ['draft', 'reconcile', 'book']) {
      try {
        localStorage.removeItem(`pl:${what}:${id}`);
      } catch {
        /* storage is off: nothing was kept */
      }
    }
    // A git vault also has a clone in its own database.
    if (rec?.remote?.kind === 'github' && rec.remote.transport === 'git') await import('$lib/git/browser').then((g) => g.destroyGitWorkspace(id)).catch(() => {});
    await this.refreshVaults();
    if (this.vault?.id === id) {
      const next = this.vaults[0];
      if (next) await this.openVault(next.id);
      else await this.openDemo();
    }
  }

  async updateVault(patch: Partial<VaultRecord>) {
    if (!this.vault) return;
    const rec = { ...this.vault, ...patch };
    this.vault = rec;
    if (this.store && rec.provider !== 'demo') await this.store.putVault(rec);
    if ('books' in patch) await this.refreshBooks();
    await this.refreshVaults();
  }

  private setVault(rec: VaultRecord, files: Record<string, string>) {
    return this.exclusive(async () => {
      this.vault = rec;
      this.files = files;
      this.bookValues = [];
      this.undoStack = [];
      this.revision = '';
      this.txns = [];
      this.book = '';
      try {
        localStorage.setItem(LAST_VAULT, rec.id);
        const kept = rec.books ? localStorage.getItem(`pl:book:${rec.id}`) : null;
        this.book = kept === 'named' ? `=${this.books?.sets?.[0]?.name ?? ''}` : (kept ?? '');
      } catch {
        /* ignore */
      }
      await this.show(files);
    });
  }

  #queue: Promise<unknown> = Promise.resolve();
  /** Saves, reloads and vault switches run one at a time. Don't nest. */
  exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /** Re-parse the current files with hledger and refresh shared data. */
  reload() {
    return this.exclusive(() => this.show(this.files));
  }

  /** Pick up what a sync or another tab stored. */
  reloadFromStore() {
    return this.exclusive(async () => {
      const files = await this.newest();
      const changed = Object.keys({ ...files, ...this.files }).some((p) => files[p] !== this.files[p]);
      if (changed) await this.show(files);
    });
  }

  /** The files as stored now (other tabs and syncs write there too). */
  private async newest(): Promise<Record<string, string>> {
    if (!this.store || !this.vault || this.vault.provider === 'demo') return this.files;
    return localTexts(this.store, this.vault.id);
  }

  /**
   * Parse `files` and switch to them. Files and the transactions parsed from
   * them change together, so an edit planned at any moment refers to one state.
   */
  private async show(files: Record<string, string>) {
    if (!this.vault || !this.engine) return;
    const snap = makeSnapshot(files, this.vault.rootFile);
    this.loading = true;
    try {
      const r = await this.engine.load(snap);
      if (!r.ok) {
        this.files = files;
        this.loadErrors = r.errors;
        return;
      }
      await this.refreshData(r.stats, snap.revision, files);
    } catch (e) {
      this.files = files;
      this.loadErrors = e instanceof EngineCallError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    } finally {
      this.loading = false;
    }
  }

  /** After a successful engine.load: pull the shared lists views rely on. */
  private async refreshData(stats: JournalStats, revision: string, files: Record<string, string>) {
    const engine = this.engine!;
    // Only a recent window of transactions is fetched (printing every transaction
    // as JSON dominates load time on large journals); older ones load on demand.
    const begin = windowStart(stats, WINDOW_TXNS);
    const txns = await engine.transactions(begin ? { period: { begin } } : {});
    const tagged = Object.values(files).some((t) => t.includes('clopen:')) ? await engine.transactions({ query: ['tag:^clopen$'] }) : [];
    this.closing = closingFilter(files, tagged);
    this.files = files;
    this.loadErrors = [];
    this.stats = stats;
    this.txns = txns;
    this.txnsFrom = begin;
    this.revision = revision;
    // Lists for autocomplete and pickers rarely change on a save: refresh them
    // without holding up the screen (on large journals each is a few hundred ms).
    void this.refreshLists(revision);
  }

  /** The split's tag may have gained or lost values. A part that is gone can't stay on screen. */
  private async refreshBooks() {
    const tag = this.books?.tag;
    const values = tag && this.engine ? await tagValues(this.engine, tag) : [];
    if (!values || tag !== this.books?.tag) return;
    this.bookValues = values;
    if (this.book && !this.bookChoices.some((c) => c.id === this.book)) this.setBook('');
  }

  private async refreshLists(revision: string) {
    const engine = this.engine!;
    try {
      await this.refreshBooks();
      const [payees, accounts, commodities] = [await engine.payees(), await engine.accounts(), await engine.commodities()];
      if (revision !== this.revision) return;
      this.payees = payees;
      this.accounts = accounts;
      this.commodities = commodities;
    } catch {
      /* the next reload refreshes them */
    }
  }

  /** Extend the transaction window further back. Returns false when everything is loaded. */
  async loadOlder(): Promise<boolean> {
    if (!this.txnsFrom || !this.engine || !this.stats || this.loadingOlder) return false;
    this.loadingOlder = true;
    try {
      const end = this.txnsFrom;
      const begin = windowStart({ ...this.stats, lastDate: end }, WINDOW_TXNS * 2);
      const revision = this.revision;
      const older = await this.engine.transactions({ period: { ...(begin ? { begin } : {}), end } });
      if (revision !== this.revision) return true; // the journal changed meanwhile
      this.txns = [...older, ...this.txns];
      this.txnsFrom = begin;
      return !!begin;
    } finally {
      this.loadingOlder = false;
    }
  }

  /** A transaction by hledger index, from the window or (if older) from hledger. */
  async findTxn(index: number, date: string): Promise<Txn | undefined> {
    const hit = this.txns.find((t) => t.index === index);
    if (hit || !this.engine) return hit;
    const next = new Date(date + 'T00:00:00Z');
    next.setUTCDate(next.getUTCDate() + 1);
    const day = await this.engine.transactions({ period: { begin: date, end: next.toISOString().slice(0, 10) } });
    return day.find((t) => t.index === index);
  }


  // ------------------------------------------------------------------ saving

  /** Validate patched files with hledger, then persist. Throws SaveError with hledger's messages. */
  async applyPatches(patches: Patch[], label: string, opts: { allowUndo?: boolean } = {}) {
    await this.commitFiles(writer.apply(this.files, patches), label, opts);
  }

  /** Save `next`, a version of `opts.base` (default: the files on screen). See the top of this file. */
  commitFiles(next: Record<string, string>, label: string, opts: CommitOptions = {}): Promise<void> {
    const base = opts.base ?? this.files;
    const vault = this.vault;
    if (!vault || !this.engine) return Promise.reject(new Error('No vault open'));
    if (this.readOnly) return Promise.reject(new SaveError([{ kind: 'internal', message: 'Another tab is editing this vault. Choose “Edit here” to edit in this tab.' }]));
    return this.exclusive(async () => {
      if (this.vault?.id !== vault.id) throw new SaveError([{ kind: 'internal', message: 'Another journal was opened before this was saved.' }]);
      for (let attempt = 0; attempt < 5; attempt++) {
        if (await this.commitOnce(base, next, label, opts)) return;
      }
      throw new SaveError([{ kind: 'internal', message: 'The journal kept changing while saving. Try again in a moment.' }]);
    });
  }

  /** One try; false when the stored files moved on and it should be replayed. */
  private async commitOnce(base: Record<string, string>, next: Record<string, string>, label: string, opts: CommitOptions): Promise<boolean> {
    const vault = this.vault!;
    const latest = await this.newest();
    const { files, changed, conflicts } = rebase(base, next, latest);
    if (conflicts.length) {
      const where = conflicts.map((c) => c.path).join(', ');
      throw new SaveError([{ kind: 'internal', message: `The same lines in ${where} were changed on another device or tab after you opened this, so nothing was saved. Close it and open it again to see the latest version.` }], conflicts, latest);
    }
    if (!changed.length) {
      if (changedKeys(latest, this.files).length) await this.show(latest);
      return true;
    }
    const snap = makeSnapshot(files, vault.rootFile);
    const loaded = await this.validate(snap, latest, !!opts.skipValidation);
    if (this.store && vault.provider !== 'demo') {
      const saved = await saveIfUnchanged(this.store, vault.id, latest, changed.map((path) => ({ path, text: files[path] ?? null })));
      if (!saved) return false;
    }
    if (opts.allowUndo !== false) {
      const pick = (from: Record<string, string>) => Object.fromEntries(changed.filter((p) => from[p] != null).map((p) => [p, from[p]!]));
      this.undoStack = [...this.undoStack.slice(-19), { label, before: pick(latest), after: pick(files) }];
    }
    if (loaded) await this.refreshData(loaded, snap.revision, files);
    else {
      await this.show(files);
      // hledger can't read this yet: keep it here until it can.
      if (this.loadErrors.length && this.syncsItself && !vault.conflicted) await this.updateVault({ conflicted: true });
    }
    if (vault.provider !== 'demo') await this.onSaved?.(vault, changed);
    return true;
  }

  /**
   * Ask hledger to read `snap` and run the checks the person chose. Problems the
   * journal already had (`latest`) don't block an unrelated change. Returns the
   * stats when hledger now has `snap` loaded; null when saving unread text.
   */
  private async validate(snap: VaultSnapshot, latest: Record<string, string>, evenIfUnread: boolean): Promise<JournalStats | null> {
    const engine = this.engine!;
    const before = makeSnapshot(latest, this.vault!.rootFile);
    const restore = () => engine.load(makeSnapshot(this.files, this.vault!.rootFile));
    const r = await engine.load(snap);
    if (!r.ok) {
      if (evenIfUnread) return null;
      const already = this.loadErrors.length > 0 && same(r.errors, this.loadErrors);
      throw new SaveError(already ? [{ kind: 'internal', message: 'The journal already has the problem below, so nothing can be added until it is fixed.' }, ...r.errors] : r.errors);
    }
    const checks: string[][] = [];
    // Periodic (~) rules are only checked by hledger when it generates from them,
    // so validate them over a window around today whenever any file has one.
    if (Object.values(snap.files).some((t) => /^~/m.test(t))) checks.push(['-I', `--forecast=${forecastWindow()}`]);
    if (settings.v.strictChecks.length) checks.push([...settings.v.strictChecks]);
    for (const args of checks) {
      const errs = await engine.check(snap, args);
      if (!errs.length || same(errs, await engine.check(before, args))) continue;
      await restore();
      throw new SaveError(errs);
    }
    return r.stats;
  }

  /** Take back one change (default: the last), leaving everything that came after it. */
  async undo(entry = this.undoStack[this.undoStack.length - 1]) {
    if (!entry || !this.undoStack.includes(entry)) return;
    this.undoStack = this.undoStack.filter((e) => e !== entry);
    try {
      await this.commitFiles(entry.before, `Undo ${entry.label}`, { allowUndo: false, base: entry.after });
      toasts.show(`Undid: ${entry.label}`, { tone: 'ok' });
    } catch (e) {
      const why = e instanceof SaveError && e.conflicts.length ? 'that part has been changed since' : (e as Error).message;
      toasts.show(`Can't undo “${entry.label}”: ${why}`, { tone: 'error' });
    }
  }
  /** For an Undo button that belongs to the change just made. */
  undoLast(): (() => void) | undefined {
    const entry = this.undoStack[this.undoStack.length - 1];
    return entry && (() => void this.undo(entry));
  }

  // ------------------------------------------------------------------ transactions

  addTargetFile(): string {
    const v = this.vault;
    if (!v) return 'main.journal';
    if (v.addTarget && this.files[v.addTarget] != null) return v.addTarget;
    return v.rootFile;
  }

  async addTxn(draft: TxnDraft, targetFile = this.addTargetFile()) {
    const snap = this.snapshot!;
    const patches = writer.planAdd(snap, draft, {
      targetFile,
      dateOrder: settings.v.dateOrder,
      txns: this.txns.filter((t) => t.source?.file === targetFile),
    });
    await this.applyPatches(patches, `add “${draft.description}”`);
  }

  /**
   * Edits below take the files the transaction was opened from (`from`). The change is
   * then replayed on the newest files, so it lands on the right entry even if lines
   * moved, and says so if that entry was changed elsewhere meanwhile.
   */
  private planOn(from: Record<string, string>, plan: (snap: VaultSnapshot) => Patch[], label: string) {
    return this.commitFiles(writer.apply(from, plan(makeSnapshot(from, this.vault!.rootFile))), label, { base: from });
  }

  async editTxn(txn: Txn, draft: TxnDraft, from = this.files, label = `edit “${draft.description}”`) {
    await this.planOn(from, (snap) => writer.planEdit(snap, txn, draft), label);
  }

  async replaceTxnText(txn: Txn, text: string, from = this.files) {
    await this.planOn(from, (snap) => writer.planReplaceText(snap, txn, text), `edit “${txn.description}”`);
  }

  async deleteTxn(txn: Txn, from = this.files) {
    await this.planOn(from, (snap) => writer.planDelete(snap, txn), `delete “${txn.description}”`);
    toasts.show(`Deleted “${txn.description}”`, { action: { label: 'Undo', run: this.undoLast()! } });
  }

  /** Text of a transaction's source span. */
  sourceText(txn: Txn, files = this.files): string | null {
    if (!txn.source) return null;
    const text = files[txn.source.file];
    if (text == null) return null;
    return text.split(/\r?\n/).slice(txn.source.startLine - 1, txn.source.endLine).join('\n');
  }

  /**
   * Re-find a transaction in the current files by the exact text it had when it
   * was opened. Returns it (with its span updated if lines moved) or null if that
   * text is gone or ambiguous — e.g. a sync or another tab changed it — so an edit
   * never lands on the wrong transaction.
   */
  relocate(txn: Txn, text: string | null): Txn | null {
    if (!txn.source || text == null) return null;
    const file = this.files[txn.source.file];
    if (file == null) return null;
    const lines = file.split(/\r?\n/);
    const want = text.split('\n');
    const at = (i: number) => want.every((w, k) => lines[i + k] === w);
    if (at(txn.source.startLine - 1)) return txn;
    const hits: number[] = [];
    for (let i = 0; i + want.length <= lines.length && hits.length < 2; i++) if (at(i)) hits.push(i);
    if (hits.length !== 1) return null;
    return { ...txn, source: { ...txn.source, startLine: hits[0]! + 1, endLine: hits[0]! + want.length } };
  }

  /** The journal file new entries dated `date` should go to: a file named for the year, else the vault's setting. */
  targetFor(date: string): string {
    const year = date.slice(0, 4);
    const journals = this.entryFiles.filter((f) => this.filesRead.has(f));
    const byYear = journals.filter((f) => new RegExp(`(^|/)${year}[^/]*\\.[a-z]+$`, 'i').test(f) || new RegExp(`(^|/)${year}/`).test(f));
    if (byYear.length === 1) return byYear[0]!;
    return this.addTargetFile();
  }

  engineFiles(): string[] {
    return Object.keys(this.files).filter((f) => !isConfFile(f)).sort();
  }
  /** Journals that new entries can go in. */
  entryFiles = $derived.by(() => this.engineFiles().filter(isEntryFile));
  /** The files hledger reads from the main journal: itself, and what it includes. */
  filesRead = $derived.by(() => filesRead(this.files, this.vault?.rootFile ?? ''));
}

export const app = new AppState();

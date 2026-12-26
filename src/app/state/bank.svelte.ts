// The open journal's bank connection. Its address (a user name and password for reading the
// bank's data) and the entries fetched but not added yet stay on this device, with the journal,
// and go when it does. What goes where, and what was left out, is in the journal's rules file.
import { BankError, claim, dayOf, epochOf, fetchBank, refreshed, type BankData } from '$lib/bank/simplefin';
import { FEED_RULES, isMoney, knownIds, newRows, NEW_RULES, readMapping } from '$lib/bank/feed';
import { vaultSecretKey } from '$lib/store/db';
import { app } from './app.svelte';

interface Kept {
  access: string;
  /** Entries from this day on are wanted; '' until the accounts were chosen. */
  from: string;
  /** Last complete answer, and last try (epoch ms). */
  checked: number;
  tried: number;
  data: BankData | null;
}

const HOUR = 3_600_000;
/** SimpleFIN updates about once a day and allows 24 requests. */
const EVERY = 8 * HOUR;
/** Asked again each time, in case the bank adds or corrects something late. */
const OVERLAP = 10 * 86_400;
/** As far back as the first look goes. */
export const EARLIEST_DAYS = 85;

const secret = (vaultId: string) => vaultSecretKey(vaultId, 'simplefin');

class BankState {
  /** The journal `kept` belongs to. */
  #vault = '';
  kept = $state.raw<Kept | null>(null);
  busy = $state(false);
  error = $state('');
  /** The connection was refused: only a new token helps. */
  refused = $state(false);

  /** A connection needs a journal that is kept. */
  possible = $derived(!!app.vault && !app.isDemo && !!app.getStore());
  rules = $derived(app.files[FEED_RULES] ?? NEW_RULES);
  mapping = $derived(readMapping(this.rules));
  accounts = $derived((this.kept?.data?.accounts ?? []).filter(isMoney));
  /** Accounts nobody has decided about yet. */
  undecided = $derived(this.accounts.filter((a) => !this.mapping.has(a.id)));
  ready = $derived(!!this.kept?.from);
  #known = $derived(this.kept?.data ? knownIds(app.entryFiles.map((f) => app.files[f]!)) : new Map<string, Set<string>>());
  /** What the bank has and the journal doesn't. */
  rows = $derived(this.kept?.data && this.ready ? newRows({ ...this.kept.data, accounts: this.accounts }, this.rules, this.#known, this.kept.from) : []);

  async load(vaultId: string) {
    if (vaultId === this.#vault) return;
    this.#vault = vaultId;
    this.kept = null;
    this.error = '';
    this.refused = false;
    const store = app.getStore();
    if (!store || !vaultId || vaultId === 'demo') return;
    const raw = await store.getSecret(secret(vaultId)).catch(() => undefined);
    if (this.#vault !== vaultId) return;
    this.kept = raw ? (JSON.parse(raw) as Kept) : null;
    await this.checkIfDue();
  }

  async #keep(vaultId: string, kept: Kept | null) {
    await app.getStore()!.setSecret(secret(vaultId), kept && JSON.stringify(kept));
    if (this.#vault === vaultId) this.kept = kept;
  }

  /** Use a setup token. It works once, so its answer is stored before anything else is tried. */
  async connect(token: string) {
    await this.#run(async (vault) => {
      const before = this.kept; // this journal's, whichever is open when the answer comes
      const access = await claim(token);
      if (this.#vault === vault) this.refused = false;
      await this.#keep(vault, { access, from: before?.from ?? '', checked: 0, tried: 0, data: before?.data ?? null });
      await this.#fetch(vault);
    });
  }

  check = () => this.#run((vault) => this.#fetch(vault));

  async checkIfDue() {
    const k = this.kept;
    if (!k || (!this.ready && k.data) || this.busy || app.readOnly || !navigator.onLine || document.hidden) return;
    if (Date.now() - k.checked > EVERY && Date.now() - k.tried > HOUR) await this.check();
  }

  async #run(work: (vault: string) => Promise<void>) {
    if (this.busy) return;
    const vault = this.#vault;
    this.busy = true;
    this.error = '';
    try {
      await work(vault);
    } catch (e) {
      if (this.#vault !== vault) return;
      this.error = (e as Error).message;
      if (e instanceof BankError && e.kind === 'refused') this.refused = true;
    } finally {
      this.busy = false;
    }
  }

  async #fetch(vault: string) {
    const k = this.kept;
    if (!k || this.#vault !== vault) return; // it is asked when that journal is opened again
    const now = Date.now();
    await this.#keep(vault, { ...k, tried: now });
    const all = dayOf(now / 1000 - EARLIEST_DAYS * 86_400);
    const wanted = k.from || all;
    // Everything since the last answer, unless an earlier start was asked for since.
    const since = k.checked && k.data ? dayOf(k.checked / 1000 - OVERLAP) : wanted;
    const from = since > wanted ? since : wanted;
    const data = refreshed(k.data, await fetchBank(k.access, from), from);
    // Long since dealt with, or never going to be.
    const old = dayOf(now / 1000 - 400 * 86_400);
    for (const a of data.accounts) a.entries = a.entries.filter((e) => e.date >= old);
    if (this.#vault !== vault || !this.kept) return; // another journal was opened, or the bank was disconnected
    this.refused = false;
    await this.#keep(vault, { ...this.kept, checked: now, tried: now, data });
  }

  /** Bring in entries from this day on. */
  async setFrom(from: string) {
    const k = this.kept;
    if (!k || k.from === from) return;
    // What was fetched reaches back this far already, or everything is asked for again.
    const reaches = !!k.data && !!k.checked && (!k.from ? epochOf(from) >= k.checked / 1000 - (EARLIEST_DAYS + 1) * 86_400 : from >= k.from);
    await this.#keep(this.#vault, { ...k, from, ...(reaches ? {} : { checked: 0 }) });
    if (!reaches) await this.check();
  }

  async disconnect() {
    this.error = '';
    this.refused = false;
    await this.#keep(this.#vault, null);
  }
}
export const bank = new BankState();

/** Follow the open journal, and look for new entries when the app is opened or comes back. */
export function startBank() {
  if (typeof window === 'undefined') return;
  $effect.root(() => {
    $effect(() => {
      void bank.load(app.vault?.id ?? '');
    });
  });
  const look = () => void bank.checkIfDue();
  document.addEventListener('visibilitychange', look);
  window.addEventListener('online', look);
}

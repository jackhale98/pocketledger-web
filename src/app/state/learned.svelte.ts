// What the open journal's own entries say about new ones. Made on this device the first time something asks after a
// change, and kept only in memory.
import type { Txn } from '$lib/contracts/engine';
import { windowStart } from '$lib/vault/window';
import { examplesFrom } from '$lib/learn/examples';
import { tryOut, type Example, type Question, type Suggestion, type TryOut } from '$lib/learn/memory';
import { app } from './app.svelte';
import { settings } from './settings.svelte';

/** Enough to know a household by. Big journals show only their latest entries at first; older ones are asked for. */
const ENOUGH = 3000;

class Learned {
  /** Entries before the ones on screen, for as long as the journal stays as it is. */
  #older = $state.raw<{ revision: string; from: string; txns: Txn[] } | null>(null);
  #asked = '';
  readonly #txns = $derived(this.#older && this.#older.revision === app.revision && this.#older.from === app.txnsFrom ? [...this.#older.txns, ...app.txns] : app.txns);
  readonly examples: Example[] = $derived(app.revision ? examplesFrom(this.#txns, (a) => app.typeOf(a)) : []);
  readonly #tried = $derived(tryOut(this.examples));
  /** How it did on the journal's latest entries, each time knowing only the ones before. */
  readonly result: TryOut = $derived(this.#tried.result);

  /** Look further back than the entries on screen. For pages with many questions; answers improve once it is done. */
  async lookBack(): Promise<void> {
    const { revision, txnsFrom: from, stats, engine } = app;
    if (!settings.v.suggest || !from || !stats || !engine || this.#asked === revision || app.txns.length >= ENOUGH) return;
    this.#asked = revision;
    const begin = windowStart({ ...stats, lastDate: from }, ENOUGH - app.txns.length);
    const txns = await engine.transactions({ period: { ...(begin ? { begin } : {}), end: from } }).catch(() => []);
    if (revision === app.revision) this.#older = { revision, from, txns };
  }

  /** Where entries like this one went, when that is clear enough to say. */
  suggest(q: Question, allowed?: (category: string) => boolean): Suggestion | null {
    if (!settings.v.suggest) return null;
    const { memory, result } = this.#tried;
    const s = memory.suggest(q, allowed);
    return s && s.sure >= result.limit ? s : null;
  }

  /** The same for an entry read from a bank: `bank` and its other line. */
  suggestFor(t: Txn, bank: number): Suggestion | null {
    const p = t.postings[bank];
    const a = p?.amount[0];
    return p && a ? this.suggest({ text: t.description, account: p.account, commodity: a.commodity, amount: Number(a.quantity), date: t.date }) : null;
  }

  /** The account a bank's entries belong to, going by past entries like them. */
  accountOf(txns: Txn[], bankOf: (t: Txn) => number): string | null {
    if (!settings.v.suggest) return null;
    return this.#tried.memory.accountOf(txns.map((t) => ({ text: t.description, amount: Number(t.postings[bankOf(t)]?.amount[0]?.quantity ?? 0) })));
  }
}

export const learned = new Learned();

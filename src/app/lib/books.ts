// Business and personal in one journal: which postings belong to which, as hledger queries.
import type { Books } from '$lib/contracts/storage';
import type { MixedAmount } from '$lib/contracts/amount';
import type { AccountInfo, Engine, QueryOpts, Txn } from '$lib/contracts/engine';
import { sumMixed } from '$lib/engine/decimal';

/** Which set of books is on screen: everything, the named one, or the rest. */
export type Book = '' | 'named' | 'other';

const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Postings whose account has one of the words as a part (`expenses:business:travel`), or that carry it as a tag. */
function namedQuery(books: Books): string {
  const words = books.words.map((w) => w.trim().replace(/"/g, '')).filter(Boolean).map(esc);
  if (!words.length) return 'acct:^$ OR tag:^$';
  const any = words.length > 1 ? `(${words.join('|')})` : words[0]!;
  return `acct:"(^|:)${any}(:|$)" OR tag:"^${any}$"`;
}

export function bookFilter(books: Books | null | undefined, book: Book): string[] {
  if (!books || !book) return [];
  return book === 'named' ? [`expr:${namedQuery(books)}`] : [`expr:not (${namedQuery(books)})`];
}

/** Words commonly used for business accounts that this journal already uses. */
export function guessBooks(accounts: AccountInfo[]): Books | null {
  const parts = new Set(accounts.flatMap((a) => a.name.toLowerCase().split(':')));
  const words = ['business', 'biz', 'freelance', 'freelancing', 'consulting', 'company', 'studio', 'selfemployed', 'self-employed', 'llc', 'ltd'].filter((w) => parts.has(w));
  return words.length ? { name: 'Business', other: 'Personal', words } : null;
}

const REPORTS = ['periodicBalance', 'balanceSheet', 'incomeStatement', 'cashFlow', 'budget'] as const;
const LISTS = ['transactions', 'balance'] as const;

/**
 * The engine with a filter on every list and report, and `reports` (year-end entries to
 * leave out) on statements and budgets only. One account's register is left alone: it is
 * that account's own history. Always a new object, so what depends on it asks again.
 */
export function scoped(engine: Engine, book: string[], reports: string[] = []): Engine {
  const out: Record<string, unknown> = {};
  const add = (names: readonly string[], filters: string[][]) => {
    for (const k of names)
      out[k] = (opts: QueryOpts = {}) => (engine[k as 'balance'] as (o: QueryOpts) => unknown)({ ...opts, filters: [...(opts.filters ?? []), ...filters].filter((f) => f.length) });
  };
  add(LISTS, [book]);
  add(REPORTS, [book, reports]);
  return new Proxy(engine, { get: (t, k) => out[k as string] ?? (t as unknown as Record<string | symbol, unknown>)[k] });
}

/**
 * Year-end entries that would blank a report: `close --retain` empties income and expenses
 * on the last day, and a close/open pair (`clopen:`) empties and refills the balance sheet.
 * A lone opening entry holds real balances, so a `clopen` value counts only when it cancels out.
 */
export function closingFilter(files: Record<string, string>, tagged: Txn[]): string[] {
  const out: string[] = [];
  if (Object.values(files).some((t) => /[;,\s]retain:/.test(t))) out.push('not:tag:^retain$');
  const by = new Map<string, Txn[]>();
  for (const t of tagged) {
    const v = t.tags.find(([k]) => k === 'clopen')?.[1];
    if (v !== undefined) by.set(v, [...(by.get(v) ?? []), t]);
  }
  for (const [v, txns] of by) {
    const accounts = new Map<string, MixedAmount[]>();
    for (const t of txns) for (const p of t.postings) accounts.set(p.account, [...(accounts.get(p.account) ?? []), p.amount]);
    if (txns.length > 1 && [...accounts.values()].every((a) => sumMixed(...a).length === 0)) out.push(`not:tag:^clopen$=^${esc(v)}$`);
  }
  return out;
}

// Parts of one journal to look at on their own (business and personal, two companies, a rented flat),
// as hledger queries: by the values of a tag, or by any queries the person writes.
import type { Books } from '$lib/contracts/storage';
import type { MixedAmount } from '$lib/contracts/amount';
import type { AccountInfo, Engine, QueryOpts, Txn } from '$lib/contracts/engine';
import { noneOf, parseQuery } from '$lib/engine/args';
import { sumMixed } from '$lib/engine/decimal';

/** Which set is on screen: '' everything, 'other' what no set has, or '=' and a tag value or a set's name. */
export type Book = string;

/** Text as a regular expression that matches just it (hledger ignores capitals). A quote can't be written in every query, so any character stands for it. */
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '.');

/** Books as they are now: records from before tags and queries named one set by words. */
export function readBooks(b: Books | null | undefined): Books | null {
  if (!b) return null;
  if (b.tag || b.sets || !b.words) return b;
  const words = b.words.map((w) => w.trim()).filter(Boolean).map(esc);
  const any = words.length > 1 ? `(${words.join('|')})` : words[0];
  return { other: b.other, sets: any ? [{ name: b.name || 'Business', query: `acct:"(^|:)${any}(:|$)" or tag:"^${any}$"` }] : [] };
}

/** The hledger query for one set. */
export function bookFilter(books: Books | null, book: Book): string[] {
  if (!books || !book) return [];
  if (books.tag) {
    const tag = `tag:^${esc(books.tag)}$`;
    return book === 'other' ? [`not:${tag}`] : [`${tag}=^${esc(book.slice(1))}$`];
  }
  const sets = (books.sets ?? []).map((s) => ({ name: s.name, query: parseQuery(s.query) }));
  return book === 'other' ? noneOf(sets.map((s) => s.query)) : (sets.find((s) => `=${s.name}` === book)?.query ?? []);
}

/** What the menu offers after "Everything". `values` are the tag's values in this journal. */
export function bookChoices(books: Books | null, values: string[]): { id: Book; name: string }[] {
  if (!books) return [];
  const sets = books.tag ? values.map((v) => ({ id: `=${v}`, name: v || books.tag! })) : (books.sets ?? []).filter((s) => s.query.trim()).map((s) => ({ id: `=${s.name}`, name: s.name }));
  return sets.length ? [...sets, { id: 'other', name: books.other || (books.tag ? `No ${books.tag}` : 'Everything else') }] : [];
}

/** The values a tag has in this journal, on entries, lines or accounts ('' is the tag on its own); null when hledger can't say. */
export async function tagValues(engine: Engine, tag: string): Promise<string[] | null> {
  const r = await engine.raw(['tags', `^${esc(tag)}$`, '--values', '--empty']);
  if (r.code !== 0) return null;
  if (!r.stdout) return [];
  const seen = new Map<string, string>();
  for (const v of r.stdout.replace(/\n$/, '').split('\n')) if (!seen.has(v.trim().toLowerCase())) seen.set(v.trim().toLowerCase(), v.trim());
  return [...seen.values()];
}

/** Queries for business accounts this journal already uses, to start from. */
export function guessSets(accounts: AccountInfo[]): { name: string; query: string }[] {
  const parts = new Set(accounts.flatMap((a) => a.name.toLowerCase().split(':')));
  const words = ['business', 'biz', 'freelance', 'freelancing', 'consulting', 'company', 'studio', 'selfemployed', 'self-employed', 'llc', 'ltd'].filter((w) => parts.has(w));
  return words.length ? [{ name: 'Business', query: words.map((w) => `acct:${w}`).join(' ') }] : [];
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

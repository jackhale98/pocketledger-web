// From a bank's entries to journal entries. hledger converts them, with a rules file kept
// in the journal: it says which bank account is which journal account, what to leave out,
// and the categories. Each posting that came from a bank carries the bank's id in a tag,
// so the journal itself knows what it already has, on every device.

import type { Status, Txn } from '../contracts/engine';
import type { TxnDraft } from '../contracts/writer';
import { dec } from '../engine/decimal';
import { bottomUp } from '../journal/bulk';
import { setMarks } from '../journal/status';
import { getTag, setTag } from '../journal/tags';
import { apply, draftFromTxn, planAdd, planEdit } from '../journal/writer';
import type { BankAccount, BankData, BankEntry } from './simplefin';

export const FEED_CSV = 'import/simplefin.csv';
export const FEED_RULES = 'import/simplefin.csv.rules';
export const BANK_TAG = 'bank-id';

export const NEW_RULES = `# How hledger reads entries fetched from SimpleFIN: https://hledger.org/hledger.html#csv
skip 1
fields date, description, memo, amount, bank_account, bank_id
decimal-mark .
# The bank has finished these, so they count as cleared. Delete this line to clear them yourself.
status *
# How the journal knows which entries it already has. Keep it.
comment1 ${BANK_TAG}: %bank_id
`;

// ------------------------------------------------------------------ the rules file

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unescape = (s: string) => s.replace(/\\(.)/g, '$1');
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

export interface FeedAccount {
  /** The journal's account; null when this bank account is left out. */
  account: string | null;
  /** Its commodity as the journal writes it. */
  commodity: string;
  /** What the bank calls it, for whoever reads the rules. */
  label?: string;
}

const BLOCK = /^if %bank_account \^(.+)\$[ \t]*\r?\n((?:[ \t]+\S.*(?:\r?\n|$))+)/gm;
const quoted = (c: string) => (/^[^\s\d.,;"-]+$/.test(c) ? c : `"${c}"`);

/** Which journal account each bank account goes to, as the rules say. */
export function readMapping(rules: string): Map<string, FeedAccount> {
  const out = new Map<string, FeedAccount>();
  for (const [, id, body] of rules.matchAll(BLOCK)) {
    const account = /^[ \t]+account1[ \t:]+(.*\S)/m.exec(body!)?.[1];
    if (account) out.set(unescape(id!), { account, commodity: (/^[ \t]+currency[ \t:]+(.*\S)/m.exec(body!)?.[1] ?? '').replace(/^"|"$/g, '') });
    else if (/^[ \t]+skip\b/m.test(body!)) out.set(unescape(id!), { account: null, commodity: '' });
  }
  return out;
}

/** The rules with these bank accounts pointed where the person wants them. Everything else stays as written. */
export function writeMapping(rules: string, mapping: Map<string, FeedAccount>): string {
  const eol = eolOf(rules);
  const left = new Map(mapping);
  const lines = (a: FeedAccount) => (a.account ? [`  account1 ${a.account}`, ...(a.commodity ? [`  currency ${quoted(a.commodity)}`] : [])] : ['  skip']);
  const text = rules.replace(BLOCK, (all, id: string, body: string) => {
    const to = left.get(unescape(id));
    if (!to) return all;
    left.delete(unescape(id));
    const rest = body.split(/\r?\n/).filter((l) => l.trim() && !/^[ \t]+(account1|currency|skip)\b/.test(l));
    return [`if %bank_account ^${id}$`, ...lines(to), ...rest, ''].join(eol);
  });
  if (!left.size) return text;
  const added = [...left].map(([id, a]) => [...(a.label ? [`# ${a.label}`] : []), `if %bank_account ^${escape(id)}$`, ...lines(a), ''].join(eol)).join(eol);
  // Before the first other condition, and its comment: later rules win, and those are the person's own.
  const others = text.search(/^(?:#.*\r?\n)*if\b(?! %bank_account \^.+\$[ \t]*\r?\n[ \t])/m);
  const head = (others < 0 ? text : text.slice(0, others)).replace(/\s*$/, '');
  return `${head}${eol}${eol}${added}${others < 0 ? '' : eol + text.slice(others)}`;
}

/** The rules with one entry of a bank account left out for good. */
export function leaveOut(rules: string, bankAccount: string, id: string): string {
  const eol = eolOf(rules);
  const head = `if %bank_account ^${escape(bankAccount)}$${eol}& %bank_id ^(`;
  const at = rules.indexOf(head);
  if (at >= 0) return `${rules.slice(0, at + head.length)}${escape(id)}|${rules.slice(at + head.length)}`;
  return `${rules.replace(/\s*$/, '')}${eol}${eol}${head}${escape(id)})$${eol}  skip${eol}`;
}

// ------------------------------------------------------------------ what is new

/** Every bank id in the journal with the account of the line it stands on ('' on an entry's first line). */
function* taggedLines(texts: Iterable<string>): Generator<[id: string, account: string]> {
  for (const text of texts) {
    for (let i = text.indexOf(`${BANK_TAG}:`); i >= 0; i = text.indexOf(`${BANK_TAG}:`, i + 1)) {
      const id = /^[^:]+:\s*([^\s,]+)/.exec(text.slice(i, i + 200))?.[1];
      if (!id) continue;
      const line = text.slice(text.lastIndexOf('\n', i) + 1, i);
      const account = /^[ \t]+(?:[*!][ \t]*)?([^;\s].*?)(?: {2,}|\t|$)/.exec(line)?.[1]?.replace(/^[([]|[)\]]$/g, '') ?? '';
      yield [id, account];
    }
  }
}

/** The bank ids in the journal, each with its accounts. */
export function knownIds(texts: Iterable<string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [id, account] of taggedLines(texts)) out.set(id, (out.get(id) ?? new Set()).add(account));
  return out;
}

/** Bank entries that are in the journal twice: two devices added them, sorted differently, before either had synced. */
export function addedTwice(texts: Iterable<string>): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const [id, account] of taggedLines(texts)) {
    const k = `${id}\0${account}`;
    if (account && seen.has(k)) twice.add(id);
    seen.add(k);
  }
  return [...twice];
}

export interface FeedRow {
  bank: BankAccount;
  entry: BankEntry;
  account: string;
}

/**
 * Entries of the chosen accounts that the journal doesn't have. An id counts for its own account;
 * when no other account uses it, finding it anywhere is enough (the account may have been renamed by hand).
 */
export function newRows(data: BankData, rules: string, known: Map<string, Set<string>>, from: string): FeedRow[] {
  const mapping = readMapping(rules);
  const uses = new Map<string, number>();
  for (const a of data.accounts) for (const id of new Set(a.entries.map((e) => e.id))) uses.set(id, (uses.get(id) ?? 0) + 1);
  const rows = data.accounts.flatMap((bank) => {
    const account = mapping.get(bank.id)?.account;
    if (!account) return [];
    return bank.entries
      .filter((e) => {
        if (e.date < from || isLeftOut(rules, bank.id, e.id)) return false;
        const at = known.get(e.id);
        return !at || !(uses.get(e.id) === 1 || at.has(account));
      })
      .map((entry) => ({ bank, entry, account }));
  });
  // hledger works out from the dates which way round a file goes.
  return rows.sort((a, b) => (a.entry.date < b.entry.date ? -1 : a.entry.date > b.entry.date ? 1 : 0));
}

function isLeftOut(rules: string, bankAccount: string, id: string): boolean {
  const head = new RegExp(`^if %bank_account \\^${escape(escape(bankAccount))}\\$[ \\t]*\\r?\\n& %bank_id \\^\\((.*)\\)\\$[ \\t]*\\r?\\n[ \\t]+skip`, 'm');
  return !!head.exec(rules)?.[1]!.split('|').some((x) => unescape(x) === id);
}

const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
export const feedCsv = (rows: FeedRow[]): string =>
  ['date,description,memo,amount,bank_account,bank_id', ...rows.map(({ bank, entry: e }) => [e.date, e.description, e.memo, e.amount, bank.id, e.id].map(cell).join(','))].join('\n') + '\n';

// ------------------------------------------------------------------ choosing accounts

const DOLLARS = ['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'HKD', 'SGD'];
const SYMBOLS: Record<string, string[]> = { USD: ['$', 'US$'], CAD: ['C$', 'CA$', 'CAD$', '$'], EUR: ['€'], GBP: ['£'], JPY: ['¥'], INR: ['₹'], MXN: ['MX$', '$'], AUD: ['A$', 'AU$', '$'], NZD: ['NZ$', '$'] };

/** How the journal writes a bank's currency: as the account does already, else as the journal does, else the usual sign. */
export function commodityFor(currency: string, inAccount: string[], inJournal: string[], feed: string[]): string {
  const several = new Set(feed.filter((c) => DOLLARS.includes(c))).size > 1;
  const names = [currency, ...(SYMBOLS[currency] ?? [])].filter((n) => n !== '$' || currency === 'USD' || !several);
  const seen = (l: string[]) => names.find((n) => l.includes(n));
  return seen(inAccount) ?? seen(inJournal) ?? names.find((n) => n.length === 1) ?? currency;
}

/** Points, miles: SimpleFIN gives their currency as an address. */
export const isMoney = (a: BankAccount) => /^[A-Z]{3}$/.test(a.currency);

/** The journal account a bank account most likely is, or a sensible new name. `taken`: already given to another one. */
export function guessAccount(bank: BankAccount, accounts: { name: string; type: string | null }[], taken: Set<string>): string {
  const card = /card|visa|master|amex|express|credit|loan|mortgage/i.test(bank.name) || (dec(bank.balance).isNegative() && !/check|sav/i.test(bank.name));
  const own = accounts.filter((a) => (card ? a.type === 'L' : a.type === 'A' || a.type === 'C') && !accounts.some((b) => b.name.startsWith(`${a.name}:`)));
  const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(the|account|bank|card|credit|assets?|liabilit(y|ies))$/.test(w)));
  const mine = tokens(`${bank.bank} ${bank.name}`);
  const kind = (s: string) => /check|current|giro/i.exec(s)?.[0] ?? /sav/i.exec(s)?.[0];
  let best = '';
  let most = 0;
  for (const a of own) {
    if (taken.has(a.name)) continue;
    const score = [...tokens(a.name)].filter((w) => mine.has(w)).length * 2 + (kind(a.name) && kind(a.name)?.toLowerCase() === kind(bank.name)?.toLowerCase() ? 1 : 0);
    if (score > most) [best, most] = [a.name, score];
  }
  if (best) return best;
  const root = accounts.map((a) => ({ top: a.name.split(':')[0]!, type: a.type })).find((a) => (card ? a.type === 'L' : a.type === 'A' || a.type === 'C'))?.top ?? (card ? 'liabilities' : 'assets');
  const plain = bank.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\b\d{3,}\b/g, '').replace(/\s+/g, ' ').trim() || 'bank';
  let name = `${root}:${plain}`;
  for (let n = 2; taken.has(name); n++) name = `${root}:${plain} ${n}`;
  return name;
}

// ------------------------------------------------------------------ entries typed by hand

export interface FeedItem {
  account: string;
  commodity: string;
  quantity: string;
  date: string;
  /** The day it happened, when known. */
  on?: string | undefined;
  /** Its other account, or null when it has several. */
  category: string | null;
}

const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86_400_000;
const isOpen = (account: string | null) => !!account && /(^|:)unknown$/.test(account);

export interface Typed {
  txn: Txn;
  /** Which of its own postings are this entry. */
  at: number[];
}

/**
 * Bank entries the journal has already: the same amount in the same account, each once, nearest first.
 * One typed by hand may be up to ten days before the bank posted it or three after. One that came from
 * a bank counts only under an id that isn't among `given`, this connection's own: a partner's separate
 * connection added it, or the bank has numbered it anew. Its day must agree, give or take two.
 */
export function matchTyped(items: FeedItem[], txns: Txn[], given?: ReadonlySet<string>): Map<number, Typed> {
  const open = new Map<string, { txn: Txn; at: number[]; date: string; key: string; tagged: boolean }[]>();
  txns.forEach((txn, n) => {
    if (!txn.source || txn.generated || txn.tags.some(([k]) => k === BANK_TAG)) return;
    const own = txn.postings.filter((p) => !p.generated);
    const byAccount = new Map<string, number[]>();
    const strange: number[] = [];
    own.forEach((p, i) => {
      if (p.amount.length !== 1 || p.type !== 'regular') return;
      const ids = p.tags.flatMap(([k, v]) => (k === BANK_TAG ? [v.trim()] : []));
      if (!ids.length) byAccount.set(p.account, [...(byAccount.get(p.account) ?? []), i]);
      else if (given && !ids.some((id) => given.has(id))) strange.push(i);
    });
    const offer = (account: string, at: number[], tagged = false) => {
      const a = own[at[0]!]!.amount[0]!;
      if (at.some((i) => own[i]!.amount[0]!.commodity !== a.commodity)) return;
      const sum = at.reduce((s, i) => s.plus(dec(own[i]!.amount[0]!.quantity)), dec('0'));
      const k = `${account}\0${a.commodity}\0${sum}`;
      open.set(k, [...(open.get(k) ?? []), { txn, at, date: own[at[0]!]!.date ?? txn.date, key: `${n}:${at.join()}`, tagged }]);
    };
    for (const [account, at] of byAccount) {
      for (const i of at) offer(account, [i]);
      if (at.length > 1) offer(account, at);
    }
    for (const i of strange) offer(own[i]!.account, [i], true);
  });
  const pairs: { i: number; far: number; to: Typed & { key: string } }[] = [];
  items.forEach((it, i) => {
    for (const c of open.get(`${it.account}\0${it.commodity}\0${dec(it.quantity)}`) ?? []) {
      const before = days(it.date, c.date);
      if (c.tagged ? Math.abs(before) > 2 : before > 10 || before < -3) continue;
      pairs.push({ i, far: Math.abs(days(it.on ?? it.date, c.date)), to: c });
    }
  });
  pairs.sort((a, b) => a.far - b.far || a.i - b.i);
  const out = new Map<number, Typed>();
  const used = new Set<string>();
  for (const { i, to } of pairs) {
    const lines = to.at.map((k) => `${to.key.split(':')[0]}:${k}`);
    if (out.has(i) || lines.some((l) => used.has(l))) continue;
    out.set(i, { txn: to.txn, at: to.at });
    for (const l of lines) used.add(l);
  }
  return out;
}

/**
 * Money moved between two of the bank accounts shows up in both. Such a pair becomes one entry:
 * opposite amounts within five days, unless a rule or the person gave either side a category.
 * Returns the side money left → the side it reached.
 */
export function pairTransfers(items: (FeedItem | null)[]): Map<number, number> {
  const found: { from: number; to: number; sure: number; far: number }[] = [];
  items.forEach((a, from) => {
    if (!a || !dec(a.quantity).isNegative()) return;
    items.forEach((b, to) => {
      if (!b || b.account === a.account || b.commodity !== a.commodity || !dec(a.quantity).plus(dec(b.quantity)).isZero()) return;
      const far = Math.abs(days(a.date, b.date));
      const says = (x: FeedItem, y: FeedItem) => (x.category === y.account ? 1 : isOpen(x.category) ? 0 : -1);
      const [x, y] = [says(a, b), says(b, a)];
      if (far <= 5 && x >= 0 && y >= 0) found.push({ from, to, sure: x + y, far });
    });
  });
  found.sort((a, b) => b.sure - a.sure || a.far - b.far || a.from - b.from || a.to - b.to);
  const out = new Map<number, number>();
  const used = new Set<number>();
  for (const f of found) {
    if (used.has(f.from) || used.has(f.to)) continue;
    // Two equally likely partners in different accounts: leave it to the person.
    const rival = !f.sure && found.some((g) => g !== f && !g.sure && g.far === f.far && !used.has(g.from) && !used.has(g.to) && ((g.from === f.from && items[g.to]!.account !== items[f.to]!.account) || (g.to === f.to && items[g.from]!.account !== items[f.from]!.account)));
    if (rival) continue;
    out.set(f.from, f.to);
    used.add(f.from).add(f.to);
  }
  return out;
}

/** What an account held before the first of these entries, so that it ends at the bank's balance. */
export function openingBalance(bank: BankAccount, items: { quantity: string; date: string }[]): string {
  return items.filter((i) => i.date <= bank.balanceDate).reduce((s, i) => s.minus(dec(i.quantity)), dec(bank.balance)).toString();
}

// ------------------------------------------------------------------ writing

/** A comment with this bank id too. One it has already stays: another device may know the entry by that. */
const withId = (comment: string, id: string) => (getTag(comment, BANK_TAG) === null ? setTag(comment, BANK_TAG, id) : `${comment}, ${BANK_TAG}: ${id}`);

/** A comment without its bank ids, for a copy: they say that this very entry is in the journal. */
export function withoutIds(comment: string): string {
  const less = setTag(comment, BANK_TAG, null);
  return less === comment ? comment : withoutIds(less);
}

export interface FeedPlan {
  /** Entries in the journal that the bank now confirms. */
  links: { typed: Typed; id: string; status: Status }[];
  adds: { draft: TxnDraft; file: string }[];
  onStatement: (account: string) => boolean;
}

/** The journal with the bank's entries in it: new ones added, typed ones tagged and marked. */
export function planFeed(files: Record<string, string>, rootFile: string, plan: FeedPlan): Record<string, string> {
  let next = { ...files };
  const at = (t: Txn) => `${t.source!.file}:${t.source!.startLine}`;
  const links = new Map<string, FeedPlan['links']>();
  for (const l of plan.links) links.set(at(l.typed.txn), [...(links.get(at(l.typed.txn)) ?? []), l]);
  for (const txn of bottomUp(plan.links.map((l) => l.typed.txn))) {
    const snap = { rootFile, files: next, revision: '' };
    let d = draftFromTxn(txn, snap);
    if (d.postings.length !== txn.postings.filter((p) => !p.generated).length) throw new Error(`“${txn.description}” of ${txn.date} can't be matched: its lines can't be told apart.`);
    for (const l of links.get(at(txn))!) {
      const first = l.typed.at[0]!;
      d = { ...d, postings: d.postings.map((p, i) => (i === first ? { ...p, comment: withId(p.comment ?? '', l.id) } : p)) };
      if (l.status) d = setMarks(d, l.typed.at, l.status, plan.onStatement);
    }
    next = apply(next, planEdit(snap, txn, d));
  }
  for (const { draft, file } of [...plan.adds].sort((a, b) => (a.draft.date < b.draft.date ? -1 : a.draft.date > b.draft.date ? 1 : 0)))
    next = apply(next, planAdd({ rootFile, files: next, revision: '' }, draft, { targetFile: file }));
  return next;
}

// What a list of entries read from a bank needs, whether they came in a file or over a connection.
import type { CsvPreview, Txn } from '$lib/contracts/engine';
import type { TxnDraft } from '$lib/contracts/writer';
import { dec } from '$lib/engine/decimal';
import { parsePrinted } from '$lib/engine/decode/text';
import { draftFromText } from '$lib/journal/writer';
import { app } from '../state/app.svelte';
import { journalAmount, toJournalNumber } from './amounts';
import { styleOf } from './primary';

export const isUnknown = (account: string) => /(^|:)unknown$/.test(account);
const isCategory = (a: string) => /(^|:)unknown$|^(expenses?|income|revenues?)(:|$)/i.test(a) || ['X', 'R', 'G'].includes(app.accounts.find((x) => x.name === a)?.type ?? '');

/** The posting that says what it was for, in an ordinary two-sided entry; -1 in anything else. */
export function categoryOf(t: Txn): number {
  if (t.postings.length !== 2) return -1;
  return isCategory(t.postings[0]!.account) && !isCategory(t.postings[1]!.account) ? 0 : 1;
}
/** The bank's own posting. */
export const bankOf = (t: Txn): number => (categoryOf(t) === 0 ? 1 : 0);

/** Part of an entry, when it is divided between categories: always a plain positive amount. */
export interface Part {
  account: string;
  quantity: string;
}
/** Categories chosen for single entries, over what the rules say: one, or several with what each gets. */
export type Chosen = Record<number, string | Part[]>;
export const partsOf = (chosen: Chosen, i: number): Part[] | null => (Array.isArray(chosen[i]) ? (chosen[i] as Part[]) : null);
/** An entry's category; the first of several. */
export const accountOf = (p: CsvPreview, chosen: Chosen, i: number): string => {
  const c = chosen[i];
  return (Array.isArray(c) ? c[0]?.account : c) ?? p.txns[i]!.postings[categoryOf(p.txns[i]!)]?.account ?? '';
};
/** What there is to divide, or null for an entry with a price or several currencies. */
export function divisible(t: Txn): { commodity: string; quantity: string } | null {
  const [c, b] = [t.postings[categoryOf(t)], t.postings[bankOf(t)]];
  const [a, x] = [c?.amount[0], b?.amount[0]];
  if (!a || !x || c!.amount.length !== 1 || b!.amount.length !== 1 || a.commodity !== x.commodity || a.cost || x.cost) return null;
  return dec(a.quantity).isZero() ? null : { commodity: a.commodity, quantity: dec(a.quantity).abs().toString() };
}
export function isOpen(p: CsvPreview, chosen: Chosen, i: number): boolean {
  const t = p.txns[i]!;
  return categoryOf(t) < 0 ? t.postings.some((x) => isUnknown(x.account)) : isUnknown(accountOf(p, chosen, i));
}

/** Entry `i` as the journal would write it: hledger's text, with numbers in the journal's own style. */
export function importedDraft(p: CsvPreview, chosen: Chosen, i: number, balances = true): TxnDraft {
  const t = p.txns[i]!;
  const text = p.texts[i];
  let csvMark: '.' | ',' = '.';
  /** Write numbers the way the journal does, even when the bank's file uses the other decimal mark. */
  const restyle = (s: string): string => {
    const m = /^(\s*(?:@@?|==?\*?)\s*)(.+)$/.exec(s);
    if (!m || /[{[]/.test(s)) return s;
    const x = parsePrinted(m[2]!, () => csvMark);
    return m[1]! + journalAmount(x.commodity, x.quantity, styleOf(x.commodity));
  };
  const d: TxnDraft = text
    ? draftFromText(text)
    : { date: t.date, description: t.description, ...(t.status ? { status: t.status } : {}), ...(t.code ? { code: t.code } : {}), postings: t.postings.map((x) => ({ account: x.account })) };
  d.postings.forEach((x, k) => {
    const a = t.postings[k]?.amount[0];
    if (a && (x.amount || !text) && t.postings[k]!.amount.length === 1) {
      csvMark = a.style.decimalMark;
      const known = app.commodities.find((c) => c.symbol === a.commodity)?.style;
      x.amount = toJournalNumber(a.quantity, known ?? a.style);
      x.commodity = a.commodity;
      if (known && known.decimalMark !== a.style.decimalMark) {
        if (x.cost) x.cost = restyle(x.cost);
        if (x.assertion) x.assertion = restyle(x.assertion);
      }
    }
    if (!balances) delete x.assertion;
  });
  const at = categoryOf(t);
  const parts = partsOf(chosen, i);
  if (at >= 0 && d.postings[at]) {
    const line = d.postings[at]!;
    line.account = accountOf(p, chosen, i);
    if (parts) {
      const { commodity, quantity } = t.postings[at]!.amount[0]!;
      const style = app.commodities.find((c) => c.symbol === commodity)?.style ?? t.postings[at]!.amount[0]!.style;
      const write = (x: Part) => toJournalNumber(dec(quantity).isNegative() ? dec(x.quantity).negated().toString() : x.quantity, style);
      // The bank's own notes on this line stay on the first part.
      d.postings.splice(at, 1, ...parts.map((x, k) => ({ ...(k ? {} : line), account: x.account, amount: write(x), commodity })));
    }
  }
  return d;
}

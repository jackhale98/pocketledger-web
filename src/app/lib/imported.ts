// What a list of entries read from a bank needs, whether they came in a file or over a connection.
import type { CsvPreview, Txn } from '$lib/contracts/engine';
import type { TxnDraft } from '$lib/contracts/writer';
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

/** Categories chosen for single entries, over what the rules say. */
export type Chosen = Record<number, string>;
export const accountOf = (p: CsvPreview, chosen: Chosen, i: number) => chosen[i] ?? p.txns[i]!.postings[categoryOf(p.txns[i]!)]?.account ?? '';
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
  if (at >= 0 && d.postings[at]) d.postings[at]!.account = accountOf(p, chosen, i);
  return d;
}

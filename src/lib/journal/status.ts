// Clearing marks. hledger lets the transaction and each posting carry one (`*`
// cleared, `!` pending); a posting without its own has the transaction's.

import type { Status } from '../contracts/engine';

interface Marked {
  account: string;
  status?: Status;
}

/** What hledger counts a posting as. */
export const markOf = (header: Status | undefined, own: Status | undefined): Status => own || header || '';

/**
 * Give the postings at `at` a mark, leaving what every other posting counts as alone.
 *
 * Only accounts with statements (`onStatement`: banks, cards, cash) have something to be
 * checked against, so once those all carry the same mark the entry as a whole does:
 * ticking the bank's side of a grocery bill clears the bill, while a transfer waits for
 * both banks. Returns `d` itself when nothing changes.
 */
export function setMarks<P extends Marked, D extends { status?: Status; postings: P[] }>(d: D, at: Iterable<number>, status: Status, onStatement: (account: string) => boolean): D {
  const header = d.status ?? '';
  const picked = new Set([...at].filter((i) => d.postings[i] && markOf(header, d.postings[i]!.status) !== status));
  if (!picked.size) return d;
  const counts = d.postings.map((p, i) => (picked.has(i) ? status : markOf(header, p.status)));
  const write = (h: Status, own: (i: number) => Status): D => ({
    ...d,
    status: h,
    postings: d.postings.map((p, i) => {
      const s = own(i);
      return s === (p.status ?? '') ? p : { ...p, status: s };
    }),
  });

  const banks = d.postings.flatMap((p, i) => (onStatement(p.account) ? [i] : []));
  const deciding = banks.length ? banks : counts.map((_, i) => i);
  const whole = counts[deciding[0]!]!;
  if (deciding.some((i) => picked.has(i)) && deciding.every((i) => counts[i] === whole)) {
    const isBank = new Set(deciding);
    // The rest follows the entry, unless it was given a mark of its own.
    const own = (i: number): Status => (isBank.has(i) ? '' : picked.has(i) ? (status === whole ? '' : status) : d.postings[i]!.status === whole ? '' : (d.postings[i]!.status ?? ''));
    if (d.postings.every((_, i) => !picked.has(i) || markOf(whole, own(i)) === status)) return write(whole, own);
  }
  // An unmarked posting can't stand under a marked transaction: then each carries its own.
  if (header && counts.some((c) => c === '')) return write('', (i) => counts[i]!);
  return write(header, (i) => (picked.has(i) ? (counts[i] === header ? '' : counts[i]!) : (d.postings[i]!.status ?? '')));
}

/** Give the whole entry one mark, whatever its postings carried. */
export function markAll<P extends Marked, D extends { status?: Status; postings: P[] }>(d: D, status: Status): D {
  return { ...d, status, postings: d.postings.map((p) => (p.status ? { ...p, status: '' as const } : p)) };
}

/** How far an entry has got: its own mark, or what its statement accounts' postings amount to. */
export function entryMark(t: { status: Status; postings: { account: string; status: Status; generated?: boolean }[] }, onStatement: (account: string) => boolean): Status | 'part' {
  const own = t.postings.filter((p) => !p.generated);
  const banks = own.filter((p) => onStatement(p.account));
  const marks = (banks.length ? banks : own).map((p) => markOf(t.status, p.status));
  if (!marks.length || marks.every((m) => m === marks[0])) return marks[0] ?? t.status;
  return marks.includes('*') ? 'part' : '!';
}

/**
 * The one mark a list shows an entry by and filters it by: pending while any of its statement
 * accounts is, cleared once they all are, and otherwise not cleared.
 */
export function listMark(t: Parameters<typeof entryMark>[0], onStatement: (account: string) => boolean): Status {
  const mark = entryMark(t, onStatement);
  if (mark !== 'part') return mark;
  return t.postings.some((p) => !p.generated && onStatement(p.account) && markOf(t.status, p.status) === '!') ? '!' : '';
}

// The simple entry form: one amount that left somewhere and arrived somewhere else.
// Its two lines are always kept as [where it went, where it came from]; the second has no amount.
import type { Txn } from '$lib/contracts/engine';

export type Kind = 'spent' | 'received' | 'moved';

/** What the two lines say it is, or null when the simple form can't show it (neither side is your own money). */
export function kindOf(to: string, from: string, isMoney: (a: string) => boolean): Kind | null {
  if (!to && !from) return 'spent';
  const t = to ? isMoney(to) : !isMoney(from);
  const f = from ? isMoney(from) : !isMoney(to);
  return t && f ? 'moved' : f ? 'spent' : t ? 'received' : null;
}

/** Accounts by how often the latest entries use them; those never used keep their order at the end. */
export function byUse(txns: Pick<Txn, 'date' | 'postings'>[], candidates: string[], latest = 500): string[] {
  const n = new Map<string, number>();
  const last = [...txns].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, latest);
  for (const t of last) for (const a of new Set(t.postings.map((p) => p.account))) n.set(a, (n.get(a) ?? 0) + 1);
  return candidates.map((a, i) => ({ a, i, n: n.get(a) ?? 0 })).sort((x, y) => y.n - x.n || x.i - y.i).map((x) => x.a);
}

/** The first `max` of a list, always in the same places; one chosen from further down takes the last place. */
export function withChosen(list: string[], chosen: string, max: number): string[] {
  const top = list.slice(0, max);
  return !chosen || top.includes(chosen) ? top : [...top.slice(0, Math.min(top.length, max - 1)), chosen];
}

/** hledger's own names for the top accounts, which need no declaration. */
const TOP = /^(assets?|liabilit(y|ies)|debts?|income|revenues?|expenses?)$/i;
/** The account new ones of a kind belong under: "expenses", "personal:expenses". */
export function rootOf(accounts: string[], fallback: string): string {
  const above = [...accounts].sort((a, b) => a.split(':').length - b.split(':').length).find((a) => accounts.some((o) => o.startsWith(a + ':')));
  if (above) return above;
  // Only the accounts at the ends were declared or used: what they all start with.
  const paths = accounts.map((a) => a.split(':').slice(0, -1));
  const top = paths.find((p) => TOP.test(p[0] ?? ''));
  if (top) return top[0]!;
  const same = (paths[0] ?? []).filter((_, i, first) => paths.every((p) => p.slice(0, i + 1).join(':') === first.slice(0, i + 1).join(':')));
  return same.join(':') || fallback;
}

/** Accounts under the part of their name before the last, in the order given. */
export function grouped(accounts: string[]): { at: string; accounts: string[] }[] {
  const out = new Map<string, string[]>();
  for (const a of accounts) {
    const at = a.includes(':') ? a.slice(0, a.lastIndexOf(':')) : '';
    out.set(at, [...(out.get(at) ?? []), a]);
  }
  return [...out].map(([at, list]) => ({ at, accounts: list }));
}

export interface Line {
  account: string;
  amount: string;
  commodity: string;
}
/** Two lines in the simple form's order, with the amount (always above zero) on the side it went to; null when they don't fit. */
export function quickOrder<L extends Line>(a: L, b: L, isMoney: (a: string) => boolean, quantity: (l: L) => number | null): { to: L; from: L; amount: string; commodity: string; kind: Kind } | null {
  const [x, y] = [quantity(a), quantity(b)];
  if (x != null && y != null && (x + y !== 0 || a.commodity !== b.commodity)) return null;
  const flip = x != null ? x < 0 : y != null ? y > 0 : false;
  const [to, from] = flip ? [b, a] : [a, b];
  const says = x != null ? a : b;
  const kind = kindOf(to.account.trim(), from.account.trim(), isMoney);
  return kind && { to, from, amount: says.amount.trim().replace(/^[-+]\s*/, ''), commodity: says.commodity, kind };
}

// An entry in one line, the way a bank statement would say it: money in, money out, or a move between your own accounts.
import type { MixedAmount } from '$lib/contracts/amount';
import type { Posting, Txn } from '$lib/contracts/engine';
import { isNegative, sumMixed } from '$lib/engine/decimal';

export interface Head {
  kind: 'in' | 'out' | 'move';
  /** Never negative for 'out'. */
  amount: MixedAmount;
  /** The accounts, plainly: "groceries, credit card", "checking to savings". */
  where: string;
  /** The account that says what it was: the first category, or where the money went. */
  about: string;
}

export function headline(t: Pick<Txn, 'postings'>, isMoney: (account: string) => boolean, name: (account: string) => string): Head {
  const real = t.postings.filter((p) => p.type !== 'virtual');
  const cash = real.filter((p) => isMoney(p.account));
  const names = (ps: Posting[]) => [...new Set(ps.map((p) => name(p.account)))].join(', ');
  if (cash.length && cash.length < real.length) {
    const amount = sumMixed(...cash.map((p) => p.amount));
    const other = real.filter((p) => !isMoney(p.account));
    const out = amount.length > 0 && amount.every((a) => isNegative(a.quantity));
    const at = { where: [names(other), names(cash)].filter(Boolean).join(', '), about: other[0]!.account };
    return out ? { kind: 'out', amount: amount.map((a) => ({ ...a, quantity: a.quantity.slice(1) })), ...at } : { kind: amount.some((a) => isNegative(a.quantity)) || !amount.length ? 'move' : 'in', amount, ...at };
  }
  const neg = (p: Posting) => p.amount.length > 0 && p.amount.every((a) => isNegative(a.quantity));
  const to = t.postings.filter((p) => !neg(p));
  const from = t.postings.filter(neg);
  return { kind: 'move', amount: sumMixed(...(to.length ? to : t.postings.slice(0, 1)).map((p) => p.amount)), where: [names(from), names(to)].filter(Boolean).join(' to '), about: (to[0] ?? from[0])?.account ?? '' };
}

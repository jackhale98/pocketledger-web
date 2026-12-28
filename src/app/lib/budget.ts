// Reading hledger's `balance --budget`: one line per goal, and what is left of the whole.
// Shared by Budget and Home, so both say the same.
import type { MixedAmount } from '$lib/contracts/amount';
import type { BudgetReport } from '$lib/contracts/engine';
import { dec } from '$lib/engine/decimal';

type D = ReturnType<typeof dec>;
const q = (ma: MixedAmount | null | undefined, c: string) => dec(ma?.find((a) => a.commodity === c)?.quantity ?? '0');
const pctOf = (a: D, b: D) => (b.isZero() || b.isNegative() ? (a.isZero() ? 0 : 999) : a.div(b).times(100).toNumber());

export interface BudgetLine {
  account: string;
  commodity: string;
  goal: D;
  actual: D;
  /** Left over (or overspent) from earlier months. */
  carried: D;
  left: D;
  pct: number;
  /** Shown under the nearest parent that has its own goal. */
  level: number;
}

export function budgetLines(r: BudgetReport, sign: 1 | -1, before: BudgetReport | null): BudgetLine[] {
  const rows = r.rows.filter((x) => x.account !== '<unbudgeted>' && x.cells[0]?.budget?.length);
  const isUnder = (a: string, b: string) => a.startsWith(b + ':');
  const out: BudgetLine[] = [];
  for (const row of rows)
    for (const b of row.cells[0]!.budget!) {
      const c = b.commodity;
      const children = rows.filter((x) => isUnder(x.account, row.account));
      const direct = children.filter((x) => !children.some((y) => y !== x && isUnder(x.account, y.account)));
      // hledger adds a parent row for every group; it is a goal of its own only if it asks for more than its parts.
      const own = q(row.cells[0]!.budget, c).minus(direct.reduce((s, x) => s.plus(q(x.cells[0]!.budget, c)), dec(0)));
      if (children.length && own.isZero()) continue;
      const goal = q(row.cells[0]!.budget, c).times(sign);
      const actual = q(row.cells[0]!.actual, c).times(sign);
      const past = before?.rows.find((x) => x.account === row.account)?.cells[0];
      const carried = past ? q(past.budget, c).minus(q(past.actual, c)) : dec(0);
      const have = goal.plus(carried);
      out.push({ account: row.account, commodity: c, goal, actual, carried, left: have.minus(actual), pct: pctOf(actual, have), level: out.filter((l) => l.commodity === c && isUnder(row.account, l.account)).length });
    }
  return out;
}

/** hledger's grand total for spending, per commodity; what has no goal is in it too (`loose`). */
export function budgetTotals(spend: BudgetReport | null, before: BudgetReport | null, lines: BudgetLine[]) {
  const cell = spend?.totals.cells[0];
  return (cell?.budget ?? []).map(({ commodity: c }) => {
    const past = before?.totals.cells[0];
    const carried = past ? q(past.budget, c).minus(q(past.actual, c)) : dec(0);
    const goal = q(cell!.budget, c);
    const actual = q(cell!.actual, c);
    const covered = lines.filter((l) => l.level === 0 && l.commodity === c).reduce((s, l) => s.plus(l.actual), dec(0));
    return { c, goal, actual, carried, have: goal.plus(carried), left: goal.plus(carried).minus(actual), pct: pctOf(actual, goal.plus(carried)), loose: actual.minus(covered) };
  });
}

const carryKey = (vault: string) => `pl:budget-carry:${vault}`;
/** The month (YYYY-MM) since when unspent money is carried over; '' = each month stands alone. */
export function carryFrom(vault: string): string {
  try {
    return localStorage.getItem(carryKey(vault)) ?? '';
  } catch {
    return '';
  }
}
export function setCarryFrom(vault: string, from: string) {
  try {
    localStorage.setItem(carryKey(vault), from);
  } catch {
    /* this visit only */
  }
}

/** The first day of a month; `m` counts from 0 and may run past either end of the year. */
export const monthBegin = (y: number, m: number) => new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);

/** How much of a span has passed by the end of `today`, 0 to 1. */
export function elapsed(span: { begin: string; end: string }, today: string): number {
  const [b, e, t] = [span.begin, span.end, today].map((d) => Date.parse(d)) as [number, number, number];
  return Math.min(1, Math.max(0, (t + 86400000 - b) / (e - b)));
}

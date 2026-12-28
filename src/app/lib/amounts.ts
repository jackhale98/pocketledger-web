// Parsing what people type into amount fields, and balancing drafts locally
// (a hint only: hledger has the final word when the draft is saved).
import { dec, Decimal, formatAmount } from '$lib/engine/decimal';
import { canonicalNumber, parseNumber } from '$lib/journal/writer';
import type { AmountStyle } from '$lib/contracts/amount';

export interface ParsedAmount {
  /** Canonical decimal ('.' mark), or null if empty. */
  quantity: string | null;
  /** Commodity typed inline ("$12", "12 EUR"), if any. */
  commodity: string | null;
  error?: string;
}

/** Parse "12.50", "-1,234.5", "$12", "12 EUR", "1.234,50" (with decimalMark ','), "=12*3" (simple expression). */
export function parseAmountInput(raw: string, decimalMark: '.' | ',' = '.'): ParsedAmount {
  let s = raw.trim();
  if (!s) return { quantity: null, commodity: null };
  let commodity: string | null = null;
  const lead = /^(-?)\s*([^\d\s.,+\-=()]+)\s*(.*)$/.exec(s);
  if (lead && lead[2]) {
    commodity = lead[2];
    s = (lead[1] ?? '') + (lead[3] ?? '');
  } else {
    const trail = /^(.*?[\d.,)])\s*([^\d\s.,+\-*/=()]+)$/.exec(s);
    if (trail) {
      commodity = trail[2]!;
      s = trail[1]!;
    }
  }
  if (commodity) commodity = commodity.replace(/^"|"$/g, '');
  s = s.replace(/\s+/g, '');
  // The writer's own reading of numbers, so what the form shows is what gets written:
  // in a comma journal "1.234" is one thousand and "12.50" is twelve and a half.
  const normalise = (t: string) =>
    t.replace(/[.,]?\d[\d.,]*/g, (n) => {
      if (/^0[.,]\d+$/.test(n)) return n.replace(',', '.');
      const p = parseNumber(n, decimalMark);
      if (!p) throw new Error('bad');
      return canonicalNumber(p);
    });
  try {
    if (/^=?[\d.,+\-*/()]+$/.test(s) && /[+*/]|\d-\d/.test(s.replace(/^=/, ''))) {
      // A tiny calculator: 12.5+3.20, 3*4.99
      const expr = normalise(s.replace(/^=/, ''));
      if (!/^[\d.+\-*/()]+$/.test(expr)) throw new Error('bad');
      return { quantity: evalExpr(expr).toString(), commodity };
    }
    const n = normalise(s);
    if (!/^[-+]?\d*\.?\d+$|^[-+]?\d+\.$/.test(n)) return { quantity: null, commodity, error: 'Not a number' };
    return { quantity: dec(n.replace(/\.$/, '')).toString(), commodity };
  } catch {
    return { quantity: null, commodity, error: 'Not a number' };
  }
}

/** Shunting-free recursive descent over + - * / ( ) with exact decimals. */
function evalExpr(expr: string): Decimal {
  let i = 0;
  const peek = () => expr[i];
  const num = (): Decimal => {
    if (peek() === '(') {
      i++;
      const v = add();
      i++;
      return v;
    }
    if (peek() === '-') {
      i++;
      return num().neg();
    }
    const m = /^\d*\.?\d+/.exec(expr.slice(i));
    if (!m) throw new Error('bad');
    i += m[0].length;
    return dec(m[0]);
  };
  const mul = (): Decimal => {
    let v = num();
    while (peek() === '*' || peek() === '/') {
      const op = expr[i++];
      const r = num();
      v = op === '*' ? v.times(r) : v.div(r);
    }
    return v;
  };
  const add = (): Decimal => {
    let v = mul();
    while (peek() === '+' || peek() === '-') {
      const op = expr[i++];
      const r = mul();
      v = op === '+' ? v.plus(r) : v.minus(r);
    }
    return v;
  };
  const v = add();
  if (i !== expr.length) throw new Error('bad');
  return v.toDecimalPlaces(10);
}

/** An amount to write into a journal: never rounded, no thousands separators, at least the usual decimals. */
export function journalAmount(commodity: string, q: string, style: AmountStyle): string {
  const decimals = (q.split('.')[1] ?? '').length;
  return formatAmount({ commodity, quantity: q, style: { ...style, digitGroups: null } }, { group: false, precision: Math.max(style.precision ?? 0, decimals) });
}

/** Render a canonical quantity for writing into a journal using a commodity style's decimal mark. */
export function toJournalNumber(q: string, style?: AmountStyle): string {
  return style?.decimalMark === ',' ? q.replace('.', ',') : q;
}

/** "12.5" with the zeros that were typed: "12,50" is written as 12.50 even in a currency the journal hasn't seen. */
export function withTypedZeros(quantity: string, raw: string): string {
  const typed = /\d[.,](\d+)\D*$/.exec(raw)?.[1] ?? '';
  const [whole, fraction = ''] = quantity.split('.') as [string, string?];
  // Three digits after a mark may be thousands.
  if (typed.length <= fraction.length || typed.length === 3 || typed.replace(/0+$/, '') !== fraction || /[+*/()=]|\d-/.test(raw)) return quantity;
  return `${whole}.${typed}`;
}

export interface BalanceLine {
  quantity: string | null;
  commodity: string;
  hasCost: boolean;
}

export interface BalanceState {
  /** Sum per commodity of the written amounts. */
  sums: Map<string, Decimal>;
  blanks: number;
  /** Local verdict: 'ok' balanced or one blank to infer; 'unbalanced'; 'unknown' (costs / multi-commodity: let hledger decide). */
  status: 'ok' | 'unbalanced' | 'unknown' | 'empty';
}

export function balanceOf(lines: BalanceLine[]): BalanceState {
  const sums = new Map<string, Decimal>();
  let blanks = 0;
  let cost = false;
  let filled = 0;
  for (const l of lines) {
    if (l.hasCost) cost = true;
    if (l.quantity == null) {
      blanks++;
      continue;
    }
    filled++;
    sums.set(l.commodity, (sums.get(l.commodity) ?? dec(0)).plus(l.quantity));
  }
  if (filled === 0) return { sums, blanks, status: 'empty' };
  const nonzero = [...sums.values()].filter((v) => !v.isZero()).length;
  if (cost || (sums.size > 1 && nonzero > 1 && blanks === 0)) return { sums, blanks, status: 'unknown' };
  if (blanks === 1) return { sums, blanks, status: sums.size <= 1 || nonzero <= 1 ? 'ok' : 'unknown' };
  if (blanks > 1) return { sums, blanks, status: 'unbalanced' };
  return { sums, blanks, status: nonzero === 0 ? 'ok' : 'unbalanced' };
}

export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

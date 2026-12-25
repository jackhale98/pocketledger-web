import type { AccountType } from '../../contracts/engine';

/** `hledger accounts --types` lines: `assets:bank   ; type: A` */
export function decodeAccountTypes(stdout: string): { name: string; type: AccountType | null }[] {
  const out: { name: string; type: AccountType | null }[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const m = /^(.*?)\s*(?:;\s*type:\s*([ALERXCVGUM]))?\s*$/.exec(raw);
    if (!m) continue;
    out.push({ name: m[1]!.trim(), type: (m[2] as AccountType | undefined) ?? null });
  }
  return out;
}

export const decodeLines = (stdout: string): string[] =>
  stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

export interface PricePoint {
  date: string;
  commodity: string;
  /** Price amount as written by hledger, e.g. "$1.08" or "1.12 EUR". */
  price: string;
  /** Numeric part as a canonical decimal string ('.' mark). */
  quantity: string;
  /** Commodity the price is in. */
  in: string;
}

/** How a commodity writes decimals, when it is known. */
export type MarkOf = (commodity: string) => '.' | ',' | undefined;

/**
 * An amount as hledger prints it ("$1,080.50", "-1.080,50 EUR"), as an exact quantity and commodity.
 * "1.125" could be a fraction or a thousand: `markOf` settles it, and without it a lone mark is a decimal one.
 */
export function parsePrinted(text: string, markOf?: MarkOf): { quantity: string; commodity: string } {
  const quoted = /"([^"]*)"/.exec(text)?.[1];
  const rest = text.replace(/"[^"]*"/, ' ');
  const num = /\d(?:[\d.,'\s\u00a0\u202f]*\d)?/.exec(rest)?.[0] ?? '0';
  const commodity = quoted ?? rest.replace(num, '').replace(/[-+\s.,]/g, '');
  const marks = num.match(/[.,]/g) ?? [];
  const last = marks[marks.length - 1];
  const mark = markOf?.(commodity) ?? (marks.length === 1 || new Set(marks).size > 1 ? last : undefined);
  const at = mark ? num.lastIndexOf(mark) : -1;
  const digits = (s: string) => s.replace(/\D/g, '');
  const whole = digits(at < 0 ? num : num.slice(0, at)) || '0';
  const fraction = at < 0 ? '' : digits(num.slice(at + 1));
  return { quantity: `${/-/.test(rest) ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`, commodity };
}

/** `hledger prices` lines: `P 2026-05-01 EUR $1.08`. */
export function decodePrices(stdout: string, markOf?: MarkOf): PricePoint[] {
  const out: PricePoint[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^P\s+(\d{4}-\d\d-\d\d)\s+("[^"]+"|\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const price = m[3]!;
    const { quantity, commodity } = parsePrinted(price, markOf);
    out.push({ date: m[1]!, commodity: m[2]!.replace(/"/g, ''), price, quantity, in: commodity });
  }
  return out;
}

export interface RoiRow {
  begin: string;
  end: string;
  valueBegin: string;
  cashflow: string;
  valueEnd: string;
  pnl: string;
  irr: string;
  twrPeriod: string;
  twrYear: string;
}

/** `hledger roi` text table rows (one per period). */
export function decodeRoi(stdout: string): RoiRow[] {
  const rows: RoiRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter((c) => c !== '');
    if (cells.length < 10 || !/^\d+$/.test(cells[0]!)) continue;
    const [, begin, end, valueBegin, cashflow, valueEnd, pnl, irr, twrPeriod, twrYear] = cells as [string, ...string[]];
    rows.push({ begin: begin!, end: end!, valueBegin: valueBegin!, cashflow: cashflow!, valueEnd: valueEnd!, pnl: pnl!, irr: irr!, twrPeriod: twrPeriod!, twrYear: twrYear! });
  }
  return rows;
}

/** `hledger stats` summary: span, transaction / account / commodity counts. */
export function decodeStats(stdout: string): { transactions: number; accounts: number; commodities: number; firstDate: string | null; lastDate: string | null } {
  const field = (name: string) => new RegExp(`^${name}\\s*:\\s*(.*)$`, 'm').exec(stdout)?.[1]?.trim() ?? '';
  const span = /(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)/.exec(field('Txns span'));
  const int = (name: string) => Number(/^\d+/.exec(field(name))?.[0] ?? 0);
  // "to" is exclusive in hledger's span; the last transaction date is reported separately.
  const last = /^\d{4}-\d\d-\d\d/.exec(field('Last txn'))?.[0] ?? null;
  return {
    transactions: int('Txns'),
    accounts: int('Accounts'),
    commodities: int('Commodities'),
    firstDate: span?.[1] ?? null,
    lastDate: last,
  };
}

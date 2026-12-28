// Helping with hledger's CSV rules: a first draft from a bank's file, one rule
// from one choice, and telling repeats from genuine second purchases.
// hledger does all the converting; this only writes rules text and compares.
import type { Txn } from '../contracts/engine';
import { dec } from '../engine/decimal';

/** The first rows of a CSV, split on `sep`, quotes respected. Blank lines are left out, as hledger does. */
export function csvRows(text: string, sep: string, max = 60): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const push = () => {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') cell += text[++i];
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n') push();
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) push();
  return rows;
}

/** The separator that splits the first lines into the most columns. */
export function csvSeparator(text: string): string {
  const head = text.replace(/^\ufeff/, '').split('\n').slice(0, 15).join('\n');
  let best = ',';
  let most = 0;
  for (const s of [',', ';', '\t', '|']) {
    const widest = Math.max(0, ...csvRows(head, s).map((r) => r.length));
    if (widest > most) [best, most] = [s, widest];
  }
  return best;
}

type Column = 'date' | 'description' | 'amount' | 'amount-in' | 'amount-out' | 'currency' | '';
const NAMES: [Column, RegExp][] = [
  ['date', /\bdate\b|datum|fecha|^data\b/i],
  ['amount-out', /debit|withdraw|(money|paid|amount)\s*out|charges?$|belastung|soll/i],
  ['amount-in', /credit(?!or)|deposit|(money|paid|amount)\s*in\b|gutschrift|haben/i],
  ['amount', /^amount|amount$|betrag|importe|montant|^value$|^sum$/i],
  ['currency', /currency|w.hrung|^ccy$/i],
  ['description', /descri|payee|merchant|^name$|narrative|details|memo|counter ?party|beneficiary|verwendungszweck|beschreibung|libell|concepto|^text$/i],
];
const isDate = (v: string) => /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b|^\d{8}$|^\d{1,2} [A-Za-z]{3,9} \d{2,4}$|^[A-Za-z]{3,9} \d{1,2},? \d{4}$/.test(v);
const isNumber = (v: string) => /\d/.test(v) && /^[-+(]?\s*[^\d\s.,()+-]{0,3}\s*-?[\d.,'\s]+\s*[^\d\s.,()+-]{0,3}\)?$/.test(v);

function columnsOf(header: string[]): Column[] {
  const out: Column[] = header.map(() => '');
  const taken = new Set<Column>();
  for (const [col, re] of NAMES)
    header.forEach((h, i) => {
      if (out[i] || !re.test(h)) return;
      if (col === 'currency' && /amount/i.test(h)) return;
      if (taken.has(col)) return;
      out[i] = col;
      taken.add(col);
    });
  return out;
}

/** strptime-style format for a column of dates, or '' when hledger's own YYYY-MM-DD needs none. */
export function dateFormat(values: string[], dayFirst: boolean): string {
  const v = values.filter(Boolean);
  const time = /[ T]\d{1,2}:\d\d(:\d\d)?$/.exec(v[0] ?? '');
  const suffix = time ? `${time[0][0]}%H:%M${time[1] ? ':%S' : ''}` : '';
  const d = v.map((x) => x.replace(/[ T]\d{1,2}:\d\d(:\d\d)?$/, ''));
  const f = d[0] ?? '';
  if (/^\d{8}$/.test(f)) return `%Y%m%d${suffix}`;
  const ymd = /^\d{4}([-/.])/.exec(f);
  if (ymd) return suffix || ymd[1] !== '-' ? `%Y${ymd[1]}%-m${ymd[1]}%-d${suffix}` : '';
  const words = /^\d{1,2} ([A-Za-z]+) (\d+)$/.exec(f);
  if (words) return `%-d ${words[1]!.length > 3 ? '%B' : '%b'} ${words[2]!.length === 2 ? '%y' : '%Y'}${suffix}`;
  const us = /^([A-Za-z]+) \d{1,2}(,?) \d{4}$/.exec(f);
  if (us) return `${us[1]!.length > 3 ? '%B' : '%b'} %-d${us[2]} %Y${suffix}`;
  const m = /^\d{1,2}([-/.])\d{1,2}[-/.](\d+)$/.exec(f);
  if (!m) return '';
  const parts = d.map((x) => x.split(/[-/.]/).map(Number));
  const first = parts.some((p) => (p[0] ?? 0) > 12);
  const second = parts.some((p) => (p[1] ?? 0) > 12);
  const day = first || (!second && dayFirst);
  return `${day ? '%-d' : '%-m'}${m[1]}${day ? '%-m' : '%-d'}${m[1]}${m[2]!.length === 2 ? '%y' : '%Y'}${suffix}`;
}

/** A rules file for a bank's CSV, from its header and the look of its values. A start: the person sees the result at once. */
export function guessRules(csv: string, o: { currency: string; account: string; dayFirst?: boolean }): string {
  const text = csv.replace(/^\ufeff/, '');
  const sep = csvSeparator(text);
  const rows = csvRows(text, sep);
  // The header is the first row naming a date and something else; some banks put notes above it.
  let at = rows.slice(0, 15).findIndex((r) => {
    const c = columnsOf(r);
    return c.includes('date') && c.some((x) => x && x !== 'date') && !r.some(isDate);
  });
  let cols: Column[];
  let names: string[];
  if (at >= 0) {
    cols = columnsOf(rows[at]!);
    names = rows[at]!;
  } else {
    at = rows.findIndex((r) => r.some(isDate)) - 1;
    const r = rows[at + 1] ?? [];
    cols = r.map(() => '');
    names = r.map(() => '');
    const date = r.findIndex(isDate);
    if (date >= 0) cols[date] = 'date';
    const amount = r.findIndex((v, i) => i !== date && isNumber(v));
    if (amount >= 0) cols[amount] = 'amount';
    const words = r.map((v, i) => (cols[i] || isNumber(v) ? 0 : v.length));
    const longest = Math.max(0, ...words);
    if (longest) cols[words.indexOf(longest)] = 'description';
  }
  const data = rows.slice(at + 1);
  const values = (c: Column) => {
    const i = cols.indexOf(c);
    return i < 0 ? [] : data.map((r) => r[i] ?? '').filter(Boolean);
  };
  // One amount column beats an in/out pair guessed from odd headings.
  if (cols.includes('amount')) cols = cols.map((c) => (c === 'amount-in' || c === 'amount-out' ? '' : c));
  const amounts = [...values('amount'), ...values('amount-in'), ...values('amount-out')];
  const comma = amounts.some((v) => /,\d{1,2}\D*$/.test(v));
  const symbol = amounts.some((v) => /[^\d\s.,'()+-]/.test(v));
  const currencies = new Set(values('currency'));
  if (currencies.size <= 1) cols = cols.map((c) => (c === 'currency' ? '' : c));
  const used = new Set<string>(['date', 'date2', 'status', 'code', 'description', 'comment', 'amount', 'currency', 'balance', 'account1', 'account2']);
  const fields = cols.map((c, i) => {
    if (c) return c;
    let n = names[i]!.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!n || /^\d/.test(n)) return '';
    while (used.has(n)) n += '_';
    used.add(n);
    return n;
  });
  const format = dateFormat(values('date'), !!o.dayFirst);
  const lines = ['# How hledger reads this bank\'s file: https://hledger.org/hledger.html#csv'];
  if (at >= 0) lines.push(`skip ${at + 1}`);
  if (sep !== ',') lines.push(`separator ${sep === '\t' ? 'TAB' : sep}`);
  lines.push(`fields ${fields.join(', ')}`);
  if (format) lines.push(`date-format ${format}`);
  if (comma) lines.push('decimal-mark ,');
  if (!symbol && currencies.size <= 1 && o.currency) lines.push(`currency ${/^[^\s\d.,;"-]+$/.test(o.currency) ? o.currency : `"${o.currency}"`}`);
  lines.push(`account1 ${o.account}`, '');
  return lines.join('\n');
}

/** The part of a bank description likely to come back next time: words before the first reference number. */
export function likelyPattern(description: string): string {
  const words = description.trim().split(/\s+/);
  const keep: string[] = [];
  for (const w of words) {
    if (/#|\d{2,}/.test(w)) {
      const stem = /^([A-Za-z.]{2,})[*#]/.exec(w)?.[1];
      if (stem && !keep.length) keep.push(stem);
      break;
    }
    keep.push(w);
  }
  return (keep.join(' ') || description.trim()).replace(/[\s,;:*#-]+$/, '');
}

/** Rules text with "anything containing `text` goes to `account`" added last, where it wins. `field`: look only there, not in the whole line. */
export function addCategoryRule(rules: string, text: string, posting: number, account: string, field = ''): string {
  let re = text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // These mean something else at the start of a matcher.
  if (!field && /^[%&!#;]/.test(re)) re = `[${re[0]}]${re.slice(1)}`;
  const eol = rules.includes('\r\n') ? '\r\n' : '\n';
  const body = rules.replace(/\s*$/, '');
  return `${body}${body ? eol + eol : ''}if ${field && `%${field} `}${re}${eol}  account${posting} ${account}${eol}`;
}

/**
 * Which previewed transactions are already in the journal: same day, same bank account, same amount,
 * counted. Two coffees in the file and one in the journal means one is new.
 */
export function alreadyImported(preview: Txn[], existing: Txn[], bankPosting: (t: Txn) => number): Set<number> {
  const key = (date: string, account: string, commodity: string, quantity: string) => [date, account, commodity, dec(quantity).toString()].join('\u0000');
  const have = new Map<string, number>();
  for (const t of existing) for (const p of t.postings) for (const a of p.amount) {
    const k = key(p.date ?? t.date, p.account, a.commodity, a.quantity);
    have.set(k, (have.get(k) ?? 0) + 1);
  }
  const out = new Set<number>();
  preview.forEach((t, i) => {
    const p = t.postings[bankPosting(t)];
    const a = p?.amount[0];
    if (!p || !a) return;
    const k = key(p.date ?? t.date, p.account, a.commodity, a.quantity);
    const n = have.get(k) ?? 0;
    if (!n) return;
    have.set(k, n - 1);
    out.add(i);
  });
  return out;
}

const OWN_ACCOUNT = /^account1[ \t:]+(.*\S)[ \t]*$/gm;
/** The one account these rules put every entry in, or null when they work it out per entry. */
export function ownAccount(rules: string): string | null {
  const all = [...rules.matchAll(OWN_ACCOUNT)];
  return all.length === 1 && !all[0]![1]!.includes('%') ? all[0]![1]! : null;
}
export const withOwnAccount = (rules: string, account: string): string => rules.replace(OWN_ACCOUNT, () => `account1 ${account}`);

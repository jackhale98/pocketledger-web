import type { QueryOpts } from '../contracts/engine';

const INTERVAL_FLAG = { daily: '-D', weekly: '-W', monthly: '-M', quarterly: '-Q', yearly: '-Y' } as const;

/** Translate QueryOpts into hledger CLI flags (appended after the command name). */
export function queryArgs(opts: QueryOpts = {}): string[] {
  const a: string[] = [];
  const p = opts.period;
  if (p?.begin) a.push('-b', p.begin);
  if (p?.end) a.push('-e', p.end);
  if (p?.interval) a.push(INTERVAL_FLAG[p.interval]);
  if (opts.valuation === 'cost') a.push('-B');
  else if (opts.valuation === 'gain') a.push('--gain', ...(opts.valueIn ? ['-X', opts.valueIn] : []));
  else if (opts.valueIn) a.push('-X', opts.valueIn);
  else if (opts.valuation === 'value') a.push('-V');
  if (opts.pivot) a.push('--pivot', opts.pivot);
  if (opts.depth != null) a.push('--depth', String(opts.depth));
  if (opts.cleared) a.push('-C');
  if (opts.pending) a.push('-P');
  if (opts.unmarked) a.push('-U');
  if (opts.forecast) a.push(typeof opts.forecast === 'string' ? `--forecast=${opts.forecast}` : '--forecast');
  if (opts.auto) a.push('--auto');
  if (opts.date2) a.push('--date2');
  if (opts.empty) a.push('-E');
  if (opts.accumulation === 'cumulative') a.push('--cumulative');
  if (opts.accumulation === 'historical') a.push('--historical');
  a.push(...allOf([opts.query ?? [], ...(opts.filters ?? [])]));
  return a;
}

/** One hledger query term as part of a boolean (`expr:`) query. */
function boolTerm(term: string): string {
  let t = term.trim();
  let not = '';
  if (/^not:/i.test(t)) {
    not = 'not ';
    t = t.slice(4);
  }
  const m = /^(date2?|desc|payee|note|acct|amt|code|cur|status|real|depth|tag|type|expr|any|all):([\s\S]*)$/i.exec(t);
  const [kind, value] = m ? [m[1]!.toLowerCase(), m[2]!] : ['acct', t];
  if (kind === 'expr') return `${not}(${value})`;
  if (kind === 'any' || kind === 'all') return `${not}${kind}:(${value})`;
  const q = value.includes('"') ? "'" : '"';
  return `${not}${kind}:${/^[\w.:/<>=*!^$|-]*$/.test(value) ? value : `${q}${value}${q}`}`;
}

/** hledger's own rule for a space-separated query: account, description and status terms are OR'd within their kind, everything else is AND'd. */
function boolQuery(terms: string[]): string {
  const kinds = new Map<string, string[]>();
  const all: string[] = [];
  for (const t of terms) {
    const kind = /^not:/i.test(t) ? '' : /^(acct|desc|payee|note|status|type):/i.test(t) ? t.slice(0, t.indexOf(':')).toLowerCase() : /^[a-z0-9]+:/i.test(t) && /^(date2?|amt|code|cur|real|depth|tag|expr|any|all):/i.test(t) ? '' : 'acct';
    const group = ['payee', 'note'].includes(kind) ? '' : kind;
    if (group) kinds.set(group, [...(kinds.get(group) ?? []), boolTerm(t)]);
    else all.push(boolTerm(t));
  }
  return [...[...kinds.values()].map((g) => (g.length > 1 ? `(${g.join(' OR ')})` : g[0]!)), ...all].join(' AND ');
}

/** Combine whole queries so a posting must match every one of them. */
export function allOf(queries: string[][]): string[] {
  const used = queries.map((q) => q.filter((t) => t.trim() !== '')).filter((q) => q.length);
  if (used.length <= 1) return used[0] ?? [];
  return [`expr:${used.map((q) => `(${boolQuery(q)})`).join(' AND ')}`];
}

/** Split a raw hledger query string into argv words, honouring quotes ("a b", 'a b'). */
export function splitQuery(q: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of q) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/**
 * Commands that may write files or reach the network are never run from the console.
 * `close` is allowed: it only prints entries (the app writes them, see CloseYearView).
 */
const WRITE_COMMANDS = new Set(['add', 'import', 'rewrite', 'web', 'ui', 'setup', 'iadd', 'run', 'repl']);
export function isReadOnlyCommand(args: string[]): boolean {
  const cmd = args.find((a) => !a.startsWith('-'));
  if (!cmd) return true;
  if (WRITE_COMMANDS.has(cmd)) return false;
  if (args.some((a) => a === '-o' || a.startsWith('--output-file') || a.startsWith('-o'))) return false;
  return true;
}

/** Regex-escape an account name for an `acct:` query that matches it and its subaccounts. */
export const accountQuery = (name: string) => `acct:^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:|$)`;

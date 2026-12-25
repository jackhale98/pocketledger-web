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
  if (opts.query?.length) a.push(...opts.query.filter((q) => q.trim() !== ''));
  return a;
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
 * hledger's commands that only read the journal and print, plus the aliases that aren't
 * shortened names. An allowlist: a command hledger adds later is refused until it is listed.
 * `close` is included because it only prints entries (the app writes them, see CloseYearView).
 */
const READ_COMMANDS =
  /* @__PURE__ */ 'accounts activity aregister balance balancesheet balancesheetequity bs bse cashflow cf check close codes commodities descriptions diff files h help holdings incomestatement is notes payees prices print register roi stats tags transactions tx'.split(' ');
/**
 * Never run from the console: these write files, prompt, run other programs, or reach the
 * network (`get` and `import --get` run scripts that download prices).
 */
const REFUSED_COMMANDS = /* @__PURE__ */ 'add get iadd import init repl rewrite run setup ui web'.split(' ');
/** Refused with any command: they write files, open other programs, or read another config or journal. */
const REFUSED_FLAGS = /* @__PURE__ */ 'output-file view get write-lang conf file'.split(' ');

const REFUSED = 'This command can change files or reach the network, so it is not available here.';

/** Does this word use a refused flag, also shortened (--output-fi) or joined to others (-xo FILE)? */
function isRefusedFlag(word: string): boolean {
  const long = /^--([^=]+)/.exec(word)?.[1];
  // Of joined short flags, the first that takes a value ends the list.
  return long ? REFUSED_FLAGS.some((f) => f.startsWith(long)) : /^-[a-zA-Z]/.test(word) && /^-[^bempwcXO]*[ofg]/.test(word);
}

/**
 * Prepare a command typed in the console: the words to run, with the command first, or why
 * it is refused. With the command first, hledger runs the one that was checked here,
 * whatever options were written before it.
 */
export function consoleCommand(args: string[]): { args: string[] } | { refused: string } {
  if (args.some((a) => /^(-f|--file(=|$))/.test(a))) return { refused: 'The console always reads the open vault; -f is not needed.' };
  // "@FILE" makes hledger read more arguments from a file.
  if (args.some((a) => a[0] === '@' || isRefusedFlag(a))) return { refused: REFUSED };
  const named = (list: string[], w: string) => list.includes(w) || list.some((c) => c.startsWith(w));
  for (const [i, w] of args.entries()) {
    if (w === '--') break;
    if (w[0] === '-') continue;
    const before = args[i - 1] ?? '';
    // hledger accepts shortened names; one that could mean a refused command is refused.
    const refused = !READ_COMMANDS.includes(w) && named(REFUSED_COMMANDS, w);
    // After an option, a word that names no command (or anything after --pivot) is its value.
    if (before[0] === '-' && (before === '--pivot' || !(refused || named(READ_COMMANDS, w)))) continue;
    if (refused) return { refused: REFUSED };
    if (!named(READ_COMMANDS, w)) return { refused: `"${w}" is not a command that can be used here. "help commands" lists hledger's commands.` };
    return { args: [w, ...args.slice(0, i), ...args.slice(i + 1)] };
  }
  // Only options, such as --version.
  return args.every((a) => a[0] === '-') ? { args } : { refused: 'Type a hledger command, such as "balance".' };
}

export const isReadOnlyCommand = (args: string[]): boolean => 'args' in consoleCommand(args);

/** Regex-escape an account name for an `acct:` query that matches it and its subaccounts. */
export const accountQuery = (name: string) => `acct:^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:|$)`;

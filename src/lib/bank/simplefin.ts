// SimpleFIN (https://www.simplefin.org/protocol.html): read-only bank data over a
// connection the person makes and pays for themselves. The browser asks SimpleFIN
// directly. A setup token is an address, base64-encoded, that hands out the access
// address once; that one holds a user name and password and is as secret as the data.

/** An entry the bank has finished. Pending ones change their id and amount, so they are left for later. */
export interface BankEntry {
  /** Unique within its account; free of characters a tag can't hold. */
  id: string;
  /** The day it was posted, in UTC: banks report days, and every device must read the same one. */
  date: string;
  /** The day it happened, when the bank says so. */
  on?: string;
  description: string;
  /** The bank's own wording, for rules. */
  memo: string;
  /** Plain decimal; money coming in is positive. */
  amount: string;
}

export interface BankAccount {
  id: string;
  name: string;
  /** The bank's name. */
  bank: string;
  /** ISO code, or an address for points and the like. */
  currency: string;
  balance: string;
  /** The last day the balance counts. */
  balanceDate: string;
  entries: BankEntry[];
}

export interface BankData {
  accounts: BankAccount[];
  /** What the service wants the person to know: a bank that needs a new sign-in, for example. */
  messages: string[];
}

export class BankError extends Error {
  override name = 'BankError';
  constructor(
    /** `refused`: the connection no longer works and has to be made again. */
    readonly kind: 'token' | 'refused' | 'payment' | 'network',
    message: string,
  ) {
    super(message);
  }
}

/** Where people make a connection and get a setup token. */
export const SIMPLEFIN_CREATE = 'https://beta-bridge.simplefin.org/simplefin/create';
/** The site's content security policy allows these too (astro.config.mjs). */
export const SIMPLEFIN_HOSTS = ['beta-bridge.simplefin.org', 'bridge.simplefin.org'];

const DAY = 86_400;
/** One request covers this much. Their guide allows 90 days, but answers warn about more than 45. */
const WINDOW = 44 * DAY;
const MAX_WINDOWS = 9;

type Fetcher = typeof fetch;
const direct: Fetcher = (...a) => fetch(...a);
const quiet = { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' } as const;

const known = (url: URL) => url.protocol === 'https:' && SIMPLEFIN_HOSTS.includes(url.host);
export const dayOf = (epoch: number) => new Date(epoch * 1000).toISOString().slice(0, 10);
export const epochOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

/** The address inside a setup token. */
export function claimUrl(token: string): string {
  const wrong = () => new BankError('token', "That isn't a SimpleFIN setup token. Copy all of it, from its first letter to its last.");
  let url: URL;
  try {
    url = new URL(atob(token.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    throw wrong();
  }
  if (url.protocol !== 'https:' || !url.pathname.includes('/claim/')) throw wrong();
  if (!known(url)) throw new BankError('token', `This token is for ${url.host}. Only SimpleFIN Bridge (${SIMPLEFIN_HOSTS[0]}) can be used here.`);
  return url.href;
}

async function ask(url: string, init: RequestInit, fetcher: Fetcher): Promise<Response> {
  try {
    return await fetcher(url, { ...quiet, ...init });
  } catch {
    throw new BankError('network', 'SimpleFIN could not be reached. Check your connection and try again.');
  }
}

/** Trade a setup token for the access address. It works once, so keep the answer before doing anything else. */
export async function claim(token: string, fetcher: Fetcher = direct): Promise<string> {
  const res = await ask(claimUrl(token), { method: 'POST' }, fetcher);
  if (res.status === 403)
    throw new BankError('token', 'SimpleFIN says this token was already used. If that wasn\'t you, someone else may have it: disable it on SimpleFIN. Then make a new one.');
  if (!res.ok) throw new BankError('network', `SimpleFIN could not finish the connection (${res.status}). Try again later.`);
  const text = (await res.text()).trim();
  let url: URL | null = null;
  try {
    url = new URL(text);
  } catch {
    /* below */
  }
  if (!url || !known(url) || !url.username) throw new BankError('network', 'SimpleFIN sent an answer that makes no sense here. Try again with a new token.');
  return url.href.replace(/\/+$/, '');
}

interface RawAccount {
  id?: unknown;
  conn_id?: unknown;
  conn_name?: unknown;
  org?: { name?: unknown; domain?: unknown };
  name?: unknown;
  currency?: unknown;
  balance?: unknown;
  'balance-date'?: unknown;
  transactions?: unknown;
}
interface RawEntry {
  id?: unknown;
  posted?: unknown;
  transacted_at?: unknown;
  amount?: unknown;
  description?: unknown;
  payee?: unknown;
  memo?: unknown;
  pending?: unknown;
}
interface RawSet {
  errlist?: unknown;
  errors?: unknown;
  connections?: unknown;
  accounts?: unknown;
}

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]).filter((x) => x && typeof x === 'object') : []);
/** One line, without what would end a description or start a comment in a journal. */
const words = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\s\p{Cc}]+/gu, ' ').replace(/ ?;/g, ',').trim() : '');
const number = (v: unknown) => {
  const s = String(v ?? '').trim();
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s) ? s.replace(/^\+/, '') : null;
};
const tagSafe = (v: unknown) => words(v).replace(/[\s,]+/g, '_');

/** The answer as this app uses it. Whatever can't be read is said, not dropped in silence. */
export function readAccounts(raw: RawSet): BankData {
  const messages = [
    ...list<{ msg?: unknown }>(raw.errlist).map((e) => words(e.msg)),
    ...(Array.isArray(raw.errlist) || !Array.isArray(raw.errors) ? [] : raw.errors.map(words)),
  ].filter(Boolean);
  const banks = new Map(list<{ conn_id?: unknown; name?: unknown; org_name?: unknown }>(raw.connections).map((c) => [String(c.conn_id), words(c.org_name) || words(c.name)]));
  const accounts = list<RawAccount>(raw.accounts);
  const ids = accounts.map((a) => words(a.id));
  const out: BankAccount[] = [];
  accounts.forEach((a, i) => {
    const name = words(a.name) || ids[i]!;
    const balance = number(a.balance);
    if (!ids[i] || balance == null) return void messages.push(`${name || 'An account'} could not be read.`);
    let unread = 0;
    const entries: BankEntry[] = [];
    for (const t of list<RawEntry>(a.transactions)) {
      if (t.pending === true || t.posted === 0) continue;
      const amount = number(t.amount);
      const id = tagSafe(t.id);
      const posted = Number(t.posted);
      if (amount == null || !id || !(posted > 0)) {
        unread++;
        continue;
      }
      const happened = Number(t.transacted_at ?? 0);
      const memo = words(t.memo) || words(t.description);
      entries.push({
        id,
        date: dayOf(posted),
        ...(happened > 0 ? { on: dayOf(happened) } : {}),
        description: words(t.payee) || words(t.description) || memo || 'Unnamed',
        memo,
        amount,
      });
    }
    if (unread) messages.push(`${unread} of the entries in ${name} could not be read.`);
    // An id is unique within one connection only.
    const twice = ids.filter((x) => x === ids[i]).length > 1;
    out.push({
      id: twice ? `${words(a.conn_id)}/${ids[i]}` : ids[i]!,
      name,
      bank: banks.get(String(a.conn_id)) || words(a.conn_name) || words(a.org?.name) || words(a.org?.domain),
      currency: words(a.currency),
      balance,
      balanceDate: dayOf(Number(a['balance-date']) || Date.now() / 1000),
      entries,
    });
  });
  return { accounts: out, messages: [...new Set(messages)] };
}

/** Everything posted from the day `from` on. */
export async function fetchBank(access: string, from: string, o: { fetcher?: Fetcher; now?: number } = {}): Promise<BankData> {
  const url = new URL(access);
  const auth = `Basic ${btoa(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`)}`;
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '')}/accounts`;
  // Tomorrow, so that today is in wherever this device is.
  const end = Math.floor((o.now ?? Date.now()) / 1000) + DAY;
  let start = Math.max(epochOf(from), end - MAX_WINDOWS * WINDOW);
  let all: BankData | null = null;
  do {
    const stop = Math.min(start + WINDOW, end);
    const res = await ask(`${base}?version=2&start-date=${start}&end-date=${stop}`, { headers: { Authorization: auth } }, o.fetcher ?? direct);
    if (res.status === 403) throw new BankError('refused', 'SimpleFIN no longer accepts this connection. Connect again with a new setup token.');
    if (res.status === 402) throw new BankError('payment', 'SimpleFIN needs a payment before it goes on. See your account there.');
    let raw: RawSet;
    try {
      if (!res.ok) throw new Error();
      raw = (await res.json()) as RawSet;
    } catch {
      throw new BankError('network', `SimpleFIN could not answer just now (${res.status}). Try again later.`);
    }
    const part = readAccounts(raw);
    all = all ? join(all, part) : part;
    start = stop;
  } while (start < end);
  return all;
}

/** A later answer added to an earlier one. */
function join(a: BankData, b: BankData): BankData {
  const before = new Map(a.accounts.map((x) => [x.id, x]));
  const accounts = b.accounts.map((x) => ({ ...x, entries: merge(before.get(x.id)?.entries ?? [], x.entries) }));
  const now = new Set(b.accounts.map((x) => x.id));
  return { accounts: [...a.accounts.filter((x) => !now.has(x.id)), ...accounts], messages: [...new Set([...a.messages, ...b.messages])] };
}
const merge = (a: BankEntry[], b: BankEntry[]) => [...new Map([...a, ...b].map((e) => [e.id, e])).values()];

/**
 * What was kept from before, brought up to date by an answer covering `from` on: inside that
 * time the bank's latest word counts, and older entries stay until they have been dealt with.
 */
export function refreshed(kept: BankData | null, fresh: BankData, from: string): BankData {
  if (!kept) return fresh;
  const old = { accounts: kept.accounts.map((a) => ({ ...a, entries: a.entries.filter((e) => e.date < from) })), messages: [] };
  const now = new Set(fresh.accounts.map((a) => a.id));
  // An account missing from an answer with complaints is usually a bank that is out of reach today.
  return join({ ...old, accounts: old.accounts.filter((a) => now.has(a.id) || fresh.messages.length) }, fresh);
}

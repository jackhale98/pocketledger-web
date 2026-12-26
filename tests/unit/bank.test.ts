import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Txn } from '../../src/lib/contracts/engine';
import { BankError, claim, claimUrl, fetchBank, readAccounts, refreshed, type BankAccount, type BankData } from '../../src/lib/bank/simplefin';
import { addedTwice, commodityFor, FEED_CSV, FEED_RULES, feedCsv, guessAccount, knownIds, leaveOut, matchTyped, NEW_RULES, newRows, openingBalance, pairTransfers, planFeed, readMapping, withoutIds, writeMapping, type FeedItem } from '../../src/lib/bank/feed';
import { decodeTxn } from '../../src/lib/engine/decode/txn';
import { parseHledgerJson } from '../../src/lib/engine/decode/json';
import { addCategoryRule } from '../../src/lib/journal/csv-rules';

const HLEDGER = process.env.HLEDGER_BIN;
const token = (url: string) => btoa(url);
const CLAIM = 'https://beta-bridge.simplefin.org/simplefin/claim/ABC';
const ACCESS = 'https://us%40er:p%3Aw@beta-bridge.simplefin.org/simplefin';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const at = (day: string) => Date.parse(`${day}T12:00:00Z`) / 1000;

describe('SimpleFIN', () => {
  it('trades a token once, and only at SimpleFIN over https', async () => {
    expect(claimUrl(` ${token(CLAIM).slice(0, 20)}\n${token(CLAIM).slice(20)} `)).toBe(CLAIM);
    for (const bad of ['', 'hello', token('nonsense'), token('http://beta-bridge.simplefin.org/simplefin/claim/A'), token('https://beta-bridge.simplefin.org/other')]) expect(() => claimUrl(bad), bad).toThrow(BankError);
    expect(() => claimUrl(token('https://evil.example/claim/A'))).toThrow(/evil\.example/);

    const calls: [string, RequestInit][] = [];
    expect(await claim(token(CLAIM), async (u, i) => (calls.push([String(u), i!]), new Response(`${ACCESS}\n`)))).toBe(ACCESS);
    expect(calls[0]).toMatchObject([CLAIM, { method: 'POST', credentials: 'omit' }]);
    await expect(claim(token(CLAIM), async () => new Response('Forbidden', { status: 403 }))).rejects.toThrow(/already used.*disable it/);
    await expect(claim(token(CLAIM), async () => new Response('https://u:p@evil.example/simplefin'))).rejects.toThrow(BankError);
    await expect(claim(token(CLAIM), () => Promise.reject(new TypeError('Failed')))).rejects.toMatchObject({ kind: 'network' });
  });

  it('asks for at most 45 days at a time, with the password in a header and not in the address', async () => {
    const calls: { url: URL; auth: string }[] = [];
    const data = await fetchBank(ACCESS, '2026-06-01', {
      now: Date.parse('2026-12-26T10:00:00Z'),
      fetcher: async (u, i) => {
        const url = new URL(String(u));
        calls.push({ url, auth: new Headers(i!.headers).get('authorization')! });
        const n = calls.length;
        return json({ errlist: [{ code: 'con.auth', msg: 'Sign in at <b>My Bank</b>' }], connections: [], accounts: [{ id: 'A', name: 'Checking', currency: 'USD', balance: `${n}`, 'balance-date': at('2026-12-26'), transactions: [{ id: `t${n}`, posted: at('2026-06-10'), amount: '1', description: 'x' }, { id: 'same', posted: at('2026-06-10'), amount: '1', description: 'x' }] }] });
      },
    });
    expect(calls.map((c) => c.auth)).toEqual(Array(5).fill(`Basic ${btoa('us@er:p:w')}`));
    expect(calls.every((c) => !c.url.username && !c.url.password)).toBe(true);
    const spans = calls.map((c) => [Number(c.url.searchParams.get('start-date')), Number(c.url.searchParams.get('end-date'))] as const);
    expect(spans[0]![0]).toBe(Date.parse('2026-06-01T00:00:00Z') / 1000);
    expect(spans.every(([a, b], i) => b - a <= 45 * 86400 && (i === 0 || a === spans[i - 1]![1]))).toBe(true);
    expect(data.accounts[0]!.entries.map((e) => e.id)).toEqual(['t1', 'same', 't2', 't3', 't4', 't5']);
    expect(data.accounts[0]!.balance).toBe('5');
    expect(data.messages).toEqual(['Sign in at <b>My Bank</b>']);
  });

  it('says what went wrong', async () => {
    const ask = (r: Response) => fetchBank(ACCESS, '2026-12-01', { fetcher: async () => r, now: Date.parse('2026-12-26') });
    await expect(ask(json({ errlist: [{ code: 'gen.auth', msg: 'Forbidden' }] }, 403))).rejects.toMatchObject({ kind: 'refused' });
    await expect(ask(json({}, 402))).rejects.toMatchObject({ kind: 'payment' });
    await expect(ask(new Response('<html>', { status: 200 }))).rejects.toMatchObject({ kind: 'network' });
  });

  it('reads accounts: posted entries only, one line of text each, both protocol versions', () => {
    const entry = { id: 'T 1,2', posted: at('2026-12-20'), transacted_at: at('2026-12-18'), amount: '-12.50', description: 'POS;PURCHASE\nX', payee: "Joe's" };
    const d = readAccounts({
      errors: ['old style'],
      accounts: [
        { id: 'A', name: 'Checking', org: { name: 'My Bank' }, currency: 'USD', balance: '10', 'balance-date': at('2026-12-21'), transactions: [entry, { ...entry, id: 'P', pending: true }, { ...entry, id: 'Q', posted: 0 }, { ...entry, id: 'R', amount: '1e5' }] },
        { id: 'B', name: 'Broken', currency: 'USD' },
      ],
    });
    expect(d.accounts).toEqual([{ id: 'A', name: 'Checking', bank: 'My Bank', currency: 'USD', balance: '10', balanceDate: '2026-12-21', entries: [{ id: 'T_1_2', date: '2026-12-20', on: '2026-12-18', description: "Joe's", memo: 'POS,PURCHASE X', amount: '-12.50' }] }]);
    expect(d.messages).toEqual(['old style', '1 of the entries in Checking could not be read.', 'Broken could not be read.']);
    // Two logins may use the same account id.
    expect(readAccounts({ connections: [{ conn_id: 'C1', name: 'Bank - Jo' }], accounts: [{ id: '1', conn_id: 'C1', name: 'x', balance: '0' }, { id: '1', conn_id: 'C2', name: 'y', balance: '0' }] }).accounts.map((a) => [a.id, a.bank])).toEqual([['C1/1', 'Bank - Jo'], ['C2/1', '']]);
  });

  it('keeps what was not dealt with, and lets the bank correct recent days', () => {
    const acc = (entries: [string, string, string][]): BankAccount => ({ id: 'A', name: 'A', bank: '', currency: 'USD', balance: '0', balanceDate: '2026-12-26', entries: entries.map(([id, date, amount]) => ({ id, date, amount, description: id, memo: '' })) });
    const kept: BankData = { accounts: [acc([['old', '2026-10-01', '1'], ['gone', '2026-12-20', '1'], ['fixed', '2026-12-20', '1']]), { ...acc([['z', '2026-10-01', '1']]), id: 'Z' }], messages: ['before'] };
    const fresh: BankData = { accounts: [acc([['fixed', '2026-12-20', '2'], ['new', '2026-12-25', '1']])], messages: [] };
    const now = refreshed(kept, fresh, '2026-12-15');
    expect(now.accounts.map((a) => [a.id, a.entries.map((e) => `${e.id}${e.amount}`)])).toEqual([['A', ['old1', 'fixed2', 'new1']]]);
    expect(now.messages).toEqual([]);
    expect(refreshed(kept, { ...fresh, messages: ['Z is out'] }, '2026-12-15').accounts.map((a) => a.id)).toEqual(['Z', 'A']);
  });
});

describe('rules that say where a bank account goes', () => {
  const map = new Map([
    ['ACT-1 (x.y)', { account: 'assets:checking', commodity: '$' }],
    ['ACT-2', { account: 'liabilities:my card', commodity: 'MY C' }],
    ['ACT-3', { account: null, commodity: '' }],
  ]);
  it('round-trips, and changing one leaves the rest of the file alone', () => {
    const rules = writeMapping(NEW_RULES, map);
    expect(readMapping(rules)).toEqual(map);
    expect(writeMapping(rules, new Map())).toBe(rules);
    const own = `${rules}\nif %description SHOP\n  account2 expenses:food\n`.replace('  currency $', '  currency $\n  comment mine');
    const next = writeMapping(own, new Map([['ACT-1 (x.y)', { account: 'assets:joint', commodity: '$' }], ['ACT-9', { account: 'assets:savings', commodity: 'EUR' }]]));
    expect(next).toContain('if %bank_account ^ACT-1 \\(x\\.y\\)$\n  account1 assets:joint\n  currency $\n  comment mine\n');
    expect(next.indexOf('ACT-9')).toBeLessThan(next.indexOf('SHOP'));
    expect(next).toContain('if %description SHOP\n  account2 expenses:food\n');
    expect([...readMapping(next)].map(([k, v]) => [k, v.account])).toEqual([['ACT-1 (x.y)', 'assets:joint'], ['ACT-2', 'liabilities:my card'], ['ACT-3', null], ['ACT-9', 'assets:savings']]);
    expect(readMapping(writeMapping(rules.replace(/\n/g, '\r\n'), new Map([['N', { account: 'assets:n', commodity: '' }]]))).size).toBe(4);
  });
  it("says what the bank calls each account, and keeps the person's comments with their rules", () => {
    const own = `${NEW_RULES}\n# mine\nif %description SHOP\n  account2 expenses:food\n`;
    const rules = writeMapping(own, new Map([['A', { account: 'assets:a', commodity: '', label: 'Everyday, River Bank' }]]));
    expect(rules).toContain('# Everyday, River Bank\nif %bank_account ^A$\n  account1 assets:a\n');
    expect(rules).toContain('\n# mine\nif %description SHOP\n');
    expect(rules.indexOf('River Bank')).toBeLessThan(rules.indexOf('# mine'));
    expect(readMapping(rules)).toEqual(new Map([['A', { account: 'assets:a', commodity: '' }]]));
  });
  it('writes currencies as the journal does', () => {
    expect(commodityFor('USD', [], [], ['USD'])).toBe('$');
    expect(commodityFor('USD', ['USD'], ['$', 'USD'], ['USD'])).toBe('USD');
    expect(commodityFor('CAD', [], ['$'], ['CAD'])).toBe('$');
    expect(commodityFor('CAD', [], ['$'], ['CAD', 'USD'])).toBe('CAD');
    expect(commodityFor('SEK', [], ['$'], ['SEK'])).toBe('SEK');
  });
  it('guesses the account', () => {
    const bank = (name: string, b = 'Chase', balance = '5') => ({ id: name, name, bank: b, currency: 'USD', balance, balanceDate: '', entries: [] });
    const own = [['Assets', 'A'], ['Assets:Chase Checking', 'C'], ['Assets:Savings', 'C'], ['Liabilities:Visa', 'L'], ['Expenses:Food', 'X']].map(([name, type]) => ({ name: name!, type: type! }));
    expect(guessAccount(bank('Total Checking (1234)'), own, new Set())).toBe('Assets:Chase Checking');
    expect(guessAccount(bank('High Yield Savings', 'Ally'), own, new Set())).toBe('Assets:Savings');
    expect(guessAccount(bank('Freedom Visa (9)'), own, new Set())).toBe('Liabilities:Visa');
    expect(guessAccount(bank('Sapphire (4455)', 'Chase', '-20'), own, new Set())).toBe('Liabilities:sapphire');
    expect(guessAccount(bank('Money Market', 'Ally'), [], new Set(['assets:money market']))).toBe('assets:money market 2');
  });
});

const ACCOUNTS: BankAccount[] = [
  { id: 'ACT-1 (x.y)', name: 'Checking', bank: 'Bank', currency: 'USD', balance: '1000', balanceDate: '2026-12-26', entries: [
    { id: '1', date: '2026-12-21', on: '2026-12-19', description: 'Corner "Shop", Inc', memo: 'POS 1', amount: '-12.50' },
    { id: '2', date: '2026-12-22', description: 'Payment to card', memo: '', amount: '-200' },
    { id: '3', date: '2026-12-23', description: 'Payroll', memo: 'ACME', amount: '1500.00' },
    { id: '4', date: '2026-12-24', description: 'Nope', memo: '', amount: '-1' },
  ] },
  { id: 'ACT-2', name: 'Card', bank: 'Bank', currency: 'USD', balance: '-50', balanceDate: '2026-12-26', entries: [
    { id: '1', date: '2026-12-20', description: 'Bookshop', memo: '', amount: '-30' },
    { id: '2', date: '2026-12-23', description: 'Payment, thank you', memo: '', amount: '200.00' },
  ] },
  { id: 'ACT-3', name: 'Points', bank: 'Bank', currency: 'https://x/points', balance: '9', balanceDate: '2026-12-26', entries: [{ id: '9', date: '2026-12-20', description: 'p', memo: '', amount: '9' }] },
];
const DATA: BankData = { accounts: ACCOUNTS, messages: [] };
const RULES = leaveOut(leaveOut(writeMapping(NEW_RULES, new Map([
  ['ACT-1 (x.y)', { account: 'assets:checking', commodity: '$' }],
  ['ACT-2', { account: 'liabilities:card', commodity: '$' }],
  ['ACT-3', { account: null, commodity: '' }],
])), 'ACT-1 (x.y)', '4'), 'ACT-1 (x.y)', '44');

describe('what is new', () => {
  it('sees an entry that two devices added', () => {
    const one = (account: string, id: string) => `2026-12-20 x\n    ${account}  $-30  ; bank-id: ${id}\n    b\n\n`;
    // Two sides of one transfer, or two accounts that happen to share an id, are not that.
    expect(addedTwice([one('a:x', '1') + one('a:y', '1') + one('a:x', '2')])).toEqual([]);
    expect(addedTwice([one('a:x', '1'), one('a:x', '1') + one('a:x', '3')])).toEqual(['1']);
  });
  it('goes by the ids in the journal, each for its own account', () => {
    const ids = (text: string, from = '2026-01-01') => newRows(DATA, RULES, knownIds([text]), from).map((r) => `${r.account} ${r.entry.id}`);
    expect(ids('')).toEqual(['liabilities:card 1', 'assets:checking 1', 'assets:checking 2', 'assets:checking 3', 'liabilities:card 2']);
    expect(ids('', '2026-12-23')).toEqual(['assets:checking 3', 'liabilities:card 2']);
    // Both accounts have a 1: having the card's says nothing about the other's. Nobody else has a 3, wherever it now is.
    expect(ids('2026-12-20 x\n    ! liabilities:card  $-30  ; note, bank-id:1, more\n    b\n\n2026-12-23 y  ; bank-id: 3\n    c  1\n')).toEqual(['assets:checking 1', 'assets:checking 2', 'liabilities:card 2']);
  });
});

function run(files: Record<string, string>, args: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'bank-'));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return execFileSync(HLEDGER!, ['--no-conf', ...args], { encoding: 'utf8', cwd: dir }).replaceAll(`${dir}/`, '');
}
const read = (files: Record<string, string>, args: string[]): Txn[] => parseHledgerJson<Parameters<typeof decodeTxn>[0][]>(run(files, [...args, 'print', '-O', 'json'])).map((h) => decodeTxn(h, (p) => p.replace(/^.*\/bank-[^/]+\//, '')));
const preview = (rules: string) => read({ [FEED_CSV]: feedCsv(newRows(DATA, rules, new Map(), '2026-01-01')), [FEED_RULES]: rules }, ['-f', FEED_CSV]);
const itemOf = (t: Txn): FeedItem => ({ account: t.postings[0]!.account, commodity: t.postings[0]!.amount[0]!.commodity, quantity: t.postings[0]!.amount[0]!.quantity, date: t.date, category: t.postings[1]!.account });

describe.skipIf(!HLEDGER)('read by hledger', () => {
  it('converts with the rules: accounts, currency, ids, categories, and what is left out', () => {
    const rules = addCategoryRule(RULES, 'Corner "Shop", Inc', 2, 'expenses:food', 'description');
    expect(preview(rules).map((t) => [t.date, t.status, t.description, t.postings[0]!.account, t.postings[0]!.amount[0]!.commodity, t.postings[0]!.tags.join(), t.postings[1]!.account])).toEqual([
      ['2026-12-20', '*', 'Bookshop', 'liabilities:card', '$', 'bank-id,1', 'expenses:unknown'],
      ['2026-12-21', '*', 'Corner "Shop", Inc', 'assets:checking', '$', 'bank-id,1', 'expenses:food'],
      ['2026-12-22', '*', 'Payment to card', 'assets:checking', '$', 'bank-id,2', 'expenses:unknown'],
      ['2026-12-23', '*', 'Payroll', 'assets:checking', '$', 'bank-id,3', 'income:unknown'],
      ['2026-12-23', '*', 'Payment, thank you', 'liabilities:card', '$', 'bank-id,2', 'income:unknown'],
    ]);
    // Even an entry that reaches hledger is skipped once left out.
    const all = [{ bank: ACCOUNTS[0]!, entry: ACCOUNTS[0]!.entries[3]!, account: 'assets:checking' }];
    expect(read({ [FEED_CSV]: feedCsv(all), [FEED_RULES]: RULES }, ['-f', FEED_CSV])).toEqual([]);
  });

  it('finds typed entries, pairs transfers, and changes only those lines', () => {
    const journal = `; household
2026-12-19 Corner shop | snacks  ; mine
    expenses:food      $12.50   ; crisps
    assets:checking

2026-12-01 Too long ago
    expenses:books        $30
    liabilities:card

2026-12-18 * Books
    expenses:books     $25
    expenses:gifts      $5
    liabilities:card  $-25
    liabilities:card   $-5
`;
    const files = { 'main.journal': journal };
    const have = read(files, ['-f', 'main.journal']);
    const items = preview(RULES).map(itemOf);
    const typed = matchTyped(items, have);
    expect([...typed].sort((a, b) => a[0] - b[0]).map(([i, t]) => [i, t.txn.description, t.at])).toEqual([[0, 'Books', [2, 3]], [1, 'Corner shop | snacks', [1]]]);
    expect([...pairTransfers(items.map((it, i) => (typed.has(i) ? null : it)))]).toEqual([[2, 4]]);

    const next = planFeed(files, 'main.journal', {
      links: [...typed].map(([i, t]) => ({ typed: t, id: `B${i}`, status: '*' })),
      adds: [{ file: 'main.journal', draft: { date: '2026-12-22', description: 'Payment to card', status: '*', postings: [{ account: 'assets:checking', amount: '-200', commodity: '$', comment: 'bank-id: 2' }, { account: 'liabilities:card', amount: '200', commodity: '$', comment: 'bank-id: 2' }] } }],
      onStatement: (a) => /^(assets|liabilities)/.test(a),
    })['main.journal']!;
    expect(next).toContain('2026-12-19 * Corner shop | snacks  ; mine\n    expenses:food      $12.50   ; crisps\n    assets:checking  ; bank-id: B1\n');
    expect(next).toContain('    liabilities:card  $-25  ; bank-id: B0\n    liabilities:card   $-5\n');
    expect(next).toContain('2026-12-01 Too long ago\n    expenses:books        $30\n    liabilities:card\n');
    expect(run({ 'main.journal': next }, ['-f', 'main.journal', 'bal', '-N', 'liabilities']).trim()).toBe('$140.00  liabilities:card');
    expect([...knownIds([next])].map(([id, at]) => `${id} ${[...at].join('+')}`).sort()).toEqual(['2 assets:checking+liabilities:card', 'B0 liabilities:card', 'B1 assets:checking']);
    // Matched once, it is not offered again.
    expect(matchTyped(items, read({ 'main.journal': next }, ['-f', 'main.journal'])).size).toBe(0);
  });
});

describe('pairs and balances', () => {
  const it_ = (account: string, quantity: string, date: string, category: string | null = 'expenses:unknown'): FeedItem => ({ account, commodity: '$', quantity, date, category });
  it('knows an entry that came from a bank under another id, but not one of its own', () => {
    const files = { 'main.journal': '2026-12-20 * Shop\n    a:x  $-5  ; bank-id: OLD, note\n    b\n' };
    const have: Txn[] = [{ index: 1, date: '2026-12-20', status: '*', code: '', description: 'Shop', comment: '', tags: [], source: { file: 'main.journal', startLine: 1, endLine: 3 }, postings: [
      { account: 'a:x', amount: [{ commodity: '$', quantity: '-5' } as never], inferred: false, status: '', comment: 'bank-id: OLD, note', tags: [['bank-id', 'OLD'], ['note', '']], type: 'regular' },
      { account: 'b', amount: [{ commodity: '$', quantity: '5' } as never], inferred: true, status: '', comment: '', tags: [], type: 'regular' },
    ] }];
    const look = (date: string, given?: string[]) => matchTyped([it_('a:x', '-5', date)], have, given && new Set(given));
    expect(look('2026-12-21', ['NEW']).size).toBe(1);
    expect(look('2026-12-23', ['NEW']).size).toBe(0);
    // The bank still gives the old one: this is another purchase.
    expect(look('2026-12-20', ['NEW', 'OLD']).size).toBe(0);
    expect(look('2026-12-20').size).toBe(0);

    const next = planFeed(files, 'main.journal', { links: [{ typed: look('2026-12-20', ['NEW']).get(0)!, id: 'NEW', status: '*' }], adds: [], onStatement: () => true })['main.journal']!;
    expect(next).toContain('a:x  $-5  ; bank-id: OLD, note, bank-id: NEW\n');
    expect(knownIds([next])).toEqual(new Map([['OLD', new Set(['a:x'])], ['NEW', new Set(['a:x'])]]));
    expect(withoutIds('bank-id: OLD, note, bank-id: NEW').trim()).toBe('note');
  });
  it('one typed entry answers for one bank entry, the nearest', () => {
    const txn = (date: string, n: number): Txn => ({ index: n, date, status: '', code: '', description: `t${n}`, comment: '', tags: [], source: { file: 'm', startLine: n, endLine: n + 2 }, postings: [{ account: 'a', amount: [{ commodity: '$', quantity: '-5' } as never], inferred: false, status: '', comment: '', tags: [], type: 'regular' }] });
    const got = (dates: string[], typed: string[]) => [...matchTyped(dates.map((d) => it_('a', '-5.00', d)), typed.map(txn))].map(([i, t]) => `${i}${t.txn.description}`).sort();
    expect(got(['2026-12-10', '2026-12-17'], ['2026-12-16', '2026-12-09'])).toEqual(['0t1', '1t0']);
    expect(got(['2026-12-10', '2026-12-11'], ['2026-12-10'])).toEqual(['0t0']);
    expect(got(['2026-12-20'], ['2026-12-09'])).toEqual([]);
    expect(got(['2026-12-20'], ['2026-12-23'])).toEqual(['0t0']);
    expect(got(['2026-12-20'], ['2026-12-24'])).toEqual([]);
  });
  it('leaves alone what has a category or could be either of two', () => {
    const pairs = (...i: FeedItem[]) => [...pairTransfers(i)];
    expect(pairs(it_('a', '-5', '2026-12-10'), it_('b', '5', '2026-12-12'))).toEqual([[0, 1]]);
    expect(pairs(it_('a', '-5', '2026-12-10', 'b'), it_('b', '5', '2026-12-12'), it_('c', '5', '2026-12-10'))).toEqual([[0, 1]]);
    expect(pairs(it_('a', '-5', '2026-12-10', 'expenses:food'), it_('b', '5', '2026-12-10'))).toEqual([]);
    expect(pairs(it_('a', '-5', '2026-12-10'), it_('b', '5', '2026-12-10'), it_('c', '5', '2026-12-10'))).toEqual([]);
    expect(pairs(it_('a', '-5', '2026-12-10'), it_('b', '5', '2026-12-16'))).toEqual([]);
    expect(pairs(it_('a', '-5', '2026-12-10'), it_('a', '5', '2026-12-10'))).toEqual([]);
  });
  it('works out what was there before', () => {
    expect(openingBalance(ACCOUNTS[0]!, [{ quantity: '-12.50', date: '2026-12-21' }, { quantity: '1500.00', date: '2026-12-23' }, { quantity: '7', date: '2026-12-27' }])).toBe('-487.5');
  });
});

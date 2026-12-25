// Two sets of books, closed years and lot tracking, with hledger doing the sums.
import { describe, expect, it } from 'vitest';
import { hasWasm, makeEngine, snapshot } from '../helpers/engine';
import { bookChoices, bookFilter, closingFilter, guessSets, readBooks, scoped, tagValues } from '../../src/app/lib/books';
import { soldWithoutLots, trackLots, type Holding } from '../../src/app/lib/holdings';
import type { Books } from '../../src/lib/contracts/storage';
import type { MixedAmount } from '../../src/lib/contracts/amount';

// As saved before tags and queries: these keep working, and mean the same.
const BOOKS = readBooks({ name: 'Business', other: 'Personal', words: ['business'] });
const J = `2026-01-01 * Opening
    assets:checking   $1000
    equity:opening

2026-01-05 * Client
    assets:checking   $700
    income:business:sales

2026-01-06 * Kit
    expenses:business:kit   $60
    assets:checking

2026-01-07 * Dinner
    expenses:food   $40
    assets:checking

2026-01-08 * Train to client
    ; business:
    expenses:travel   $15
    assets:checking
`;
const show = (a: MixedAmount | undefined) => (a ?? []).map((x) => `${x.quantity} ${x.commodity}`).join(', ');

async function load(text: string) {
  const e = await makeEngine();
  const r = await e.load(snapshot({ 'main.journal': text }));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return e;
}

describe.skipIf(!hasWasm)('books in one journal', () => {
  it('every entry is in exactly one set, by account or by tag', async () => {
    const e = await load(J);
    const names = async (book: string) => (await scoped(e, bookFilter(BOOKS, book)).transactions()).map((t) => t.description);
    expect(await names('=Business')).toEqual(['Client', 'Kit', 'Train to client']);
    const is = async (book: string) => show((await scoped(e, bookFilter(BOOKS, book)).incomeStatement({})).totals.total);
    expect(await is('=Business')).toBe('625 $');
    expect(await is('other')).toBe('-40 $');
    expect(await is('')).toBe('585 $');
  });
  it('a query and a book both apply', async () => {
    const e = scoped(await load(J), bookFilter(BOOKS, '=Business'));
    expect((await e.transactions({ query: ['acct:travel'] })).map((t) => t.description)).toEqual(['Train to client']);
    expect((await e.transactions({ query: ['acct:food'] })).length).toBe(0);
  });
  it('always hands out a new object, so views ask again after a save', async () => {
    const e = await load(J);
    expect(scoped(e, [])).not.toBe(scoped(e, []));
  });
  it('suggests books only where a journal already has them', () => {
    const acc = (name: string) => ({ name }) as Parameters<typeof guessSets>[0][number];
    expect(guessSets([acc('expenses:Freelance:travel')])).toEqual([{ name: 'Business', query: 'acct:freelance' }]);
    expect(guessSets([acc('expenses:food')])).toEqual([]);
  });
});

// A journal by someone else, with their own tags and account names.
const OWN = `account Aktiva:Bank       ; type: C
account Einnahmen         ; type: R
account Ausgaben          ; type: X
account Ausgaben:Firma    ; entity: acme

2026-01-01 * Client | invoice 1
    Aktiva:Bank     100 EUR
    Einnahmen

2026-01-02 * Shop  ; entity: ACME, client: Big "Co" (UK)
    Ausgaben:Essen   10 EUR
    Aktiva:Bank

2026-01-03 * Mixed
    Ausgaben:Essen   20 EUR  ; entity: home
    Ausgaben:Kit     5 EUR   ; entity: acme
    Aktiva:Bank

2026-01-04 * Firm thing
    Ausgaben:Firma   7 EUR
    Aktiva:Bank

2026-01-05 * (X-1) Both  ; billable:
    Ausgaben:Essen   3 EUR
    Aktiva:Bank
`;

describe.skipIf(!hasWasm)('any tag or query', () => {
  const look = async (books: Books) => {
    const e = await load(OWN);
    const choices = bookChoices(books, books.tag ? (await tagValues(e, books.tag))! : []);
    const out: Record<string, { entries: string[]; net: string }> = {};
    for (const c of choices) {
      const v = scoped(e, bookFilter(books, c.id));
      out[c.name] = { entries: (await v.transactions()).map((t) => t.description), net: show((await v.incomeStatement({})).totals.total) };
    }
    return out;
  };
  it('a tag: a part for each value, on entries, lines or accounts', async () => {
    expect(await look({ tag: 'entity', other: '' })).toEqual({
      ACME: { entries: ['Shop', 'Mixed', 'Firm thing'], net: '-22 EUR' },
      home: { entries: ['Mixed'], net: '-20 EUR' },
      'No entity': { entries: ['Client | invoice 1', 'Both'], net: '97 EUR' },
    });
  });
  it('a tag without values, and a value full of punctuation', async () => {
    expect(await look({ tag: 'billable', other: 'The rest' })).toMatchObject({ billable: { entries: ['Both'] }, 'The rest': { net: '58 EUR' } });
    expect(Object.entries(await look({ tag: 'client', other: '' }))[0]).toEqual(['Big "Co" (UK)', { entries: ['Shop'], net: '-10 EUR' }]);
  });
  it('named queries, with and, or and not, and everything else', async () => {
    const sets = [
      { name: 'Kit', query: 'acct:kit or acct:firma' },
      { name: 'Food', query: 'acct:essen not:tag:entity' },
      { name: 'In', query: 'desc:"invoice 1"' },
    ];
    expect(await look({ sets, other: '' })).toEqual({
      Kit: { entries: ['Mixed', 'Firm thing'], net: '-12 EUR' },
      Food: { entries: ['Both'], net: '-3 EUR' },
      In: { entries: ['Client | invoice 1'], net: '100 EUR' },
      'Everything else': { entries: ['Shop'], net: '-30 EUR' },
    });
  });
});

describe.skipIf(!hasWasm)('closed years', () => {
  const YEAR = `2025-01-01 * Opening
    assets:checking   $1000
    equity:opening

2025-03-05 * Client
    assets:checking   $700
    income:sales

2025-12-31 retain earnings  ; retain:
    income:sales   $700
    equity:retained earnings

2025-12-31 closing balances  ; clopen:2026
    assets:checking   $-1700 = $0
    equity:opening/closing balances

2026-01-01 opening balances  ; clopen:2026
    assets:checking   $1700 = $1700
    equity:opening/closing balances
`;
  it('the year still shows its income and its balances', async () => {
    const e = await load(YEAR);
    const files = { 'main.journal': YEAR };
    const out = closingFilter(files, await e.transactions({ query: ['tag:clopen'] }));
    expect(out).toEqual(['not:tag:^retain$', 'not:tag:^clopen$=^2026$']);
    const v = scoped(e, [], out);
    const y = { period: { begin: '2025-01-01', end: '2026-01-01' } };
    expect(show((await v.incomeStatement(y)).totals.total)).toBe('700 $');
    expect(show((await v.balanceSheet(y)).totals.total)).toBe('1700 $');
    // Without it hledger, asked plainly, shows an empty year.
    expect(show((await scoped(e, []).incomeStatement(y)).totals.total)).toBe('0 $');
  });
  it('an opening entry on its own holds real balances and stays in', async () => {
    const lone = `2026-01-01 opening balances  ; clopen:2026
    assets:checking   $1700
    equity:opening/closing balances
`;
    const e = await load(lone);
    expect(closingFilter({ 'main.journal': lone }, await e.transactions({ query: ['tag:clopen'] }))).toEqual([]);
  });
});

describe.skipIf(!hasWasm)('sales and lots', () => {
  const held = (commodity: string, tracked = false) => ({ account: 'assets:broker', commodity, units: '5', tracked }) as unknown as Holding;
  const buy = '2026-01-01 Buy\n    assets:broker   10 VTI @ $100\n    assets:checking\n\n';
  it('a sale at the cost price needs no lots; one at a gain does', async () => {
    const at = async (price: string) => soldWithoutLots(await load(`${buy}2026-02-01 Sell\n    assets:broker   -5 VTI @ ${price}\n    assets:checking\n`), [held('VTI')]);
    expect(await at('$100')).toEqual([]);
    expect(await at('$130')).toEqual(['VTI']);
  });
  it('says nothing where hledger already tracks lots', async () => {
    expect(await soldWithoutLots(await load(buy), [held('VTI', true)])).toEqual([]);
  });
});

describe('trackLots', () => {
  it('marks the directive that is there, keeping its comment and line endings', () => {
    expect(trackLots({ m: 'commodity 1.000 VTI\r\ncommodity $1,000.00\r\n' }, ['m'], 'VTI').m).toBe('commodity 1.000 VTI  ; lots:\r\ncommodity $1,000.00\r\n');
    expect(trackLots({ m: 'commodity VTI ; fund\n' }, ['m'], 'VTI').m).toBe('commodity VTI ; fund, lots:\n');
    expect(trackLots({ m: 'include c.journal\n', c: 'commodity "ACME A"\n' }, ['m', 'c'], 'ACME A').c).toBe('commodity "ACME A"  ; lots:\n');
  });
  it('adds one next to the others, or first', () => {
    expect(trackLots({ m: '; mine\ncommodity $1.00\n\n2026-01-01 x\n' }, ['m'], 'VTI').m).toBe('; mine\ncommodity $1.00\ncommodity VTI  ; lots:\n\n2026-01-01 x\n');
    expect(trackLots({ m: '2026-01-01 x\n' }, ['m'], 'A-1').m).toBe('commodity "A-1"  ; lots:\n\n2026-01-01 x\n');
  });
});

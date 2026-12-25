// Two sets of books, closed years and lot tracking, with hledger doing the sums.
import { describe, expect, it } from 'vitest';
import { hasWasm, makeEngine, snapshot } from '../helpers/engine';
import { bookFilter, closingFilter, guessBooks, scoped } from '../../src/app/lib/books';
import { soldWithoutLots, trackLots, type Holding } from '../../src/app/lib/holdings';
import type { MixedAmount } from '../../src/lib/contracts/amount';

const BOOKS = { name: 'Business', other: 'Personal', words: ['business'] };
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
    const names = async (book: 'named' | 'other') => (await scoped(e, bookFilter(BOOKS, book)).transactions()).map((t) => t.description);
    expect(await names('named')).toEqual(['Client', 'Kit', 'Train to client']);
    const is = async (book: '' | 'named' | 'other') => show((await scoped(e, bookFilter(BOOKS, book)).incomeStatement({})).totals.total);
    expect(await is('named')).toBe('625 $');
    expect(await is('other')).toBe('-40 $');
    expect(await is('')).toBe('585 $');
  });
  it('a query and a book both apply', async () => {
    const e = scoped(await load(J), bookFilter(BOOKS, 'named'));
    expect((await e.transactions({ query: ['acct:travel'] })).map((t) => t.description)).toEqual(['Train to client']);
    expect((await e.transactions({ query: ['acct:food'] })).length).toBe(0);
  });
  it('always hands out a new object, so views ask again after a save', async () => {
    const e = await load(J);
    expect(scoped(e, [])).not.toBe(scoped(e, []));
  });
  it('suggests books only where a journal already has them', () => {
    const acc = (name: string) => ({ name }) as Parameters<typeof guessBooks>[0][number];
    expect(guessBooks([acc('expenses:Freelance:travel')])?.words).toEqual(['freelance']);
    expect(guessBooks([acc('expenses:food')])).toBeNull();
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

// Names, symbols and the simple entry form: everything comes from the accounts' own text.
import { describe, expect, it } from 'vitest';
import { CHOICES, symbolOf } from '../../src/app/lib/symbols';
import { aboutLine, capital, subline } from '../../src/app/lib/names';
import { byUse, grouped, kindOf, quickOrder, rootOf, withChosen } from '../../src/app/lib/quick';
import { withTypedZeros } from '../../src/app/lib/amounts';
import { narrowed } from '../../src/app/lib/text';
import { elapsed, monthBegin } from '../../src/app/lib/budget';
import { headline } from '../../src/app/lib/headline';
import type { Txn } from '../../src/lib/contracts/engine';

const isMoney = (a: string) => /^(assets|liabilities)/.test(a);
const usd = (q: number) => [{ commodity: '$', quantity: String(q), style: { side: 'L', spaced: false, decimalMark: '.', precision: 2, digitGroups: null } }];
const txn = (date: string, ...ps: [string, number][]) => ({ date, postings: ps.map(([account, q]) => ({ account, amount: usd(q), type: 'regular' })) }) as unknown as Txn;

describe('symbols', () => {
  it('uses a picture only for the exact word, else the first letter', () => {
    expect(symbolOf('expenses:food:groceries', 'X')).toMatchObject({ icon: 'cart', hue: 'green' });
    expect(symbolOf('Expenses:Groceries', 'X').icon).toBe('cart');
    expect(symbolOf('expenses:grocery store', 'X')).toMatchObject({ icon: '', letter: 'G', hue: 'grey' });
    expect(symbolOf('expenses:car wash', 'X').icon).toBe('');
    // A word for spending means nothing on an account that holds money.
    expect(symbolOf('liabilities:cards:travel', 'L')).toMatchObject({ icon: 'card', hue: 'grey' });
    expect(symbolOf('assets:rent', 'A').icon).toBe('');
  });
  it('lets a person decide', () => {
    expect(symbolOf('expenses:rent', 'X', { icon: '', hue: 'pink' })).toEqual({ icon: '', letter: 'R', hue: 'pink' });
    expect(CHOICES.length).toBe(new Set(CHOICES).size);
  });
  it('copes with any script', () => {
    expect(symbolOf('расходы:еда', 'X').letter).toBe('Е');
    expect(symbolOf('費用:食費', 'X').letter).toBe('食');
  });
});

describe('names', () => {
  it('starts a line with a capital only when it is an account', () => {
    expect(capital('groceries')).toBe('Groceries');
    expect(aboutLine('', 'groceries, visa')).toBe('Groceries, visa');
    expect(aboutLine('iPhone case', 'gifts, visa')).toBe(subline('iPhone case', 'gifts, visa'));
  });
});

describe('the simple form', () => {
  const q = (l: { amount: string }) => (l.amount ? Number(l.amount) : null);
  const l = (account: string, amount = '', commodity = '') => ({ account, amount, commodity });
  it('tells spending, income and transfers apart', () => {
    expect(kindOf('expenses:x', 'assets:a', isMoney)).toBe('spent');
    expect(kindOf('assets:a', 'income:x', isMoney)).toBe('received');
    expect(kindOf('assets:b', 'assets:a', isMoney)).toBe('moved');
    expect(kindOf('expenses:x', 'income:y', isMoney)).toBeNull();
    expect(kindOf('', 'assets:a', isMoney)).toBe('spent');
    expect(kindOf('assets:a', '', isMoney)).toBe('received');
  });
  it('puts the lines the right way round', () => {
    expect(quickOrder(l('assets:a', '-10'), l('expenses:x'), isMoney, q)).toMatchObject({ to: { account: 'expenses:x' }, from: { account: 'assets:a' }, amount: '10', kind: 'spent' });
    expect(quickOrder(l('expenses:x'), l('assets:a', '-10', '€'), isMoney, q)).toMatchObject({ to: { account: 'expenses:x' }, amount: '10', commodity: '€' });
    expect(quickOrder(l('income:x'), l('assets:a', '10'), isMoney, q)).toMatchObject({ to: { account: 'assets:a' }, from: { account: 'income:x' }, amount: '10', kind: 'received' });
    expect(quickOrder(l('expenses:x', '10'), l('assets:a', '-10'), isMoney, q)).toMatchObject({ amount: '10', kind: 'spent' });
    // Not what this form can show.
    expect(quickOrder(l('expenses:x', '10'), l('assets:a', '-9'), isMoney, q)).toBeNull();
    expect(quickOrder(l('expenses:x', '10', '€'), l('assets:a', '-10', '$'), isMoney, q)).toBeNull();
    expect(quickOrder(l('equity:x', '10'), l('income:a'), isMoney, q)).toBeNull();
  });
  it('offers what is used most, always in the same place', () => {
    const txns = [txn('2026-01-01', ['b', 1], ['m', -1]), txn('2026-01-02', ['b', 1], ['m', -1]), txn('2026-01-03', ['c', 1], ['m', -1])];
    expect(byUse(txns, ['a', 'b', 'c', 'd'])).toEqual(['b', 'c', 'a', 'd']);
    expect(byUse(txns, ['b', 'c'], 1)).toEqual(['c', 'b']);
    expect(withChosen(['a', 'b', 'c', 'd'], 'b', 3)).toEqual(['a', 'b', 'c']);
    expect(withChosen(['a', 'b', 'c', 'd'], 'd', 3)).toEqual(['a', 'b', 'd']);
    expect(withChosen(['a'], 'new', 3)).toEqual(['a', 'new']);
    expect(withChosen([], 'new', 3)).toEqual(['new']);
  });
  it('finds where new accounts belong', () => {
    expect(rootOf(['expenses', 'expenses:food'], 'x')).toBe('expenses');
    expect(rootOf(['personal:expenses:food', 'personal:expenses:rent'], 'x')).toBe('personal:expenses');
    expect(rootOf(['expenses:extras:gifts', 'expenses:food:groceries'], 'x')).toBe('expenses');
    expect(rootOf(['Expenses:food:groceries', 'Expenses:food:dining'], 'x')).toBe('Expenses');
    expect(rootOf(['Ausgaben:Essen:Markt', 'Ausgaben:Wohnen'], 'x')).toBe('Ausgaben');
    expect(rootOf(['a:x', 'b:y'], 'expenses')).toBe('expenses');
    expect(rootOf([], 'expenses')).toBe('expenses');
    expect(rootOf(['Lebensmittel'], 'expenses')).toBe('expenses');
  });
  it('groups accounts by their own names', () => {
    expect(grouped(['a:x:1', 'a:y:1', 'a:x:2', 'z'])).toEqual([{ at: 'a:x', accounts: ['a:x:1', 'a:x:2'] }, { at: 'a:y', accounts: ['a:y:1'] }, { at: '', accounts: ['z'] }]);
  });
});

describe('amounts as typed', () => {
  it('keeps the zeros, and only those', () => {
    expect(withTypedZeros('12.5', '€12,50')).toBe('12.50');
    expect(withTypedZeros('12', '12.00')).toBe('12.00');
    expect(withTypedZeros('1000', '1,000')).toBe('1000');
    expect(withTypedZeros('12.5', '10+2.50')).toBe('12.5');
    expect(withTypedZeros('-3.1', '-3.10 EUR')).toBe('-3.10');
    expect(withTypedZeros('7', '7')).toBe('7');
  });
});

describe('text and months', () => {
  it('narrows the gap before amounts, and nothing else', () => {
    const gap = (n: number, m: number) => `2026-01-01 A   B\n    x:y${' '.repeat(n)}$5.00\n    longer:name${' '.repeat(m)}$15.00  ; c`;
    expect(narrowed(gap(12, 3))).toBe(gap(11, 2));
    expect(narrowed('2026-01-01 A\n    x:y  $5')).toBe('2026-01-01 A\n    x:y  $5');
    expect(narrowed('no postings')).toBe('no postings');
  });
  it('knows months and how much has passed', () => {
    expect(monthBegin(2026, 12)).toBe('2027-01-01');
    expect(monthBegin(2026, -1)).toBe('2025-12-01');
    const dec = { begin: '2026-12-01', end: '2027-01-01' };
    expect(elapsed(dec, '2026-11-30')).toBe(0);
    expect(elapsed(dec, '2027-02-01')).toBe(1);
    expect(elapsed(dec, '2026-12-16')).toBeCloseTo(0.5, 1);
  });
});

describe('what an entry comes down to', () => {
  const name = (a: string) => a.split(':').pop()!;
  it('says out, in or moved, and which category it is about', () => {
    expect(headline(txn('2026-01-01', ['expenses:rent', 900], ['assets:bank', -900]), isMoney, name)).toMatchObject({ kind: 'out', about: 'expenses:rent', where: 'rent, bank' });
    expect(headline(txn('2026-01-01', ['assets:bank', 50], ['income:pay', -50]), isMoney, name)).toMatchObject({ kind: 'in', where: 'pay, bank' });
    expect(headline(txn('2026-01-01', ['assets:cash', 50], ['assets:bank', -50]), isMoney, name)).toMatchObject({ kind: 'move', where: 'bank to cash' });
  });
});

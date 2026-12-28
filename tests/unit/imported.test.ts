import { describe, expect, it } from 'vitest';
import type { CsvPreview, Txn } from '../../src/lib/contracts/engine';
import { accountOf, divisible, importedDraft, isOpen, type Chosen } from '../../src/app/lib/imported';

const style = { side: 'L', spaced: false, decimalMark: '.', digitGroups: null, precision: 2 };
const entry = (bank: string, other: string, category = 'expenses:unknown', o: object = {}): CsvPreview => {
  const line = (account: string, quantity: string) => ({ account, inferred: false, status: '', comment: '', tags: [], type: 'regular', amount: [{ commodity: '$', quantity, style, ...o }] });
  return { txns: [{ index: 1, date: '2026-10-06', status: '', code: '', description: 'COSTCO', comment: '', tags: [], source: null, postings: [line('liabilities:card', bank), line(category, other)] } as unknown as Txn], texts: [`2026-10-06 COSTCO\n    liabilities:card  $${bank}  ; ref:9\n    ${category}  $${other}  ; memo\n`], errors: [] } as unknown as CsvPreview;
};
const lines = (p: CsvPreview, c: Chosen) => importedDraft(p, c, 0).postings.map((x) => [x.account, x.amount, x.comment ?? '']);

describe('an entry from a bank, divided', () => {
  const chosen: Chosen = { 0: [{ account: 'expenses:groceries', quantity: '150' }, { account: 'expenses:household', quantity: '62.6' }] };
  it('money out: each part gets its line, and the bank’s own line stays as it is', () => {
    const p = entry('-212.60', '212.60');
    expect(divisible(p.txns[0]!)).toEqual({ commodity: '$', quantity: '212.6' });
    expect(lines(p, chosen).map(([a, n]) => [a, Number(n)])).toEqual([['liabilities:card', -212.6], ['expenses:groceries', 150], ['expenses:household', 62.6]]);
    expect(accountOf(p, chosen, 0)).toBe('expenses:groceries');
    expect(isOpen(p, chosen, 0)).toBe(false);
    expect(isOpen(p, {}, 0)).toBe(true);
  });
  it('money in: the parts are negative, and add up', () => {
    const got = lines(entry('212.60', '-212.60', 'income:unknown'), chosen);
    expect(got.map(([, n]) => Number(n))).toEqual([212.6, -150, -62.6]);
  });
  it('an entry with a price is not divided', () => {
    expect(divisible(entry('-1', '1', 'expenses:unknown', { cost: { commodity: '€' } }).txns[0]!)).toBeNull();
  });
});

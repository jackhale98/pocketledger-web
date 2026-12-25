import { describe, expect, it } from 'vitest';
import type { Status } from '../../src/lib/contracts/engine';
import { entryMark, listMark, markAll, markOf, setMarks } from '../../src/lib/journal/status';
import { draftFromText, formatTxn, writer } from '../../src/lib/journal/writer';
import { planBulk } from '../../src/lib/journal/bulk';
import { findTxnSpans } from '../../src/lib/journal/locate';

const bank = (a: string) => /^(assets|liabilities)\b/.test(a);
const SHOP = '2026-01-05 Shop\n    expenses:food      $30  ; weekly\n    assets:checking\n';
const MOVE = '2026-01-06 Move\n    assets:savings   $50\n    assets:checking\n    expenses:fee      $1\n';

/** Mark postings and write the entry back, as saving does. */
function mark(text: string, at: number[], status: Status) {
  const files = { 'a.journal': text };
  const source = findTxnSpans(text, 'a.journal')[0]!;
  const snap = { rootFile: 'a.journal', files, revision: '' };
  const d = draftFromText(text);
  const txn = { index: 1, date: d.date, status: d.status ?? '', code: '', description: d.description, comment: '', tags: [], postings: [], source } as never;
  return writer.apply(files, writer.planEdit(snap, txn, setMarks(d, at, status, bank)))['a.journal']!;
}

describe('clearing marks', () => {
  it('clears the whole entry once its only bank side is cleared, touching nothing else', () => {
    expect(mark(SHOP, [1], '*')).toBe(SHOP.replace('Shop', '* Shop'));
    expect(mark(SHOP.replace('Shop', '! Shop'), [1], '*')).toBe(SHOP.replace('Shop', '* Shop'));
    // and back
    expect(mark(SHOP.replace('Shop', '* Shop'), [1], '')).toBe(SHOP);
  });

  it('waits for both banks of a transfer', () => {
    const one = mark(MOVE, [1], '*');
    expect(one).toMatch(/^2026-01-06 Move\n\s+assets:savings\s+\$50\n\s+\* assets:checking\n\s+expenses:fee\s+\$1\n$/);
    expect(mark(one, [0], '*')).toMatch(/^2026-01-06 \* Move\n\s+assets:savings\s+\$50\n\s+assets:checking\n\s+expenses:fee\s+\$1\n$/);
  });

  it('unticks one side of a cleared transfer and keeps the other', () => {
    const d = setMarks(draftFromText(MOVE.replace('Move', '* Move')), [0], '', bank);
    expect(d.status).toBe('');
    expect(d.postings.map((p) => p.status ?? '')).toEqual(['', '*', '*']);
  });

  it('marks a line that has no statement by itself', () => {
    const d = setMarks(draftFromText(SHOP), [0], '*', bank);
    expect([d.status ?? '', ...d.postings.map((p) => p.status ?? '')]).toEqual(['', '*', '']);
  });

  it('never changes what an unticked posting counts as, except lines without a statement', () => {
    const marks: Status[] = ['', '!', '*'];
    const accounts = ['assets:a', 'liabilities:b', 'expenses:c'];
    for (const header of marks) for (const x of marks) for (const y of marks) for (const z of marks) for (const to of marks) for (const at of [[0], [1], [2], [0, 1], [0, 2], [0, 1, 2]]) {
      const d = { status: header, postings: accounts.map((account, i) => ({ account, status: [x, y, z][i]! })) };
      const r = setMarks(d, at, to, bank);
      accounts.forEach((a, i) => {
        const want = at.includes(i) ? to : markOf(header, d.postings[i]!.status);
        if (at.includes(i) || bank(a)) expect(markOf(r.status, r.postings[i]!.status), JSON.stringify({ d, at, to, r })).toBe(want);
      });
    }
  });

  it('says how far an entry has got', () => {
    const t = (status: Status, a: Status, b: Status, second = 'assets:b') => ({ status, postings: [{ account: 'assets:a', status: a }, { account: second, status: b }] });
    expect(entryMark(t('', '*', '', 'expenses:x'), bank)).toBe('*');
    expect(entryMark(t('!', '*', '', 'expenses:x'), bank)).toBe('*');
    expect(entryMark(t('', '*', ''), bank)).toBe('part');
    expect(entryMark(t('*', '', ''), bank)).toBe('*');
    expect(entryMark(t('', '', ''), bank)).toBe('');
    expect(entryMark(t('', '!', ''), bank)).toBe('!');
  });

  it('a list shows an entry as pending while any statement line is', () => {
    const t = (status: Status, a: Status, b: Status, second = 'assets:b') => ({ status, postings: [{ account: 'assets:a', status: a }, { account: second, status: b }] });
    expect(listMark(t('', '!', '', 'expenses:x'), bank)).toBe('!');
    expect(listMark(t('', '*', '!'), bank)).toBe('!');
    expect(listMark(t('!', '*', ''), bank)).toBe('!');
    expect(listMark(t('', '*', ''), bank)).toBe('');
    expect(listMark(t('!', '*', '', 'expenses:x'), bank)).toBe('*');
    expect(listMark(t('*', '', ''), bank)).toBe('*');
  });

  it('marking a selection covers every line of it', () => {
    const text = '2026-01-05 ! Shop\n    ! expenses:food      $30\n    * assets:checking\n';
    const files = { 'a.journal': text };
    const txn = { index: 1, date: '2026-01-05', postings: [], source: findTxnSpans(text, 'a.journal')[0]! } as never;
    const d = draftFromText(planBulk(files, 'a.journal', [txn], { kind: 'status', status: '*' }).files['a.journal']!);
    expect([d.status, ...d.postings.map((p) => p.status ?? '')]).toEqual(['*', '', '']);
    expect(formatTxn(markAll(draftFromText(text), ''), writer.inferStyle(text))).not.toMatch(/[*!]/);
  });
});

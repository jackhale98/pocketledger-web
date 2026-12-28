import { describe, expect, it } from 'vitest';
import type { AccountType, Txn } from '../../src/lib/contracts/engine';
import { examplesFrom } from '../../src/lib/learn/examples';
import { limitFrom, Memory, tryOut, words, type Example } from '../../src/lib/learn/memory';
import { covers, pastIdeas, ruleIdeas } from '../../src/lib/learn/rules';
import { addCategoryRule } from '../../src/lib/journal/csv-rules';
import { reason } from '../../src/app/lib/names';
import { household } from './learn.world';

const ex = (text: string, category: string, o: Partial<Example> = {}): Example => ({ text, category, account: 'liabilities:card', commodity: '$', amount: -10, date: '2026-06-01', ...o });
const times = (n: number, e: Example) => Array.from({ length: n }, () => e);
const ask = (m: Memory, text: string, o: Partial<Example> = {}) => m.suggest({ text, account: 'liabilities:card', commodity: '$', amount: -10, date: '2026-07-01', ...o });

describe('words', () => {
  it('leaves out numbers, case, accents and what stands alone', () => {
    expect(words('SQ *CORNER CAFÉ #0423, Trader Joe’s')).toEqual(['sq', 'corner', 'cafe', 'trader', 'joes']);
    expect(words('セブン銀行')).toEqual(['セブ', 'ブン', 'ン銀', '銀行']);
    expect(words('12/04 991')).toEqual([]);
  });
});

describe('suggestions', () => {
  const m = new Memory([...times(6, ex('Corner Cafe', 'expenses:dining')), ...times(6, ex('GREEN MARKET PORTLAND OR', 'expenses:groceries')), ...times(6, ex('SHELL OIL PORTLAND OR', 'expenses:fuel')), ex('UBER *TRIP HELP.UBER.COM', 'expenses:transport'), ex('UBER *EATS HELP.UBER.COM', 'expenses:dining')]);
  it('sees the shop through what a bank adds to its name, and a short name in a long text', () => {
    expect(ask(m, 'SQ *CORNER CAFE 0423 PORTLAND OR')).toMatchObject({ category: 'expenses:dining', count: 6, of: 6, like: 'Corner Cafe' });
    expect(ask(m, 'Green Market')!.sure).toBeGreaterThan(0.8);
    expect(ask(m, 'UBER   *EATS')!.category).toBe('expenses:dining');
  });
  it('is not sure when only half a name, or only the town, is the same', () => {
    expect(ask(m, 'Corner Shop')?.sure ?? 0).toBeLessThan(0.6);
    expect(ask(m, 'HARBOR GRILL PORTLAND OR')?.sure ?? 0).toBeLessThan(0.6);
    expect(ask(m, 'Dentist')).toBeNull();
    expect(ask(m, '0423')).toBeNull();
  });
  it('is not sure about a shop that sells everything, unless the amount tells', () => {
    const w = new Memory([...times(5, ex('Costco', 'expenses:groceries', { amount: -150 })), ...times(5, ex('Costco', 'expenses:fuel', { amount: -40 }))]);
    expect(ask(w, 'COSTCO', { amount: -80 })!.sure).toBeLessThan(0.6);
    expect(ask(w, 'COSTCO', { amount: -40 })!.sure).toBeGreaterThan(ask(w, 'COSTCO', { amount: -80 })!.sure);
  });
  it('follows a change of mind, and only offers what is allowed', () => {
    const w = new Memory([...times(4, ex('Gym', 'expenses:fun', { date: '2020-01-01' })), ...times(4, ex('Gym', 'expenses:health', { date: '2026-06-01' }))]);
    expect(ask(w, 'Gym')!.category).toBe('expenses:health');
    expect(ask(w, 'Gym', {})).toMatchObject({ count: 4, of: 8 });
    expect(w.suggest({ text: 'Gym', account: '', commodity: '$', amount: 0, date: '2026-07-01' }, (c) => c === 'expenses:fun')!.category).toBe('expenses:fun');
  });
  it('never offers the bank’s own account', () => {
    const w = new Memory(times(3, ex('Transfer', 'assets:savings', { account: 'assets:checking' })));
    expect(ask(w, 'Transfer', { account: 'assets:savings' })).toBeNull();
  });
  it('counts every time, however many', () => {
    expect(ask(new Memory(times(250, ex('Cafe', 'expenses:dining'))), 'Cafe')).toMatchObject({ count: 250, of: 250 });
  });
  it('knows whose statement it is', () => {
    const pay = { account: 'assets:checking', amount: 2000 };
    const w = new Memory([...times(3, ex('Corner Cafe', 'expenses:dining')), ...times(3, ex('Green Market', 'expenses:groceries')), ex('Green Market', 'expenses:groceries', { account: 'assets:checking' }), ...times(3, ex('ACME PAYROLL', 'income:salary', pay)), ex('CARD PAYMENT', 'liabilities:card', { account: 'assets:checking', amount: -300 }), ex('CARD PAYMENT', 'assets:checking', { amount: 300 })]);
    const whose = (...x: [string, number][]) => w.accountOf(x.map(([text, amount]) => ({ text, amount })));
    expect(whose(['SQ *CORNER CAFE 12', -5], ['GREEN MARKET #9', -50], ['HARBOR GRILL', -20])).toBe('liabilities:card');
    expect(whose(['ACME PAYROLL', 2000], ['CARD PAYMENT', -250])).toBe('assets:checking');
    expect(whose(['CARD PAYMENT', 250], ['HARBOR GRILL', -20])).toBeNull(); // one entry of two is not enough
    expect(whose(['ACME PAYROLL', 2000], ['CORNER CAFE', -5])).toBeNull();
    expect(whose(['HARBOR GRILL', -20])).toBeNull();
  });
  it('says why', () => {
    expect(reason(ask(m, 'SQ *CORNER CAFE 0423 PORTLAND OR')!, 'SQ *CORNER CAFE 0423 PORTLAND OR')).toBe('as 6 times for Corner Cafe');
    expect(reason(ask(m, 'CORNER CAFE 9')!, 'CORNER CAFE 9')).toBe('as 6 times before');
  });
});

describe('trying it out on the journal', () => {
  it('is right nearly always on a messy statement, and answers most of the time', () => {
    for (const seed of [11, 222, 3333]) {
      const { result } = tryOut(household(seed));
      expect(result.asked).toBe(400);
      expect(result.offered / result.asked).toBeGreaterThan(0.75);
      expect(result.right / result.offered).toBeGreaterThan(0.95);
    }
  });
  it('keeps quiet in a journal where the past says nothing', () => {
    let s = 7;
    const random = household(5).map((e) => ({ ...e, category: `expenses:${'abcdefgh'[(s = (s * 48271) % 2147483647) % 8]}` }));
    const { result } = tryOut(random);
    expect(result.offered).toBeLessThan(result.asked * 0.15);
    expect(result.limit).toBeGreaterThan(0.8);
  });
  it('knows only what came before', () => {
    const { result } = tryOut([ex('A shop', 'x'), ex('A shop', 'y')]);
    expect(result).toMatchObject({ asked: 1, right: 0 });
  });
  it('asks to be surer where it was often wrong', () => {
    const answers = Array.from({ length: 100 }, (_, i) => ({ sure: i / 100, right: i > 80 || i % 2 === 0 }));
    expect(limitFrom(answers)).toBeGreaterThan(0.7);
    expect(limitFrom(answers.map((a) => ({ ...a, right: true })))).toBe(0.6);
    // Never wrong, always sure: that says nothing against the next, less sure one.
    expect(limitFrom(answers.map(() => ({ sure: 0.99, right: true })))).toBe(0.6);
    expect(limitFrom([])).toBe(0.65);
  });
});

describe('what counts as an example', () => {
  const type = (a: string): AccountType | null => ({ assets: 'A', liabilities: 'L', expenses: 'X', income: 'R', equity: 'E' })[a.split(':')[0]!] as AccountType ?? null;
  const txn = (description: string, lines: [string, number][], o: Partial<Txn> = {}): Txn =>
    ({ index: 1, date: '2026-01-01', status: '', code: '', description, comment: '', tags: [], source: { file: 'a', startLine: 1, endLine: 3 }, ...o, postings: lines.map(([account, q]) => ({ account, inferred: false, status: '', comment: '', tags: [], type: 'regular', amount: [{ commodity: '$', quantity: String(q), style: {} }] })) }) as unknown as Txn;
  it('takes the bank’s side of an entry, both sides of a transfer, and most of a split', () => {
    const got = examplesFrom(
      [
        txn('Cafe', [['expenses:coffee', 5], ['liabilities:card', -5]]),
        txn('Move', [['assets:savings', 100], ['assets:checking', -100]]),
        txn('Big shop', [['expenses:food', 70], ['expenses:gifts', 30], ['assets:checking', -100]]),
        txn('Half and half', [['expenses:food', 50], ['expenses:gifts', 50], ['assets:checking', -100]]),
        txn('Opening', [['assets:checking', 1], ['equity:opening', -1]]),
        txn('Later', [['expenses:unknown', 5], ['assets:checking', -5]]),
        txn('Forecast', [['expenses:rent', 5], ['assets:checking', -5]], { generated: true }),
      ],
      type,
    );
    expect(got.map((e) => [e.text, e.account, e.amount, e.category])).toEqual([
      ['Cafe', 'liabilities:card', -5, 'expenses:coffee'],
      ['Move', 'assets:savings', 100, 'assets:checking'],
      ['Move', 'assets:checking', -100, 'assets:savings'],
      ['Big shop', 'assets:checking', -100, 'expenses:food'],
    ]);
  });
});

describe('rules worth having', () => {
  const past = [...times(5, ex('SQ *CORNER CAFE 0411 PORTLAND OR', 'expenses:dining')), ...times(3, ex('GREEN MARKET PORTLAND OR', 'expenses:groceries')), ...times(3, ex('SHELL OIL 5744 PORTLAND OR', 'expenses:fuel')), ex('COSTCO WHSE #12', 'expenses:groceries'), ex('COSTCO GAS #12', 'expenses:fuel')];
  const ideas = (decided: [string, string][], given: [string, string][] = []) => {
    const as = (x: [string, string][]) => x.map(([text, category]) => ({ text, category }));
    return ruleIdeas(as(decided), as(given), past).map((r) => [r.pattern, r.category, r.here, r.before]);
  };
  it('looks for the name, without till numbers or the town', () => {
    expect(ideas([['SQ *CORNER CAFE 0977 PORTLAND OR', 'expenses:dining'], ['SQ *CORNER CAFE 0101 PORTLAND OR', 'expenses:dining']])).toEqual([['SQ *CORNER CAFE', 'expenses:dining', 2, 5]]);
    expect(ideas([['GREEN MARKET PORTLAND OR', 'expenses:groceries']])).toEqual([['GREEN MARKET', 'expenses:groceries', 1, 3]]);
    expect(ideas([['COSTCO GAS #0123', 'expenses:fuel']])).toEqual([['COSTCO GAS', 'expenses:fuel', 1, 1]]);
    expect(ideas([['UBER   *EATS', 'expenses:dining']])).toEqual([['UBER   *EATS', 'expenses:dining', 1, 0]]);
  });
  it('never uses a street, and has nothing to say about names too short to be safe', () => {
    expect(ideas([['BP 8079 BROADWAY LN PORTLAND OR', 'expenses:fuel']])).toEqual([]);
  });
  it('makes none that would catch something else', () => {
    expect(ideas([['COSTCO 0123', 'expenses:groceries']])).toEqual([]); // past fuel says COSTCO too
    expect(ideas([['Tea Bar', 'expenses:dining']], [['TEA BAR SUPPLY CO', 'expenses:household']])).toEqual([]);
    expect(ideas([['Target', 'expenses:clothes'], ['Target', 'expenses:household']])).toEqual([]);
  });
  it('says so when a few went elsewhere, and then does not call it a habit', () => {
    const most = [...times(19, ex('Hardware Barn', 'expenses:household')), ex('Hardware Barn 12', 'expenses:gifts')];
    expect(ruleIdeas([{ text: 'HARDWARE BARN', category: 'expenses:household' }], [], most)).toEqual([{ pattern: 'HARDWARE BARN', category: 'expenses:household', here: 1, before: 19, of: 20 }]);
    expect(pastIdeas(most, covers(''))).toEqual([]);
    expect(ruleIdeas([{ text: 'HARDWARE BARN', category: 'expenses:household' }], [], most.slice(12))).toEqual([]); // 7 of 8
  });
  it('one rule for a name written shorter and longer', () => {
    expect(ideas([['Noodle House Downtown', 'expenses:dining'], ['NOODLE HOUSE', 'expenses:dining']])).toEqual([['NOODLE HOUSE', 'expenses:dining', 2, 0]]);
  });
  it('from past entries: names that always go to one place and have no rule yet', () => {
    const rules = addCategoryRule('fields date, description, amount\n', 'SQ *CORNER CAFE', 2, 'expenses:dining');
    expect(pastIdeas(past, covers('')).map((r) => r.pattern)).toEqual(['SQ *CORNER CAFE', 'GREEN MARKET', 'SHELL OIL']);
    expect(pastIdeas(past, covers(rules)).map((r) => r.pattern)).toEqual(['GREEN MARKET', 'SHELL OIL']);
  });
  it('reads hledger’s ways of writing conditions', () => {
    const c = covers('if %description shell\n  account2 a\n\nif\nGREEN.*KET\nnot this\n  account2 b\n\nif COSTCO\n  comment only\n\nif,account2\nuber,c\nlyft,c\n');
    expect(['Shell oil', 'green market', 'costco', 'UBER *trip', 'sq cafe'].map(c)).toEqual([true, true, false, true, false]);
  });
});

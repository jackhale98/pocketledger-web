import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Txn } from '../../src/lib/contracts/engine';
import { decodePrices, parsePrinted } from '../../src/lib/engine/decode/text';
import { addCategoryRule, alreadyImported, dateFormat, guessRules, likelyPattern, ownAccount, withOwnAccount } from '../../src/lib/journal/csv-rules';
import { ruleIdeas } from '../../src/lib/learn/rules';

const HLEDGER = process.env.HLEDGER_BIN;
const opts = { currency: '$', account: 'assets:checking' };

/** What hledger makes of a CSV with these rules: "date|description|bank amount|category". */
function convert(csv: string, rules: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'csv-'));
  writeFileSync(join(dir, 'a.csv'), csv);
  writeFileSync(join(dir, 'a.rules'), rules);
  const out = JSON.parse(execFileSync(HLEDGER!, ['--no-conf', '-f', join(dir, 'a.csv'), '--rules', join(dir, 'a.rules'), 'print', '-O', 'json'], { encoding: 'utf8' })) as {
    tdate: string;
    tdescription: string;
    tpostings: { paccount: string; pamount: { acommodity: string; aquantity: { decimalMantissa: number; decimalPlaces: number } }[] }[];
  }[];
  return out.map((t) => {
    const a = t.tpostings[0]!.pamount[0]!;
    return [t.tdate, t.tdescription, `${a.acommodity}${a.aquantity.decimalMantissa / 10 ** a.aquantity.decimalPlaces}`, t.tpostings[1]!.paccount].join('|');
  });
}

describe('dateFormat', () => {
  it('reads the common shapes and settles day or month from the values', () => {
    expect(dateFormat(['2026-01-02'], false)).toBe('');
    expect(dateFormat(['2026/01/02'], false)).toBe('%Y/%-m/%-d');
    expect(dateFormat(['01/02/2026', '01/22/2026'], true)).toBe('%-m/%-d/%Y');
    expect(dateFormat(['01/02/2026', '22/01/2026'], false)).toBe('%-d/%-m/%Y');
    expect(dateFormat(['01/02/2026'], true)).toBe('%-d/%-m/%Y');
    expect(dateFormat(['3.1.26'], true)).toBe('%-d.%-m.%y');
    expect(dateFormat(['5 Jan 2026'], false)).toBe('%-d %b %Y');
    expect(dateFormat(['20260102'], false)).toBe('%Y%m%d');
    expect(dateFormat(['2026-01-02 10:11:12'], false)).toBe('%Y-%-m-%-d %H:%M:%S');
  });
});

describe.skipIf(!HLEDGER)('guessed rules, read by hledger', () => {
  it('a plain file with a signed amount', () => {
    const csv = 'Date,Description,Amount,Running Bal.\n01/05/2026,"GROCER MART, #12",-12.50,87.50\n01/22/2026,PAYROLL,"1,234.50",1322.00\n';
    expect(convert(csv, guessRules(csv, opts))).toEqual(['2026-01-05|GROCER MART, #12|$-12.5|expenses:unknown', '2026-01-22|PAYROLL|$1234.5|income:unknown']);
  });
  it('notes above the header, and money in and out in two columns', () => {
    const csv = 'Account number,12345678\nExported,today\n\nPosting Date,Details,Paid out,Paid in\n05/01/2026,Coffee,3.20,\n25/01/2026,Refund,,10.00\n';
    expect(convert(csv, guessRules(csv, { ...opts, currency: '£' }))).toEqual(['2026-01-05|Coffee|£-3.2|expenses:unknown', '2026-01-25|Refund|£10|income:unknown']);
  });
  it('semicolons, decimal commas and a German header', () => {
    const csv = 'Buchungsdatum;Verwendungszweck;Betrag;Währung\n05.01.2026;Miete;-1.200,50;EUR\n31.01.2026;Gehalt;2.000,00;EUR\n';
    expect(convert(csv, guessRules(csv, { ...opts, currency: 'EUR' }))).toEqual(['2026-01-05|Miete|EUR-1200.5|expenses:unknown', '2026-01-31|Gehalt|EUR2000|income:unknown']);
  });
  it('no header, and a symbol inside the amounts', () => {
    const csv = '2026-01-05,-$4.00,Corner shop\n2026-01-06,$9.00,Cash back\n';
    expect(convert(csv, guessRules(csv, opts))).toEqual(['2026-01-05|Corner shop|$-4|expenses:unknown', '2026-01-06|Cash back|$9|income:unknown']);
  });
  it('a rule from one choice wins over earlier ones, whatever the text holds', () => {
    const csv = 'date,description,amount\n2026-01-05,COFFEE+CO (MAIN) *9,-4\n2026-01-06,#1 Tacos,-9\n2026-01-07,Plain Coffee,-2\n';
    let rules = addCategoryRule(guessRules(csv, opts), 'coffee', 2, 'expenses:drinks');
    rules = addCategoryRule(rules, 'COFFEE+CO (MAIN) *9', 2, 'expenses:work');
    rules = addCategoryRule(rules, '#1 Tacos', 2, 'expenses:food');
    expect(convert(csv, rules).map((r) => r.split('|')[3])).toEqual(['expenses:work', 'expenses:food', 'expenses:drinks']);
  });
  it('rules worked out from choices catch what they were made for, however the bank writes it', () => {
    const texts = ['SQ *CORNER CAFE 0411', 'UBER   *EATS', 'A.B. (Main) + Co 12', 'Café [Sol]', 'R&D|Shop', '% Off Store', 'if only', '^Top$ Shop', 'Joe\\s Diner'];
    const csv = `date,description,amount\n${texts.map((t, i) => `2026-01-0${i + 1},"${t}",-4`).join('\n')}\n`;
    const want = texts.map((text, i) => ({ text, category: `expenses:c${i}` }));
    const ideas = ruleIdeas(want, [], []);
    expect(ideas).toHaveLength(texts.length);
    const rules = ideas.reduce((r, x) => addCategoryRule(r, x.pattern, 2, x.category), guessRules(csv, opts));
    expect(convert(csv, rules).map((r) => r.split('|').pop())).toEqual(want.map((w) => w.category));
  });
});

describe('whose entries they are', () => {
  it('is one line of the rules, which can be changed alone', () => {
    const rules = 'skip 1\naccount1 assets:checking\n\nif Shop\n  account2 expenses:food\n';
    expect(ownAccount(rules)).toBe('assets:checking');
    expect(withOwnAccount(rules, 'liabilities:credit card')).toBe(rules.replace('assets:checking', 'liabilities:credit card'));
  });
  it('is left alone where the rules say it per entry', () => {
    expect(ownAccount('account1 assets:%bank\n')).toBeNull();
    expect(ownAccount('if a\n  account1 x\n\nif b\n  account1 y\n')).toBeNull();
  });
});

describe('likelyPattern', () => {
  it('keeps the part that comes back next time', () => {
    expect(likelyPattern('GROCER MART #12, SEATTLE')).toBe('GROCER MART');
    expect(likelyPattern('AMZN Mktp US*2K4LM91')).toBe('AMZN Mktp');
    expect(likelyPattern('Netflix.com')).toBe('Netflix.com');
    expect(likelyPattern('123456')).toBe('123456');
  });
});

describe('alreadyImported', () => {
  const txn = (date: string, q: string, other = 'expenses:unknown') =>
    ({ date, description: '', postings: [{ account: 'assets:checking', amount: [{ commodity: '$', quantity: q }] }, { account: other, amount: [] }] }) as unknown as Txn;
  it('counts: one coffee in the journal and two in the file leaves one new', () => {
    const got = alreadyImported([txn('2026-01-02', '-3.00'), txn('2026-01-02', '-3.0'), txn('2026-01-03', '-3')], [txn('2026-01-02', '-3', 'expenses:coffee')], () => 0);
    expect([...got]).toEqual([0]);
  });
});

describe('printed amounts', () => {
  it('uses the known decimal mark, so three decimals stay three decimals', () => {
    expect(parsePrinted('$1.125', () => '.')).toEqual({ quantity: '1.125', commodity: '$' });
    expect(parsePrinted('1.125 EUR', () => ',')).toEqual({ quantity: '1125', commodity: 'EUR' });
    expect(parsePrinted('-1.080,50 EUR')).toEqual({ quantity: '-1080.50', commodity: 'EUR' });
    expect(parsePrinted('$-1,080.5')).toEqual({ quantity: '-1080.5', commodity: '$' });
    expect(parsePrinted('3 "ACME 5"')).toEqual({ quantity: '3', commodity: 'ACME 5' });
    expect(decodePrices('P 2026-01-01 EUR $1.125\n')[0]).toMatchObject({ commodity: 'EUR', quantity: '1.125', in: '$' });
  });
});

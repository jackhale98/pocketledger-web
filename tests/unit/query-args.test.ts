// Filters narrow a report: checked against hledger itself where it is installed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { accountQuery, allOf, queryArgs, splitQuery } from '$lib/engine/args';

describe('allOf', () => {
  it('leaves a single query alone', () => {
    expect(allOf([['acct:food', 'acct:rent']])).toEqual(['acct:food', 'acct:rent']);
    expect(allOf([[], ['', 'cur:USD'], []])).toEqual(['cur:USD']);
    expect(queryArgs({ query: ['x'], filters: [[]] })).toEqual(['x']);
  });
  it('requires every query to match, keeping hledger\'s OR within one', () => {
    expect(allOf([['acct:food', 'rent', 'amt:>5'], ['not:acct:tips', 'desc:a b']])).toEqual([
      'expr:((acct:food OR acct:rent) AND amt:>5) AND (desc:"a b" AND not acct:tips)',
    ]);
    expect(allOf([[accountQuery('assets:bank')], ['expr:acct:x OR tag:y']])).toEqual([
      'expr:(acct:"^assets:bank(:|$)") AND ((acct:x OR tag:y))',
    ]);
  });
});

const bin = process.env.HLEDGER_BIN;
describe.skipIf(!bin)('against hledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pl-q-'));
  const file = join(dir, 'a.journal');
  writeFileSync(
    file,
    `account assets:stripe  ; business:

2026-01-01 Trip
    expenses:business:travel  $10
    assets:checking

2026-01-02 Food | lunch
    expenses:food & drink  $5
    assets:checking

2026-01-03 Sale
    assets:stripe  $100
    income:sales

2026-01-04 Mixed
    expenses:business:meals  $7
    expenses:food & drink  $1
    assets:checking
`,
  );
  const accounts = (query: string[], ...filters: string[][]) =>
    execFileSync(bin!, ['-f', file, 'bal', '-N', '--format', '%(account)', ...queryArgs({ query, filters })], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim()).filter(Boolean);

  it('an account filter narrows an account report', () => {
    expect(accounts([accountQuery('expenses')], ['acct:business'])).toEqual(['expenses:business:meals', 'expenses:business:travel']);
    expect(accounts([accountQuery('expenses')], splitQuery('acct:meals acct:drink'))).toEqual(['expenses:business:meals', 'expenses:food & drink']);
    expect(accounts([accountQuery('expenses')], splitQuery('"acct:food & drink" desc:lunch'))).toEqual(['expenses:food & drink']);
    expect(accounts([accountQuery('expenses')], ['not:acct:business'])).toEqual(['expenses:food & drink']);
  });
  it('the business filter matches accounts or tags, and its opposite is everything else', () => {
    const business = ['expr:acct:"(^|:)business(:|$)" OR tag:"^business$"'];
    expect(accounts([], business)).toEqual(['assets:stripe', 'expenses:business:meals', 'expenses:business:travel']);
    expect(accounts([], [`not:${business[0]}`])).toEqual(['assets:checking', 'expenses:food & drink', 'income:sales']);
  });
});

// Filters narrow a report: checked against hledger itself where it is installed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { accountQuery, allOf, parseQuery, queryArgs, splitQuery } from '$lib/engine/args';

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

describe('parseQuery', () => {
  it('reads terms, and `and`, `or` or `not` between them', () => {
    expect(parseQuery('acct:food "desc:a b"')).toEqual(['acct:food', 'desc:a b']);
    expect(parseQuery('acct:a or tag:b')).toEqual(['expr:acct:a or tag:b']);
    expect(parseQuery('expr:acct:a or tag:b')).toEqual(['expr:acct:a or tag:b']);
  });
  it('knows the marks by name', () => {
    expect(parseQuery('status:pending')).toEqual(['status:!']);
    expect(parseQuery('not:status:Cleared acct:x')).toEqual(['not:status:*', 'acct:x']);
    expect(parseQuery('status:uncleared or any:status:pending')).toEqual(['expr:status: or any:status:!']);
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
  it('entries with a matching line, together with another filter', () => {
    expect(accounts(['any:acct:meals'], ['acct:food'])).toEqual(['expenses:food & drink']);
    expect(accounts(['any:acct:meals'], ['desc:food'])).toEqual([]);
  });
  it('the business filter matches accounts or tags, and its opposite is everything else', () => {
    const business = ['expr:acct:"(^|:)business(:|$)" OR tag:"^business$"'];
    expect(accounts([], business)).toEqual(['assets:stripe', 'expenses:business:meals', 'expenses:business:travel']);
    expect(accounts([], [`not:${business[0]}`])).toEqual(['assets:checking', 'expenses:food & drink', 'income:sales']);
  });
});

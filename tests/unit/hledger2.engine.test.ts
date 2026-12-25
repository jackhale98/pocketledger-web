// hledger 2 features the app builds on, through the WebAssembly engine: lots and capital
// gains, assert directives, the new account types, and reports with the new flags.
// Expected numbers were taken from native hledger 2.0.2 on the same journals.
import { describe, expect, it } from 'vitest';
import { fixture, hasWasm, makeEngine, snapshot } from '../helpers/engine';
import { quantityOf, sumMixed } from '../../src/lib/engine/decimal';
import { closeArgs, parseCloseOutput } from '../../src/lib/journal/close';

async function load(files: Record<string, string>, rootFile = 'main.journal') {
  const e = await makeEngine();
  const r = await e.load(snapshot(files, rootFile));
  return { e, r };
}
const lots = () => load({ 'main.journal': fixture('lots.journal') });

describe.skipIf(!hasWasm)('lots and capital gains', () => {
  it('infers a gain posting for a sale, marked as generated and without internal tags', async () => {
    const { e, r } = await lots();
    expect(r.ok).toBe(true);
    const sale = (await e.transactions({ query: ['desc:sell some VXUS'] }))[0]!;
    expect(sale.postings.map((p) => [p.account, quantityOf(sumMixed(p.amount), '$'), !!p.generated])).toEqual([
      ['assets:brokerage', '0', false],
      ['assets:cash', '310', false],
      ['income:capital gains', '-35', true],
    ]);
    expect(sale.postings.flatMap((p) => p.tags.map(([k]) => k)).filter((k) => k.startsWith('_'))).toEqual([]);
    expect(sale.source).toMatchObject({ file: 'main.journal' });
  });

  it('reports holdings, per lot with --lots', async () => {
    const { e } = await lots();
    const h = JSON.parse((await e.raw(['holdings', '--today', '2026-07-01', '-O', 'json'])).stdout) as Record<string, unknown>[];
    expect(h.map((x) => [x.account, x.commodity, x.totalcost, x.totalvalue, x.ugain, x.rgain])).toEqual([
      ['assets:brokerage', 'VTI', '$330.00', '$390.00', '$60.00', '$280.00'],
      ['assets:brokerage', 'VXUS', '$825.00', '$960.00', '$135.00', '$35.00'],
    ]);
    const csv = (await e.raw(['balance', '--lots', '-O', 'csv', 'type:A', 'cur:VTI'])).stdout;
    expect(csv).toContain('"assets:brokerage:{2026-03-05, $110.00}","3.000 VTI"');
  });

  it('income statement includes the realised gains; -B shows the cost of what is still held', async () => {
    const { e } = await lots();
    const is = await e.incomeStatement();
    const rev = is.sections.find((s) => s.title === 'Revenues')!;
    expect(rev.report.rows.map((r) => [r.account, quantityOf(sumMixed(r.total), '$')])).toEqual([
      ['income:dividends', '12.5'],
      ['income:capital gains', '315'],
    ]);
    const cost = await e.balance({ query: ['assets:brokerage'], valuation: 'cost' });
    expect(quantityOf(sumMixed(cost.total), '$')).toBe('1155');
  });

  it('rejects selling more than was bought, and says where', async () => {
    const { r } = await load({ 'main.journal': 'commodity 1.0 VTI  ; lots:\n\n2025-01-01 buy\n    assets:b  1 VTI @ $100\n    assets:cash\n\n2025-01-02 sell\n    assets:b  -2 VTI @ $110\n    assets:cash\n' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatchObject({ file: 'main.journal', line: 7, message: expect.stringContaining('need 2 but only 1 available') as string });
  });

  it('--ignore-lots from the snapshot flags accepts sales whose purchases were not tracked', async () => {
    const e = await makeEngine();
    const s = snapshot({ 'main.journal': '2026-01-01 buy\n    assets:x  10 X @ $5\n    assets:cash\n\n2026-02-01 sell\n    assets:x  -5 X {$5}\n    assets:cash  $30\n    income:gains  $-5\n' });
    expect((await e.load(s)).ok).toBe(false);
    expect((await e.load({ ...s, revision: s.revision + 'i', flags: ['--ignore-lots'] })).ok).toBe(true);
  });

  it('closing a year carries lots into a new file that works on its own', async () => {
    const { e } = await lots();
    const out = await e.raw(closeArgs('migrate', 2026));
    const entries = parseCloseOutput(out.stdout);
    expect(entries.map((x) => x.description)).toEqual(['closing balances', 'opening balances']);
    const declarations = fixture('lots.journal').split('\n').filter((l) => /^(commodity|account)\b/.test(l)).join('\n');
    const next = await load({ '2027.journal': `${declarations}\n\n${entries[1]!.text}\n` }, '2027.journal');
    expect(next.r).toMatchObject({ ok: true });
    const rows = (await next.e.balance({ query: ['assets:brokerage'], valuation: 'cost' })).total;
    expect(quantityOf(sumMixed(rows), '$')).toBe('1155');
  });
});

describe.skipIf(!hasWasm)('other hledger 2 changes', () => {
  it('assert directives are checked on load and reported as failed assertions', async () => {
    const j = 'assert none daily  type:A balance:<0\n\n2026-01-01 open\n    assets:cash  $10\n    equity\n\n2026-01-02 spend\n    expenses:food  $30\n    assets:cash\n';
    const { r } = await load({ 'main.journal': j });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors[0]).toMatchObject({ kind: 'assertion', file: 'main.journal', line: 1 });
      expect(r.errors[0]!.message).toContain('assets:cash  $-20');
    }
  });

  it('types gain, unrealised gain and imbalance accounts', async () => {
    const { e } = await load({ 'main.journal': '2026-01-01 x\n    income:capital gains   $-5\n    equity:unrealised gain  $1\n    equity:imbalance        $1\n    income:salary          $-1\n    assets:cash\n' });
    const types = Object.fromEntries((await e.accounts()).map((a) => [a.name, a.type]));
    expect(types).toMatchObject({ 'income:capital gains': 'G', 'equity:unrealised gain': 'U', 'equity:imbalance': 'M', 'income:salary': 'R' });
    // Subtypes still count as their main type in queries and statements.
    expect((await e.balance({ query: ['type:R'] })).rows.map((r) => r.account)).toEqual(['income:capital gains', 'income:salary']);
  });

  it('a register keeps zero-amount postings such as balance assertions', async () => {
    const { e } = await load({ 'main.journal': '2026-01-01 open\n    assets:cash  $1\n    equity\n\n2026-01-31 reconcile\n    assets:cash  $0 = $1\n' });
    const rows = await e.register('assets:cash');
    expect(rows.map((r) => r.description)).toEqual(['open', 'reconcile']);
    expect(rows[1]!.posting.assertion).not.toBeNull();
  });

  it('runs the new report options and queries', async () => {
    const { e } = await load({ 'main.journal': fixture('sample-with-budget.journal') });
    const ok = async (args: string[]) => {
      const r = await e.raw(args);
      expect(r.code, `${args.join(' ')}: ${r.stderr}`).toBe(0);
      return r.stdout;
    };
    expect(await ok(['balance', '--budget', '--cumulative', '-M', '-O', 'csv'])).toContain('budget');
    expect(await ok(['balance', '--budget', '-Y'])).toContain('2026');
    expect(await ok(['is', '-M', 'not:tag:retain', 'not:tag:clopen'])).toContain('Revenues');
    expect(await ok(['bs', '-O', 'html'])).toMatch(/<table/);
    expect(await ok(['balance', 'expr:acct:expenses AND acct:dining', '-N'])).toMatch(/^\s*\S+\s+expenses:dining\s*$/);
    expect(await ok(['register', 'find:rent'])).toContain('rent');
  });
});

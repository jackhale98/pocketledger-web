// Someone's existing hledger folder, taken into the app, changed there, and read again by the hledger
// on their computer. Nothing here follows the app's own naming.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hasWasm, makeEngine } from '../helpers/engine';
import { collectFiles, guessRootFile, makeSnapshot } from '../../src/lib/vault';
import { filesRead } from '../../src/lib/journal/close';
import { planBulk } from '../../src/lib/journal/bulk';
import { apply, planAdd } from '../../src/lib/journal/writer';
import { bookFilter, tagValues } from '../../src/app/lib/books';

const BINS = [process.env.HLEDGER_BIN, '/home/user/dl/native2/hledger', '/home/user/dl/native/hledger'].filter((b, i, a): b is string => !!b && existsSync(b) && a.indexOf(b) === i);

const FOLDER: Record<string, string> = {
  'finanzen.hledger': `; Meine Finanzen
decimal-mark ,
commodity 1.000,00 EUR
account Aktiva:Bank      ; type: C
account Aktiva:Depot     ; type: A
account Einnahmen        ; type: R
account Ausgaben         ; type: X
account Ausgaben:Miete   ; objekt: Wohnung
include jahre/*.dat
include preise.db
include timedot:stunden.txt

~ monthly  Miete
    Ausgaben:Miete      800,00 EUR
    Aktiva:Bank
`,
  'jahre/2025.dat': `2025-12-30 * (R-17) Kunde Müller | Rechnung  ; objekt: Büro, projekt: website
    Aktiva:Bank        1.200,50 EUR
    Einnahmen:Büro

`,
  'jahre/2026.dat': `include ../gemeinsam.inc
alias bank = Aktiva:Bank

2026-01-02 ! Edeka
\tAusgaben:Essen  \t 45,10 EUR ; mit "Rabatt"
\tbank
2026-01-03=2026-01-05 Mieter
    bank    650 EUR = 1.210,00 EUR  ; objekt: Wohnung
    Einnahmen:Miete
    (Budget:Rücklage)   65 EUR
`,
  'gemeinsam.inc': '2026-01-01 Umbuchung\n    Aktiva:Depot   3 VTI @@ 600,00 EUR\n    Aktiva:Bank\n    Aktiva:Bank  604,60 EUR  ; Korrektur\n    Eigenkapital  -4,60 EUR\n',
  'preise.db': 'P 2026-01-01 VTI 210,00 EUR\n',
  'stunden.txt': '2026-01-05\nkunde:mueller  .... ..\n',
  'bank.tsv': '2026-01-06\tKaffee\t-3,20\n',
  'bank.tsv.rules': 'fields date, description, amount\ncurrency EUR\naccount1 Aktiva:Bank\nif Kaffee\n  account2 Ausgaben:Essen\n',
  'notizen.md': '# not part of it',
  'altes/2019.txt': 'nor this',
  '.git/config': '[core]',
};

const tmp = mkdtempSync(join(tmpdir(), 'pl-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
/** The versions line up columns differently. */
const flat = (s: string) => s.replace(/ {2,}/g, '  ');
function cli(bin: string, files: Record<string, string>, root: string, args: string[]): string {
  const dir = join(tmp, String(n++));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  const r = spawnSync(bin, ['-f', join(dir, root), ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8', COLUMNS: '200' } });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

describe.skipIf(!hasWasm)('an existing hledger folder', () => {
  it('takes in every file the journal reads, whatever its ending, and nothing else', async () => {
    const files = await collectFiles(Object.keys(FOLDER), async (p) => FOLDER[p]!);
    expect(Object.keys(FOLDER).filter((p) => !(p in files))).toEqual(['notizen.md', 'altes/2019.txt', '.git/config']);
    const root = guessRootFile(files)!;
    expect(root).toBe('finanzen.hledger');
    expect(Object.keys(files).filter((p) => !filesRead(files, root).has(p))).toEqual(['bank.tsv', 'bank.tsv.rules']);
  });

  it('a bank file read straight from the journal (hledger 2 and later)', async () => {
    const e = await makeEngine();
    const files = { 'main.journal': 'include bank.tsv\n', 'bank.tsv': FOLDER['bank.tsv']!, 'bank.tsv.rules': FOLDER['bank.tsv.rules']! };
    expect(await e.load(makeSnapshot(files, 'main.journal'))).toMatchObject({ ok: true });
    expect((await e.transactions()).map((t) => t.description)).toEqual(['Kaffee']);
  });

  it.runIf(BINS.length)('changed in the app, reads the same on the command line', async () => {
    const files = await collectFiles(Object.keys(FOLDER), async (p) => FOLDER[p]!);
    const root = guessRootFile(files)!;
    const e = await makeEngine();
    const load = async (f: Record<string, string>) => {
      const r = await e.load(makeSnapshot(f, root));
      expect(r.ok, JSON.stringify(r)).toBe(true);
    };
    const same = async (f: Record<string, string>) => {
      await load(f);
      for (const args of [['balance', '--flat', '-N'], ['print', '-x'], ['balance', '--flat', '-V', '-O', 'csv'], ['register', 'Aktiva:Bank']]) {
        const app = await e.raw(args);
        expect(app.code, app.stderr).toBe(0);
        for (const bin of BINS) expect(flat(cli(bin, f, root, args)), `${bin} ${args.join(' ')}`).toBe(flat(app.stdout));
      }
    };
    await same(files);

    // Their own tag splits it, with the values hledger itself lists.
    expect(await tagValues(e, 'objekt')).toEqual(['Büro', 'Wohnung']);
    const query = bookFilter({ tag: 'objekt', other: '' }, '=Wohnung');
    for (const bin of BINS) expect(flat(cli(bin, files, root, ['balance', '-N', ...query]))).toBe(flat((await e.raw(['balance', '-N', ...query])).stdout));

    // Tag two entries and add one.
    const picked = await e.transactions({ query: ['desc:edeka|kunde'] });
    const tagged = planBulk(files, root, picked, { kind: 'tag', name: 'objekt', value: 'Wohnung' });
    expect(tagged.changed).toBe(2);
    const next = apply(tagged.files, planAdd(makeSnapshot(tagged.files, root), { date: '2026-01-07', description: 'Bäcker', comment: 'objekt: Wohnung', postings: [{ account: 'Ausgaben:Essen', amount: '4,80', commodity: 'EUR' }, { account: 'Aktiva:Bank' }] }, { targetFile: 'jahre/2026.dat' }));
    await same(next);
    expect(Object.keys(next).filter((p) => next[p] !== files[p]).sort()).toEqual(['jahre/2025.dat', 'jahre/2026.dat']);
    expect(next['jahre/2025.dat']).toBe(FOLDER['jahre/2025.dat']!.replace('objekt: Büro', 'objekt: Wohnung'));
    // Every line of theirs that wasn't tagged is still there, as they wrote it.
    const lines = next['jahre/2026.dat']!.split('\n');
    for (const l of FOLDER['jahre/2026.dat']!.split('\n')) if (!l.includes('Edeka')) expect(lines).toContain(l);
    for (const bin of BINS) expect(cli(bin, next, root, ['print', 'tag:objekt=Wohnung', 'date:2026']).match(/^2026.*$/gm)?.map((l) => l.replace(/ +;.*/, ''))).toEqual(['2026-01-02 ! Edeka', '2026-01-03=2026-01-05 Mieter', '2026-01-07 Bäcker']);
  });
});

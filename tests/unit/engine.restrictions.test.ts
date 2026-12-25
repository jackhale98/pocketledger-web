// The app never reaches the network through hledger and never lets hledger change files.
// Two layers, tested separately:
//  1. the console's command rules (src/lib/engine/args.ts) refuse such commands;
//  2. the WebAssembly build can't do it even when those rules are bypassed: hledger 2's
//     `get` and `import --get` run scripts that download prices, and WASI has no processes
//     and no sockets.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { consoleCommand, isReadOnlyCommand } from '../../src/lib/engine/args';
import { JSFFI_PATH, REACTOR_PATH, WASM_PATH, engineModule, fixture, hasReactor, hasWasm, makeBackend, makeEngine, snapshot } from '../helpers/engine';

const words = (s: string) => s.split(' ').filter(Boolean);

describe('console command rules', () => {
  it.each([
    'get', 'get --prices', 'get -t', 'get --dry-run', 'ge', 'g',
    'import x.csv', 'import --get', 'import -g x.csv', 'import --get --dry-run', 'imp x.csv',
    'init', 'add', 'rewrite expenses', 'run', 'repl', 'setup', 'web', 'ui',
  ])('refuses "%s"', (line) => {
    expect(isReadOnlyCommand(words(line))).toBe(false);
  });

  it.each([
    '-b 2025 import x.csv', '--depth 2 get', '--begin=2025 get', '-M get', '--pivot payee import --get', '-p monthly get',
    '--unknown-flag get', '-X EUR init', '--value end get',
  ])('finds the command behind options: "%s"', (line) => {
    expect(isReadOnlyCommand(words(line))).toBe(false);
  });

  it.each([
    'print -o x.journal', 'print -ox.journal', 'print -xo x.journal', 'print --output-file=x.journal', 'print --output-fi x.journal',
    'balance --view', 'balance --vie', 'balance --get', 'balance --conf evil.conf', 'balance --conf=evil.conf', '--write-lang fr',
    'balance @args.txt', '@args.txt', 'balance -f other.journal', 'balance --file=other.journal', 'balance -Ef other.journal',
  ])('refuses options that write files, open programs or read other files: "%s"', (line) => {
    expect(isReadOnlyCommand(words(line))).toBe(false);
  });

  it.each([
    'balance --tree -M', 'bal', 'register checking', 'stats', 'is -Q', 'bs -V', 'print desc:coffee', 'roi', 'activity -M', 'prices',
    'accounts --tree', 'tags', 'check ordereddates', 'close --migrate -e 2027-01-01', 'holdings --lots', 'transactions', 'tx', 'files',
    'aregister checking', '--version', 'balance --count', 'print -x', '-M is', 'print tag:import', 'register desc:get', 'reg import',
    'balance -O csv', 'balance --forecast', 'balance -B', 'print -e 2025 -b2024', 'help commands', 'holding', 'balancesheete',
  ])('allows "%s"', (line) => {
    expect(isReadOnlyCommand(words(line))).toBe(true);
  });

  it('puts the command it checked first, so hledger runs that one', () => {
    expect(consoleCommand(words('-b 2025 bal expenses -M'))).toEqual({ args: ['bal', '-b', '2025', 'expenses', '-M'] });
    expect(consoleCommand(words('--unknown print import x.csv'))).toEqual({ args: ['print', '--unknown', 'import', 'x.csv'] });
  });

  it('refuses commands it does not know, so new hledger commands need a decision here', () => {
    expect(consoleCommand(['frobnicate'])).toHaveProperty('refused');
  });
});

describe.skipIf(!hasWasm)('hledger 2 commands in the engine', () => {
  it('every command hledger lists is either allowed or refused on purpose', async () => {
    const e = await makeEngine();
    await e.load(snapshot({ 'main.journal': fixture('basic.journal') }));
    const out = (await e.raw(['help', 'commands'])).stdout;
    const names = [...out.matchAll(/^ ([a-z]+)(?: \([a-z]+\))? {2,}\S/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(30);
    const refused = names.filter((n) => !isReadOnlyCommand([n])).sort();
    expect(refused).toEqual(['add', 'get', 'import', 'init', 'repl', 'rewrite', 'run', 'setup']);
  });

  it('raw() refuses get and import --get', async () => {
    const e = await makeEngine();
    await e.load(snapshot({ 'main.journal': fixture('basic.journal') }));
    for (const args of [['get'], ['get', '--prices'], ['import', '--get'], ['-b', '2025', 'get']]) {
      const r = await e.raw(args);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/not available here/);
    }
  });
});

describe.skipIf(!hasWasm)('the WebAssembly build cannot download or run anything', () => {
  // What `hledger init` sets up: scripts that hledger runs to fetch data and prices.
  const files = {
    'main.journal': 'include prices/*.prices\n\n2025-01-01 x\n    assets:broker  1 VTI @ $100\n    assets:cash\n',
    'prices/VTI.prices': 'P 2025-01-01 VTI $100\n',
    'prices/getprices': '#!/bin/sh\necho "P 2025-02-01 VTI $999"\n',
    'data/getdata': '#!/bin/sh\necho hello > /vault/downloaded.csv\n',
    'generate.rules': 'source | echo 2025-01-01,GENERATED,1\nfields date,description,amount\naccount1 a\n',
    'filter.rules': 'source ./bank.csv | sed s/Shop/CHANGED/\nfields date,description,amount\naccount1 a\n',
    'bank.csv': '2025-01-02,Shop,-5\n',
    'bank.csv.rules': 'fields date, description, amount\naccount1 assets:cash\n',
  };
  const J = ['-f', '/vault/main.journal', '--no-conf'];

  it.each([
    [['get'], /getdata failed.*getprices failed for VTI/s],
    [['get', '--prices'], /getprices failed for VTI/],
    [['get', '--transactions'], /getdata failed/],
    [['import', '--get', '/vault/bank.csv'], /getdata failed.*getprices failed for VTI/s],
    // A dry run only prints what it would run.
    [['import', '--get', '--dry-run', '/vault/bank.csv'], /would run: getprices/],
  ])('%j runs no script and changes no price', async (args, message) => {
    const b = await makeBackend();
    b.mount(files);
    const before = (await b.run([...J, 'prices'])).stdout;
    const r = await b.run([...J, ...args]);
    expect(r.stdout + r.stderr).not.toMatch(/P 2025-02-01/);
    expect(r.stderr).toMatch(message);
    const after = await b.run([...J, 'prices']);
    expect(after.stdout).toBe(before);
    expect(after.stdout).not.toContain('999');
    expect((await b.run([...J, 'files'])).stdout).not.toContain('downloaded.csv');
  });

  // Both print a transaction in native hledger, which runs the command.
  it.each(['generate.rules', 'filter.rules'])('a rules file cannot run a command: %s', async (rules) => {
    const b = await makeBackend();
    b.mount(files);
    const r = await b.run(['-f', `/vault/${rules}`, '--no-conf', 'print']);
    expect(r.stderr).toMatch(/running source command.*unsupported operation/s);
    expect(r.stdout).toBe('');
  });

  it('the modules import no network or process functions', async () => {
    const mods = [await engineModule(), ...(hasReactor ? [await WebAssembly.compile(readFileSync(REACTOR_PATH))] : [])];
    for (const m of mods) {
      const imports = WebAssembly.Module.imports(m);
      expect([...new Set(imports.map((i) => i.module))].filter((n) => n !== 'wasi_snapshot_preview1' && n !== 'ghc_wasm_jsffi')).toEqual([]);
      expect(imports.map((i) => i.name).filter((n) => /sock|spawn|exec|fork|proc_(?!exit)/.test(n))).toEqual([]);
    }
    if (hasReactor) expect(readFileSync(JSFFI_PATH, 'utf8')).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts/);
    expect(readFileSync(WASM_PATH).length).toBeGreaterThan(0);
  });
});

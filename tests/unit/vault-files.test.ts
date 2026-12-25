import { describe, expect, it } from 'vitest';
import { collectFiles, guessRootFile } from '$lib/vault';
import { filesRead } from '$lib/journal/close';
import { Device, FakeProvider } from './helpers/sync-fakes';

const X = '2026-01-01 x\n    a  1\n    b\n';

describe('which file is the main journal', () => {
  it('the usual names, unless another file includes them', () => {
    expect(guessRootFile({ 'a.journal': X, 'main.journal': X })).toBe('main.journal');
    expect(guessRootFile({ 'main.journal': X, 'everything.journal': 'include main.journal\ninclude b.journal\n', 'b.journal': X })).toBe('everything.journal');
  });
  it('the one that includes the others, wherever it is', () => {
    expect(guessRootFile({ '2025.journal': X, '2026.journal': X, 'home.journal': 'include 202*.journal\n' })).toBe('home.journal');
    expect(guessRootFile({ '2025.journal': X, 'books/me.hledger': 'include ../2025.journal\n' })).toBe('books/me.hledger');
  });
  it('the latest year when they stand alone, and never a price list or rules', () => {
    expect(guessRootFile({ '2024.journal': X, '2026.journal': X, '2025.journal': X, 'a.prices': 'P 2026-01-01 A 1\n' })).toBe('2026.journal');
    expect(guessRootFile({ 'bank.csv': '', 'bank.csv.rules': '' })).toBeNull();
    expect(guessRootFile({ 'ledger.txt': X })).toBe('ledger.txt');
  });
  it('files that include each other', () => {
    expect(guessRootFile({ 'a.journal': 'include b.journal\n', 'b.journal': 'include a.journal\n' })).toBe('a.journal');
  });
});

describe('files a journal reads', () => {
  it('follows includes of includes, but not from files that are not read themselves', () => {
    const files = { 'main.journal': 'include y/*.journal\n', 'y/1.journal': 'include ../p.db\n', 'p.db': '', 'other.journal': 'include q.db\n', 'q.db': '' };
    expect([...filesRead(files, 'main.journal')]).toEqual(['main.journal', 'y/1.journal', 'p.db']);
  });
  it('reads every way hledger lets one be written', () => {
    const files = { 'm.journal': '\uFEFF!include a b.dat ; note\r\n@include timedot:c.txt\r\ninclude d.dat\t; note\r\n include e.dat\r\n; include f.dat\r\n', 'a b.dat': '', 'c.txt': '', 'd.dat': '', 'e.dat': '', 'f.dat': '' };
    expect([...filesRead(files, 'm.journal')]).toEqual(['m.journal', 'a b.dat', 'c.txt', 'd.dat']);
  });
  it('leaves hidden folders alone unless a line names the file', async () => {
    const all: Record<string, string> = { 'main.journal': 'include **/*.dat\ninclude .private/mine.dat\n', '.trash/old.dat': X, '.private/mine.dat': X, 'a/b.dat': X };
    expect(Object.keys(await collectFiles(Object.keys(all), async (p) => all[p]!)).sort()).toEqual(['.private/mine.dat', 'a/b.dat', 'main.journal']);
  });
});

describe('sync', () => {
  it('brings files an include line names, whatever their ending, and sends back changes to them', async () => {
    const remote = new FakeProvider();
    remote.put('main.journal', 'include 2025.dat\n');
    remote.put('2025.dat', 'include prices.db\n');
    remote.put('prices.db', 'P 2025-01-01 A 1\n');
    remote.put('notes.txt', 'mine');
    const dev = new Device(remote);
    expect((await dev.sync()).pulled.sort()).toEqual(['2025.dat', 'main.journal', 'prices.db']);
    await dev.edit('prices.db', 'P 2025-01-01 A 2\n');
    expect((await dev.sync()).pushed).toEqual(['prices.db']);
    expect(remote.text('prices.db')).toBe('P 2025-01-01 A 2\n');
    // Included later, by another device.
    remote.put('main.journal', 'include 2025.dat\ninclude notes.txt\n');
    expect((await dev.sync()).pulled.sort()).toEqual(['main.journal', 'notes.txt']);
    expect(remote.text('notes.txt')).toBe('mine');
  });
});

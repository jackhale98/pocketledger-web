import { describe, expect, it } from 'vitest';
import { belongsTo, collectFiles, guessRootFile, maybeJournals, readEndings } from '$lib/vault';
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

describe('files with other endings', () => {
  it('the main file counts whatever it is called, and so do the endings someone adds', () => {
    const plain = belongsTo({ rootFile: 'finances.txt' });
    expect(['finances.txt', 'a.journal', 'bank.rules'].every(plain)).toBe(true);
    expect(['2025.txt', 'a/finances.txt', 'README.md'].some(plain)).toBe(false);
    const txt = belongsTo({ rootFile: 'ledger', endings: ['.txt', '.dat'] });
    expect(['ledger', '2025.txt', 'a/OLD.TXT', 'x.dat'].every(txt)).toBe(true);
    expect(['a/ledger', '.git/x.txt', 'a/.cache/x.txt', '._2025.txt', 'txt', 'x.data'].some(txt)).toBe(false);
  });
  it('reads endings however they are typed', () => {
    expect(readEndings('txt, *.DAT;.ledger-2025  .txt')).toEqual(['.txt', '.dat', '.ledger-2025']);
    expect(readEndings(' . *, ')).toEqual([]);
  });
  it('asks about files that could be a journal, nearest the top first', () => {
    const names = ['notes/2020.txt', 'README.md', 'LICENSE', '.gitignore', '.github/a.txt', 'node_modules/x/a.txt', 'finances.txt', 'ledger', 'logo.PNG', 'build.sh', 'bank.csv', 'p.prices', 'time.timedot', 'books.lgr'];
    expect(maybeJournals(names)).toEqual(['books.lgr', 'finances.txt', 'ledger', 'notes/2020.txt']);
    expect(maybeJournals(['README.md', '.gitignore', 'LICENSE'])).toEqual([]);
  });
});

describe('sync', () => {
  it('brings a main file of any name with what it includes, and then other files with an added ending', async () => {
    const remote = new FakeProvider();
    remote.put('finances.txt', 'include 2026.lgr\n');
    remote.put('2026.lgr', X);
    remote.put('old.txt', X);
    remote.put('README.md', 'hello');
    const dev = new Device(remote);
    expect((await dev.sync()).pulled).toEqual([]);
    dev.vault = { ...dev.vault, rootFile: 'finances.txt' };
    expect((await dev.sync()).pulled.sort()).toEqual(['2026.lgr', 'finances.txt']);
    dev.vault = { ...dev.vault, endings: ['.txt'] };
    expect((await dev.sync()).pulled).toEqual(['old.txt']);
    await dev.edit('old.txt', null);
    expect((await dev.sync()).pushed.concat(remote.text('old.txt') ?? [])).toEqual([]);
  });
  it('keeps a file made here when the place lists only what it is asked for', async () => {
    // A folder on disk is read file by file, so it leaves out what nobody wants.
    class Folder extends FakeProvider {
      override async list(wanted: (p: string) => boolean = () => false) {
        return (await super.list()).filter((f) => wanted(f.path));
      }
    }
    const remote = new Folder();
    remote.put('main.journal', X);
    const dev = new Device(remote);
    await dev.sync();
    await dev.edit('2027.txt', X);
    expect((await dev.sync()).pushed).toEqual(['2027.txt']);
    expect(await dev.sync()).toMatchObject({ deleted: [], pulled: [] });
    expect(await dev.text('2027.txt')).toBe(X);
    await dev.edit('2027.txt', null);
    await dev.sync();
    expect(remote.text('2027.txt')).toBeUndefined();
  });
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

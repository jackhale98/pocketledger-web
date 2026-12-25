import { describe, expect, it } from 'vitest';
import { deleteFile, renameFile } from '../../src/lib/journal/files';

const files = {
  'main.journal': 'include accounts.journal ; names\ninclude 2026/*.journal\n\n2026-01-01 x\n    a  1\n    b\n',
  'accounts.journal': 'account a\n',
  '2026/jan.journal': 'include ../accounts.journal\n; jan\n',
};

describe('renameFile', () => {
  it('follows an include that names the file, keeping the rest of the line', () => {
    const r = renameFile(files, 'main.journal', 'accounts.journal', 'lists/names.journal');
    expect(r['main.journal']).toBe(files['main.journal'].replace('accounts.journal', 'lists/names.journal'));
    expect(r['2026/jan.journal']).toBe('include ../lists/names.journal\n; jan\n');
    expect(r['accounts.journal']).toBeUndefined();
    expect(r['lists/names.journal']).toBe('account a\n');
  });
  it('stays quiet when a pattern still matches', () => {
    expect(renameFile(files, 'main.journal', '2026/jan.journal', '2026/january.journal')['main.journal']).toBe(files['main.journal']);
  });
  it('adds an include when the pattern no longer matches, and fixes includes inside a moved file', () => {
    const r = renameFile(files, 'main.journal', '2026/jan.journal', 'old/a/jan.journal');
    expect(r['main.journal']).toBe(files['main.journal'].replace('*.journal\n', '*.journal\ninclude old/a/jan.journal\n'));
    expect(r['old/a/jan.journal']).toBe('include ../../accounts.journal\n; jan\n');
  });
  it('keeps CRLF and a missing final newline', () => {
    const f = { 'm.journal': 'include *.j\r\ninclude b.journal', 'b.journal': '', 'x.j': '' };
    expect(renameFile(f, 'm.journal', 'b.journal', 'c.journal')['m.journal']).toBe('include *.j\r\ninclude c.journal');
    expect(renameFile(f, 'm.journal', 'x.j', 'x.journal')['m.journal']).toBe('include *.j\r\ninclude x.journal\r\ninclude b.journal');
  });
});

describe('deleteFile', () => {
  it('drops the include that named it, and a pattern left with nothing', () => {
    expect(deleteFile(files, 'accounts.journal')['main.journal']).toBe(files['main.journal'].split('\n').slice(1).join('\n'));
    const r = deleteFile(files, '2026/jan.journal');
    expect(r['main.journal']).toBe('include accounts.journal ; names\n\n2026-01-01 x\n    a  1\n    b\n');
    expect(Object.keys(r)).toEqual(['main.journal', 'accounts.journal']);
  });
});

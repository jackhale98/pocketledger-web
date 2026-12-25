import { describe, expect, it } from 'vitest';
import { MemoryVaultStore } from '$lib/store/memory';
import { localTexts, saveIfUnchanged, saveLocal } from '$lib/sync/local';
import { mergeParts, merge3, settle } from '$lib/sync/merge';
import { rebase } from '$lib/sync/rebase';

const T = (d: string, name: string) => `${d} ${name}\n    expenses:food   $1\n    assets:cash\n`;
const base = T('2026-01-01', 'Opening');
const mine = `${base}\n${T('2026-01-02', 'Mine')}`;
const theirs = `${base}\n${T('2026-01-02', 'Theirs')}`;

describe('rebase', () => {
  it('adds my entry to what arrived meanwhile', () => {
    const r = rebase({ m: base }, { m: mine }, { m: theirs, other: 'x\n' });
    expect(r.conflicts).toEqual([]);
    expect(r.files.m).toContain('Mine');
    expect(r.files.m).toContain('Theirs');
    expect(r.files.other).toBe('x\n');
    expect(r.changed).toEqual(['m']);
  });

  it('undo takes back only my entry, even with theirs right after it', () => {
    const now = `${mine}\n${T('2026-01-03', 'Theirs')}`;
    const r = rebase({ m: mine }, { m: base }, { m: now });
    expect(r.conflicts).toEqual([]);
    expect(r.files.m).toBe(`${base}\n${T('2026-01-03', 'Theirs')}`);
  });

  it('reports the same entry changed on both sides, with both versions', () => {
    const r = rebase({ m: base }, { m: base.replace('$1', '$2') }, { m: base.replace('$1', '$3') });
    expect(r.changed).toEqual([]);
    const parts = mergeParts(r.conflicts[0]!.merged!);
    expect(parts.filter((p) => p.kind === 'conflict')).toEqual([
      { kind: 'conflict', local: '    expenses:food   $2\n', base: '    expenses:food   $1\n', remote: '    expenses:food   $3\n' },
    ]);
    expect(settle(parts, ['remote'])).toBe(base.replace('$1', '$3'));
    expect(settle(parts, [null])).toBeNull();
  });

  it('deletes and creates files only as the person saw them', () => {
    expect(rebase({ a: '1' }, {}, { a: '1', b: '2' }).files).toEqual({ b: '2' });
    expect(rebase({ a: '1' }, {}, { a: 'changed' }).conflicts).toHaveLength(1);
    expect(rebase({}, { n: 'x' }, { b: '2' }).files).toEqual({ b: '2', n: 'x' });
    expect(rebase({}, { n: 'x\n' }, { n: 'y\n' }).conflicts).toHaveLength(1);
    // Nothing the person changed: whatever is there now stays.
    expect(rebase({ a: '1' }, { a: '1' }, { a: '9' })).toEqual({ files: { a: '9' }, changed: [], conflicts: [] });
  });
});

describe('settle', () => {
  it('keeping both sides separates the entries with a blank line', () => {
    const l = T('2026-01-02', 'A');
    const r = T('2026-01-02', 'B');
    const m = merge3('x\n', `x\n${l}`, `x\n${r}`, { unionInsertions: false });
    expect(settle(mergeParts(m.text), ['both'])).toBe(`x\n${l}\n${r}`);
    expect(settle(mergeParts(m.text), ['local'])).toBe(`x\n${l}`);
  });
});

describe('saveIfUnchanged', () => {
  it('writes nothing when a sync got there first', async () => {
    const store = new MemoryVaultStore();
    await saveLocal(store, 'v', [{ path: 'm', text: 'a' }, { path: 'n', text: 'n' }], () => 1);
    const seen = await localTexts(store, 'v');
    await saveLocal(store, 'v', [{ path: 'n', text: 'pulled' }], () => 2);
    expect(await saveIfUnchanged(store, 'v', seen, [{ path: 'm', text: 'b' }], () => 3)).toBe(false);
    expect(await localTexts(store, 'v')).toEqual({ m: 'a', n: 'pulled' });
    expect(await saveIfUnchanged(store, 'v', { m: 'a', n: 'pulled' }, [{ path: 'm', text: 'b' }], () => 4)).toBe(true);
    expect(await localTexts(store, 'v')).toEqual({ m: 'b', n: 'pulled' });
  });
});

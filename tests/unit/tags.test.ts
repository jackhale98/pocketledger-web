import { describe, expect, it } from 'vitest';
import { getTag, setTag, tagNameProblem } from '../../src/lib/journal/tags';
import { hasWasm, makeEngine, snapshot } from '../helpers/engine';
import { planBulk } from '../../src/lib/journal/bulk';

describe('one tag in a comment', () => {
  it('reads it as hledger does', () => {
    expect(getTag('lunch, entity: acme ltd, client:x', 'entity')).toBe('acme ltd');
    expect(getTag('Entity:acme', 'entity')).toBe('acme');
    expect(getTag('business:', 'business')).toBe('');
    expect(getTag('myentity: acme', 'entity')).toBeNull();
    expect(getTag('first\nentity: b', 'entity')).toBe('b');
  });
  it('writes it and leaves the rest', () => {
    expect(setTag('', 'entity', 'acme')).toBe('entity: acme');
    expect(setTag('lunch', 'entity', 'acme')).toBe('lunch, entity: acme');
    expect(setTag('receipt: https://x.y/z\nmore', 'entity', 'acme')).toBe('receipt: https://x.y/z, entity: acme\nmore');
    expect(setTag('lunch, Entity:acme, client: x', 'entity', 'home')).toBe('lunch, Entity: home, client: x');
    expect(setTag('note', 'entity', 'a, b')).toBe('note, entity: a b');
    expect(setTag('note', 'business', '')).toBe('note, business:');
  });
  it('takes it out and leaves the rest', () => {
    expect(setTag('entity: acme', 'entity', null)).toBe('');
    expect(setTag('lunch, entity: acme', 'entity', null)).toBe('lunch');
    expect(setTag('entity: acme, client: x', 'entity', null)).toBe('client: x');
    expect(setTag('lunch, entity: acme, client: x', 'entity', null)).toBe('lunch, client: x');
    expect(setTag('lunch\nentity: acme\nmore', 'entity', null)).toBe('lunch\nmore');
    expect(setTag('lunch entity: acme', 'entity', null)).toBe('lunch');
    expect(setTag('lunch', 'entity', null)).toBe('lunch');
  });
  it('needs a name hledger can read', () => {
    expect(tagNameProblem('client')).toBeNull();
    for (const t of ['', 'two words', 'a:b', 'a,b']) expect(tagNameProblem(t), t).not.toBeNull();
  });
});

describe.skipIf(!hasWasm)('tagging many entries', () => {
  const J = '2026-01-01 * A  ; note\n    expenses:x   $1\n    assets:b\n\n2026-01-02 B\n    ; client: old, other: 1\n    expenses:x   $2 ; mine\n    assets:b\n\n; between\n2026-01-03 C\n    expenses:x   $3\n    assets:b\n';
  it('changes only the notes, and hledger reads them back', async () => {
    const files = { 'main.journal': J };
    const e = await makeEngine();
    await e.load(snapshot(files));
    const txns = await e.transactions();
    const next = planBulk(files, 'main.journal', txns.slice(0, 2), { kind: 'tag', name: 'client', value: 'acme' });
    expect(next).toMatchObject({ changed: 2, unchanged: 0 });
    expect(next.files['main.journal']).toBe(J.replace('; note', '; note, client: acme').replace('client: old', 'client: acme'));
    await e.load(snapshot(next.files));
    expect((await e.transactions({ query: ['tag:^client$=^acme$'] })).map((t) => t.description)).toEqual(['A', 'B']);
    expect(planBulk(files, 'main.journal', [txns[2]!], { kind: 'tag', name: 'client', value: null })).toMatchObject({ changed: 0, unchanged: 1 });
  });
});

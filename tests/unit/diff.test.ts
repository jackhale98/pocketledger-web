// Diffs of a journal, as shown before committing or pulling.
import { describe, expect, it } from 'vitest';
import { diffLines, type FileDiff } from '$lib/git/diff';

const T = (date: string, what: string, n: number, from = 'assets:checking') => `${date} ${what}\n    expenses:misc    $${n}\n    ${from}\n`;
const A = T('2026-01-01', 'Rent', 500);
const B = T('2026-01-02', 'Coffee', 3);
const C = T('2026-01-03', 'Coffee', 4);
/** As `diff` writes it, with the line number, and marks in brackets. */
const show = (d: FileDiff) =>
  d.hunks.map((h) => h.map((l) => `${l.newNo ?? l.oldNo}${{ context: ' ', add: '+', remove: '-' }[l.kind]}${l.mark ? `${l.text.slice(0, l.mark[0])}[${l.text.slice(...l.mark)}]${l.text.slice(l.mark[1])}` : l.text}`));

/** Both files, put together again from the common lines and the diff. */
function holds(before: string, after: string) {
  const d = diffLines(before, after);
  const [a, b] = [before, after].map((t) => t.split('\n'));
  const removed = new Set(d.hunks.flat().filter((l) => l.kind === 'remove').map((l) => l.oldNo!));
  const added = new Set(d.hunks.flat().filter((l) => l.kind === 'add').map((l) => l.newNo!));
  const text = (ls: string[], skip: Set<number>) => ls.filter((l, i) => !skip.has(i + 1) && l.trim()).join('\n');
  expect(text(b!, added)).toBe(text(a!, removed));
  for (const l of d.hunks.flat()) {
    if (l.oldNo) expect(a![l.oldNo - 1]).toBe(l.text);
    if (l.newNo) expect(b![l.newNo - 1]).toBe(l.text);
  }
  return d;
}

describe('a journal', () => {
  it('an added entry is shown whole, wherever it goes and however much it shares with its neighbours', () => {
    const N = T('2026-01-02', 'Lunch', 9);
    const lines = (at: number) => [N.trimEnd().split('\n').map((l, i) => `${at + i}+${l}`)];
    expect(show(holds([A, B, C].join('\n'), [A, N, B, C].join('\n')))).toEqual(lines(5));
    expect(show(holds([A, B, C].join('\n'), [A, B, C, N].join('\n')))).toEqual(lines(13));
    expect(show(holds([A, B, C].join('\n'), [N, A, B, C].join('\n')))).toEqual(lines(1));
    expect(diffLines([A, B].join('\n'), [A, B, N].join('\n'))).toMatchObject({ added: 3, removed: 0 });
    // The last line had no line break yet.
    expect(show(diffLines(A.trimEnd(), `${A}\n${N}`))).toEqual(lines(5));
    // Without blank lines in between.
    expect(show(holds(A + B + C, A + N + B + C))).toEqual(lines(4));
  });

  it('a changed one keeps the rest of its entry around it, with the difference marked', () => {
    expect(show(holds([A, B, C].join('\n'), [A, B.replace('$3', '$3.50'), C].join('\n')))).toEqual([
      ['5 2026-01-02 Coffee', '6-    expenses:misc    [$3]', '6+    expenses:misc    [$3.50]', '7     assets:checking'],
    ]);
    // Marking it cleared adds a word; the old line has nothing to mark.
    expect(show(holds([A, B].join('\n'), [A, B.replace('02 ', '02 * ')].join('\n')))).toEqual([
      ['5-2026-01-02 Coffee', '5+2026-01-02 [*] Coffee', '6     expenses:misc    $3', '7     assets:checking'],
    ]);
  });

  it('tells a change from an addition right next to it', () => {
    const N = T('2026-01-02', 'Lunch', 9);
    const d = holds([A, B, C].join('\n'), [A, N, B.replace('$3', '$5'), C].join('\n'));
    expect(d.hunks).toHaveLength(2);
    expect(d.hunks[0]!.every((l) => l.kind === 'add')).toBe(true);
    expect(show(d)[1]).toEqual(['9 2026-01-02 Coffee', '6-    expenses:misc    [$3]', '10+    expenses:misc    [$5]', '11     assets:checking']);
  });

  it('a removed entry, a replaced one, and one that moved', () => {
    expect(diffLines([A, B, C].join('\n'), [A, C].join('\n'))).toMatchObject({ added: 0, removed: 3, hunks: [{ length: 3 }] });
    const other = '2026-02-01 Salary\n    assets:savings    $900\n    income:job\n';
    expect(holds([A, B, C].join('\n'), [A, other, C].join('\n')).hunks.map((h) => h.map((l) => l.kind[0]).join(''))).toEqual(['rrr', 'aaa']);
    expect(holds([A, B, C].join('\n'), [B, C, A].join('\n'))).toMatchObject({ added: 3, removed: 3 });
  });

  it('rows of a list stay together, a file that is new or gone is shown whole', () => {
    const P = (n: number) => `P 2026-01-0${n} EUR $1.0${n}\n`;
    expect(show(holds(P(1) + P(9), P(1) + P(2) + P(3) + P(4) + P(9)))).toEqual([['2+P 2026-01-02 EUR $1.02', '3+P 2026-01-03 EUR $1.03', '4+P 2026-01-04 EUR $1.04']]);
    expect(diffLines(null, [A, B].join('\n'))).toMatchObject({ added: 6, removed: 0 });
    expect(diffLines([A, B].join('\n'), null)).toMatchObject({ added: 0, removed: 6 });
    expect(diffLines(null, '')).toEqual({ hunks: [], added: 0, removed: 0 });
  });

  it('says nothing about line endings, but does about spaces and blank lines', () => {
    expect(diffLines(A, A.replace(/\n/g, '\r\n')).hunks).toEqual([]);
    expect(show(diffLines(A, A.replace('misc    ', 'misc  ')))).toEqual([['1 2026-01-01 Rent', '2-    expenses:misc    $500', '2+    expenses:misc  $500', '3     assets:checking']]);
    expect(diffLines(`${A}\n${B}`, `${A}\n\n${B}`)).toMatchObject({ added: 1, removed: 0 });
  });

  it('a very long entry shows its first line and what is near the change', () => {
    const long = (n: number) => `2026-01-01 Opening\n${Array.from({ length: 60 }, (_, i) => `    assets:a${i}  $${i === 40 ? n : 1}`).join('\n')}\n    equity:opening\n`;
    const [h] = show(holds(long(1), long(2)));
    expect(h).toHaveLength(9);
    expect(h![0]).toBe('1 2026-01-01 Opening');
  });
});

it('any two versions: what is common and what is shown add up to both files', () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const one = () => T(`2026-01-0${1 + rnd(9)}`, ['Rent', 'Coffee', 'Lunch'][rnd(3)]!, rnd(5));
  for (let k = 0; k < 300; k += 1) {
    const list = Array.from({ length: rnd(8) }, one);
    const next = list.flatMap((e) => [[e], [], [e, one()], [e.replace(/\$\d/, `$${rnd(5)}`)], [e]][rnd(5)]!);
    holds(list.join(rnd(2) ? '\n' : ''), next.join(rnd(2) ? '\n' : ''));
  }
});

it('is quick on a long journal, also when everything changed or nothing is unique', () => {
  const year = Array.from({ length: 20_000 }, (_, i) => T(`20${10 + (i % 15)}-01-0${1 + (i % 9)}`, `Shop ${i}`, i));
  const text = year.join('\n');
  const time = (a: string, b: string) => {
    const t = performance.now();
    const d = diffLines(a, b);
    return { ms: performance.now() - t, d };
  };
  const few = time(text, [T('2009-01-01', 'First', 1), ...year.slice(0, 9_000), ...year.slice(9_001), T('2030-01-01', 'Last', 1)].join('\n'));
  expect(few.d).toMatchObject({ added: 6, removed: 3 });
  const renamed = time(text, text.replaceAll('expenses:misc', 'expenses:other'));
  expect(renamed.d).toMatchObject({ added: 20_000, removed: 20_000 });
  const same = time(A.repeat(20_000), A.repeat(20_010));
  expect(same.d.added).toBe(30);
  for (const r of [few, renamed, same]) expect(r.ms).toBeLessThan(2_000);
});

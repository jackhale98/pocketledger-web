// What changed between two versions of a journal, for a person to read.
//
// Comparing line by line goes astray in a journal. Its entries share so many lines (accounts, blank lines)
// that an added entry shows up as the end of one and the start of the next. So whole entries are compared
// first, and lines only inside an entry that was changed. A change is shown with the rest of its entry.

export interface DiffLine {
  kind: 'context' | 'add' | 'remove';
  /** The line without its terminator. */
  text: string;
  /** Line number in the old file (context and removals). */
  oldNo: number | null;
  /** Line number in the new file (context and additions). */
  newNo: number | null;
  /** From where to where it differs from the line it replaces, or that replaced it. */
  mark?: [number, number];
}
export interface FileDiff {
  /** Stretches of lines that belong together. */
  hunks: DiffLine[][];
  added: number;
  removed: number;
}

/** Unchanged lines shown around a change in a very long entry. */
const CONTEXT = 3;
const LONG = 12;

const split = (text: string | null) => {
  const lines = (text ?? '').split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** Entries, each with the blank lines before it: one added at the end then touches nothing else. */
function entries(lines: string[]): string[][] {
  const out: string[][] = [];
  let begun = true;
  for (const l of lines) {
    if (begun && !/^\s+\S/.test(l)) {
      out.push([]);
      begun = false;
    }
    if (!out.length) out.push([]);
    out[out.length - 1]!.push(l);
    if (l.trim()) begun = true;
  }
  return out;
}

/**
 * Which items of `a` and `b` are the same, in order. What occurs once on both sides is matched first and
 * divides the rest ("patience diff"), which is quick on long files and keeps repeated lines in their place.
 */
function same(a: string[], b: string[]): [number, number][] {
  const out: [number, number][] = [];
  const work: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (work.length) {
    let [i, iEnd, j, jEnd] = work.pop()!;
    while (i < iEnd && j < jEnd && a[i] === b[j]) out.push([i++, j++]);
    while (i < iEnd && j < jEnd && a[iEnd - 1] === b[jEnd - 1]) out.push([--iEnd, --jEnd]);
    if (i === iEnd || j === jEnd) continue;
    const anchors = once(a, i, iEnd, b, j, jEnd);
    if (!anchors.length) {
      out.push(...longest(a, i, iEnd, b, j, jEnd));
      continue;
    }
    for (const [x, y] of anchors) {
      out.push([x, y]);
      work.push([i, x, j, y]);
      [i, j] = [x + 1, y + 1];
    }
    work.push([i, iEnd, j, jEnd]);
  }
  return out.sort((p, q) => p[0] - q[0]);
}

/** Items found once in each stretch, as many as keep the same order. */
function once(a: string[], i: number, iEnd: number, b: string[], j: number, jEnd: number): [number, number][] {
  const at = new Map<string, [number, number]>();
  for (let x = i; x < iEnd; x += 1) at.set(a[x]!, [at.has(a[x]!) ? -1 : x, -1]);
  for (let y = j; y < jEnd; y += 1) {
    const e = at.get(b[y]!);
    if (e) e[1] = e[1] === -1 ? y : -2;
  }
  // The longest rising run of positions in `b`.
  const tops: { pair: [number, number]; under: (typeof tops)[number] | undefined }[] = [];
  for (const pair of [...at.values()].filter(([x, y]) => x >= 0 && y >= 0)) {
    let [lo, hi] = [0, tops.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid]!.pair[1] < pair[1]) lo = mid + 1;
      else hi = mid;
    }
    tops[lo] = { pair, under: tops[lo - 1] };
  }
  const run: [number, number][] = [];
  for (let t = tops[tops.length - 1]; t; t = t.under) run.push(t.pair);
  return run.reverse();
}

/** The longest common subsequence, for short stretches without anything unique. */
function longest(a: string[], i: number, iEnd: number, b: string[], j: number, jEnd: number): [number, number][] {
  return align(iEnd - i, jEnd - j, (x, y) => (a[i + x] === b[j + y] ? 1 : 0)).map(([x, y]) => [i + x, j + y]);
}

/** Pairs in order with the greatest sum of `score` (0: never a pair). Gives up on very large tables. */
function align(n: number, m: number, score: (x: number, y: number) => number): [number, number][] {
  if (n * m > 250_000) return [];
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  const s = new Float64Array(n * m);
  for (let x = n - 1; x >= 0; x -= 1)
    for (let y = m - 1; y >= 0; y -= 1) {
      const here = (s[x * m + y] = score(x, y));
      best[x * w + y] = Math.max(best[(x + 1) * w + y]!, best[x * w + y + 1]!, here ? here + best[(x + 1) * w + y + 1]! : 0);
    }
  const out: [number, number][] = [];
  for (let x = 0, y = 0; x < n && y < m; ) {
    const here = s[x * m + y]!;
    if (here && best[x * w + y] === here + best[(x + 1) * w + y + 1]!) out.push([x++, y++]);
    else if (best[(x + 1) * w + y]! >= best[x * w + y + 1]!) x += 1;
    else y += 1;
  }
  return out;
}

const words = (lines: string[]) => lines.join(' ').split(/\s+/).filter(Boolean);
/** How much two entries have in common, 0 to 1. Under a half they are different entries. */
function alike(a: string[], b: string[]): number {
  const left = new Map<string, number>();
  for (const w of a) left.set(w, (left.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of b) {
    const n = left.get(w) ?? 0;
    if (n) left.set(w, n - 1);
    if (n) shared += 1;
  }
  const r = (2 * shared) / (a.length + b.length || 1);
  return r < 0.5 ? 0 : r;
}

/** Mark what differs between a line and the one that replaced it, in whole words. */
function markWords(a: DiffLine, b: DiffLine) {
  const at = (t: string) => [...t.matchAll(/\S+/g)].map((m) => [m[0], m.index, m.index + m[0].length] as const);
  const [x, y] = [at(a.text), at(b.text)];
  let from = 0;
  while (from < x.length && from < y.length && x[from]![0] === y[from]![0]) from += 1;
  let end = 0;
  while (end < x.length - from && end < y.length - from && x[x.length - 1 - end]![0] === y[y.length - 1 - end]![0]) end += 1;
  // Nothing in common, or nothing but spaces: a mark would say no more than the line's colour.
  if (!from && !end) return;
  if (x.length - end > from) a.mark = [x[from]![1], x[x.length - 1 - end]![2]];
  if (y.length - end > from) b.mark = [y[from]![1], y[y.length - 1 - end]![2]];
}

/** A change that is more than a blank line. */
const tells = (l: DiffLine) => l.kind !== 'context' && !!l.text.trim();

export function diffLines(before: string | null, after: string | null): FileDiff {
  const [a, b] = [entries(split(before)), entries(split(after))];
  const [ka, kb] = [a.map((e) => e.join('\n')), b.map((e) => e.join('\n'))];
  let hunks: DiffLine[][] = [];
  let [i, j, oldNo, newNo] = [0, 0, 1, 1];

  /** Lines of one entry that changed, was added (`x` missing) or was removed (`y` missing). */
  const show = (x: string[], y: string[]) => {
    const lines: DiffLine[] = [];
    const put = (kind: DiffLine['kind'], text: string) =>
      lines.push({ kind, text, oldNo: kind === 'add' ? null : oldNo++, newNo: kind === 'remove' ? null : newNo++ });
    let [p, q] = [0, 0];
    for (const [s, t] of [...same(x, y), [x.length, y.length] as const]) {
      const gone = x.slice(p, s).map((l) => (put('remove', l), lines[lines.length - 1]!));
      const come = y.slice(q, t).map((l) => (put('add', l), lines[lines.length - 1]!));
      if (gone.length === come.length) gone.forEach((g, k) => markWords(g, come[k]!));
      if (s < x.length) put('context', x[s]!);
      [p, q] = [s + 1, t + 1];
    }
    const changed = lines.map((l) => l.kind !== 'context');
    const near = (k: number) => lines.length <= LONG || k === 0 || changed.slice(Math.max(0, k - CONTEXT), k + CONTEXT + 1).includes(true);
    let shown = lines.filter((_, k) => near(k));
    if (!changed.includes(true)) return;
    // Nor is the blank line above an entry worth showing.
    if (shown.some(tells)) shown = shown.slice(shown.findIndex((l) => l.text.trim()));
    // Rows of a list (prices, accounts, CSV) stay together.
    const last = hunks[hunks.length - 1];
    const [end, start] = [last?.[last.length - 1], shown[0]!];
    if (last && end && shown.length === 1 && last.every((l) => l.kind !== 'context') && ((end.newNo && start.newNo === end.newNo + 1) || (end.oldNo && start.oldNo === end.oldNo + 1))) last.push(start);
    else hunks.push(shown);
  };

  for (const [s, t] of [...same(ka, kb), [a.length, b.length] as const]) {
    const [gone, come] = [a.slice(i, s), b.slice(j, t)];
    const [wa, wb] = [gone.map(words), come.map(words)];
    let pairs = align(gone.length, come.length, (x, y) => alike(wa[x]!, wb[y]!));
    // Too many to compare each with each, as after renaming an account everywhere.
    if (!pairs.length && gone.length === come.length && gone.length > 500) pairs = gone.map((_, k) => [k, k]);
    let [p, q] = [0, 0];
    for (const [x, y] of [...pairs, [gone.length, come.length] as const]) {
      for (; p < x; p += 1) show(gone[p]!, []);
      for (; q < y; q += 1) show([], come[q]!);
      if (x < gone.length) show(gone[p++]!, come[q++]!);
    }
    if (s < a.length) {
      oldNo += a[s]!.length;
      newNo += b[t]!.length;
    }
    [i, j] = [s + 1, t + 1];
  }
  // Blank lines count only when nothing else changed.
  if (hunks.some((h) => h.some(tells))) hunks = hunks.filter((h) => h.some(tells));
  const count = (kind: DiffLine['kind']) => hunks.reduce((n, h) => n + h.filter((l) => l.kind === kind).length, 0);
  return { hunks, added: count('add'), removed: count('remove') };
}

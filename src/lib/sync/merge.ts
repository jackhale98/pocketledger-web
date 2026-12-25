// Line-wise three-way merge for journal files (ported from mycelium-web
// src/lib/git/merge.ts).
//
// Lines are merged with diff3 while keeping each line's own terminator, so a
// clean merge reproduces exactly the bytes both sides wrote: no newline
// normalisation, no re-serialisation.
//
// Two refinements over plain diff3, both aimed at how journals are edited on
// two devices:
//  * Same-shape edits (both sides kept the line count of a region) merge line
//    by line, so editing two *adjacent* lines is not a conflict.
//  * One side only added lines around the other side's edit (someone added an
//    entry right after the one being changed, deleted or undone here): the edit
//    and the addition are both kept.
//  * Pure insertions at the same spot (the base region is empty — typically
//    both devices appended a transaction at the end of the file) keep both,
//    local first. This is on by default (`unionInsertions`); the sync engine's
//    post-merge validation (`hledger check`) catches the rare union that
//    produces an invalid journal. When both sides inserted the *same* lines,
//    they are kept once and reported in `duplicates`: usually one purchase
//    entered twice, but two identical bus tickets look the same, so the person
//    can ask for both.

import { diff3Merge } from 'node-diff3';

export interface MergeLabels {
  local: string;
  base: string;
  remote: string;
}

export interface MergeOptions {
  /** Keep both sides of a same-place pure insertion (default true). */
  unionInsertions?: boolean;
  labels?: Partial<MergeLabels>;
}

export interface MergeResult {
  clean: boolean;
  /**
   * The merged text. When not clean, conflicting regions carry diff3-style
   * markers (`<<<<<<< local`, `||||||| base`, `=======`, `>>>>>>> remote`).
   */
  text: string;
  /** Number of conflicting regions (0 when clean). */
  conflicts: number;
  /** Lines both sides inserted identically at the same place, kept once. */
  duplicates: string[];
}

/** One stretch of a merged text: settled, or a spot where the person must choose. */
export type MergePart =
  | { kind: 'text'; text: string }
  | { kind: 'conflict'; local: string; base: string; remote: string };

const DEFAULT_LABELS: MergeLabels = { local: 'local', base: 'base', remote: 'remote' };

/** Split text into lines that keep their terminators. */
export function linesWithEol(text: string): string[] {
  return text.length === 0 ? [] : text.split(/(?<=\n)/);
}

/** Make sure a chunk ends with a newline before something is appended after it. */
const terminated = (s: string) => (s === '' || s.endsWith('\n') ? s : `${s}\n`);

function mergeLineByLine(base: string[], ours: string[], theirs: string[]): string | null {
  if (base.length !== ours.length || base.length !== theirs.length) return null;
  let out = '';
  for (let i = 0; i < base.length; i += 1) {
    const b = base[i]!;
    const o = ours[i]!;
    const t = theirs[i]!;
    if (o === t || t === b) out += o;
    else if (o === b) out += t;
    else return null;
  }
  return out;
}

const startsWith = (a: string[], b: string[]) => b.length <= a.length && b.every((l, i) => a[i] === l);
const endsWith = (a: string[], b: string[]) => b.length <= a.length && b.every((l, i) => a[a.length - b.length + i] === l);
/** Same line, ignoring a missing terminator (the last line of a file). */
const bare = (l: string) => l.replace(/\r?\n$/, '');

/** `outer` = `base` with lines only added before and/or after it: returns those additions. */
function around(outer: string[], base: string[]): { before: string[]; after: string[] } | null {
  if (base.length === 0 || !base.some((l) => l.trim())) return null;
  // The base's last line may have gained a terminator when something was appended.
  const o = outer.slice(0, base.length).map((l, i) => (i === base.length - 1 && bare(l) === bare(base[i]!) ? base[i]! : l));
  if (startsWith([...o, ...outer.slice(base.length)], base)) return { before: [], after: outer.slice(base.length) };
  if (endsWith(outer, base)) return { before: outer.slice(0, outer.length - base.length), after: [] };
  return null;
}

/** Three-way merge of `local` and `remote`, both derived from `base`. */
export function merge3(
  base: string,
  local: string,
  remote: string,
  options: MergeOptions = {},
): MergeResult {
  if (local === remote) return { clean: true, text: local, conflicts: 0, duplicates: [] };
  if (base === local) return { clean: true, text: remote, conflicts: 0, duplicates: [] };
  if (base === remote) return { clean: true, text: local, conflicts: 0, duplicates: [] };
  const labels = { ...DEFAULT_LABELS, ...options.labels };
  const union = options.unionInsertions ?? true;
  const blocks = diff3Merge(linesWithEol(local), linesWithEol(base), linesWithEol(remote), {
    excludeFalseConflicts: false,
  });
  let text = '';
  let conflicts = 0;
  const duplicates: string[] = [];
  const twice = (lines: string[]) => {
    const t = lines.join('').trim();
    if (t) duplicates.push(t);
  };
  for (const block of blocks) {
    if (block.ok) {
      text += block.ok.join('');
      continue;
    }
    if (!block.conflict) continue;
    const { a, o, b } = block.conflict;
    if (o.length === 0 && union) {
      // One side's insertion contains the other's (also: our own earlier upload coming back).
      const [long, short] = a.length >= b.length ? [a, b] : [b, a];
      if (startsWith(long, short)) {
        twice(short);
        text += long.join('');
        continue;
      }
    }
    if (a.join('') === b.join('')) {
      text += a.join('');
      continue;
    }
    const added = around(b, o);
    if (added) {
      text += added.before.join('') + (added.after.length ? terminated(a.join('')) : a.join('')) + added.after.join('');
      continue;
    }
    const mine = around(a, o);
    if (mine) {
      text += mine.before.join('') + (mine.after.length ? terminated(b.join('')) : b.join('')) + mine.after.join('');
      continue;
    }
    const refined = mergeLineByLine(o, a, b);
    if (refined !== null) {
      text += refined;
      continue;
    }
    const ours = a.join('');
    const theirs = b.join('');
    if (union && o.length === 0) {
      text += terminated(ours) + theirs;
      continue;
    }
    conflicts += 1;
    text +=
      `<<<<<<< ${labels.local}\n${terminated(ours)}` +
      `||||||| ${labels.base}\n${terminated(o.join(''))}` +
      `=======\n${terminated(theirs)}` +
      `>>>>>>> ${labels.remote}\n`;
  }
  return { clean: conflicts === 0, text, conflicts, duplicates };
}

/** True when `text` still contains merge conflict markers. */
export function hasConflictMarkers(text: string): boolean {
  return /^<{7} .*\n[\s\S]*?^={7}\n[\s\S]*?^>{7} /m.test(text);
}

/** Split text carrying this module's conflict markers into settled text and open choices. */
export function mergeParts(text: string): MergePart[] {
  const parts: MergePart[] = [];
  let state: 'text' | 'local' | 'base' | 'remote' = 'text';
  let buf = '';
  let cur = { local: '', base: '', remote: '' };
  for (const line of linesWithEol(text)) {
    if (state === 'text' && /^<{7} /.test(line)) {
      if (buf) parts.push({ kind: 'text', text: buf });
      buf = '';
      cur = { local: '', base: '', remote: '' };
      state = 'local';
    } else if (state === 'local' && /^\|{7} /.test(line)) state = 'base';
    else if ((state === 'local' || state === 'base') && /^={7}\r?\n?$/.test(line)) state = 'remote';
    else if (state === 'remote' && /^>{7} /.test(line)) {
      parts.push({ kind: 'conflict', ...cur });
      state = 'text';
    } else if (state === 'text') buf += line;
    else cur[state] += line;
  }
  if (buf) parts.push({ kind: 'text', text: buf });
  return parts;
}

export type ConflictChoice = 'local' | 'remote' | 'both';

/** The text with each conflict (in order) settled by `choices`; unsettled ones are null → undefined result. */
export function settle(parts: MergePart[], choices: (ConflictChoice | null)[]): string | null {
  let out = '';
  let i = 0;
  for (const p of parts) {
    if (p.kind === 'text') {
      out += p.text;
      continue;
    }
    const c = choices[i++];
    if (!c) return null;
    out += c === 'local' ? p.local : c === 'remote' ? p.remote : terminated(p.local) + (p.local.trim() && p.remote.trim() ? separator(p.local) : '') + p.remote;
  }
  return out;
}
/** Two transactions kept side by side need a blank line between them. */
const separator = (before: string) => (/\n\s*\n$/.test(before) ? '' : '\n');

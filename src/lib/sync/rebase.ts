// Every change the app makes is a *difference*: from the files the person was
// looking at (`base`) to the files they want (`next`). It is replayed onto the
// files as they are now (`latest`), which a sync, another tab or an editor may
// have moved on in the meantime, so a save, an undo or a long edit never takes
// someone else's change away.

import { merge3 } from './merge';

export type Files = Record<string, string>;

export interface RebaseConflict {
  path: string;
  /** Text with conflict markers (see mergeParts), or null when one side deleted the file. */
  merged: string | null;
  latest: string | null;
}

export interface Rebased {
  files: Files;
  /** Paths whose text differs from `latest`. */
  changed: string[];
  conflicts: RebaseConflict[];
}

export function rebase(base: Files, next: Files, latest: Files): Rebased {
  const files: Files = { ...latest };
  const conflicts: RebaseConflict[] = [];
  for (const path of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const b = base[path];
    const n = next[path];
    const l = latest[path];
    if (b === n || n === l) continue;
    if (n === undefined) {
      // Deleting: only what the person saw.
      if (l === undefined) continue;
      if (l === b) delete files[path];
      else conflicts.push({ path, merged: null, latest: l });
      continue;
    }
    if (l === undefined) {
      if (b === undefined) files[path] = n;
      else conflicts.push({ path, merged: null, latest: null });
      continue;
    }
    if (l === b) {
      files[path] = n;
      continue;
    }
    // Two different new files of the same name are not the same journal: ask.
    const r = merge3(b ?? '', n, l, { unionInsertions: b !== undefined, labels: { local: 'this change', remote: 'latest' } });
    if (r.clean) files[path] = r.text;
    else conflicts.push({ path, merged: r.text, latest: l });
  }
  const changed = [...new Set([...Object.keys(latest), ...Object.keys(files)])].filter((p) => files[p] !== latest[p]).sort();
  return { files, changed, conflicts };
}

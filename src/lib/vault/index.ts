import type { VaultSnapshot } from '../contracts/engine';
import { filesRead, namedByInclude } from '../journal/close';
import { isConfFile, journalFlags } from './flags';
import { isEntryFile, isJournalFile, isLedgerFile } from './names';

export { belongsTo, hasEnding, isEntryFile, isJournalFile, isLedgerFile, maybeJournals, readEndings } from './names';

/**
 * Of the files in a folder, those that belong to a journal: the ones with a usual ending, and any
 * other an `include` line names (`include prices.db`), whatever its ending, as hledger reads it.
 */
export async function collectFiles(paths: string[], read: (path: string) => Promise<string>, usual: (path: string) => boolean = isLedgerFile): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let next = paths.filter((p) => usual(p));
  while (next.length) {
    for (const p of next) out[p] = await read(p);
    const named = namedByInclude(out);
    next = paths.filter((p) => !(p in out) && named(p));
  }
  return out;
}

/** Fast, stable content hash (FNV-1a 64-bit over paths and contents). */
export function snapshotRevision(files: Record<string, string>, rootFile = ''): string {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0xcbf29ce4 | 0;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h1 >>> 15);
    }
  };
  feed(rootFile);
  for (const k of Object.keys(files).sort()) {
    feed('\u0000' + k + '\u0001');
    feed(files[k]!);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function makeSnapshot(files: Record<string, string>, rootFile: string): VaultSnapshot {
  const engineFiles: Record<string, string> = {};
  for (const [p, t] of Object.entries(files)) if (!isConfFile(p)) engineFiles[p] = t;
  const flags = journalFlags(files);
  return { rootFile, files: engineFiles, revision: snapshotRevision(engineFiles, rootFile + '\u0000' + flags.join(' ')), ...(flags.length ? { flags } : {}) };
}

/**
 * The journal to open: one that no other file includes, preferring the usual names, then the one
 * that reads the most files, then the one nearest the top, then the latest (`2026.journal` over `2025.journal`).
 */
export function guessRootFile(files: Record<string, string>): string | null {
  const all = Object.keys(files).filter(isJournalFile);
  const usual = all.filter((p) => isLedgerFile(p) && isEntryFile(p));
  const journals = usual.length ? usual : all;
  const named = namedByInclude(files);
  const top = journals.filter((p) => !named(p));
  const from = top.length ? top : journals;
  for (const p of ['main.journal', 'all.journal', 'ledger.journal', 'hledger.journal', '.hledger.journal']) if (from.includes(p)) return p;
  const rank = new Map(from.map((p) => [p, { reads: filesRead(files, p).size, depth: p.split('/').length, year: Number(/(?:19|20)\d\d/.exec(p)?.[0] ?? 0) }]));
  return (
    from.sort((a, b) => {
      const x = rank.get(a)!;
      const y = rank.get(b)!;
      return y.reads - x.reads || x.depth - y.depth || y.year - x.year || a.localeCompare(b);
    })[0] ?? null
  );
}

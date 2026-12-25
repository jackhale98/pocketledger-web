// What a file is, going by its name. No imports from the rest of the vault: the journal code uses this too.
import { isConfFile } from './flags';

const USUAL = /\.(journal|hledger|ledger|j|rules|csv|tsv|ssv|prices|timeclock|timedot)$/i;
/** Endings hledger reads some other way than as a journal. */
const OTHER = /\.(rules|csv|tsv|ssv|timeclock|timedot|conf)$/i;

/**
 * A file with an ending hledger people use. Hidden folders are skipped; a hidden *file* is fine
 * (`.hledger.journal` is hledger's own default), except macOS's `._` shadows.
 */
export function isLedgerFile(path: string): boolean {
  if (isConfFile(path)) return true;
  const parts = path.split('/');
  return USUAL.test(path) && !parts.slice(0, -1).some((p) => p.startsWith('.')) && !parts[parts.length - 1]!.startsWith('._');
}
/** hledger reads a file as a journal unless its ending says otherwise, so `2025.dat` is one. */
export const isJournalFile = (path: string) => !OTHER.test(path);
/** A journal that new entries can go in (not a list of prices). */
export const isEntryFile = (path: string) => isJournalFile(path) && !/\.(prices|pricedb|db)$/i.test(path);

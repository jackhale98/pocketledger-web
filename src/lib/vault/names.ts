// What a file is, going by its name. No imports from the rest of the vault: the journal code uses this too.
import { isConfFile } from './flags';

const USUAL = /\.(journal|hledger|ledger|j|rules|csv|tsv|ssv|prices|timeclock|timedot)$/i;
/** Endings hledger reads some other way than as a journal. */
const OTHER = /\.(rules|csv|tsv|ssv|timeclock|timedot|conf)$/i;

/**
 * A file with an ending hledger people use. Hidden folders are skipped; a hidden *file* is fine
 * (`.hledger.journal` is hledger's own default), except macOS's `._` shadows.
 */
export const isLedgerFile = (path: string): boolean => isConfFile(path) || (USUAL.test(path) && inSight(path));
const inSight = (path: string) => !/(?:^|\/)(?:\._|\.[^/]*\/)/.test(path);

/**
 * Which files belong to a journal by their name: the ones with a usual ending, its main file whatever
 * that is called, and any ending the person added. (Files an `include` line names belong to it too.)
 */
export const belongsTo = (vault: { rootFile: string; endings?: string[] }) => (path: string): boolean =>
  path === vault.rootFile || isLedgerFile(path) || (inSight(path) && hasEnding(path, vault.endings ?? []));
export const hasEnding = (path: string, endings: string[]) => endings.some((e) => path.toLowerCase().endsWith(e));
/** What someone typed as endings: `txt, *.DAT` → `.txt`, `.dat`. */
export const readEndings = (text: string) => [...new Set(text.toLowerCase().match(/[^\s,;*.][^\s,;*]*/g)?.map((e) => `.${e}`))];

const NEVER = /(?:^|\/)(?:\.|readme|licen[cs]e|copying|changelog|contributing|makefile|dockerfile|node_modules\/)|\.(?:png|jpe?g|gif|webp|heic|svg|ico|pdf|zip|t?gz|7z|xlsx?|ods|docx?|odt|html?|css|[cm]?[jt]sx?|json|ya?ml|toml|xml|py|sh|rb|exe|db|sqlite3?)$/i;
/** Files that could be someone's main journal under a name of their own, likeliest first. */
export const maybeJournals = (paths: string[]) =>
  paths
    .filter((p) => isEntryFile(p) && !NEVER.test(p))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
/** hledger reads a file as a journal unless its ending says otherwise, so `2025.dat` is one. */
export const isJournalFile = (path: string) => !OTHER.test(path);
/** A journal that new entries can go in (not a list of prices). */
export const isEntryFile = (path: string) => isJournalFile(path) && !/\.(prices|pricedb|db)$/i.test(path);

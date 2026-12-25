// Renaming and deleting journal files without losing what hledger reads:
// `include` lines follow the file.
import { globToRegExp, includeLines, isIncluded, relativePath } from './close';
import { splitLines } from './locate';

type Files = Record<string, string>;
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const isPattern = (p: string) => /[*?[]/.test(p);
/** Reader prefix of an include, such as `timedot:`. */
const prefixOf = (p: string) => /^[a-z]+:(?!\/)/i.exec(p)?.[0] ?? '';

/** Replace (string), drop (null) or keep whole lines of a file, by 1-based number; `after` adds a line below. */
function editLines(text: string, edits: Map<number, string | null>, after = new Map<number, string>()): string {
  const { lines, eols } = splitLines(text);
  const eol = eols.find(Boolean) ?? '\n';
  let out = '';
  lines.forEach((l, i) => {
    const e = edits.has(i + 1) ? edits.get(i + 1)! : l;
    if (e !== null) out += e + eols[i];
    const more = after.get(i + 1);
    if (more != null) out += (eols[i] ? '' : eol) + more + (eols[i] ? eols[i] : '');
  });
  return out;
}

const swapPath = (line: string, from: string, to: string) => line.replace(from, () => to);

/** The files after renaming or moving `from` to `to`. Includes that named it, and its own includes, keep working. */
export function renameFile(files: Files, rootFile: string, from: string, to: string): Files {
  const next: Files = {};
  for (const [p, t] of Object.entries(files)) next[p === from ? to : p] = t;
  const incs = includeLines(files);
  const edits = new Map<string, Map<number, string | null>>();
  const edit = (file: string, line: number, text: string) => (edits.get(file) ?? edits.set(file, new Map()).get(file)!).set(line, text);
  const lineOf = (file: string, n: number) => splitLines(files[file]!).lines[n - 1]!;
  for (const inc of incs) {
    const moved = inc.file === from && dirOf(from) !== dirOf(to);
    const named = inc.resolved === from;
    if (!moved && !named) continue;
    const home = inc.file === from ? to : inc.file;
    edit(home, inc.line, swapPath(lineOf(inc.file, inc.line), inc.pattern, prefixOf(inc.pattern) + relativePath(dirOf(home), named ? to : inc.resolved)));
  }
  for (const [file, e] of edits) next[file] = editLines(next[file]!, e);
  // Read through a pattern (`include 2026/*.journal`) that the new name doesn't match: name it below that line.
  if (isIncluded(files, rootFile, from) && !isIncluded(next, rootFile, to)) {
    const inc = incs.find((i) => globToRegExp(i.resolved).test(from));
    if (inc && next[inc.file] != null) next[inc.file] = editLines(next[inc.file]!, new Map(), new Map([[inc.line, `include ${relativePath(dirOf(inc.file), to)}`]]));
  }
  return next;
}

/** The files without `path`, and without include lines that would now find nothing. */
export function deleteFile(files: Files, path: string): Files {
  const next = { ...files };
  delete next[path];
  const drop = new Map<string, Map<number, string | null>>();
  for (const inc of includeLines(next)) {
    const re = globToRegExp(inc.resolved);
    const dead = inc.resolved === path || (isPattern(inc.resolved) && re.test(path) && !Object.keys(next).some((p) => p !== inc.file && re.test(p)));
    if (dead) (drop.get(inc.file) ?? drop.set(inc.file, new Map()).get(inc.file)!).set(inc.line, null);
  }
  for (const [file, e] of drop) next[file] = editLines(next[file]!, e);
  return next;
}

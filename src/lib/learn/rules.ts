// hledger CSV rules worth having: "anything containing CORNER CAFE goes to expenses:coffee". They are made from what
// a person has already decided, and only when neither the bank's file nor the journal says otherwise.
import { words, type Example } from './memory';

export interface Decided {
  text: string;
  category: string;
}
export interface RuleIdea {
  /** The text to look for, as the bank writes it. */
  pattern: string;
  category: string;
  /** How many of these entries it covers, */
  here: number;
  /** and how many past ones, all but a few of which went there. */
  before: number;
  /** All past entries it would have caught: more than `before` when a few went elsewhere. */
  of: number;
}

/** As hledger matches: capitals or not. */
const has = (text: string, pattern: string) => text.toLowerCase().includes(pattern.toLowerCase());

/** The words that say nothing about the category: a bank's own ("POS DEBIT"), the town, a card reader's mark. */
function commonWords(all: Decided[]): (w: string) => boolean {
  const seen = new Map<string, Map<string, number>>();
  const done = new Set<string>();
  for (const { text, category } of all) {
    const ws = words(text);
    const key = `${ws.join(' ')}\n${category}`;
    if (done.has(key)) continue; // one shop, however often
    done.add(key);
    for (const w of new Set(ws)) {
      const by = seen.get(w) ?? new Map<string, number>();
      by.set(category, (by.get(category) ?? 0) + 1);
      seen.set(w, by);
    }
  }
  return (w) => {
    const by = [...(seen.get(w)?.values() ?? [])];
    // In names of three kinds or more: "cafe" is part of a name, the town isn't.
    return by.length > 2 && Math.max(...by) < 0.8 * by.reduce((a, b) => a + b, 0);
  };
}

/** The part of a description likely to come back next time, short and then in full, exactly as the bank writes it. */
function candidates(text: string, common: (w: string) => boolean): string[] {
  // Numbers of a till, a reference or a date change; what stands between them doesn't.
  const runs: [from: number, to: number][][] = [[]];
  for (const m of text.matchAll(/\S+/g)) {
    const run = runs[runs.length - 1]!;
    if (/\d{2,}|\d.*[A-Za-z].*\d|#/.test(m[0])) {
      const stem = /^\p{L}[\p{L}.&'’/-]+(?=[*#])/u.exec(m[0])?.[0];
      if (stem) run.push([m.index, m.index + stem.length]);
      runs.push([]);
    } else run.push([m.index, m.index + m[0].length]);
  }
  const cut = (r: [number, number][]) => (r.length ? text.slice(r[0]![0], r[r.length - 1]![1]).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : '');
  const plain = ([a, b]: [number, number]) => {
    const ws = words(text.slice(a, b));
    return ws.length > 0 && ws.every(common);
  };
  const out = runs.map((r) => {
    // The town goes first, then what stands before the name. Never down to one word of several: "GAS" is not "COSTCO GAS".
    let [a, b] = [0, r.length];
    while (b - a > 2 && plain(r[b - 1]!)) b--;
    while (b - a > 2 && plain(r[a]!)) a++;
    const short = cut(r.slice(a, b));
    const ws = words(short);
    return { short, long: cut(r), own: !ws.length || !ws.every(common), letters: short.replace(/[^\p{L}\p{N}]/gu, '').length };
  });
  // A shop's name stands before its number and address: when the name won't do, its street won't either.
  const name = out.find((x) => x.letters && x.own);
  return name && name.letters >= 3 ? [...new Set([name.short, name.long])] : [];
}

/**
 * Rules for entries someone has put in a category. `given`: entries that have one already from the rules there are.
 * A rule is left out when it would also catch an entry that belongs elsewhere.
 */
export function ruleIdeas(decided: Decided[], given: Decided[], past: Example[]): RuleIdea[] {
  const common = commonWords([...decided, ...given, ...past]);
  const all = [...decided, ...given];
  const out: RuleIdea[] = [];
  for (const d of decided) {
    if (out.some((r) => r.category === d.category && has(d.text, r.pattern))) continue;
    for (const pattern of candidates(d.text, common)) {
      if (all.some((x) => x.category !== d.category && has(x.text, pattern))) continue;
      const before = past.filter((x) => has(x.text, pattern));
      const same = before.filter((x) => x.category === d.category).length;
      if (before.length && same < 0.9 * before.length) continue;
      const idea = { pattern, category: d.category, here: decided.filter((x) => has(x.text, pattern)).length, before: same, of: before.length };
      // A shorter text that covers an earlier one takes its place.
      for (let i = out.length - 1; i >= 0; i--) if (out[i]!.category === d.category && has(out[i]!.pattern, pattern)) out.splice(i, 1);
      out.push(idea);
      break;
    }
  }
  return out;
}

/** The texts the rules look for already, as well as can be told without hledger; the odd one out only means an idea too many. */
export function covers(rules: string): (text: string) => boolean {
  const found: RegExp[] = [];
  const add = (line: string) => {
    const m = line.trim().replace(/^&&?\s*!?\s*/, '').replace(/^%\S+\s+/, '');
    if (!m || /^!/.test(line.trim())) return;
    try {
      found.push(new RegExp(m, 'i'));
    } catch {
      /* hledger's own kind of expression */
    }
  };
  const lines = rules.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const table = /^if([^\w\s])/.exec(lines[i]!);
    const m = /^if\b\s*(.*)$/.exec(lines[i]!);
    if (table) {
      while (lines[i + 1]?.trim()) add(lines[++i]!.split(table[1]!)[0]!);
    } else if (m) {
      const at = [m[1]!];
      while (lines[i + 1] && !/^\s/.test(lines[i + 1]!)) at.push(lines[++i]!);
      // Only blocks that choose a category count; others set dates or comments.
      let sorts = false;
      while (/^\s+\S/.test(lines[i + 1] ?? '')) if (/^\s+account\d*\b/.test(lines[++i]!)) sorts = true;
      if (sorts) at.forEach(add);
    }
  }
  return (text) => found.some((r) => r.test(text));
}

/** Rules from the journal alone: names seen at least `least` times in one account that always went to one place. */
export function pastIdeas(past: Example[], covered: (text: string) => boolean, least = 3): RuleIdea[] {
  const seen = new Map<string, Example[]>();
  for (const e of past) {
    const k = words(e.text).join(' ');
    if (k.replace(/ /g, '').length >= 5) seen.set(k, [...(seen.get(k) ?? []), e]);
  }
  const often = [...seen.values()].filter((g) => g.length >= least && g.every((e) => e.category === g[0]!.category) && !covered(g[g.length - 1]!.text));
  return ruleIdeas(often.map((g) => g[g.length - 1]!), [], past)
    .map((r) => ({ ...r, here: 0 }))
    .filter((r) => r.before >= least && r.of === r.before)
    .sort((a, b) => b.before - a.before);
}

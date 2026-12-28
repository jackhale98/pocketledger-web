// What past entries say about a new one: which category do entries that look like this go to?
//
// Nothing here is a guess about the world: there is no list of shops or categories. It compares words, amount and
// account with the entries in this journal, and lets the ones that look alike vote. It is made anew from the journal
// each time, on this device, so there is nothing to store or send, and correcting an entry corrects the next answer.

/** One side of a past entry as a bank would have reported it, and where it went. */
export interface Example extends Question {
  category: string;
}
export interface Question {
  /** Who or what: the entry's description. */
  text: string;
  /** The account the bank reports, '' when not known yet. */
  account: string;
  commodity: string;
  /** What it did to that account; 0 when not known yet. */
  amount: number;
  /** YYYY-MM-DD */
  date: string;
}
export interface Suggestion {
  category: string;
  /** 0 to 1. Compared with a limit found by trying the journal's own past (see `tryOut`). */
  sure: number;
  /** How many past entries like this went there, */
  count: number;
  /** of how many like it, */
  of: number;
  /** and what the one most like it is called. */
  like: string;
}

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** The words of a description, without the numbers a bank adds, accents or case. */
export function words(text: string): string[] {
  // Accents go (café, cafe); marks that make another letter, as in Japanese or Hindi, stay.
  const plain = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/['’]/g, '').toLowerCase();
  const out: string[] = [];
  for (const [w] of plain.matchAll(/\p{L}[\p{L}\p{M}]*/gu)) {
    // Scripts written without spaces: every pair of letters stands for a word.
    if (SPACELESS.test(w)) for (let i = 0; i < Math.max(1, w.length - 1); i++) out.push(w.slice(i, i + 2));
    else if (w.length > 1) out.push(w);
  }
  return out;
}

/** What two descriptions can have in common: words, neighbours written as one ("cornercafe"), and how long words begin. */
function features(ws: string[]): Map<string, number> {
  const out = new Map<string, number>();
  const put = (f: string, w: number) => out.set(f, Math.max(out.get(f) ?? 0, w));
  ws.forEach((w, i) => {
    put(w, 1);
    if (w.length > 5) put(w.slice(0, 5), 0.5);
    if (ws[i + 1]) put(w + ws[i + 1], 0.5);
  });
  return out;
}

interface Group {
  text: string;
  features: Map<string, number>;
  /** The latest ones, */
  entries: Example[];
  /** and how many ever went to each category. */
  went: Map<string, number>;
}

const DAY = 86_400_000;
/** Older entries count less: half as much for every two years. */
const HALF = 730;
/** Enough of one shop to know its ways, however often it is visited. */
const RECENT = 40;

export class Memory {
  #groups: Group[] = [];
  #byText = new Map<string, number>();
  #index = new Map<string, number[]>();
  size = 0;

  constructor(examples: Iterable<Example> = []) {
    for (const e of examples) this.add(e);
  }

  /** Entries are added oldest first. */
  add(e: Example): void {
    const ws = words(e.text);
    if (!ws.length || !e.category) return;
    const key = ws.join(' ');
    let id = this.#byText.get(key);
    if (id == null) {
      id = this.#groups.length;
      const f = features(ws);
      this.#groups.push({ text: e.text, features: f, entries: [], went: new Map() });
      this.#byText.set(key, id);
      for (const k of f.keys()) {
        const at = this.#index.get(k);
        if (at) at.push(id);
        else this.#index.set(k, [id]);
      }
    }
    const g = this.#groups[id]!;
    g.text = e.text;
    g.entries.push(e);
    g.went.set(e.category, (g.went.get(e.category) ?? 0) + 1);
    if (g.entries.length > RECENT * 2) g.entries.splice(0, RECENT);
    this.size++;
  }

  /** Descriptions like this one, and how alike they are. */
  #near(text: string): { near: { g: Group; sim: number }[]; best: number; within: number } {
    const ws = words(text);
    const f = features(ws);
    // A word few descriptions share says more than one that many do. Words never seen say little in a long text
    // (a town, a till), but in a short name they are half of it: "Corner Shop" isn't "Corner Cafe".
    const strange = ws.length > 3 ? 0.3 : 0.7;
    const n = this.#groups.length;
    const rare = (k: string) => Math.log(1 + n / (this.#index.get(k)?.length ?? 1)) / Math.log(1 + n);
    let mass = 0;
    const shared = new Map<number, number>();
    for (const [k, w] of f) {
      const at = this.#index.get(k);
      const r = rare(k);
      mass += w * r * (at ? 1 : strange);
      for (const id of at ?? []) shared.set(id, (shared.get(id) ?? 0) + Math.min(w, this.#groups[id]!.features.get(k)!) * r);
    }
    const near: { g: Group; sim: number }[] = [];
    let best = 0;
    /** How much of the shorter text is in the longer. */
    let within = 0;
    for (const [id, both] of shared) {
      const g = this.#groups[id]!;
      let own = 0;
      for (const [k, w] of g.features) own += w * rare(k);
      // Alike in most of the shorter one's words (a typed "Uber", a bank's "UBER *TRIP HELP.UBER.COM"), and in at least one
      // that means something.
      const sim = (both / (0.35 * Math.max(mass, own) + 0.65 * Math.min(mass, own))) * Math.min(1, both);
      if (sim < 0.25) continue;
      near.push({ g, sim: Math.min(1, sim) });
      best = Math.max(best, sim);
      within = Math.max(within, both / Math.min(mass, own));
    }
    return { near, best, within };
  }

  /** Where entries like this went, or null when nothing is like it. `allowed`: only these categories. */
  suggest(q: Question, allowed?: (category: string) => boolean): Suggestion | null {
    const { near, best, within } = this.#near(q.text);
    const votes = new Map<string, number>();
    const now = Date.parse(q.date);
    let total = 0;
    for (const { g, sim } of near) {
      for (const e of g.entries.slice(-RECENT)) {
        if (allowed && !allowed(e.category)) continue;
        // An account is never its own category.
        if (e.category === q.account) continue;
        let w = sim ** 3 * 0.5 ** (Math.max(0, now - Date.parse(e.date)) / DAY / HALF);
        if (q.account && e.account !== q.account) w *= 0.7;
        if (q.amount) {
          if (Math.sign(e.amount) !== Math.sign(q.amount)) w *= 0.4;
          if (e.commodity !== q.commodity) w *= 0.6;
          else {
            const d = Math.log(Math.abs(q.amount) / Math.abs(e.amount || 1));
            w *= 0.35 + 0.25 * Math.exp((-d * d) / 2) + 0.4 * Math.exp((-d * d) / 0.005);
          }
        }
        votes.set(e.category, (votes.get(e.category) ?? 0) + w);
        total += w;
      }
    }
    const [top] = [...votes].sort((a, b) => b[1] - a[1]);
    if (!top) return null;
    // However many visits there were, a name that is only half the same stays half a guess.
    const alikeness = Math.min(1, (within / 0.75) ** 3);
    const alike = near.filter((x) => x.sim >= best * 0.6).sort((a, b) => b.sim - a.sim);
    let [count, of, like] = [0, 0, ''];
    for (const { g } of alike) {
      for (const [category, times] of g.went) {
        if (category === q.account || (allowed && !allowed(category))) continue;
        of += times;
        if (category === top[0]) count += times;
      }
      like ||= [...g.entries].reverse().find((e) => e.category === top[0])?.text ?? '';
    }
    return count ? { category: top[0], sure: (top[1] / (total + 0.15)) * alikeness, count, of, like } : null;
  }

  /** Whose statement this is: the account that entries like most of these are in, or null when that isn't clear. */
  accountOf(entries: { text: string; amount: number }[]): string | null {
    const votes = new Map<string, number>();
    let [asked, total] = [0, 0];
    for (const e of [...new Map(entries.map((x) => [words(x.text).join(' '), x])).values()].slice(0, 200)) {
      const { near, within } = this.#near(e.text);
      if (within < 0.75) continue;
      // Each description has one vote, shared between the accounts it was seen in. The other side of a transfer is not it.
      const seen = near.flatMap(({ g, sim }) => (sim < 0.5 ? [] : g.entries.filter((x) => Math.sign(x.amount) === Math.sign(e.amount)).map((x) => ({ account: x.account, w: sim ** 3 }))));
      const all = seen.reduce((sum, x) => sum + x.w, 0);
      if (!all) continue;
      asked++;
      for (const x of seen) votes.set(x.account, (votes.get(x.account) ?? 0) + x.w / all);
    }
    for (const v of votes.values()) total += v;
    const [top] = [...votes].sort((a, b) => b[1] - a[1]);
    return top && asked >= Math.min(2, entries.length) && top[1] >= 0.6 * total ? top[0] : null;
  }
}

// ------------------------------------------------------------------ how good is it, for this journal?

/** How often suggestions should be right before they are shown at all. */
const AIM = 0.9;
const USUAL = 0.65;

/** The least sure answer worth showing, going by earlier answers and whether they were right. */
export function limitFrom(answers: { sure: number; right: boolean }[]): number {
  if (answers.length < 30) return USUAL;
  const by = [...answers].sort((a, b) => b.sure - a.sure);
  let right = 0;
  let limit = 0.95;
  by.forEach((a, i) => {
    if (a.right) right++;
    // As if one more had been wrong: a few lucky answers prove nothing. Good to the very last: nothing speaks against less sure ones.
    if (right / (i + 2) >= AIM && by[i + 1]?.sure !== a.sure) limit = i === by.length - 1 ? 0 : a.sure;
  });
  return Math.min(0.95, Math.max(0.6, limit));
}

export interface TryOut {
  /** Entries it was asked about, each knowing only what came before it, */
  asked: number;
  /** how many it had an answer for, */
  offered: number;
  /** and how many of those were what the person had chosen. */
  right: number;
  /** The least sure answer to show from now on. */
  limit: number;
}

/**
 * Go through the journal as it was written, asking about each of the last entries before looking at it.
 * The memory comes back knowing all of them.
 */
export function tryOut(examples: Example[], last = 400): { memory: Memory; result: TryOut } {
  const memory = new Memory();
  const answers: { sure: number; right: boolean }[] = [];
  const result = { asked: 0, offered: 0, right: 0, limit: USUAL };
  examples.forEach((e, i) => {
    if (i >= examples.length - last && memory.size) {
      const s = memory.suggest(e);
      const right = s?.category === e.category;
      result.asked++;
      if (s && s.sure >= result.limit) {
        result.offered++;
        if (right) result.right++;
      }
      if (s) answers.push({ sure: s.sure, right });
      if (answers.length % 20 === 0) result.limit = limitFrom(answers);
    }
    memory.add(e);
  });
  result.limit = limitFrom(answers);
  return { memory, result };
}

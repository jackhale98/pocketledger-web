import { words, type Suggestion } from '$lib/learn/memory';

// Plain names for accounts: the shortest ending that no other account shares,
// so "expenses:food:groceries" reads "groceries" until something else ends that way too.

export function shortNames(accounts: string[]): Map<string, string> {
  const parts = accounts.map((a) => a.split(':'));
  const count = new Map<string, number>();
  for (const p of parts) for (let n = 1; n <= p.length; n++) {
    const tail = p.slice(-n).join(':').toLowerCase();
    count.set(tail, (count.get(tail) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  accounts.forEach((a, i) => {
    const p = parts[i]!;
    let n = 1;
    while (n < p.length && count.get(p.slice(-n).join(':').toLowerCase())! > 1) n++;
    out.set(a, p.slice(-n).join(':'));
  });
  return out;
}

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Fiber Net | Internet" → payee and note, as hledger splits a description. */
export function splitDescription(d: string): { payee: string; note: string } {
  const i = d.indexOf('|');
  return i < 0 ? { payee: d.trim(), note: '' } : { payee: d.slice(0, i).trim(), note: d.slice(i + 1).trim() };
}
/** A description on one line, without the raw `|`. */
export const plainDescription = (d: string) => {
  const { payee, note } = splitDescription(d);
  return [payee, note].filter(Boolean).join(', ') || '(no description)';
};

/** What an entry was for and where the money moved: "Dinner, dining, credit card". A note that only repeats an account is left out. */
export const subline = (note: string, ...where: string[]): string => {
  const parts = where.filter(Boolean);
  const said = new Set(parts.flatMap((p) => p.toLowerCase().split(', ')));
  return [note && !said.has(note.toLowerCase()) ? note : '', ...parts].filter(Boolean).join(', ');
};

/** `subline` as a line of its own: an account that comes first gets a capital, a person's own words stay as they are. */
export function aboutLine(note: string, where: string): string {
  const line = subline(note, where);
  return note && line.startsWith(note) ? line : capital(line);
}

const same = (a: string, b: string) => words(a).join(' ') === words(b).join(' ');
/** Why a category is suggested for `text`: "as 9 times before", "as 5 of 6 times for Corner Cafe". */
export function reason(s: Suggestion, text: string): string {
  const times = s.of > s.count ? `${s.count} of ${s.of} times` : s.count === 1 ? 'once' : s.count === 2 ? 'twice' : `${s.count} times`;
  return same(s.like, text) ? `as ${times} before` : `as ${times} for ${plainDescription(s.like)}`;
}

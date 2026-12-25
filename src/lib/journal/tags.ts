// Reading and writing one tag in an entry's comment, the way hledger reads them:
// `name:` straight after a space, a comma or the start, then the value up to a comma or the line's end.

const at = (name: string) => new RegExp(`(^|[\\s,])(${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}):([^,\\n]*)`, 'i');

/** The tag's value, '' for the tag on its own, null when the comment doesn't have it. */
export function getTag(comment: string, name: string): string | null {
  const m = at(name).exec(comment);
  return m ? m[3]!.trim() : null;
}

/** The comment with the tag set to `value`, or without it (null). Everything else in it stays as written. */
export function setTag(comment: string, name: string, value: string | null): string {
  const v = value?.replace(/[,\s]+/g, ' ').trim();
  const m = at(name).exec(comment);
  if (m) {
    const start = m.index + m[1]!.length;
    const end = m.index + m[0].length;
    if (v !== undefined) return `${comment.slice(0, start)}${m[2]}:${v && ' '}${v}${comment.slice(end)}`;
    let before = comment.slice(0, start).replace(/[ \t]+$/, '');
    let after = comment.slice(end);
    if (before.endsWith(',')) before = before.slice(0, -1);
    else after = after.replace(/^,[ \t]*/, before && !before.endsWith('\n') ? ' ' : '');
    // Its own line goes with it, but the first line is the one next to the description.
    if (before.endsWith('\n') && (!after || after.startsWith('\n'))) before = before.slice(0, -1);
    return before + after;
  }
  if (v === undefined) return comment;
  const [first = '', ...rest] = comment.split('\n');
  const text = first.trimEnd();
  return [`${text}${text ? (text.endsWith(',') ? ' ' : ', ') : ''}${name}:${v && ' '}${v}`, ...rest].join('\n');
}

/** Why this can't be a tag's name, or null. */
export function tagNameProblem(name: string): string | null {
  return !name || /[\s:,;]/.test(name) ? 'A tag is one word, without spaces, commas or colons' : null;
}

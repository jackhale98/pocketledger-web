/** Journal text for a narrow space: the gap between accounts and amounts shrinks as far as every line allows. Only for looking at. */
export function narrowed(text: string): string {
  const lines = text.split('\n');
  const gap = (l: string) => /^(\s+[^\s;].*?)( {3,})(?=\S)/.exec(l);
  const gaps = lines.map(gap);
  const least = Math.min(...gaps.filter((g) => !!g).map((g) => g[2]!.length));
  if (!Number.isFinite(least)) return text;
  return lines.map((l, i) => (gaps[i] ? gaps[i]![1]! + ' '.repeat(gaps[i]![2]!.length - least + 2) + l.slice(gaps[i]![0].length) : l)).join('\n');
}

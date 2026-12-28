// Date range presets, as hledger begin (inclusive) / end (exclusive) dates.
export type PresetId = 'all' | 'this-month' | 'last-month' | 'last-3' | 'last-6' | 'this-quarter' | 'last-quarter' | 'this-year' | 'last-year' | 'last-12' | 'tax-year' | 'last-tax-year' | 'custom';

export type Range = { begin?: string; end?: string };
export interface RangeOption {
  id: PresetId;
  label: string;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthStart = (y: number, m: number) => iso(new Date(y, m, 1));

const LABELS: Record<PresetId, string> = {
  all: 'All time',
  'this-month': 'This month',
  'last-month': 'Last month',
  'last-3': 'Last 3 months',
  'last-6': 'Last 6 months',
  'last-12': 'Last 12 months',
  'this-quarter': 'This quarter',
  'last-quarter': 'Last quarter',
  'this-year': 'This year',
  'last-year': 'Last year',
  'tax-year': 'This tax year',
  'last-tax-year': 'Last tax year',
  custom: 'Custom dates',
};

let taxStart = '01-01';
/** The day a tax or financial year begins, as MM-DD ('01-01' = calendar year). */
export function setTaxYearStart(mmdd: string) {
  taxStart = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(mmdd) ? mmdd : '01-01';
}
/** The tax year containing `day`; `back` = how many years earlier. */
export function taxYear(day: string, back = 0, start = taxStart): { begin: string; end: string } {
  const y = Number(day.slice(0, 4)) - (day.slice(5) < start ? 1 : 0) - back;
  return { begin: `${y}-${start}`, end: `${y + 1}-${start}` };
}

const ORDER: PresetId[] = ['all', 'this-month', 'last-month', 'last-3', 'last-6', 'last-12', 'this-quarter', 'last-quarter', 'this-year', 'last-year', 'tax-year', 'last-tax-year', 'custom'];
/** Choices for a date menu; tax years appear when they differ from calendar years. */
export function rangeOptions(only?: PresetId[]): RangeOption[] {
  return (only ?? ORDER).filter((id) => taxStart !== '01-01' || !id.endsWith('tax-year')).map((id) => ({ id, label: LABELS[id] }));
}
export const rangeLabel = (id: PresetId) => LABELS[id];

export function presetRange(id: PresetId, today = new Date()): Range {
  const y = today.getFullYear();
  const m = today.getMonth();
  switch (id) {
    case 'tax-year': return taxYear(iso(today));
    case 'last-tax-year': return taxYear(iso(today), 1);
    case 'this-month': return { begin: monthStart(y, m), end: monthStart(y, m + 1) };
    case 'last-month': return { begin: monthStart(y, m - 1), end: monthStart(y, m) };
    case 'last-3': return { begin: monthStart(y, m - 2), end: monthStart(y, m + 1) };
    case 'this-quarter': return { begin: monthStart(y, m - (m % 3)), end: monthStart(y, m - (m % 3) + 3) };
    case 'last-quarter': return { begin: monthStart(y, m - (m % 3) - 3), end: monthStart(y, m - (m % 3)) };
    case 'last-6': return { begin: monthStart(y, m - 5), end: monthStart(y, m + 1) };
    case 'this-year': return { begin: `${y}-01-01`, end: `${y + 1}-01-01` };
    case 'last-year': return { begin: `${y - 1}-01-01`, end: `${y}-01-01` };
    case 'last-12': return { begin: monthStart(y, m - 11), end: monthStart(y, m + 1) };
    default: return {};
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Short label for a report column (begin date + interval). */
/**
 * `begin` moved forward in whole periods to the one holding `first`, the journal's first entry:
 * empty months before the books begin would only drag an average down.
 */
export function startWithData(begin: string, first: string, interval: string): string {
  const months = ({ monthly: 1, quarterly: 3, yearly: 12 } as Record<string, number>)[interval] ?? 0;
  const at = new Date(`${begin}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || begin.length !== 10) return begin;
  for (;;) {
    const next = new Date(at);
    if (months) next.setUTCMonth(next.getUTCMonth() + months);
    else next.setUTCDate(next.getUTCDate() + (interval === 'weekly' ? 7 : 1));
    if (next.toISOString().slice(0, 10) > first) return at.toISOString().slice(0, 10);
    at.setTime(next.getTime());
  }
}

export function columnLabel(begin: string, end: string): string {
  const [y, m, d] = begin.split('-').map(Number) as [number, number, number];
  const [ey, em] = end.split('-').map(Number) as [number, number];
  const months = (ey - y) * 12 + (em - m);
  if (d === 1 && months === 1) return `${MONTHS[m - 1]} ${String(y).slice(2)}`;
  if (d === 1 && months === 3) return `Q${Math.floor((m - 1) / 3) + 1} ${String(y).slice(2)}`;
  if (d === 1 && m === 1 && months === 12) return String(y);
  const days = Math.round((Date.parse(end) - Date.parse(begin)) / 86400000);
  if (days === 7) return `${MONTHS[m - 1]} ${d}`;
  if (days === 1) return `${d} ${MONTHS[m - 1]}`;
  return begin.slice(5);
}

export function humanDate(dateIso: string, today = new Date()): string {
  const [y, m, d] = dateIso.split('-').map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const diff = Math.round((t0.getTime() - date.getTime()) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff === -1) return 'Tomorrow';
  const wd = date.toLocaleDateString(undefined, { weekday: 'short' });
  return `${wd}, ${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) })}`;
}

/** "1 Dec", with the year when it isn't this one. */
export function shortDate(d: string, today = new Date()): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) });
}

/** "December", with the year when it isn't this one. */
export function monthOnly(d: string, today = new Date()): string {
  const [y, m] = d.split('-').map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
/** "25 December", in the person's own order. */
export function dayMonth(d: string, today = new Date()): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
/** "Friday 25 December", in the person's own order of day and month. */
export function longDay(d: string, today = new Date()): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(y !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
/** "December 2026" for a date or YYYY-MM. */
export function monthName(d: string): string {
  const [y, m] = d.split('-').map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
/** Day of month and weekday, for the margin of a list. */
export function dayParts(d: string): { day: string; weekday: string } {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return { day: String(day), weekday: new Date(y, m - 1, day).toLocaleDateString(undefined, { weekday: 'short' }) };
}

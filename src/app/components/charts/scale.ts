/** "Nice" axis ticks covering [min, max]. */
export function niceTicks(min: number, max: number, count = 4, includeZero = true): number[] {
  if (min === max) {
    max = min + 1;
  }
  const lo = includeZero ? Math.min(0, min) : min;
  const hi = includeZero ? Math.max(0, max) : max;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= hi + step * 0.001; v += step) ticks.push(Math.round(v / step) * step);
  if (ticks[ticks.length - 1]! < hi) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

/** Compact axis label: 1.25k, 3.4M, 1.08. */
export function compact(v: number, prefix = ''): string {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  const n = a >= 1e9 ? (a / 1e9).toFixed(1) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(2) + 'k' : String(Number(a.toPrecision(4)));
  return sign + prefix + n.replace(/(\.\d*?)0+(?=[kMB])/, '$1').replace(/\.(?=[kMB])/, '');
}

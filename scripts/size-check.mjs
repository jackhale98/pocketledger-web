// Performance budget, gzip, excluding the hledger engine: all app JS, and the part that loads when the
// app opens (the git library must stay out of it: only repositories on other hosts need it).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
const BUDGET = 300 * 1024;
const START_BUDGET = 200 * 1024;
const dir = 'dist/_astro';
let total = 0;
const rows = [];
for (const f of readdirSync(dir)) {
  if (!f.endsWith('.js')) continue;
  const gz = gzipSync(readFileSync(join(dir, f)), { level: 9 }).length;
  total += gz;
  rows.push([f, gz]);
}
rows.sort((a, b) => b[1] - a[1]);
for (const [f, gz] of rows.slice(0, 8)) console.log(`${(gz / 1024).toFixed(1).padStart(7)} KB  ${f}`);
const wasm = readdirSync('dist/wasm').filter((f) => f.endsWith('.wasm'));
for (const w of wasm) {
  const raw = statSync(join('dist/wasm', w)).size;
  console.log(`engine ${w}: ${(raw / 1048576).toFixed(2)} MiB raw, ${(gzipSync(readFileSync(join('dist/wasm', w))).length / 1048576).toFixed(2)} MiB gzip (excluded from budget)`);
}
// What opening the app fetches: the component, its loader and the worker, with everything they import statically.
const start = new Set(rows.map(([f]) => f).filter((f) => /^(App|client\.svelte|engine\.worker)[.-]/.test(f)));
if (start.size !== 3) throw new Error(`size-check: can't tell what loads at start (${[...start].join(', ')})`);
for (const f of start) for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/(?:from|import)\s*["'`]\.\/([\w.-]+\.js)["'`]/g)) start.add(m[1]);
const atStart = rows.filter(([f]) => start.has(f)).reduce((sum, [, gz]) => sum + gz, 0);
console.log(`app JS at start: ${(atStart / 1024).toFixed(1)} KB gzip (budget ${START_BUDGET / 1024} KB)`);
console.log(`app JS total: ${(total / 1024).toFixed(1)} KB gzip (budget ${BUDGET / 1024} KB)`);
if (total > BUDGET || atStart > START_BUDGET) {
  console.error('Over budget');
  process.exit(1);
}

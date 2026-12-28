<script lang="ts">
  // Journal statistics, all from hledger (no full transaction list needed):
  // `stats` for the summary, `balance --count` for activity and busiest accounts.
  import { parseHledgerJson } from '$lib/engine/decode/json';
  import { decodeBalance, decodePeriodic, type HBalanceReport, type HPeriodicReport } from '$lib/engine/decode/reports';
  import { decodeStats } from '$lib/engine/decode/text';
  import { app } from '../../state/app.svelte';
  import { router } from '../../state/router.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import { columnLabel } from '../../lib/periods';
  import BarChart from '../../components/charts/BarChart.svelte';
  import RankBars from '../../components/charts/RankBars.svelte';

  let text = $state('');
  let summary = $state.raw<ReturnType<typeof decodeStats> | null>(null);
  let months = $state.raw<{ label: string; n: number }[]>([]);
  let busiest = $state.raw<{ name: string; value: number }[]>([]);

  $effect(() => {
    const engine = app.view;
    const range = f.range;
    const words = f.rawQuery;
    if (!engine) return;
    let on = true;
    const period = [...(range.begin ? ['-b', range.begin] : []), ...(range.end ? ['-e', range.end] : [])];
    (async () => {
      const st = await engine.raw(['stats', ...period, ...words]);
      if (!on) return;
      text = st.code === 0 ? st.stdout.replace(/^Runtime stats.*$/m, '').trim() : st.stderr;
      summary = st.code === 0 ? decodeStats(st.stdout) : null;
      const act = await engine.raw(['balance', '--count', '-M', '--depth', '1', ...period, ...words, '-O', 'json']);
      if (!on) return;
      if (act.code === 0) {
        const r = decodePeriodic(parseHledgerJson<HPeriodicReport>(act.stdout));
        months = r.columns.map((c, i) => ({ label: columnLabel(c.begin, c.end), n: Number(r.totals.amounts[i]?.[0]?.quantity ?? 0) }));
      }
      const acc = await engine.raw(['balance', '--count', '--flat', ...period, ...words, '-O', 'json']);
      if (on && acc.code === 0) busiest = decodeBalance(parseHledgerJson<HBalanceReport>(acc.stdout)).rows.map((r) => ({ name: r.account, value: Number(r.amount[0]?.quantity ?? 0) }));
    })();
    return () => (on = false);
  });

  const postings = $derived(months.reduce((n, m) => n + m.n, 0));
  const perMonth = $derived(summary && months.length ? (summary.transactions / months.length).toFixed(1) : '0');
</script>

<table class="sums">
  <tbody>
    <tr><th scope="row">Transactions</th><td class="num">{summary?.transactions ?? '…'}</td></tr>
    <tr><th scope="row">Postings</th><td class="num">{postings}</td></tr>
    <tr><th scope="row">Transactions a month</th><td class="num">{perMonth}</td></tr>
    <tr><th scope="row">First entry</th><td class="num">{summary?.firstDate ?? 'none'}</td></tr>
    <tr><th scope="row">Last entry</th><td class="num">{summary?.lastDate ?? 'none'}</td></tr>
  </tbody>
</table>

<section aria-labelledby="act-h">
  <h2 id="act-h" class="rule">Postings by month</h2>
  {#if months.length}
    <BarChart title="Postings per month" labels={months.map((m) => m.label)} series={[{ name: 'Postings', color: 'var(--line)', values: months.map((m) => m.n) }]} format={(v) => `${v} postings`} />
  {:else}<p class="muted">Nothing in this period.</p>{/if}
</section>

<section aria-labelledby="busy-h">
  <h2 id="busy-h" class="rule">Busiest accounts</h2>
  <RankBars items={busiest.map((b) => ({ ...b, label: app.short(b.name) }))} format={(v) => String(v)} onpick={(n) => router.go('account', n)} />
</section>

<details>
  <summary>As hledger prints it</summary>
  <pre>{text || '…'}</pre>
</details>

<style>
  .sums { width: 100%; max-width: 30rem; border-collapse: collapse; border-top: 1px solid var(--border-2); margin-bottom: 24px; }
  th { text-align: left; font-weight: 400; }
  td { text-align: right; }
  th, td { padding: 8px 0; border-bottom: 1px solid var(--border); }
  section { margin-bottom: 24px; min-width: 0; }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1px solid var(--border-2); }
  summary { cursor: pointer; padding: 8px 0; }
  pre { margin: 0; font-family: var(--mono); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-2); }
</style>

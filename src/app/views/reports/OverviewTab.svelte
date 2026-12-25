<script lang="ts">
  import type { PeriodicReport, StatementReport } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { accountQuery } from '$lib/engine/args';
  import { app } from '../../state/app.svelte';
  import { settings } from '../../state/settings.svelte';
  import { router, href } from '../../state/router.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import { columnLabel, rangeLabel } from '../../lib/periods';
  import { todayISO } from '../../lib/amounts';
  import { chartCommodity, fmtIn, numberIn, otherCommodities } from '../../lib/primary';
  import BarChart from '../../components/charts/BarChart.svelte';
  import LineChart from '../../components/charts/LineChart.svelte';
  import RankBars from '../../components/charts/RankBars.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';

  let worth = $state.raw<PeriodicReport | null>(null);
  let flows = $state.raw<StatementReport | null>(null);
  let breakdown = $state.raw<PeriodicReport | null>(null);
  let error = $state.raw<EngineCallError | null>(null);
  /** Drill-down path below the expense root, e.g. ['food']. */
  let path = $state<string[]>([]);
  let bdScope = $state<'last' | 'period'>('period');
  /** Break spending down by category (accounts) or by merchant (hledger --pivot payee). */
  let bdBy = $state<'category' | 'payee'>('category');

  const commodity = $derived(app.revision ? chartCommodity() : '');
  const fmt = $derived(fmtIn(commodity));
  const fmt0 = $derived(fmtIn(commodity, 0));
  const expenseRoot = $derived(app.accounts.find((a) => a.type === 'X' && !a.name.includes(':'))?.name ?? 'expenses');
  const prefix = $derived([expenseRoot, ...path].join(':'));
  const asError = (e: unknown) => (e instanceof EngineCallError ? e : new EngineCallError([{ kind: 'internal', message: (e as Error).message }]));

  $effect(() => {
    const engine = app.view;
    const c = commodity;
    const interval = f.chartInterval;
    const range = f.range;
    const base = { valueIn: c, filters: [f.words], ...(f.forecast ? { forecast: true } : {}) };
    if (!engine || !c) return;
    let on = true;
    Promise.all([
      engine.periodicBalance({ ...base, query: ['type:AL'], period: { ...range, interval }, accumulation: 'historical', depth: 1 }),
      engine.incomeStatement({ ...base, period: { ...range, interval }, depth: 1 }),
    ])
      .then(([w, i]) => {
        if (!on) return;
        worth = w;
        flows = i;
        error = null;
      })
      .catch((e) => {
        if (on) error = asError(e);
      });
    return () => (on = false);
  });

  // Breakdown: children of the current drill prefix, for the whole period or the latest column. It is added up
  // from the same columns as money in and out: each is valued at its own end, so the two totals agree.
  $effect(() => {
    const engine = app.view;
    const c = commodity;
    const p = prefix;
    const last = bdScope === 'last' ? flows?.columns[flows.columns.length - 1] : undefined;
    const period = { ...(last ? { begin: last.begin, end: last.end } : f.range), interval: f.chartInterval };
    const base = { query: [accountQuery(p)], filters: [f.words], period, valueIn: c, ...(f.forecast ? { forecast: true } : {}) };
    const by = bdBy;
    if (!engine || !c) return;
    let on = true;
    engine
      .periodicBalance(by === 'payee' ? { ...base, pivot: 'payee' } : { ...base, depth: p.split(':').length + 1 })
      .then((r) => {
        if (!on) return;
        breakdown = r;
        shown = { by, prefix: p };
      })
      .catch((e) => {
        if (on) error = asError(e);
      });
    return () => (on = false);
  });
  /** What `breakdown` answers (it can lag behind a tap for a moment). */
  let shown = $state.raw<{ by: 'category' | 'payee'; prefix: string }>({ by: 'category', prefix: '' });

  const first = $derived(app.stats?.firstDate ?? '');
  const skipW = $derived(worth ? Math.max(0, worth.columns.findIndex((c) => c.end > first)) : 0);
  const worthCols = $derived(worth ? worth.columns.slice(skipW) : []);
  const worthSeries = $derived(worth ? worth.totals.amounts.slice(skipW).map((m) => numberIn(m, commodity)) : []);
  const revenue = $derived(flows?.sections.find((s) => s.increasesTotal) ?? flows?.sections[0]);
  const expense = $derived(flows?.sections.find((s) => !s.increasesTotal) ?? flows?.sections[1]);
  const skipF = $derived(flows ? Math.max(0, flows.columns.findIndex((c) => c.end > first)) : 0);
  const flowCols = $derived(flows ? flows.columns.slice(skipF) : []);
  const incomeVals = $derived(revenue ? revenue.report.totals.amounts.slice(skipF).map((m) => numberIn(m, commodity)) : []);
  const expenseVals = $derived(expense ? expense.report.totals.amounts.slice(skipF).map((m) => numberIn(m, commodity)) : []);

  const items = $derived.by(() => {
    if (!breakdown) return [];
    if (shown.by === 'payee') return breakdown.rows.map((r) => ({ name: r.account, label: r.account || '(no payee)', value: numberIn(r.total, commodity) }));
    const at = shown.prefix;
    return breakdown.rows
      .filter((r) => r.account === at || r.account.startsWith(at + ':'))
      .map((r) => ({ name: r.account, label: r.account === at ? `${at.split(':').pop()} itself` : r.account.slice(at.length + 1), value: numberIn(r.total, commodity) }));
  });
  const bdTotal = $derived(breakdown ? numberIn(breakdown.totals.total, commodity) : 0);
  function pick(name: string) {
    if (name !== prefix && app.accounts.some((a) => a.name.startsWith(name + ':'))) path = name.slice(expenseRoot.length + 1).split(':');
    else router.go('account', name);
  }

  const lastDay = (end: string) => {
    const d = new Date(end + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  };
  const day = (d: string) => new Date(d + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const netWorth = $derived(worthSeries[worthSeries.length - 1] ?? 0);
  const since = $derived(worthCols.length > 1 ? lastDay(worthCols[0]!.end) : '');
  const until = $derived(worthCols.length ? lastDay(worthCols[worthCols.length - 1]!.end) : '');
  const grown = $derived(netWorth - (worthSeries[0] ?? netWorth));
  const totalIncome = $derived(incomeVals.reduce((a, b) => a + b, 0));
  const totalExpense = $derived(expenseVals.reduce((a, b) => a + b, 0));
  const kept = $derived(totalIncome - totalExpense);
  const hidden = $derived(worth ? otherCommodities(worth.totals.amounts, commodity) : []);
  const noAccounts = $derived(!!app.book && !!worth && !hidden.length && worthSeries.every((v) => v === 0));
  const bookName = $derived(app.book === 'other' ? app.vault?.books?.other : app.vault?.books?.name);
  const intervalWord = $derived({ daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year' }[f.chartInterval]);
  const periodWords = $derived(f.preset === 'custom' ? 'These dates' : rangeLabel(f.preset));
  const prefixSymbol = $derived(commodity.length === 1 ? commodity : '');

  function openStatement(i: number) {
    const c = flowCols[i];
    if (c) router.go('statements', '', { kind: 'is', begin: c.begin, end: c.end });
  }
  const LINKS: [string, string, string][] = [
    [`${href('statements')}?kind=bs`, 'Balance sheet', 'what you own and owe'],
    [`${href('statements')}?kind=is`, 'Income statement', 'what came in and went out'],
    [`${href('statements')}?kind=cf`, 'Cash flow', 'how your cash moved'],
    [href('reports', 'table'), 'Table', 'any accounts, side by side by month'],
    [href('reports', 'account'), 'One account', 'balance, changes and returns'],
    [href('reports', 'investments'), 'Investments', 'holdings, gains and returns'],
    [href('reports', 'forecast'), 'Forecast', 'where recurring rules lead'],
    [href('reports', 'prices'), 'Prices', 'market prices in your journal'],
    [href('reports', 'stats'), 'Statistics', 'size and activity'],
  ];
</script>

{#if error}
  <ErrorPanel title="hledger couldn't produce this report" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{/if}
<div class="page">
  <div class="col">
  <section class="worth" aria-labelledby="nw-h">
    <h2 id="nw-h" class="muted">{noAccounts ? 'Kept' : 'Net worth'}</h2>
    {#if noAccounts}
    <!-- A set of books made only of income and spending: "net worth $0" would mislead. -->
    <p class="hero num" class:neg={kept < 0}>{flows ? fmt0(kept) : '…'}</p>
    <p class="sub">{periodWords}. {bookName} has income and spending but no accounts of its own, so it has no net worth.</p>
    {:else}
    <p class="hero num">{worth ? fmt0(netWorth) : '…'}</p>
    <p class="sub num">
      {#if since}<strong class:pos={grown > 0} class:neg={netWorth < 0 && grown < 0}>{grown < 0 ? 'Down' : 'Up'} {fmt0(Math.abs(grown))}</strong> since {day(since)}{:else}&nbsp;{/if}{#if until > todayISO() && (app.stats?.lastDate ?? '') > todayISO()}. Counts entries dated up to {day(until)}{/if}
    </p>
    {#if worth}
      <LineChart title="Net worth by {intervalWord}" labels={worthCols.map((c) => columnLabel(c.begin, c.end))} values={worthSeries} format={fmt} prefix={prefixSymbol} />
    {:else}<div class="skeleton" style="height:200px"></div>{/if}
    {#if hidden.length}
      <p class="small muted">In {commodity}. No price is known for {hidden.join(', ')}, so {hidden.length === 1 ? 'it is' : 'they are'} not in this figure. <a href={href('reports', 'prices')}>Add a price</a></p>
    {:else if app.commodities.length > 1}
      <p class="small muted">At market value in {commodity}{settings.v.valuation === 'cost' || settings.v.valuation === 'gain' ? ', whatever Amounts is set to' : ''}.</p>
    {/if}
    {/if}
  </section>

  <section class="flow" aria-labelledby="ie-h">
    <h2 id="ie-h" class="rule">In and out by {intervalWord}</h2>
    {#if flows}
      <BarChart
        title="Income and spending by {intervalWord}"
        labels={flowCols.map((c) => columnLabel(c.begin, c.end))}
        series={[
          { name: 'In', color: 'var(--pos)', values: incomeVals },
          { name: 'Out', color: 'var(--text)', values: expenseVals },
        ]}
        format={fmt}
        prefix={prefixSymbol}
        onpick={openStatement}
      />
      <p class="small muted">Tap a {intervalWord} for its income statement.</p>
    {:else}<div class="skeleton" style="height:220px"></div>{/if}
  </section>
  </div>

  <div class="col">
  <div class="side">
    <table class="sums">
      <caption>{periodWords}</caption>
      <tbody>
        <tr><th scope="row">Money in</th><td class="num pos">{flows ? fmt0(totalIncome) : '…'}</td></tr>
        <tr><th scope="row">Money out</th><td class="num">{flows ? fmt0(totalExpense) : '…'}</td></tr>
        <tr class="total"><th scope="row">{kept < 0 ? 'Overspent' : 'Kept'}{#if flows && totalIncome > 0 && kept > 0}{' '}<small class="muted">{Math.round((kept / totalIncome) * 100)}%</small>{/if}</th><td class="num" class:neg={kept < 0}>{flows ? fmt0(Math.abs(kept)) : '…'}</td></tr>
      </tbody>
    </table>
    <nav aria-label="Reports" class="links">
      {#each LINKS as [to, name, what] (name)}<a href={to}><span>{name}</span><small>{what}</small></a>{/each}
    </nav>
  </div>

  <section aria-labelledby="bd-h">
    <h2 id="bd-h" class="rule">Where it went</h2>
    <div class="tools">
      <button class="chip" type="button" aria-pressed={bdBy === 'category'} onclick={() => (bdBy = 'category')}>Category</button>
      <button class="chip" type="button" aria-pressed={bdBy === 'payee'} onclick={() => (bdBy = 'payee')}>Payee</button>
      <label class="check"><input type="checkbox" checked={bdScope === 'last'} onchange={(e) => (bdScope = (e.currentTarget as HTMLInputElement).checked ? 'last' : 'period')} /> Latest {intervalWord} only</label>
    </div>
    {#if bdBy === 'category' && path.length}
      <nav class="crumbs" aria-label="Category path">
        <button type="button" class="link" onclick={() => (path = [])}>All spending</button>
        {#each path as seg, i (i)}
          <span aria-hidden="true">/</span>
          {#if i < path.length - 1}<button type="button" class="link" onclick={() => (path = path.slice(0, i + 1))}>{seg}</button>{:else}<strong>{seg}</strong>{/if}
        {/each}
        <a class="reg" href={href('account', prefix)}>Every entry</a>
      </nav>
    {/if}
    {#if breakdown}
      {#if items.length}
        <RankBars {items} format={fmt0} onpick={shown.by === 'category' ? pick : undefined} />
        <p class="total sum"><span>Total</span><span class="num">{fmt0(bdTotal)}</span></p>
      {:else}<p class="muted pad">No spending here in this period.</p>{/if}
    {:else}<div class="skeleton" style="height:220px"></div>{/if}
  </section>
  </div>
</div>

<style>
  .page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 26px; }
  .col { display: contents; }
  .worth { order: -2; }
  .side { order: -1; }
  .side, .worth, .flow { min-width: 0; }
  .worth h2 { font-size: var(--fs-s); font-weight: 400; padding-top: 6px; }
  .hero { font-size: var(--fs-hero); font-weight: 600; line-height: 1.12; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .sub { font-size: var(--fs-s); color: var(--text-2); margin: 2px 0 6px; }
  .small { font-size: var(--fs-xs); margin-top: 6px; }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1.5px solid var(--rule); }
  .sums { width: 100%; border-collapse: collapse; border-top: 1.5px solid var(--rule); }
  .sums caption { text-align: left; font-weight: 600; padding: 0 0 8px; }
  .sums th { text-align: left; font-weight: inherit; }
  .sums td { text-align: right; }
  .sums th, .sums td { padding: 9px 0; border-bottom: 1px solid var(--border); }
  .sums .total th, .sums .total td { border-bottom: 3px double var(--rule); border-top: 1px solid var(--rule); font-size: var(--fs-l); }
  .sums small { font-size: var(--fs-xs); font-weight: 400; }
  .links { display: grid; margin-top: 18px; }
  .links a { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; padding: 11px 0; border-bottom: 1px solid var(--border); text-decoration: none; }
  .links a:first-child { border-top: 1px solid var(--border); }
  .links a:hover span { text-decoration: underline; }
  .links span { font-weight: 600; white-space: nowrap; }
  .links small { color: var(--text-3); font-size: var(--fs-xs); text-align: right; }
  .tools { display: flex; flex-wrap: wrap; gap: 0 20px; align-items: center; margin-top: -4px; }
  .check { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-s); min-height: 40px; margin-left: auto; }
  .crumbs { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: var(--fs-s); padding: 4px 0; }
  .reg { margin-left: auto; }
  .sum { display: flex; justify-content: space-between; padding: 9px 0; margin-top: -1px; }
  .pad { padding: 12px 0; }
  @media (min-width: 960px) {
    .page { grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr); gap: 44px; align-items: start; }
    .col { display: grid; grid-template-columns: minmax(0, 1fr); gap: 30px; }
  }
</style>

<script lang="ts">
  // Multi-period balance table (hledger balance -W/-M/-Q/-Y), like PocketLedger's Table tab.
  import type { Interval, PeriodicReport } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../../state/app.svelte';
  import { href } from '../../state/router.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import { columnLabel, startWithData } from '../../lib/periods';
  import Money from '../../components/Money.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';
  import { exportCsv } from '../../lib/export';

  const GROUPS: [string, string][] = [['X', 'Expenses'], ['R', 'Income'], ['AC', 'Assets'], ['L', 'Liabilities'], ['E', 'Equity'], ['', 'All']];
  let interval = $state<Interval>('monthly');
  let depth = $state(2);
  let more = $state(false);
  let group = $state('X');
  let accumulation = $state<'change' | 'cumulative' | 'historical'>('change');
  /** Rows: account names, or hledger --pivot by payee / a tag. */
  let rows = $state('');
  let tags = $state.raw<string[]>([]);
  $effect(() => {
    const engine = app.view;
    if (!engine) return;
    let on = true;
    void engine.raw(['tags']).then((r) => on && (tags = r.code === 0 ? r.stdout.split('\n').map((t) => t.trim()).filter(Boolean) : []));
    return () => (on = false);
  });
  function currentOpts() {
    const o = f.opts({ period: { interval }, depth, accumulation, query: group ? [`type:${group}`] : [], ...(rows ? { pivot: rows } : {}) });
    // Start where the journal does, so the average is over the months that have anything in them.
    const first = app.stats?.firstDate;
    if (first && o.period?.begin && o.period.begin < first && (!o.period.end || o.period.end > first)) o.period = { ...o.period, begin: startWithData(o.period.begin, first, interval) };
    return o;
  }
  let report = $state.raw<PeriodicReport | null>(null);
  let error = $state.raw<EngineCallError | null>(null);

  /** Whether `report` lists accounts (it can lag behind the menus for a moment). */
  let byAccount = $state(true);
  $effect(() => {
    const engine = app.view;
    const opts = currentOpts();
    if (!engine) return;
    let on = true;
    engine
      .periodicBalance(opts)
      .then((r) => {
        if (!on) return;
        report = r;
        byAccount = !opts.pivot;
        change = opts.accumulation === 'change';
        error = null;
      })
      .catch((e) => {
        if (on) error = e;
      });
    return () => (on = false);
  });
  let change = $state(true);
  /** On a narrow screen the latest months are what people came for. */
  function toLatest(el: HTMLElement) {
    el.scrollLeft = el.scrollWidth;
  }
</script>

<div class="controls">
  {#each GROUPS as [g, l] (g)}<button class="chip" type="button" aria-pressed={group === g} onclick={() => (group = g)}>{l}</button>{/each}
  <button class="chip" type="button" aria-expanded={more} onclick={() => (more = !more)}>Layout</button>
</div>
{#if more}
  <div class="more">
    <label class="field"><span>Rows</span>
      <select class="input" bind:value={rows}>
        <option value="">Accounts</option>
        <option value="payee">Payees</option>
        {#each tags as t (t)}<option value={t}>Tag: {t}</option>{/each}
      </select>
    </label>
    <label class="field"><span>Columns</span>
      <select class="input" bind:value={interval}><option value="weekly">Weeks</option><option value="monthly">Months</option><option value="quarterly">Quarters</option><option value="yearly">Years</option></select>
    </label>
    <label class="field"><span>Detail</span>
      <select class="input" bind:value={depth}>{#each [1, 2, 3, 4, 99] as d (d)}<option value={d}>{d === 1 ? 'Totals only' : d === 99 ? 'Every account' : `${d} levels`}</option>{/each}</select>
    </label>
    <label class="field"><span>Show</span>
      <select class="input" bind:value={accumulation}>
        <option value="change">Change in each period</option>
        <option value="cumulative">Running total</option>
        <option value="historical">Balance at the end</option>
      </select>
    </label>
  </div>
{/if}

{#if error}
  <ErrorPanel title="hledger couldn't produce this table" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{:else if !report}
  <div class="card card-pad"><div class="skeleton" style="height:240px"></div></div>
{:else if report.rows.length === 0}
  <p class="card card-pad muted">Nothing to show for this period and filter.</p>
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (a wide table must be scrollable by keyboard) -->
  <div class="scroll" role="region" aria-label="Table" tabindex="0" use:toLatest>
    <table>
      <caption class="sr-only">Balances by {interval} period</caption>
      <thead>
        <tr>
          <th scope="col" class="acct"><span class="sr-only">Name</span></th>
          {#each report.columns as c (c.begin)}<th scope="col">{columnLabel(c.begin, c.end)}</th>{/each}
          {#if change}<th scope="col">Total</th><th scope="col">Average</th>{/if}
        </tr>
      </thead>
      <tbody>
        {#each report.rows as r (r.account)}
          <tr>
            <th scope="row" class="acct" class:nm={byAccount}>{#if byAccount}<a href={href('account', r.account)} title={r.account}>{app.short(r.account)}</a>{:else}{r.account || '(none)'}{/if}</th>
            {#each r.amounts as a, i (i)}<td><Money value={a} zero="–" /></td>{/each}
            {#if change}<td class="strong"><Money value={r.total} zero="–" /></td><td><Money value={r.average} zero="–" /></td>{/if}
          </tr>
        {/each}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" class="acct">Total</th>
          {#each report.totals.amounts as a, i (i)}<td><Money value={a} zero="–" /></td>{/each}
          {#if change}<td><Money value={report.totals.total} /></td><td><Money value={report.totals.average} /></td>{/if}
        </tr>
      </tfoot>
    </table>
  </div>
  <div class="acts"><button class="btn" type="button" onclick={() => exportCsv(['balance', '--flat'], { ...currentOpts(), filters: [f.words, app.bookFilter] }, rows ? `by-${rows}` : 'balances')}>Export CSV</button></div>
{/if}

<style>
  .controls { display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 12px; }
  .more { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: 12px; padding: 2px 0 14px; max-width: 46rem; }
  .scroll { overflow-x: auto; min-width: 0; border-top: 1px solid var(--border-2); }
  table { border-collapse: collapse; min-width: 100%; }
  th, td { padding: 8px 0 8px 18px; text-align: right; white-space: nowrap; border-bottom: 1px solid var(--border); font-weight: 400; }
  thead th { font-size: var(--fs-xs); color: var(--text-3); }
  .acct { text-align: left; position: sticky; left: 0; background: var(--bg); padding-left: 0; min-width: 7rem; max-width: 42vw; white-space: normal; overflow-wrap: break-word; z-index: 1; }
  .acct a { text-decoration: none; }
  .acct a:hover { text-decoration: underline; }
  tfoot th, tfoot td { font-weight: 600; border-top: 1px solid var(--border-2); border-bottom: 3px double var(--border-strong); }
  .strong { font-weight: 600; }
  .acts { padding-top: 16px; }
</style>

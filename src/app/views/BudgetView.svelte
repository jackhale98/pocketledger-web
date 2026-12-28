<script lang="ts">
  // Spending against the goals in periodic (~) rules. Every figure is hledger's own
  // (`balance --budget`); goals on a parent include those of its sub-accounts.
  import type { BudgetReport } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { app } from '../state/app.svelte';
  import { settings, valuationOpts } from '../state/settings.svelte';
  import { href, router } from '../state/router.svelte';
  import { styleOf } from '../lib/primary';
  import { budgetLines, budgetTotals, carryFrom as savedCarry, elapsed as passed, monthBegin as first, setCarryFrom } from '../lib/budget';
  import Progress from '../components/Progress.svelte';
  import Symbol from '../components/Symbol.svelte';
  import Icon from '../components/Icon.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import BarChart from '../components/charts/BarChart.svelte';
  import { exportCsv } from '../lib/export';
  import { columnLabel, monthName, taxYear } from '../lib/periods';
  import { todayISO } from '../lib/amounts';
  import { chartCommodity, fmtIn, numberIn } from '../lib/primary';
  import ErrorPanel from '../components/ErrorPanel.svelte';

  const today = todayISO();
  let by = $state<'month' | 'year'>('month');
  let offset = $state(0); // months or years from now
  let error = $state.raw<EngineCallError | null>(null);

  const span = $derived.by(() => {
    if (by === 'year') {
      const r = taxYear(today, -offset);
      const label = r.begin.endsWith('-01-01') ? r.begin.slice(0, 4) : `${monthName(r.begin)} to ${monthName(first(Number(r.end.slice(0, 4)), Number(r.end.slice(5, 7)) - (r.end.endsWith('-01') ? 2 : 1)))}`;
      return { ...r, label };
    }
    const [y, m] = today.split('-').map(Number) as [number, number];
    const begin = first(y, m - 1 + offset);
    return { begin, end: first(y, m + offset), label: monthName(begin) };
  });
  const elapsed = $derived(passed(span, today));

  // Carry over: what earlier months left (or overspent) since a chosen month.
  let carryFrom = $state('');
  $effect(() => {
    carryFrom = savedCarry(app.vault?.id ?? '');
  });
  function setCarry(from: string) {
    carryFrom = from;
    setCarryFrom(app.vault?.id ?? '', from);
  }
  const carry = $derived(by === 'month' && !!carryFrom && `${carryFrom}-01` < span.begin);

  type Loaded = { spend: BudgetReport; income: BudgetReport; before: BudgetReport | null };
  let data = $state.raw<Loaded | null>(null);
  $effect(() => {
    const engine = app.view;
    const { begin, end } = span;
    const val = valuationOpts(settings.v, { gain: false });
    const interval = by === 'year' ? ('yearly' as const) : ('monthly' as const);
    const from = carry ? `${carryFrom}-01` : '';
    if (!engine) return;
    let on = true;
    // A tax year isn't one of hledger's intervals, so a year is a single column made of its own dates.
    const period = by === 'year' && !begin.endsWith('-01-01') ? { begin, end } : { begin, end, interval };
    Promise.all([
      engine.budget({ query: ['type:X'], period, ...val }),
      engine.budget({ query: ['type:R'], period, ...val }),
      from ? engine.budget({ query: ['type:X'], period: { begin: from, end: begin }, ...val }) : null,
    ])
      .then(([spend, income, before]) => {
        if (!on) return;
        data = { spend, income, before };
        error = null;
      })
      .catch((e) => {
        if (on) error = e;
      });
    return () => (on = false);
  });

  // Budget vs actual over the six months ending with the shown month.
  let history = $state.raw<BudgetReport | null>(null);
  const histCommodity = $derived(app.revision ? chartCommodity() : '');
  $effect(() => {
    const engine = app.view;
    const { end } = span;
    const c = histCommodity;
    if (!engine || !c || by === 'year') {
      history = null;
      return;
    }
    let on = true;
    const [y, m] = end.split('-').map(Number) as [number, number];
    engine
      .budget({ query: ['type:X'], period: { begin: first(y, m - 7), end, interval: 'monthly' }, valueIn: c })
      .then((r) => on && (history = r))
      .catch(() => on && (history = null));
    return () => (on = false);
  });
  const histFmt = $derived(fmtIn(histCommodity, 0));
  const histBudget = $derived(history ? history.totals.cells.map((cl) => numberIn(cl.budget ?? [], histCommodity)) : []);
  const histActual = $derived(history ? history.totals.cells.map((cl) => numberIn(cl.actual, histCommodity)) : []);

  type D = ReturnType<typeof dec>;
  const spending = $derived(data ? budgetLines(data.spend, 1, carry ? data.before : null) : []);
  const earning = $derived(data ? budgetLines(data.income, -1, null) : []);
  const totals = $derived(budgetTotals(data?.spend ?? null, carry ? (data?.before ?? null) : null, spending));
  const f = (c: string, v: D) => formatAmount({ commodity: c, quantity: v.toString(), style: styleOf(c) });
  const csv = () => exportCsv(['balance', '--budget', '--flat'], { period: { begin: span.begin, end: span.end, interval: by === 'year' ? 'yearly' : 'monthly' }, filters: [app.bookFilter, app.closing], ...valuationOpts(settings.v, { gain: false }) }, `budget-${span.begin.slice(0, 7)}`);
</script>

<div class="controls">
  <button class="chip" type="button" aria-pressed={by === 'month'} onclick={() => { by = 'month'; offset = 0; }}>Month</button>
  <button class="chip" type="button" aria-pressed={by === 'year'} onclick={() => { by = 'year'; offset = 0; }}>Year</button>
  <BookSelect />
</div>
<div class="when">
  <button class="icon-btn" type="button" onclick={() => offset--} aria-label="Previous {by}"><Icon name="chevron-left" /></button>
  <h2 aria-live="polite">{span.label}</h2>
  <button class="icon-btn" type="button" onclick={() => offset++} aria-label="Next {by}"><Icon name="chevron-right" /></button>
  {#if offset !== 0}<button class="link" type="button" onclick={() => (offset = 0)}>Now</button>{/if}
</div>

{#if error}
  <ErrorPanel title="hledger couldn't produce the budget report" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{:else if !data}
  <div class="panel"><div class="skeleton" style="height:200px"></div></div>
{:else if !spending.length && !earning.length}
  <div class="panel empty">
    <h3>No goals for {span.label}</h3>
    <p>A goal is a recurring rule in your journal, for example:</p>
    <pre>~ monthly
    expenses:groceries   $500
    expenses:dining      $200
    assets:checking</pre>
    <p class="muted small">Yearly costs work the same way with <code>~ yearly</code>; look at them under Year.</p>
    <a class="btn primary" href={href('recurring')}>Set a goal</a>
  </div>
{:else}
  {#each totals as t (t.c)}
    <section class="panel summary" aria-label="Budget summary">
      <p class="muted">{t.left.isNegative() ? 'Over budget by' : 'Left to spend'}</p>
      <p class="big num" class:neg={t.left.isNegative()}>{f(t.c, t.left.abs())}</p>
      <Progress pct={t.pct} label="Spent of total budget" passed={elapsed} />
      <p class="small muted num">{f(t.c, t.actual)} spent of {f(t.c, t.goal)}{#if !t.carried.isZero()}, {t.carried.isNegative() ? 'less' : 'plus'} {f(t.c, t.carried.abs())} carried over{/if}{#if t.loose.greaterThan(0)}. {f(t.c, t.loose)} of it has no goal{/if}</p>
    </section>
  {/each}

  {#if spending.length}
    <section class="panel" aria-labelledby="exp-h">
      <h3 id="exp-h" class="list-h">Spending goals</h3>
      {#each spending as l (l.account + l.commodity)}
        <button class="line" type="button" style:--level={l.level} onclick={() => router.go('account', l.account)}>
          <Symbol sym={app.symbol(l.account)} size={36} />
          <span class="lb">
          <span class="name nm" title={l.account}>{app.short(l.account)}</span>
          <span class="left num" class:neg={l.left.isNegative()}>{f(l.commodity, l.left.abs())} {l.left.isNegative() ? 'over' : 'left'}</span>
          <Progress pct={l.pct} label="{l.account}: {Math.round(l.pct)}% of budget" passed={elapsed} />
          <span class="small muted num of">{f(l.commodity, l.actual)} of {f(l.commodity, l.goal)}{#if !l.carried.isZero()}, {l.carried.isNegative() ? 'less' : 'plus'} {f(l.commodity, l.carried.abs())} carried over{/if}</span>
          </span>
        </button>
      {/each}
    </section>
  {/if}

  {#if earning.length}
    <section class="panel" aria-labelledby="inc-h">
      <h3 id="inc-h" class="list-h">Income goals</h3>
      {#each earning as l (l.account + l.commodity)}
        <button class="line" type="button" style:--level={l.level} onclick={() => router.go('account', l.account)}>
          <Symbol sym={app.symbol(l.account)} size={36} />
          <span class="lb">
          <span class="name nm" title={l.account}>{app.short(l.account)}</span>
          <span class="left num" class:pos={l.pct >= 100}>{f(l.commodity, l.actual)}</span>
          <Progress pct={l.pct} label="{l.account}: {Math.round(l.pct)}% of goal" passed={elapsed} good />
          <span class="small muted num of">of {f(l.commodity, l.goal)}</span>
          </span>
        </button>
      {/each}
    </section>
  {/if}

  <section class="panel foot">
    {#if by === 'month'}
      <label class="check"><input type="checkbox" checked={!!carryFrom} onchange={(e) => setCarry((e.currentTarget as HTMLInputElement).checked ? `${taxYear(today).begin.slice(0, 7)}` : '')} /> Carry over what is left from month to month</label>
      {#if carryFrom}<label class="since">since <input class="input" type="month" value={carryFrom} max={today.slice(0, 7)} onchange={(e) => { const v = (e.currentTarget as HTMLInputElement).value; if (v) setCarry(v); }} /></label>{/if}
    {/if}
    <div class="acts"><a class="link" href={href('recurring')}>Change goals</a><button class="link" type="button" onclick={csv}>Export CSV</button></div>
  </section>

  {#if history && histBudget.some((v) => v > 0)}
    <section class="panel hist" aria-labelledby="hist-h">
      <h3 id="hist-h" class="list-h">The last six months</h3>
      <BarChart
        title="Spending budget and actual by month"
        labels={history.columns.map((c) => columnLabel(c.begin, c.end))}
        series={[
          { name: 'Goal', color: 'var(--chart-other)', values: histBudget },
          { name: 'Spent', color: 'var(--line)', values: histActual },
        ]}
        format={histFmt}
        prefix={histCommodity.length === 1 ? histCommodity : ''}
      />
    </section>
  {/if}
{/if}

<style>
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .when { display: flex; align-items: center; gap: 2px; margin: 4px 0 6px -10px; }
  .when h2 { overflow-wrap: anywhere; min-width: 0; }
  .when .link { margin-left: 10px; }
  .panel + .panel { margin-top: 12px; }
  .summary { display: grid; gap: 4px; }
  .big { font-size: var(--fs-hero); line-height: 1.1; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .list-h { font-size: var(--fs); padding: 0 0 4px; }
  .line {
    width: 100%; display: flex; align-items: flex-start; gap: 12px;
    padding: 12px 0 10px calc(var(--level, 0) * 16px); border: 0; background: none; text-align: left;
  }
  .line + .line { border-top: 1px solid var(--border); }
  .line:hover .name { text-decoration: underline; }
  .lb { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 3px 14px; }
  .name { flex: 1 1 auto; overflow-wrap: anywhere; min-width: 0; font-weight: 600; }
  .left { margin-left: auto; font-weight: 600; }
  .of { flex: 1 1 100%; }
  .small { font-size: var(--fs-s); }
  .empty { display: grid; gap: 10px; justify-items: start; }
  .empty pre { background: var(--page); border-radius: var(--radius); padding: 12px; margin: 0; font-size: var(--fs-s); max-width: 100%; overflow-x: auto; }
  .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
  .check { display: inline-flex; align-items: center; gap: 10px; font-size: var(--fs-s); min-height: var(--tap); }
  .since { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-s); }
  .since .input { width: auto; --h: 38px; padding-inline: 8px; }
  .acts { display: flex; gap: 20px; margin-left: auto; }
  .hist { min-width: 0; }
  @media (min-width: 960px) { .panel { max-width: 52rem; padding: 18px 20px; --gutter: 20px; } }
</style>

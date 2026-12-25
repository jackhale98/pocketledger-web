<script lang="ts">
  // Spending against the goals in periodic (~) rules. Every figure is hledger's own
  // (`balance --budget`); goals on a parent include those of its sub-accounts.
  import type { BudgetReport } from '$lib/contracts/engine';
  import type { MixedAmount } from '$lib/contracts/amount';
  import { EngineCallError } from '$lib/engine/client';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { app } from '../state/app.svelte';
  import { settings, valuationOpts } from '../state/settings.svelte';
  import { href, router } from '../state/router.svelte';
  import { styleOf } from '../lib/primary';
  import Icon from '../components/Icon.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import BarChart from '../components/charts/BarChart.svelte';
  import { exportCsv } from '../lib/export';
  import { columnLabel, monthName, taxYear } from '../lib/periods';
  import { todayISO } from '../lib/amounts';
  import { chartCommodity, fmtIn, numberIn } from '../lib/primary';
  import ErrorPanel from '../components/ErrorPanel.svelte';

  const today = todayISO();
  const first = (y: number, m: number) => {
    const d = new Date(Date.UTC(y, m, 1));
    return d.toISOString().slice(0, 10);
  };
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
  /** How much of the period has passed, 0 to 1. */
  const elapsed = $derived.by(() => {
    const [b, e, t] = [span.begin, span.end, today].map((d) => Date.parse(d)) as [number, number, number];
    return Math.min(1, Math.max(0, (t + 86400000 - b) / (e - b)));
  });

  // Carry over: what earlier months left (or overspent) since a chosen month.
  const carryKey = $derived(`pl:budget-carry:${app.vault?.id ?? ''}`);
  let carryFrom = $state('');
  $effect(() => {
    try {
      carryFrom = localStorage.getItem(carryKey) ?? '';
    } catch {
      carryFrom = '';
    }
  });
  function setCarry(from: string) {
    carryFrom = from;
    try {
      localStorage.setItem(carryKey, from);
    } catch {
      /* this visit only */
    }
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
  const q = (ma: MixedAmount | null | undefined, c: string) => dec(ma?.find((a) => a.commodity === c)?.quantity ?? '0');
  interface Line {
    account: string;
    commodity: string;
    goal: D;
    actual: D;
    /** Left over (or overspent) from earlier months. */
    carried: D;
    left: D;
    pct: number;
    /** Shown under the nearest parent that has its own goal. */
    level: number;
  }
  const pctOf = (a: D, b: D) => (b.isZero() || b.isNegative() ? (a.isZero() ? 0 : 999) : a.div(b).times(100).toNumber());

  function linesOf(r: BudgetReport, sign: 1 | -1, before: BudgetReport | null): Line[] {
    const rows = r.rows.filter((x) => x.account !== '<unbudgeted>' && x.cells[0]?.budget?.length);
    const isUnder = (a: string, b: string) => a.startsWith(b + ':');
    const out: Line[] = [];
    for (const row of rows)
      for (const b of row.cells[0]!.budget!) {
        const c = b.commodity;
        const children = rows.filter((x) => isUnder(x.account, row.account));
        const direct = children.filter((x) => !children.some((y) => y !== x && isUnder(x.account, y.account)));
        // hledger adds a parent row for every group; it is a goal of its own only if it asks for more than its parts.
        const own = q(row.cells[0]!.budget, c).minus(direct.reduce((s, x) => s.plus(q(x.cells[0]!.budget, c)), dec(0)));
        if (children.length && own.isZero()) continue;
        const goal = q(row.cells[0]!.budget, c).times(sign);
        const actual = q(row.cells[0]!.actual, c).times(sign);
        const past = before?.rows.find((x) => x.account === row.account)?.cells[0];
        const carried = past ? q(past.budget, c).minus(q(past.actual, c)) : dec(0);
        const have = goal.plus(carried);
        out.push({ account: row.account, commodity: c, goal, actual, carried, left: have.minus(actual), pct: pctOf(actual, have), level: out.filter((l) => l.commodity === c && isUnder(row.account, l.account)).length });
      }
    return out;
  }
  const spending = $derived(data ? linesOf(data.spend, 1, carry ? data.before : null) : []);
  const earning = $derived(data ? linesOf(data.income, -1, null) : []);
  /** hledger's grand total for spending; what has no goal is in it too. */
  const totals = $derived.by(() => {
    const cell = data?.spend.totals.cells[0];
    return (cell?.budget ?? []).map(({ commodity: c }) => {
      const past = carry ? data!.before?.totals.cells[0] : undefined;
      const carried = past ? q(past.budget, c).minus(q(past.actual, c)) : dec(0);
      const goal = q(cell!.budget, c);
      const actual = q(cell!.actual, c);
      const covered = spending.filter((l) => l.level === 0 && l.commodity === c).reduce((s, l) => s.plus(l.actual), dec(0));
      return { c, goal, actual, carried, left: goal.plus(carried).minus(actual), pct: pctOf(actual, goal.plus(carried)), loose: actual.minus(covered) };
    });
  });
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
  <div class="card card-pad"><div class="skeleton" style="height:200px"></div></div>
{:else if !spending.length && !earning.length}
  <div class="card card-pad empty">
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
    <section class="summary" aria-label="Budget summary">
      <p class="muted">{t.left.isNegative() ? 'Over budget by' : 'Left to spend'}</p>
      <p class="big num" class:neg={t.left.isNegative()}>{f(t.c, t.left.abs())}</p>
      {@render bar(t.pct, 'Spent of total budget')}
      <p class="small muted num">{f(t.c, t.actual)} spent of {f(t.c, t.goal)}{#if !t.carried.isZero()}, {t.carried.isNegative() ? 'less' : 'plus'} {f(t.c, t.carried.abs())} carried over{/if}{#if t.loose.greaterThan(0)}. {f(t.c, t.loose)} of it has no goal{/if}</p>
    </section>
  {/each}

  {#if spending.length}
    <section aria-labelledby="exp-h">
      <h3 id="exp-h" class="list-h">Spending goals</h3>
      {#each spending as l (l.account + l.commodity)}
        <button class="line" type="button" style:--level={l.level} onclick={() => router.go('account', l.account)}>
          <span class="name" title={l.account}>{app.short(l.account)}</span>
          <span class="left num" class:neg={l.left.isNegative()}>{f(l.commodity, l.left.abs())} {l.left.isNegative() ? 'over' : 'left'}</span>
          {@render bar(l.pct, `${l.account}: ${Math.round(l.pct)}% of budget`)}
          <span class="small muted num of">{f(l.commodity, l.actual)} of {f(l.commodity, l.goal)}{#if !l.carried.isZero()}, {l.carried.isNegative() ? 'less' : 'plus'} {f(l.commodity, l.carried.abs())} carried over{/if}</span>
        </button>
      {/each}
    </section>
  {/if}

  {#if earning.length}
    <section aria-labelledby="inc-h">
      <h3 id="inc-h" class="list-h">Income goals</h3>
      {#each earning as l (l.account + l.commodity)}
        <button class="line" type="button" style:--level={l.level} onclick={() => router.go('account', l.account)}>
          <span class="name" title={l.account}>{app.short(l.account)}</span>
          <span class="left num" class:pos={l.pct >= 100}>{f(l.commodity, l.actual)}</span>
          {@render bar(l.pct, `${l.account}: ${Math.round(l.pct)}% of goal`, true)}
          <span class="small muted num of">of {f(l.commodity, l.goal)}</span>
        </button>
      {/each}
    </section>
  {/if}

  <section class="foot">
    {#if by === 'month'}
      <label class="check"><input type="checkbox" checked={!!carryFrom} onchange={(e) => setCarry((e.currentTarget as HTMLInputElement).checked ? `${taxYear(today).begin.slice(0, 7)}` : '')} /> Carry over what is left from month to month</label>
      {#if carryFrom}<label class="since">since <input class="input" type="month" value={carryFrom} max={today.slice(0, 7)} onchange={(e) => { const v = (e.currentTarget as HTMLInputElement).value; if (v) setCarry(v); }} /></label>{/if}
    {/if}
    <div class="acts"><a class="link" href={href('recurring')}>Change goals</a><button class="link" type="button" onclick={csv}>Export CSV</button></div>
  </section>

  {#if history && histBudget.some((v) => v > 0)}
    <section class="hist" aria-labelledby="hist-h">
      <h3 id="hist-h" class="list-h">The last six months</h3>
      <BarChart
        title="Spending budget and actual by month"
        labels={history.columns.map((c) => columnLabel(c.begin, c.end))}
        series={[
          { name: 'Goal', color: 'var(--chart-other)', values: histBudget },
          { name: 'Spent', color: 'var(--text)', values: histActual },
        ]}
        format={histFmt}
        prefix={histCommodity.length === 1 ? histCommodity : ''}
      />
    </section>
  {/if}
{/if}

{#snippet bar(pct: number, label: string, good = false)}
  <span class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.min(100, Math.max(0, Math.round(pct)))} aria-label={label}>
    <span class="fill" class:over={pct > 100 && !good} style:width="{Math.min(100, Math.max(0, pct))}%"></span>
    {#if elapsed > 0 && elapsed < 1}<span class="today" style:left="{elapsed * 100}%" title="Today"></span>{/if}
  </span>
{/snippet}

<style>
  .controls { display: flex; flex-wrap: wrap; gap: 0 20px; align-items: center; }
  .when { display: flex; align-items: center; gap: 2px; margin-left: -12px; }
  .when h2 { overflow-wrap: anywhere; min-width: 0; }
  .when .link { margin-left: 10px; }
  .summary { padding: 6px 0 16px; display: grid; gap: 6px; }
  .big { font-size: var(--fs-hero); line-height: 1.1; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .list-h { font-size: var(--fs-xs); padding: 12px 0 6px; border-bottom: 1.5px solid var(--rule); }
  .line {
    width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 5px 14px;
    padding: 11px 0 11px calc(var(--level, 0) * 16px); border: 0; border-bottom: 1px solid var(--border); background: none; text-align: left;
  }
  .line:hover { background: var(--surface-2); }
  .name { flex: 1 1 auto; overflow-wrap: anywhere; min-width: 0; }
  .left { margin-left: auto; }
  .track { flex: 0 0 100%; display: block; position: relative; height: 8px; margin: 3px 0; background: var(--surface-3); }
  .fill { position: absolute; inset: 0 auto 0 0; background: var(--text); }
  .fill.over { background: var(--neg); }
  .today { position: absolute; top: -4px; bottom: -4px; width: 4px; margin-left: -2px; background: var(--hi); border: 1px solid var(--text); }
  .of { flex: 1 1 100%; }
  .small { font-size: var(--fs-xs); }
  .empty { display: grid; gap: 10px; justify-items: start; }
  .empty pre { background: var(--surface-2); padding: 12px; margin: 0; font-size: var(--fs-s); max-width: 100%; overflow-x: auto; }
  .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 14px 0; }
  .check { display: inline-flex; align-items: center; gap: 10px; font-size: var(--fs-s); min-height: var(--tap); }
  .since { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-s); }
  .since .input { width: auto; min-height: 38px; height: max(38px, 1.4em + 10px); padding: 0 8px; }
  .acts { display: flex; gap: 20px; margin-left: auto; }
  .hist { min-width: 0; padding-top: 8px; }
</style>

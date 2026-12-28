<script lang="ts">
  // How things stand: what you have, what is left to spend this month, where it went, and what came in last.
  // Every figure is hledger's, asked for the same way as on Reports and Budget, so they always agree.
  import type { BudgetReport, PeriodicReport, Txn } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { app } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { href } from '../state/router.svelte';
  import { settings, valuationOpts } from '../state/settings.svelte';
  import { todayISO } from '../lib/amounts';
  import { budgetLines, budgetTotals, carryFrom, elapsed, monthBegin } from '../lib/budget';
  import { headline } from '../lib/headline';
  import { aboutLine, splitDescription, subline } from '../lib/names';
  import { columnLabel, monthOnly } from '../lib/periods';
  import { chartCommodity, fmtIn, numberIn, otherCommodities, styleOf } from '../lib/primary';
  import BookSelect from '../components/BookSelect.svelte';
  import EntryRow from '../components/EntryRow.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import Icon from '../components/Icon.svelte';
  import Progress from '../components/Progress.svelte';
  import Symbol from '../components/Symbol.svelte';
  import LineChart from '../components/charts/LineChart.svelte';

  const MONTHS = 6;
  const today = todayISO();
  const [y, m] = today.split('-').map(Number) as [number, number];
  const month = { begin: monthBegin(y, m - 1), end: monthBegin(y, m) };
  const thisMonth = monthOnly(month.begin);
  const daysLeft = Math.round((Date.parse(month.end) - Date.parse(today)) / 86400000) - 1;

  const commodity = $derived(app.revision ? chartCommodity() : '');
  const fmt = $derived(fmtIn(commodity));
  const fmt0 = $derived(fmtIn(commodity, 0));
  let error = $state.raw<EngineCallError | null>(null);

  let worth = $state.raw<{ net: PeriodicReport; owe: PeriodicReport } | null>(null);
  /** This month: spending by category, and what came in. */
  let flow = $state.raw<{ out: PeriodicReport; in: PeriodicReport } | null>(null);
  let budget = $state.raw<{ spend: BudgetReport; before: BudgetReport | null } | null>(null);
  let recent = $state.raw<Txn[] | null>(null);

  /** One level below where spending starts: "expenses:food", or "personal:expenses:food". */
  const depth = $derived.by(() => {
    const names = app.accounts.filter((a) => a.type === 'X').map((a) => a.name);
    const top = Math.min(...names.map((n) => n.split(':').length));
    if (!Number.isFinite(top)) return 2;
    return names.some((n) => n.split(':').length === top && names.some((o) => o.startsWith(n + ':'))) ? top + 1 : Math.max(top, 2);
  });

  $effect(() => {
    const engine = app.view;
    const c = commodity;
    const d = depth;
    if (!engine || !c) return;
    const val = valuationOpts(settings.v, { gain: false });
    const carry = carryFrom(app.vault?.id ?? '');
    const book = app.book;
    let on = true;
    const got = <T,>(set: (v: T) => void) => (v: T) => {
      if (on) set(v);
    };
    const failed = (e: unknown) => {
      if (on) error = e instanceof EngineCallError ? e : new EngineCallError([{ kind: 'internal', message: (e as Error).message }]);
    };
    error = null;
    const months = { valueIn: c, period: { begin: monthBegin(y, m - MONTHS), end: month.end, interval: 'monthly' as const }, accumulation: 'historical' as const, depth: 1 };
    const now = { ...month, interval: 'monthly' as const };
    Promise.all([engine.periodicBalance({ ...months, query: ['type:AL'] }), engine.periodicBalance({ ...months, query: ['type:L'] })])
      .then(got(([net, owe]) => (worth = { net, owe })))
      .catch(failed);
    Promise.all([engine.budget({ query: ['type:X'], period: now, ...val }), carry && `${carry}-01` < month.begin ? engine.budget({ query: ['type:X'], period: { begin: `${carry}-01`, end: month.begin }, ...val }) : null])
      .then(got(([spend, before]) => (budget = { spend, before })))
      .catch(failed);
    Promise.all([engine.periodicBalance({ query: ['type:X'], period: now, valueIn: c, depth: d }), engine.periodicBalance({ query: ['type:R'], period: now, valueIn: c, depth: 1 })])
      .then(got(([out, income]) => (flow = { out, in: income })))
      .catch(failed);
    const newest = (l: Txn[]) => l.filter((t) => t.date <= today).sort((a, b) => (a.date === b.date ? b.index - a.index : a.date < b.date ? 1 : -1)).slice(0, 4);
    if (!book) recent = newest([...app.txns]);
    else engine.transactions({ period: { begin: monthBegin(y, m - 3) } }).then(got((l) => (recent = newest(l)))).catch(failed);
    return () => (on = false);
  });

  // ---- what you have
  const first = $derived(app.stats?.firstDate ?? '');
  const skip = $derived(worth ? Math.max(0, worth.net.columns.findIndex((c) => c.end > first)) : 0);
  const cols = $derived(worth ? worth.net.columns.slice(skip) : []);
  const series = $derived(worth ? worth.net.totals.amounts.slice(skip).map((a) => numberIn(a, commodity)) : []);
  const net = $derived(series[series.length - 1] ?? 0);
  const change = $derived(series.length > 1 ? net - series[series.length - 2]! : null);
  const owe = $derived(worth ? -numberIn(worth.owe.totals.amounts[worth.owe.totals.amounts.length - 1] ?? [], commodity) : 0);
  const hidden = $derived(worth ? otherCommodities(worth.net.totals.amounts.slice(-1), commodity) : []);
  /** Books kept without accounts (income and spending only) have no net worth to speak of. */
  const noAccounts = $derived(!!worth && !hidden.length && series.every((v) => v === 0));

  // ---- this month
  const spent = $derived(flow ? numberIn(flow.out.totals.total, commodity) : 0);
  const came = $derived(flow ? -numberIn(flow.in.totals.total, commodity) : 0);
  const cats = $derived((flow?.out.rows ?? []).map((r) => ({ account: r.account, value: numberIn(r.total, commodity) })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value));
  const TOP = 5;
  const shown = $derived(cats.length === TOP + 1 ? cats : cats.slice(0, TOP));
  const rest = $derived(cats.slice(shown.length));

  // ---- the budget
  const goals = $derived(budget ? budgetLines(budget.spend, 1, budget.before) : []);
  const left = $derived.by(() => {
    const all = budget ? budgetTotals(budget.spend, budget.before, goals) : [];
    return all.find((t) => t.c === commodity) ?? all[0] ?? null;
  });
  const over = $derived(goals.filter((g) => g.left.isNegative()).sort((a, b) => a.left.minus(b.left).toNumber()));
  const money = (c: string, v: ReturnType<typeof dec>, precision?: number) => formatAmount({ commodity: c, quantity: v.toString(), style: styleOf(c) }, precision != null ? { precision } : {});
  const whole = (c: string, v: ReturnType<typeof dec>) => money(c, v, v.isInteger() ? 0 : undefined);

  // ---- the line on a phone
  let w = $state(0);
  const H = 84;
  const pts = $derived.by(() => {
    const lo = Math.min(...series);
    const hi = Math.max(...series);
    return series.map((v, i) => [6 + (series.length < 2 ? 1 : i / (series.length - 1)) * (w - 12), 8 + (1 - (hi === lo ? 0.5 : (v - lo) / (hi - lo))) * (H - 16)] as const);
  });
  const started = $derived((app.stats?.transactions ?? 0) > 0);
  /** Names hledger can't place (not in English) and no types given: it would answer nothing but zeros. */
  const untyped = $derived(started && app.accounts.length > 0 && !app.accounts.some((a) => a.type && 'ACLRX'.includes(a.type)));
  const name = (a: string) => app.short(a);
</script>

{#if !app.revision && app.engineStatus !== 'error'}
  <div class="home" aria-busy="true" aria-label="Loading"><section class="worth"><p class="lab">Net worth</p><p class="big">…</p></section>{#each Array(3) as _, i (i)}<div class="panel"><div class="skeleton" style="height:150px"></div></div>{/each}</div>
{:else if !started}
  <div class="panel start">
    <h2>Nothing here yet</h2>
    <p class="muted">Add what you spent today, or bring in what you have. It is all kept as plain text that hledger can read.</p>
    <div class="btns">
      <button class="btn primary" type="button" onclick={() => editor.openNew()} disabled={app.readOnly}><Icon name="plus" size={18} /> Add your first transaction</button>
      <a class="btn" href={href('import')}>Import from your bank</a>
    </div>
  </div>
{:else}
  {#if error}<ErrorPanel title="hledger couldn't work out these figures" errors={error.errors} />{/if}
  <div class="home">
    {#if untyped}
      <section class="panel left types" aria-labelledby="h-types">
        <h2 id="h-types">Which accounts are which?</h2>
        <p>hledger can't tell which of your accounts hold money and which are spending, so there are no figures to show here. Say it once for each top account, in your journal:</p>
        <pre>{[...new Set(app.accounts.map((a) => a.name.split(':')[0]!))].slice(0, 4).map((a) => `account ${a}  ; type: …`).join('\n')}</pre>
        <p class="muted">A for what you have, L for what you owe, R for income, X for spending, E for opening balances.</p>
        <p><a class="btn" href={href('files')}>Open the journal files</a></p>
      </section>
    {:else}
    <section class="worth" aria-labelledby="h-worth">
      <div class="row1">
        <h2 id="h-worth" class="lab">{noAccounts ? `Spent in ${thisMonth}` : 'Net worth'}</h2>
        <span class="book"><BookSelect /></span>
        <a class="wide" href={href('reports')}>All reports</a>
      </div>
      {#if noAccounts}
        <p class="big num">{flow ? fmt0(spent) : '…'}</p>
        <p class="sub">{flow && came > 0 ? `${fmt0(came)} came in` : ''}</p>
      {:else}
        <p class="big num">{worth ? fmt0(net) : '…'}</p>
        <p class="sub num">{#if change !== null}{#if Math.abs(change) < 0.5}The same as{:else}<strong class:up={change > 0}>{change > 0 ? 'Up' : 'Down'} {fmt0(Math.abs(change))}</strong> since{/if} the end of {monthOnly(cols[cols.length - 2]!.begin)}{:else}&nbsp;{/if}</p>
        {#if series.length > 1}
          <div class="line" bind:clientWidth={w}>
            {#if w > 40}
              <svg class="chart" width={w} height={H} role="img" aria-label="Net worth from {fmt0(series[0]!)} in {monthOnly(cols[0]!.begin)} to {fmt0(net)} now">
                <path d={pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('')} />
                <circle cx={pts[pts.length - 1]![0]} cy={pts[pts.length - 1]![1]} r="5" />
              </svg>
            {/if}
            <p class="ends num"><span>{monthOnly(cols[0]!.begin)}, {fmt0(series[0]!)}</span><span>Today</span></p>
          </div>
          <div class="axis"><LineChart title="Net worth by month" labels={cols.map((c) => columnLabel(c.begin, c.end))} values={series} format={fmt} prefix={commodity.length === 1 ? commodity : ''} height={190} area /></div>
        {/if}
        {#if hidden.length}<p class="note">In {commodity}. No price is known for {hidden.join(', ')}, so {hidden.length === 1 ? 'it is' : 'they are'} not in this figure. <a href={href('reports', 'prices')}>Add a price</a></p>{/if}
      {/if}
    </section>

    <section class="panel left" aria-labelledby="h-left">
      {#if !budget}<div class="skeleton" style="height:130px"></div>
      {:else if left}
        <div class="panel-h"><h2 id="h-left">{left.left.isNegative() ? 'Over budget' : 'Left to spend'}</h2><a href={href('budget')}>Budget</a></div>
        <p class="fig"><span class="mid num" class:neg={left.left.isNegative()}>{money(left.c, left.left.abs())}</span> <span class="muted num">{left.left.isNegative() ? 'over the ' : 'of '}{whole(left.c, left.have)} for {thisMonth}</span></p>
        <Progress pct={left.pct} label="Spent of the budget for {thisMonth}" passed={elapsed(month, today)} />
        <p class="when">{daysLeft === 0 ? 'the last day of the month' : `today, ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} to go`}</p>
        {#if over.length}<p class="overs">{#each over.slice(0, 3) as g (g.account + g.commodity)}<mark class="num"><span class="nm">{name(g.account)}</span> is {money(g.commodity, g.left.abs())} over</mark>{' '}{/each}{#if over.length > 3}<a href={href('budget')}>and {over.length - 3} more</a>{/if}</p>{/if}
      {:else}
        <div class="panel-h"><h2 id="h-left">{noAccounts ? 'Came in' : `Spent in ${thisMonth}`}</h2><a href={href('recurring')}>Set a budget</a></div>
        <p class="fig"><span class="mid num">{flow ? fmt0(noAccounts ? came : spent) : '…'}</span> {#if flow && !noAccounts}<span class="muted num">{came > 0 ? `${fmt0(came)} came in` : 'Nothing came in yet'}</span>{/if}</p>
      {/if}
      {#if worth && !noAccounts && owe !== 0}
        <dl class="have">
          <div><dt>What you have</dt><dd class="num">{fmt0(net + owe)}</dd></div>
          <div><dt>What you owe</dt><dd class="num">{fmt0(owe)}</dd></div>
        </dl>
      {/if}
    </section>

    <section class="panel went" aria-labelledby="h-went">
      <div class="panel-h"><h2 id="h-went">Where it went</h2><a href={href('reports')}><span class="narrow">All reports</span><span class="wide">By category</span></a></div>
      {#if !flow}<div class="skeleton" style="height:200px"></div>
      {:else if !cats.length}<p class="muted">Nothing spent in {thisMonth} yet.</p>
      {:else}
        <ul class="rank">
          {#each shown as c (c.account)}
            {@const s = app.symbol(c.account)}
            <li><a href={href('account', c.account)}>
              <Symbol sym={s} size={36} />
              <span class="what"><span class="nm">{name(c.account)}</span><span class="num val">{fmt0(c.value)}</span><span class="track"><span class="bar hue-{s.hue}" style:width="{Math.max(1.5, (c.value / shown[0]!.value) * 100)}%"></span></span></span>
            </a></li>
          {/each}
        </ul>
        <p class="note num">{fmt0(spent)} in {thisMonth}.{#if rest.length}{' '}{rest.length} smaller categories make up {fmt0(rest.reduce((t, c) => t + c.value, 0))} of it.{/if}</p>
      {/if}
    </section>

    {/if}

    <section class="panel recent" aria-labelledby="h-recent">
      <div class="panel-h"><h2 id="h-recent">Recent</h2><a href={href('transactions')}>All transactions</a></div>
      {#if !recent}<div class="skeleton" style="height:200px"></div>
      {:else if !recent.length}<p class="muted">Nothing in the last three months.</p>
      {:else}
        <ul class="list">
          {#each recent as t (t.index + t.date)}
            {@const h = headline(t, app.isMoney, name)}
            {@const d = splitDescription(t.description)}
            <li><button type="button" onclick={() => editor.show(t)}><EntryRow {t} {h} main={commodity} title={d.payee} sub={(settings.v.fullNames ? subline : aboutLine)(d.note, h.where)} /></button></li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
{/if}

<style>
  .home { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .lab { font-size: var(--fs-s); font-weight: 400; color: var(--on-ink-2); }
  .big { font-size: var(--fs-hero); font-weight: 600; line-height: 1.1; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .sub { font-size: var(--fs-s); color: var(--on-ink-2); }
  .sub strong { color: var(--on-ink); }
  .worth { background: var(--ink); color: var(--on-ink); --focus: var(--hi); margin: -14px calc(-1 * var(--gutter)) 2px; padding: 4px 20px 16px; min-width: 0; }
  .row1 { display: flex; align-items: center; gap: 12px; }
  .row1 h2 { flex: 1; }
  .line { margin-top: 10px; min-width: 0; }
  .line svg { display: block; }
  .line path { fill: none; stroke: var(--on-ink); stroke-width: 2.2; stroke-linejoin: round; stroke-linecap: round; }
  .line circle { fill: var(--hi); }
  .ends { display: flex; justify-content: space-between; gap: 12px; font-size: var(--fs-xs); color: var(--on-ink-2); }
  .worth .note { color: var(--on-ink-2); }
  .worth .note a { color: inherit; }
  .axis, .wide { display: none; }
  .fig { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 10px; font-size: var(--fs-s); }
  .mid { font-size: 2.4rem; font-weight: 600; line-height: 1.15; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .when { text-align: right; font-size: var(--fs-xs); color: var(--text-3); }
  .overs { font-size: var(--fs-s); line-height: 1.7; margin-top: 4px; }
  .overs .nm { display: inline-block; }
  .have { display: none; margin: 0; }
  .note { font-size: var(--fs-s); color: var(--text-3); margin-top: 10px; }
  ul { list-style: none; margin: 0; padding: 0; }
  .rank a { display: flex; align-items: center; gap: 12px; padding: 6px 0; text-decoration: none; }
  .rank a:hover .nm { text-decoration: underline; }
  .what { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; }
  .what .nm { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .val { font-weight: 600; margin-left: auto; }
  .track { flex: 0 0 100%; height: 6px; border-radius: 3px; background: var(--track); }
  .bar { display: block; height: 100%; border-radius: 3px; background: var(--c); }
  .list li + li { border-top: 1px solid var(--border); }
  .list button { width: 100%; padding: 11px 0; border: 0; background: none; text-align: left; }
  .list button:hover :global(.title) { text-decoration: underline; }
  .list li:nth-child(4) { display: none; }
  .start { display: grid; gap: 12px; justify-items: start; padding-block: 22px; }
  .btns { display: flex; flex-wrap: wrap; gap: 10px; }
  .types { display: grid; gap: 10px; }
  .types pre { margin: 0; padding: 12px; background: var(--page); border-radius: var(--radius); font-size: var(--fs-s); overflow-x: auto; }
  /* On the ink, the books menu is white too. */
  .book :global(select) { background-color: var(--ink-2); border-color: transparent; color: var(--on-ink); }
  @media (min-width: 640px) {
    .home { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .worth, .left { grid-column: 1 / -1; }
  }
  @media (min-width: 960px) {
    .home { grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 14px; }
    .home > .panel, .worth { --gutter: 20px; padding: 18px 20px; grid-column: 1 / -1; }
    .worth { margin: 0; background: var(--surface); color: var(--text); --bg: var(--surface); border-radius: var(--r-l); }
    .worth .lab { font-size: var(--fs); font-weight: 600; color: inherit; }
    .worth .sub, .worth .note, .ends { color: var(--text-3); }
    .sub strong { color: inherit; }
    .sub .up { color: var(--pos); }
    .row1 a { color: var(--link); font-size: var(--fs-s); font-weight: 600; }
    .book :global(select) { background-color: var(--surface); border-color: var(--border-2); color: var(--text); }
    .line, .narrow { display: none; }
    .axis { display: block; margin-top: -14px; }
    .wide { display: inline; }
    .have { display: grid; margin-top: auto; padding-top: 14px; }
    .have div { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; }
    .have div:first-child { border-top: 1px solid var(--border); padding-top: 12px; }
    .have dt { font-weight: 400; }
    .have dd { margin: 0; font-weight: 600; }
    .left { display: flex; flex-direction: column; }
    .list li:nth-child(4) { display: list-item; }
  }
  @media (min-width: 1080px) {
    :global(.main-col:not(.beside)) .worth { grid-column: span 7; }
    :global(.main-col:not(.beside)) .home > .left { grid-column: span 5; }
    :global(.main-col:not(.beside)) .home > :is(.went, .recent) { grid-column: span 6; }
  }
</style>

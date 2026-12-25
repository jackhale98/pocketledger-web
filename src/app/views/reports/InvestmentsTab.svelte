<script lang="ts">
  import { shortDate } from '../../lib/periods';
  import { todayISO } from '../../lib/amounts';
  // Investments: holdings (units, cost, market value, unrealized gain, latest price), allocation,
  // value vs cost over time and returns per account. Every number is hledger's (see lib/holdings.ts).
  import type { MixedAmount, PeriodicReport } from '$lib/contracts/engine';
  import type { RoiRow } from '$lib/engine/decode/text';
  import { EngineCallError } from '$lib/engine/client';
  import { formatAmount } from '$lib/engine/decimal';
  import { app } from '../../state/app.svelte';
  import { href } from '../../state/router.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import { columnLabel } from '../../lib/periods';
  import { chartCommodity, fmtIn, numberIn, styleOf } from '../../lib/primary';
  import { allocation, fetchHoldings, fetchReturns, historyQuery, soldWithoutLots, totals, trackLots, type Holding, type LotRow } from '../../lib/holdings';
  import { SaveError } from '../../state/app.svelte';
  import { toasts } from '../../state/toast.svelte';
  import { dec } from '$lib/engine/decimal';
  import type { EngineError } from '$lib/contracts/engine';
  import LineChart from '../../components/charts/LineChart.svelte';
  import RankBars from '../../components/charts/RankBars.svelte';
  import Money from '../../components/Money.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';

  let holdings = $state.raw<Holding[] | null>(null);
  let lots = $state.raw<LotRow[]>([]);
  let sold = $state.raw<string[]>([]);
  let returns = $state.raw<Map<string, RoiRow | { error: string }>>(new Map());
  let error = $state.raw<EngineCallError | null>(null);
  let selected = $state('');
  let allocBy = $state<'commodity' | 'account'>('commodity');
  let value = $state.raw<PeriodicReport | null>(null);
  let cost = $state.raw<PeriodicReport | null>(null);

  const C = $derived(app.revision ? chartCommodity() : '');
  const fmt = $derived(fmtIn(C));
  const fmt0 = $derived(fmtIn(C, 0));
  const units = (h: Holding) => formatAmount({ commodity: h.commodity, quantity: h.units, style: h.style });
  const pct = (p: string | null) => (p == null ? '' : `${p.startsWith('-') ? '' : '+'}${p}%`);
  const tone = (q: string | null) => (q == null || /^-?0*(\.0*)?$/.test(q) ? '' : q.startsWith('-') ? 'neg' : 'pos');
  const keyOf = (h: Holding) => `${h.account}\u0000${h.commodity}`;

  $effect(() => {
    const engine = app.view;
    const c = C;
    const range = f.range;
    const words = f.words;
    const book = app.bookFilter;
    if (!engine || !c) return;
    let stale = false;
    (async () => {
      try {
        const r = await fetchHoldings(engine, { currency: c, filters: [words, book], period: range, markOf: (x) => styleOf(x).decimalMark });
        if (stale) return;
        holdings = r.holdings;
        lots = r.reports.lots ?? [];
        error = null;
        const s = await soldWithoutLots(engine, r.holdings, range.end ? { end: range.end } : {});
        if (stale) return;
        sold = s;
        // Returns are for investments: skip cash accounts (type C, e.g. a foreign-currency
        // wallet), where hledger's IRR is usually unsolvable and not meaningful.
        const cashTypes = new Map(app.accounts.map((x) => [x.name, x.type]));
        const isCash = (acct: string) => {
          for (let n = acct; n; n = n.includes(':') ? n.slice(0, n.lastIndexOf(':')) : '') {
            const t = cashTypes.get(n);
            if (t) return t === 'C';
          }
          return false;
        };
        const accounts = [...new Set(r.holdings.map((h) => h.account))].filter((a) => !isCash(a));
        const ret = await fetchReturns(engine, accounts, c, range);
        if (!stale) returns = ret;
      } catch (e) {
        if (!stale) error = e instanceof EngineCallError ? e : new EngineCallError([{ kind: 'internal', message: (e as Error).message }]);
      }
    })();
    return () => {
      stale = true;
    };
  });

  const current = $derived(holdings?.find((h) => keyOf(h) === selected) ?? null);

  // Value vs cost, monthly: balance -M --historical, once with -X C and once with -B.
  $effect(() => {
    const hs = holdings;
    const c = C;
    const range = f.range;
    const words = f.words;
    const h = current;
    const engine = app.view;
    if (!hs?.length || !engine || !c) return;
    const base = { query: historyQuery(hs, h), filters: [words], period: { ...range, interval: 'monthly' as const }, accumulation: 'historical' as const };
    let stale = false;
    value = null;
    Promise.all([engine.periodicBalance({ ...base, valuation: 'value', valueIn: c }), engine.periodicBalance({ ...base, valuation: 'cost' })])
      .then(([v, k]) => {
        if (stale) return;
        value = v;
        cost = k;
      })
      .catch((e) => !stale && (error = e));
    return () => {
      stale = true;
    };
  });

  const first = $derived(app.stats?.firstDate ?? '');
  const skip = $derived(value ? Math.max(0, value.columns.findIndex((col) => col.end > first)) : 0);
  const cols = $derived((value?.columns ?? []).slice(skip));
  const valueSeries = $derived(value ? value.totals.amounts.slice(skip).map((m) => numberIn(m, C)) : []);
  const costSeries = $derived(cost ? cost.totals.amounts.slice(skip).map((m) => numberIn(m, C)) : []);

  const total = $derived(holdings ? totals(holdings, C) : null);
  const alloc = $derived(holdings ? allocation(holdings, allocBy).map((a) => ({ name: a.name, value: Number(a.value) })) : []);
  const returnRows = $derived([...returns.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  /** Gains already taken, from hledger's lot tracking: per holding, and closed positions in the total. */
  const realisedOf = (h: Holding) => lots.find((l) => l.account === h.account && l.commodity === h.commodity)?.realised ?? null;
  const realised = $derived.by(() => {
    const by = new Map<string, ReturnType<typeof dec>>();
    for (const l of lots) if (l.realised) by.set(l.realised.commodity, (by.get(l.realised.commodity) ?? dec(0)).plus(l.realised.quantity));
    return [...by].map(([commodity, q]) => ({ commodity, quantity: q.toString() }));
  });
  const show = (r: { commodity: string; quantity: string }) => formatAmount({ commodity: r.commodity, quantity: r.quantity, style: styleOf(r.commodity) }, { signed: true });

  let trackErrors = $state<EngineError[]>([]);
  async function track(commodity: string) {
    trackErrors = [];
    const base = app.files;
    try {
      await app.commitFiles(trackLots(base, [app.vault!.rootFile, ...app.engineFiles().filter((x) => x !== app.vault!.rootFile)], commodity), `track ${commodity} by purchase`, { base });
      toasts.show(`hledger now follows each purchase of ${commodity}`, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
    } catch (e) {
      trackErrors = e instanceof SaveError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    }
  }

  // hledger values a report at its last day (the day before the exclusive end), or today.
  const asOf = $derived.by(() => {
    const e = f.range.end;
    if (!e) return 'today';
    const d = new Date(e + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    const last = d.toISOString().slice(0, 10);
    return last >= todayISO() ? 'today' : last;
  });
</script>

<!-- An amount in the valuation currency when hledger's result is entirely in it, else hledger's mixed amount. -->
{#snippet amount(q: string | null, ma: MixedAmount, signed = false)}
  {#if q != null}{formatAmount({ commodity: C, quantity: q, style: styleOf(C) }, { signed })}{:else}<Money value={ma} {signed} />{/if}
{/snippet}

{#if error}
  <ErrorPanel title="hledger couldn't value these investments" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{:else if !holdings}
  <div class="skeleton" style="height:220px"></div>
{:else if holdings.length === 0 && !realised.length}
  <section class="empty" aria-labelledby="inv-empty">
    <h2 id="inv-empty">No investments yet</h2>
    <p>Anything an asset account holds other than {C || 'your main currency'} is listed here: shares, funds, crypto, foreign cash. In a new transaction, choose “Add a price” to say what it cost. In the journal that reads:</p>
    <pre>commodity VTI  ; lots:

2026-01-10 Buy index fund
    assets:brokerage    10 VTI @ $200.00
    assets:checking

P 2026-02-01 VTI $205.00</pre>
    <p class="muted xs"><code>lots:</code> has hledger follow each purchase, so it knows the gain when you sell. <code>P</code> lines are market prices. PocketLedger never downloads them; add them under <a href={href('reports', 'prices')}>Prices</a>.</p>
  </section>
{:else}
  {#if total}
    <section aria-label="Investment totals">
      <p class="muted sm">Worth {asOf === 'today' ? 'today' : `on ${shortDate(asOf)}`}</p>
      <p class="hero num">{@render amount(total.valueIn, total.value)}</p>
      <p class="sm num"><strong class={tone(total.gainIn)}>{@render amount(total.gainIn, total.gain, true)}</strong>{#if total.gainPct}{' '}({pct(total.gainPct)}){/if} on {@render amount(total.costIn, total.cost)} paid{#if realised.length}. <strong>{realised.map(show).join(', ')}</strong> already realised by selling{f.range.begin ? ' in this period' : ''}{/if}</p>
    </section>
  {/if}

  {#if trackErrors.length}<ErrorPanel title="hledger can't follow these purchases yet; nothing was saved" errors={trackErrors} compact />{/if}
  {#each sold as c (c)}
    <p class="note"><span><mark>{c}</mark> was sold for more or less than it cost, and hledger took each sale off the cost at the selling price. So the cost and gain here are off. It can follow each purchase instead.</span> <button class="btn small" type="button" disabled={app.readOnly} onclick={() => track(c)}>Follow purchases of {c}</button></p>
  {/each}

  <section aria-labelledby="hold-h">
    <h2 id="hold-h" class="rule">Holdings</h2>
    <ul class="hold">
      {#each holdings as h (keyOf(h))}
        {@const r = realisedOf(h)}
        <li>
          <span class="name"><strong>{h.commodity}</strong> <a href={href('account', h.account)} title={h.account}>{app.short(h.account)}</a></span>
          <span class="num val">{@render amount(h.valueIn, h.value)}</span>
          <span class="muted num xs">{units(h)}{#if h.price}{' '}at {h.price.price} on {shortDate(h.price.date)}{:else}, no price{/if}</span>
          <span class="num xs"><span class={tone(h.gainIn)}>{@render amount(h.gainIn, h.gain, true)}</span> <span class="muted">{pct(h.gainPct)}</span></span>
          <span class="muted num xs">Cost {@render amount(h.costIn, h.cost)}{#if r && !dec(r.quantity).isZero()}, realised {show(r)}{/if}</span>
        </li>
      {/each}
    </ul>
  </section>

  {#if returnRows.length}
    <section aria-labelledby="ret-h">
      <h2 id="ret-h" class="rule">Yearly returns</h2>
      <table>
        <thead><tr><th scope="col"><span class="sr-only">Account</span></th><th scope="col">Your money</th><th scope="col">Investment</th><th scope="col">Gain</th></tr></thead>
        <tbody>
          {#each returnRows as [acct, r] (acct)}
            <tr>
              <th scope="row"><a href={href('account', acct)} title={acct}>{app.short(acct)}</a></th>
              {#if 'error' in r}<td colspan="3" class="muted xs">{r.error}</td>
              {:else}<td class="num {tone(r.irr)}">{r.irr}</td><td class="num {tone(r.twrYear)}">{r.twrYear}</td><td class="num {tone(r.pnl)}">{r.pnl}</td>{/if}
            </tr>
          {/each}
        </tbody>
      </table>
      <p class="muted xs">“Your money” counts when you paid in (IRR); “Investment” ignores it (TWR). Both by <code>hledger roi</code> for these dates, a year at a time.</p>
    </section>
  {/if}

  {#if holdings.length}
  <div class="grid">
    <section aria-labelledby="alloc-h">
      <h2 id="alloc-h" class="rule">Split</h2>
      <div class="tools">
        <button class="chip" type="button" aria-pressed={allocBy === 'commodity'} onclick={() => (allocBy = 'commodity')}>By holding</button>
        <button class="chip" type="button" aria-pressed={allocBy === 'account'} onclick={() => (allocBy = 'account')}>By account</button>
      </div>
      {#if alloc.length}<RankBars items={alloc.map((a) => ({ ...a, label: allocBy === 'account' ? app.short(a.name) : a.name }))} format={fmt0} />
      {:else}<p class="muted sm">Nothing here has a price in {C} yet. <a href={href('reports', 'prices')}>Add one</a></p>{/if}
    </section>

    <section aria-labelledby="vc-h">
      <h2 id="vc-h" class="rule">Worth and cost by month</h2>
      <label class="sr-only" for="vc-pick">Holding</label>
      <select id="vc-pick" class="input pick" bind:value={selected}>
        <option value="">All holdings</option>
        {#each holdings as h (keyOf(h))}<option value={keyOf(h)}>{h.commodity} in {app.short(h.account)}</option>{/each}
      </select>
      {#if value && cost}
        <LineChart
          title="Market value and cost of {current ? `${current.commodity} in ${current.account}` : 'all holdings'} by month"
          labels={cols.map((col) => columnLabel(col.begin, col.end))}
          values={valueSeries}
          name="Worth"
          compare={{ name: 'Cost', values: costSeries }}
          format={fmt}
          prefix={C.length === 1 ? C : ''}
        />
      {:else}<div class="skeleton" style="height:200px"></div>{/if}
    </section>
  </div>
  {/if}
{/if}

<style>
  section { margin-bottom: 24px; min-width: 0; }
  .hero { font-size: var(--fs-hero); font-weight: 600; line-height: 1.12; letter-spacing: -0.02em; }
  .hero :global(.money), .sm :global(.money) { text-align: left; }
  .sm { font-size: var(--fs-s); }
  .xs { font-size: var(--fs-xs); }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1.5px solid var(--rule); }
  .note { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; font-size: var(--fs-s); border-top: 1px solid var(--border); padding: 10px 0; margin-bottom: 10px; }
  .note span { flex: 1 1 18rem; }
  .hold { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  .hold li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px 14px; padding: 10px 0; border-bottom: 1px solid var(--border); }
  .hold li > :nth-child(even) { text-align: right; }
  .hold li > :last-child { grid-column: 1 / -1; }
  .name { overflow-wrap: anywhere; }
  .name a { color: var(--text-3); margin-left: 6px; }
  .val { font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  th, td { padding: 8px 0 8px 14px; border-bottom: 1px solid var(--border); text-align: right; font-weight: 400; }
  th:first-child { text-align: left; padding-left: 0; overflow-wrap: anywhere; }
  thead th { font-size: var(--fs-xs); color: var(--text-3); }
  .tools { display: flex; gap: 0 20px; flex-wrap: wrap; margin-top: -4px; }
  .pick { width: auto; max-width: 100%; margin-bottom: 8px; }
  .empty { display: grid; gap: 12px; max-width: 40rem; padding-top: 8px; }
  .empty pre { margin: 0; padding: 12px; background: var(--surface-2); font-size: var(--fs-s); max-width: 100%; overflow-x: auto; }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0 44px; align-items: start; }
  @media (min-width: 960px) { .grid { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); } }
</style>

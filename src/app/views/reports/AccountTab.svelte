<script lang="ts">
  // One account in depth: balance over time, change per period, postings and investment returns.
  import type { PeriodicReport, RegisterRow } from '$lib/contracts/engine';
  import type { MixedAmount } from '$lib/contracts/amount';
  import { EngineCallError } from '$lib/engine/client';
  import { accountQuery } from '$lib/engine/args';
  import { decodeRoi, type RoiRow } from '$lib/engine/decode/text';
  import { app } from '../../state/app.svelte';
  import { settings } from '../../state/settings.svelte';
  import { editor } from '../../state/editor.svelte';
  import { href } from '../../state/router.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import { columnLabel, humanDate } from '../../lib/periods';
  import { plainDescription } from '../../lib/names';
  import { chartCommodity, fmtIn, numberIn } from '../../lib/primary';
  import Autocomplete from '../../components/Autocomplete.svelte';
  import LineChart from '../../components/charts/LineChart.svelte';
  import BarChart from '../../components/charts/BarChart.svelte';
  import Money from '../../components/Money.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';

  const names = $derived(app.accounts.map((a) => a.name));
  let input = $state(f.account || '');
  const account = $derived(names.includes(input) ? input : '');
  $effect(() => {
    if (!input && app.accounts.length) input = app.accounts.find((a) => a.type === 'C')?.name ?? app.accounts[0]!.name;
  });
  $effect(() => {
    if (account && account !== f.account) {
      f.account = account;
      f.save();
    }
  });

  let balance = $state.raw<PeriodicReport | null>(null);
  let change = $state.raw<PeriodicReport | null>(null);
  let rows = $state.raw<RegisterRow[] | null>(null);
  let native = $state.raw<MixedAmount>([]);
  let roi = $state.raw<RoiRow | null>(null);
  let roiError = $state('');
  let pnl = $state('type:RX');
  let error = $state.raw<EngineCallError | null>(null);
  let limit = $state(60);

  const commodity = $derived(app.revision ? chartCommodity() : '');
  const fmt = $derived(fmtIn(commodity));

  $effect(() => {
    const engine = app.view;
    const acct = account;
    const c = commodity;
    const interval = f.chartInterval;
    const range = f.range;
    const filters = [f.words];
    const opts = f.opts();
    if (!engine || !acct || !c) return;
    let on = true;
    const q = { query: [accountQuery(acct)], filters, depth: 1 };
    rows = null;
    limit = 60;
    Promise.all([
      engine.periodicBalance({ ...q, period: { ...range, interval }, accumulation: 'historical', valueIn: c }),
      engine.periodicBalance({ ...q, period: { ...range, interval }, valueIn: c }),
      engine.balance({ ...q, period: range, accumulation: 'historical' }),
      engine.register(acct, opts),
    ])
      .then(([b, ch, nb, reg]) => {
        if (!on) return;
        balance = b;
        change = ch;
        native = nb.total;
        rows = reg.reverse();
        error = null;
      })
      .catch((e) => {
        if (on) error = e instanceof EngineCallError ? e : new EngineCallError([{ kind: 'internal', message: (e as Error).message }]);
      });
    return () => (on = false);
  });

  /** Returns only make sense for accounts holding something whose price moves (a security, a foreign currency). */
  const holdsUnits = $derived(native.some((a) => a.commodity !== commodity && Number(a.quantity) !== 0));

  $effect(() => {
    const acct = account;
    const c = commodity;
    const p = pnl.trim();
    const range = f.range;
    if (!holdsUnits || !app.engine || !acct) {
      roi = null;
      return;
    }
    const args = ['roi', '--inv', accountQuery(acct), ...(p ? ['--pnl', p] : []), `--value=end,${c}`, '--infer-market-prices'];
    if (range.begin) args.push('-b', range.begin);
    if (range.end) args.push('-e', range.end);
    let on = true;
    void app.engine.raw(args).then((r) => {
      if (!on) return;
      if (r.code !== 0) {
        roi = null;
        roiError = r.stderr.replace(/^hledger: Error: /, '').split('\n')[0] ?? 'roi failed';
      } else {
        const all = decodeRoi(r.stdout);
        roi = all[all.length - 1] ?? null;
        roiError = '';
      }
    });
    return () => (on = false);
  });

  // Skip periods that end before the journal's first transaction.
  const firstDate = $derived(app.stats?.firstDate ?? '');
  const skip = $derived(balance ? Math.max(0, balance.columns.findIndex((c) => c.end > firstDate)) : 0);
  const balCols = $derived((balance?.columns ?? []).slice(skip));
  const balVals = $derived(balance ? balance.totals.amounts.slice(skip).map((m) => numberIn(m, commodity)) : []);
  const chgCols = $derived((change?.columns ?? []).slice(skip));
  const chgVals = $derived(change ? change.totals.amounts.slice(skip).map((m) => numberIn(m, commodity)) : []);
  const tone = (s: string) => (s.trim().startsWith('-') ? 'neg' : 'pos');

  async function open(r: RegisterRow) {
    const t = await app.findTxn(r.txnIndex, r.date);
    if (t) editor.show(t);
  }
</script>

<div class="pick">
  <label class="sr-only" for="acct-pick">Account</label>
  <Autocomplete id="acct-pick" label="Account" bind:value={input} options={names} placeholder="Choose an account" />
</div>

{#if !account}
  <p class="muted">Choose an account.</p>
{:else if error}
  <ErrorPanel title="hledger couldn't read this account" errors={error.errors} />
{:else}
  <section>
    <p class="muted sm">Balance</p>
    <p class="hero num"><Money value={native} /></p>
    <p class="sm">{#if holdsUnits && balVals.length}Worth {fmt(balVals[balVals.length - 1] ?? 0)}. {/if}<a href={href('account', account)}>Every entry</a></p>
    {#if balance}
      <LineChart title="Balance of {account}" labels={balCols.map((c) => columnLabel(c.begin, c.end))} values={balVals} format={fmt} prefix={commodity.length === 1 ? commodity : ''} />
    {:else}<div class="skeleton" style="height:200px"></div>{/if}
    {#if settings.v.valuation === 'cost' || settings.v.valuation === 'gain'}<p class="muted xs">Charts show market value in {commodity}, whatever Amounts is set to.</p>{/if}
  </section>

  {#if roi}
    <section aria-labelledby="roi-h">
      <h2 id="roi-h" class="rule">Return</h2>
      <table>
        <tbody>
          <tr><th scope="row">Yearly return on your money <small>IRR</small></th><td class="num {tone(roi.irr)}">{roi.irr}</td></tr>
          <tr><th scope="row">Yearly return of the investment <small>TWR</small></th><td class="num {tone(roi.twrYear)}">{roi.twrYear}</td></tr>
          <tr><th scope="row">Worth at the start</th><td class="num">{roi.valueBegin}</td></tr>
          <tr><th scope="row">Put in, less taken out</th><td class="num">{roi.cashflow}</td></tr>
          <tr><th scope="row">Gain</th><td class="num {tone(roi.pnl)}">{roi.pnl}</td></tr>
        </tbody>
        <tfoot><tr class="total"><th scope="row">Worth at the end</th><td class="num">{roi.valueEnd}</td></tr></tfoot>
      </table>
      <details>
        <summary>How this is worked out</summary>
        <p class="muted xs">By <code>hledger roi</code>, {roi.begin} to {roi.end}, valued at the end in {commodity}. Gains and fees are found by this query:</p>
        <label class="field"><span class="sr-only">Gains and fees query</span><input class="input mono" bind:value={pnl} /></label>
      </details>
    </section>
  {:else if holdsUnits && roiError}
    <p class="muted xs">No return: {roiError}</p>
  {/if}

  <section aria-labelledby="chg-h">
    <h2 id="chg-h" class="rule">Change in each period</h2>
    {#if change}
      <BarChart title="Change in {account} per period" labels={chgCols.map((c) => columnLabel(c.begin, c.end))} series={[{ name: 'Change', color: 'var(--text)', values: chgVals }]} format={fmt} prefix={commodity.length === 1 ? commodity : ''} />
    {:else}<div class="skeleton" style="height:220px"></div>{/if}
  </section>

  <section aria-labelledby="post-h">
    <h2 id="post-h" class="rule">Entries {#if rows}<span class="muted">{rows.length}</span>{/if}</h2>
    {#if !rows}<div class="skeleton" style="height:120px"></div>
    {:else if rows.length === 0}<p class="muted sm">Nothing in this period.</p>
    {:else}
      <ul>
        {#each rows.slice(0, limit) as r, i (i)}
          <li>
            <button type="button" onclick={() => open(r)} disabled={!r.txnIndex}>
              <span class="desc">{plainDescription(r.description)}<small class="muted">{humanDate(r.date)}{#if r.posting.account !== account}, {app.short(r.posting.account)}{/if}</small></span>
              <span class="a"><Money value={r.posting.amount} color /><small class="muted"><Money value={r.balance} /></small></span>
            </button>
          </li>
        {/each}
      </ul>
      {#if rows.length > limit}<button class="btn" type="button" onclick={() => (limit += 200)}>Show more</button>{/if}
    {/if}
  </section>
{/if}

<style>
  .pick { max-width: 30rem; margin-bottom: 10px; }
  section { margin-bottom: 24px; min-width: 0; }
  .hero { font-size: var(--fs-hero); font-weight: 600; line-height: 1.12; letter-spacing: -0.02em; }
  .hero :global(.money) { text-align: left; }
  .sm { font-size: var(--fs-s); }
  .xs, small { font-size: var(--fs-xs); }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1px solid var(--border-2); }
  table { width: 100%; max-width: 34rem; border-collapse: collapse; }
  th { text-align: left; font-weight: inherit; }
  td { text-align: right; padding-left: 14px; }
  th, td { padding-block: 8px; border-bottom: 1px solid var(--border); }
  .total th, .total td { border-bottom: 3px double var(--border-strong); border-top: 1px solid var(--border-2); }
  details { max-width: 34rem; padding-top: 6px; }
  summary { cursor: pointer; font-size: var(--fs-s); min-height: 36px; padding: 6px 0; }
  ul { list-style: none; margin: 0 0 14px; padding: 0; border-top: 1px solid var(--border); }
  li { border-bottom: 1px solid var(--border); }
  li button { width: 100%; display: flex; justify-content: space-between; gap: 14px; padding: 9px 0; border: 0; background: none; text-align: left; }
  li button:hover:not(:disabled) { background: var(--surface-2); }
  .desc { display: grid; min-width: 0; overflow-wrap: anywhere; }
  .a { display: grid; justify-items: end; }
</style>

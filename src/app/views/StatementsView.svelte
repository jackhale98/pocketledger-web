<script lang="ts">
  import type { Interval, StatementReport } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../state/app.svelte';
  import { settings, valuationOpts } from '../state/settings.svelte';
  import { href, router } from '../state/router.svelte';
  import { presetRange, rangeOptions, columnLabel, type PresetId } from '../lib/periods';
  import Money from '../components/Money.svelte';
  import RangeSelect from '../components/RangeSelect.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import ValueIn from '../components/ValueIn.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import { exportCsv } from '../lib/export';

  type Kind = 'bs' | 'is' | 'cf';
  const KINDS: { id: Kind; label: string }[] = [
    { id: 'bs', label: 'Balance sheet' },
    { id: 'is', label: 'Income statement' },
    { id: 'cf', label: 'Cash flow' },
  ];
  const q = router.route.query;
  let kind = $state<Kind>((['bs', 'is', 'cf'] as const).find((k) => k === q.get('kind')) ?? 'bs');
  // A specific period from a link (e.g. a tapped bar on the dashboard).
  let begin = $state(q.get('begin') ?? '');
  let end = $state(q.get('end') ?? '');
  let preset = $state<PresetId>(q.get('begin') && q.get('end') ? 'custom' : settings.v.yearStart !== '01-01' ? 'tax-year' : 'this-year');
  let interval = $state<'' | Interval>('');
  let depth = $state(2);
  let more = $state(false);
  let report = $state.raw<StatementReport | null>(null);
  let error = $state.raw<EngineCallError | null>(null);

  const range = $derived(preset === 'custom' ? { ...(begin ? { begin } : {}), ...(end ? { end } : {}) } : presetRange(preset));
  const opts = $derived({ period: { ...range, ...(interval ? { interval } : {}) }, depth, ...valuationOpts() });

  $effect(() => {
    const e = app.view;
    const o = opts;
    const k = kind;
    if (!e) return;
    let on = true;
    (k === 'bs' ? e.balanceSheet(o) : k === 'is' ? e.incomeStatement(o) : e.cashFlow(o))
      .then((r) => {
        if (!on) return;
        report = r;
        shownKind = k;
        error = null;
      })
      .catch((x) => {
        if (on) error = x;
      });
    return () => (on = false);
  });
  /** Which statement `report` is (it can lag behind the tab for a moment). */
  let shownKind = $state<Kind>('bs');

  const multi = $derived((report?.columns.length ?? 0) > 1);
  const netLabel = $derived(shownKind === 'bs' ? 'Net worth' : shownKind === 'is' ? 'Net income' : 'Net cash flow');
  const optionCount = $derived((interval ? 1 : 0) + (depth !== 2 ? 1 : 0));
  // hledger names every column by its last day; say the same in words.
  const lastDay = (e: string) => {
    const d = new Date(e + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  };
  const long = (d: string) => new Date(d + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const span = $derived.by(() => {
    const c = report?.columns;
    if (!c?.length) return '';
    const until = long(lastDay(c[c.length - 1]!.end));
    return shownKind === 'bs' ? `at ${until}` : `${long(c[0]!.begin)} to ${until}`;
  });
</script>

<div class="kinds no-print" role="tablist" aria-label="Statement">
  {#each KINDS as k (k.id)}
    <button class="chip" role="tab" type="button" aria-selected={kind === k.id} onclick={() => (kind = k.id)}>{k.label}</button>
  {/each}
</div>
<div class="controls no-print">
  <RangeSelect bind:value={preset} bind:begin bind:end options={rangeOptions()} label="Period" />
  <button class="chip" type="button" aria-expanded={more} onclick={() => (more = !more)}>{#if optionCount}<mark>Options {optionCount}</mark>{:else}Options{/if}</button>
  <BookSelect />
</div>
{#if more}
  <div class="options no-print">
    <label class="field"><span>Compare by</span>
      <select class="input" bind:value={interval}><option value="">Whole period</option><option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="yearly">Year</option></select>
    </label>
    <label class="field"><span>Detail</span>
      <select class="input" bind:value={depth}>{#each [1, 2, 3, 4, 99] as d (d)}<option value={d}>{d === 1 ? 'Totals only' : d === 99 ? 'Every account' : `${d} levels`}</option>{/each}</select>
    </label>
    <ValueIn stacked />
  </div>
{/if}

{#if error}
  <ErrorPanel title="hledger couldn't produce this statement" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{:else if !report}
  <div class="card card-pad"><div class="skeleton" style="height:240px"></div></div>
{:else}
  <article class="stmt">
    <header>
      <h2>{KINDS.find((k) => k.id === shownKind)!.label}{app.bookName ? `, ${app.bookName}` : ''}</h2>
      <p class="muted">{app.vault?.name ?? ''} {span}</p>
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (a wide table must be scrollable by keyboard) -->
    <div class="scroll" role="region" aria-label="Statement" tabindex={multi ? 0 : undefined}>
      <table>
        <caption class="sr-only">{report.title}</caption>
        {#if multi}
          <thead><tr><th scope="col" class="acct"><span class="sr-only">Account</span></th>{#each report.columns as c (c.begin)}<th scope="col">{columnLabel(c.begin, c.end)}</th>{/each}{#if shownKind !== 'bs'}<th scope="col">Total</th>{/if}</tr></thead>
        {/if}
        {#each report.sections as s (s.title)}
          <tbody>
            <tr class="sec"><th scope="rowgroup" class="acct" colspan={multi ? report.columns.length + (shownKind !== 'bs' ? 2 : 1) : 2}>{s.title}</th></tr>
            {#each s.report.rows as r (r.account)}
              <tr>
                <th scope="row" class="acct nm"><a href={href('account', r.account)} title={r.account}>{app.short(r.account)}</a></th>
                {#if multi}
                  {#each r.amounts as a, i (i)}<td><Money value={a} zero="–" /></td>{/each}
                  {#if shownKind !== 'bs'}<td class="strong"><Money value={r.total} zero="–" /></td>{/if}
                {:else}<td><Money value={r.amounts[0] ?? []} /></td>{/if}
              </tr>
            {:else}<tr><td class="none muted" colspan={multi ? report.columns.length + 2 : 2}>Nothing in this period</td></tr>{/each}
            <tr class="subtotal">
              <th scope="row" class="acct">Total {s.title.toLowerCase()}</th>
              {#if multi}
                {#each s.report.totals.amounts as a, i (i)}<td><Money value={a} zero="–" /></td>{/each}
                {#if shownKind !== 'bs'}<td><Money value={s.report.totals.total} /></td>{/if}
              {:else}<td><Money value={s.report.totals.amounts[0] ?? []} /></td>{/if}
            </tr>
          </tbody>
        {/each}
        <tfoot>
          <tr class="net">
            <th scope="row" class="acct">{netLabel}</th>
            {#if multi}
              {#each report.totals.amounts as a, i (i)}<td><Money value={a} /></td>{/each}
              {#if shownKind !== 'bs'}<td><Money value={report.totals.total} /></td>{/if}
            {:else}<td><Money value={report.totals.amounts[0] ?? []} /></td>{/if}
          </tr>
        </tfoot>
      </table>
    </div>
    {#if app.closing.length}<p class="note muted">Year-end closing entries are left out, so the year shows what really came in and went out.</p>{/if}
  </article>
  <div class="acts no-print">
    <button class="btn" type="button" onclick={() => window.print()}>Print or save as PDF</button>
    <button class="btn" type="button" onclick={() => exportCsv([kind, '--flat'], { ...opts, filters: [app.bookFilter, app.closing] }, { bs: 'balance-sheet', is: 'income-statement', cf: 'cash-flow' }[kind])}>Export CSV</button>
  </div>
{/if}

<style>
  .kinds, .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
  .controls { padding-bottom: 8px; }
  .options { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: 12px; align-items: end; padding: 4px 0 14px; max-width: 44rem; }
  .stmt { max-width: 100%; }
  .stmt header { padding: 10px 0; border-bottom: 1px solid var(--border-2); font-size: var(--fs-s); }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 8px 0; text-align: right; font-weight: 400; vertical-align: top; }
  td + td, th + td, th + th { padding-left: 18px; }
  tbody tr:not(.sec) { border-bottom: 1px solid var(--border); }
  thead th { font-size: var(--fs-xs); color: var(--text-3); white-space: nowrap; }
  .acct { text-align: left; position: sticky; left: 0; background: var(--bg); overflow-wrap: anywhere; min-width: 7.5rem; }
  .acct a { text-decoration: none; }
  .acct a:hover { text-decoration: underline; }
  .none { text-align: left; }
  .sec th { font-weight: 600; padding-top: 20px; border-bottom: 1px solid var(--border-2); }
  .subtotal th, .subtotal td, .strong { font-weight: 600; }
  tbody .subtotal { border-bottom: 0; }
  .net th, .net td { font-weight: 600; font-size: var(--fs-l); border-top: 1px solid var(--border-2); border-bottom: 3px double var(--border-strong); padding-block: 10px; }
  .note { font-size: var(--fs-xs); padding-top: 10px; }
  .acts { display: flex; flex-wrap: wrap; gap: 10px; padding-top: 18px; }
  @media (min-width: 960px) { .stmt:not(:has(thead)) { max-width: 40rem; } }
</style>

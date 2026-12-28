<script lang="ts">
  import { shortDate } from '../../lib/periods';
  // Market price history from the journal's P directives (`hledger prices`). Never downloaded.
  import { decodePrices, type PricePoint } from '$lib/engine/decode/text';
  import { app } from '../../state/app.svelte';
  import { reportFilters as f } from '../../state/reports.svelte';
  import LineChart from '../../components/charts/LineChart.svelte';
  import Sheet from '../../components/Sheet.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';
  import type { EngineError } from '$lib/contracts/engine';
  import { app as appState, SaveError } from '../../state/app.svelte';
  import { toasts } from '../../state/toast.svelte';
  import { journalAmount, parseAmountInput, todayISO } from '../../lib/amounts';
  import { chartCommodity, styleOf } from '../../lib/primary';

  // ---- add a market price (a `P` directive), since prices are never downloaded
  let adding = $state(false);
  let pDate = $state(todayISO());
  let pComm = $state('');
  let pPrice = $state('');
  let pIn = $state('');
  let pErrors = $state<EngineError[]>([]);
  let pSaving = $state(false);
  const priced = $derived(appState.commodities.map((c) => c.symbol));
  /** File that already holds P directives (most of them), else the root journal. */
  const priceFile = $derived.by(() => {
    let best = '';
    let n = 0;
    // Only files hledger actually reads (a stray .prices file would never be seen).
    for (const path of appState.engineFiles()) {
      const k = ((appState.files[path] ?? '').match(/^P\s/gm) ?? []).length;
      if (k > n) [best, n] = [path, k];
    }
    return best || appState.vault?.rootFile || 'main.journal';
  });
  function openAdd(commodity = '') {
    pDate = todayISO();
    pComm = commodity;
    pPrice = '';
    pIn = chartCommodity();
    pErrors = [];
    adding = true;
  }
  const quote = (c: string) => (/^[^\s\d.,\-+"@;]+$/.test(c) ? c : `"${c}"`);
  async function savePrice() {
    const q = parseAmountInput(pPrice, styleOf(pIn).decimalMark).quantity;
    if (!pComm.trim() || q == null || !pIn.trim()) {
      pErrors = [{ kind: 'internal', message: 'Enter a commodity, a price and the currency it is priced in.' }];
      return;
    }
    const line = `P ${pDate} ${quote(pComm.trim())} ${journalAmount(pIn.trim(), q, styleOf(pIn.trim()))}`;
    const text = appState.files[priceFile] ?? '';
    pSaving = true;
    try {
      await appState.applyPatches([{ op: 'append', file: priceFile, text: `${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n` }], `price ${pComm.trim()}`);
      toasts.show(`${pComm.trim()} price saved`, { tone: 'ok', action: { label: 'Undo', run: appState.undoLast()! } });
      adding = false;
    } catch (e) {
      pErrors = e instanceof SaveError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    } finally {
      pSaving = false;
    }
  }

  let points = $state.raw<PricePoint[] | null>(null);
  let error = $state('');
  let selected = $state('');

  $effect(() => {
    const range = f.range;
    if (!app.revision || !app.engine) return;
    let on = true;
    const args = ['prices', '--infer-market-prices'];
    if (range.begin) args.push('-b', range.begin);
    if (range.end) args.push('-e', range.end);
    void app.engine.raw(args).then((r) => {
      if (!on) return;
      if (r.code !== 0) error = r.stderr.replace(/^hledger: Error: /, '');
      else {
        points = decodePrices(r.stdout, (c) => styleOf(c).decimalMark);
        error = '';
      }
    });
    return () => (on = false);
  });

  const series = $derived.by(() => {
    const m = new Map<string, PricePoint[]>();
    for (const p of points ?? []) {
      const k = `${p.commodity}\u0000${p.in}`;
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return [...m.entries()]
      .map(([k, pts]) => {
        const [commodity, inC] = k.split('\u0000') as [string, string];
        const sorted = [...pts].sort((a, b) => (a.date < b.date ? -1 : 1));
        const first = Number(sorted[0]!.quantity);
        const last = Number(sorted[sorted.length - 1]!.quantity);
        return { key: k, commodity, in: inC, pts: sorted, last: sorted[sorted.length - 1]!, change: first ? ((last - first) / first) * 100 : 0 };
      })
      .sort((a, b) => a.commodity.localeCompare(b.commodity));
  });
  const current = $derived(series.find((s) => s.key === selected) ?? series[0]);
</script>

{#if error}
  <p class="neg">{error}</p>
{:else if !points}
  <div class="skeleton" style="height:200px"></div>
{:else if series.length === 0}
  <div class="empty">
    <h2>No prices in this period</h2>
    <p>Market prices let hledger value shares, funds and foreign money. PocketLedger never downloads them: add one here, or write <code>P 2026-11-01 EUR $1.12</code> in your journal. What you paid (<code>@</code>) counts too.</p>
  </div>
{:else}
  <table>
    <caption class="sr-only">Latest prices</caption>
    <tbody>
      {#each series as s (s.key)}
        <tr>
          <th scope="row"><button type="button" class="chip" onclick={() => (selected = s.key)} aria-pressed={current?.key === s.key}>{s.commodity}</button></th>
          <td class="num">{s.last.price}<small class="muted">{shortDate(s.last.date)}</small></td>
          <td class="num ch">{s.pts.length > 1 ? `${s.change > 0 ? '+' : ''}${s.change.toFixed(1)}%` : ''}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
<p class="add"><button class="btn" type="button" onclick={() => openAdd(current?.commodity ?? '')} disabled={appState.readOnly}>Add a price</button></p>
{#if current && !error}
  <section aria-labelledby="ph">
    <h2 id="ph" class="rule">{current.commodity} in {current.in}</h2>
    <LineChart title="Price of {current.commodity} in {current.in}" labels={current.pts.map((p) => shortDate(p.date))} values={current.pts.map((p) => Number(p.quantity))} format={(v) => `${v.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${current.in}`} />
    <p class="muted small">{current.pts.length} price{current.pts.length === 1 ? '' : 's'}, from <code>P</code> lines and what you paid.</p>
  </section>
{/if}

<style>
  .pform { display: grid; gap: 14px; }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: 12px; }
  table { width: 100%; max-width: 34rem; border-collapse: collapse; border-top: 1px solid var(--border-2); }
  th, td { padding: 5px 0 5px 14px; border-bottom: 1px solid var(--border); text-align: right; }
  th { text-align: left; padding-left: 0; font-weight: 400; }
  td small { display: block; font-size: var(--fs-xs); }
  .ch { width: 5rem; }
  .add { padding: 14px 0 22px; }
  section { min-width: 0; }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1px solid var(--border-2); }
  .small { font-size: var(--fs-xs); margin-top: 6px; }
  .empty { display: grid; gap: 8px; max-width: 40rem; padding-top: 8px; }
</style>

<Sheet bind:open={adding} title="Add a price">
  {#if pErrors.length}<ErrorPanel title="Not saved" errors={pErrors} compact />{/if}
  <form class="pform" onsubmit={(e) => { e.preventDefault(); void savePrice(); }}>
    <label class="field"><span>Date</span><input class="input" type="date" bind:value={pDate} /></label>
    <label class="field"><span>What</span><input class="input" list="pl-price-comms" bind:value={pComm} placeholder="e.g. VTI, EUR, BTC" autocapitalize="characters" autocomplete="off" /></label>
    <div class="two">
      <label class="field"><span>Price of one</span><input class="input num" inputmode="decimal" bind:value={pPrice} placeholder="0.00" autocomplete="off" /></label>
      <label class="field"><span>In</span><input class="input" list="pl-price-comms" bind:value={pIn} autocapitalize="characters" autocomplete="off" /></label>
    </div>
    <datalist id="pl-price-comms">{#each priced as c (c)}<option value={c}></option>{/each}</datalist>
    <p class="muted small">Saved as a <code>P</code> line in {priceFile}. hledger uses it for market value and gains.</p>
  </form>
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (adding = false)}>Cancel</button>
    <button class="btn primary" type="button" onclick={savePrice} disabled={pSaving}>{pSaving ? 'Saving…' : 'Add price'}</button>
  {/snippet}
</Sheet>

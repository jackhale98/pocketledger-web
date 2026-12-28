<script lang="ts">
  import { listMark } from '$lib/journal/status';
  import type { Txn } from '$lib/contracts/engine';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { parseQuery } from '$lib/engine/args';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { settings } from '../state/settings.svelte';
  import { headline, type Head } from '../lib/headline';
  import { longDay, monthOnly, presetRange, rangeLabel, rangeOptions, type PresetId } from '../lib/periods';
  import { aboutLine, splitDescription, subline } from '../lib/names';
  import { todayISO } from '../lib/amounts';
  import { chartCommodity, styleOf } from '../lib/primary';
  import { ui } from '../state/ui.svelte';
  import RangeSelect from '../components/RangeSelect.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import EntryRow from '../components/EntryRow.svelte';
  import Icon from '../components/Icon.svelte';
  import BulkBar from '../components/BulkBar.svelte';
  import { TxnSelection, pickable } from '../state/selection.svelte';
  import { untrack } from 'svelte';

  const KEY = 'pl:txn-filters';
  let saved: { preset?: PresetId; status?: string; newest?: boolean } = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  let search = $state(ui.searchFor);
  // Sent here to see something in particular: filters left on must not hide it.
  if (ui.searchFor) saved = { newest: saved.newest ?? true };
  ui.searchFor = '';
  let preset = $state<PresetId>(saved.preset ?? 'all');
  let statusFilter = $state<'' | '*' | '!' | 'u'>((saved.status as '' | '*' | '!' | 'u') ?? '');
  let newest = $state(saved.newest ?? true);
  let limit = $state(150);
  let forecast = $state(false);
  let queryResult = $state.raw<Txn[] | null>(null);
  let queryError = $state('');

  $effect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ preset, status: statusFilter, newest }));
    } catch {
      /* ignore */
    }
  });

  /** Looks like hledger query syntax: run it through hledger instead of filtering here. */
  const isQuery = $derived(/(^|\s)(not:)?(acct|desc|payee|note|amt|date|date2|tag|status|cur|code|real|depth|expr|type):/i.test(search));

  /** Plain words become an hledger query over the whole journal: each word must match the description, an account, a note or (if numeric) an amount. */
  function wordsQuery(text: string): string[] {
    return text
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => {
        // Quoted: "and", "or" and "not" are words here, not operators.
        const re = `"${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/"/g, '.')}"`;
        const num = /^-?\d+(\.\d+)?$/.test(w) ? ` or amt:${w.replace(/^-/, '')} or amt:-${w.replace(/^-/, '')}` : '';
        // The list says "Pending", so looking for the word finds those too.
        const mark = /^pending$/i.test(w) ? ' or any:"status:!"' : '';
        return `expr:desc:${re} or acct:${re} or note:${re} or code:${re}${num}${mark}`;
      });
  }

  let customBegin = $state('');
  let customEnd = $state('');
  const range = $derived(preset === 'custom' ? { ...(customBegin ? { begin: customBegin } : {}), ...(customEnd ? { end: customEnd } : {}) } : presetRange(preset));
  /** Big journals load a recent window; anything that could reach before it is asked of hledger. */
  const windowed = $derived(!!app.txnsFrom);
  const needsEngine = $derived(
    isQuery || search.trim() !== '' || forecast || !!app.book || (windowed && (!!statusFilter || !newest || (!!range.begin && range.begin < app.txnsFrom!) || (!!range.end && range.end <= app.txnsFrom!))),
  );

  let filtersOpen = $state(false);
  const filterCount = $derived((statusFilter ? 1 : 0) + (forecast ? 1 : 0) + (newest ? 0 : 1));
  const wide = typeof matchMedia !== 'undefined' && matchMedia('(min-width: 960px)').matches;
  const searchShown = $derived(wide || ui.searchOpen || search !== '');

  let qtimer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  $effect(() => {
    const q = search.trim();
    const engine = app.view;
    const fc = forecast;
    const r = range;
    const query = isQuery;
    const st = statusFilter;
    const mine = ++asked;
    clearTimeout(qtimer);
    if (!needsEngine || !engine) {
      queryResult = null;
      queryError = '';
      return;
    }
    qtimer = setTimeout(
      async () => {
        try {
          const found = await engine.transactions({
            ...(q ? { query: query ? parseQuery(q) : wordsQuery(q) } : {}),
            ...(r.begin || r.end ? { period: r } : {}),
            ...(fc ? { forecast: true } : {}),
            ...(st ? { filters: [[`any:status:${st === 'u' ? '' : st}`]] } : {}),
          });
          if (mine !== asked) return; // a newer search has been made
          queryResult = found;
          queryError = '';
        } catch (e) {
          if (mine !== asked) return;
          queryError = e instanceof EngineCallError ? (e.errors[0]?.message ?? 'Invalid query') : (e as Error).message;
        }
      },
      q ? 300 : 0,
    );
  });

  const head = (t: Txn) => headline(t, app.isMoney, (n) => app.short(n));
  const sub = (note: string, h: Head) => (settings.v.fullNames ? subline : aboutLine)(note, h.where);

  const filtered = $derived.by(() => {
    let list = queryResult ?? app.txns;
    const { begin, end } = range;
    if (begin) list = list.filter((t) => t.date >= begin);
    if (end) list = list.filter((t) => t.date < end);
    // By the mark the list shows, which may be on a line and not on the entry itself.
    if (statusFilter) list = list.filter((t) => (listMark(t, app.onStatement) || 'u') === statusFilter);
    const sorted = [...list].sort((a, b) => (a.date === b.date ? a.index - b.index : a.date < b.date ? -1 : 1));
    return newest ? sorted.reverse() : sorted;
  });
  const main = $derived(chartCommodity());
  const money = (q: string) => formatAmount({ commodity: main, quantity: q, style: styleOf(main) }, { precision: 0 });
  /** Money in and out per month, over every listed transaction (not just the ones drawn so far). */
  const months = $derived.by(() => {
    const out = new Map<string, { in: ReturnType<typeof dec>; out: ReturnType<typeof dec> }>();
    for (const t of filtered) {
      const h = head(t);
      const q = h.amount.find((a) => a.commodity === main)?.quantity;
      const key = t.date.slice(0, 7);
      const m = out.get(key) ?? { in: dec(0), out: dec(0) };
      if (q && h.kind === 'in') m.in = m.in.plus(q);
      else if (q && h.kind === 'out') m.out = m.out.plus(q);
      out.set(key, m);
    }
    return out;
  });
  const groups = $derived.by(() => {
    const out: { month: string; days: { date: string; rows: Txn[] }[] }[] = [];
    for (const t of filtered.slice(0, limit)) {
      const month = t.date.slice(0, 7);
      if (out[out.length - 1]?.month !== month) out.push({ month, days: [] });
      const days = out[out.length - 1]!.days;
      if (days[days.length - 1]?.date !== t.date) days.push({ date: t.date, rows: [] });
      days[days.length - 1]!.rows.push(t);
    }
    return out;
  });
  const today = todayISO();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  /** The oldest loaded month may be missing its first days. */
  const partial = (month: string) => !needsEngine && !!app.txnsFrom && `${month}-01` < app.txnsFrom;

  /** The figures at the top: the month the list starts with, or everything that was asked for. */
  const sums = $derived.by(() => {
    const top = groups[0]?.month;
    const add = (l: { in: ReturnType<typeof dec>; out: ReturnType<typeof dec> }[]) => l.reduce((s, m) => ({ in: s.in.plus(m.in), out: s.out.plus(m.out) }), { in: dec(0), out: dec(0) });
    if (!top) return null;
    if (preset !== 'all' || search.trim() || statusFilter) return { of: '', ...add([...months.values()]) };
    return partial(top) ? null : { of: ` in ${monthOnly(top)}`, ...months.get(top)! };
  });

  let sentinel: HTMLElement | undefined = $state();
  $effect(() => {
    if (!sentinel) return;
    const io = new IntersectionObserver(
      (e) => {
        if (!e[0]?.isIntersecting) return;
        if (limit < filtered.length) limit += 150;
        else if (!needsEngine && app.txnsFrom) void app.loadOlder();
      },
      { rootMargin: '600px' },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  });
  // Back to the top of the list only when the filters change (not on every save).
  $effect(() => {
    void [search, preset, statusFilter, newest, forecast];
    limit = 150;
  });

  /** Why the list is empty: what it is limited to. */
  const nothing = $derived.by(() => {
    const status = { '': '', '*': 'cleared ', '!': 'pending ', u: 'uncleared ' }[statusFilter];
    const dates = preset === 'all' ? '' : preset === 'custom' ? ' between those dates' : `, ${rangeLabel(preset).toLowerCase()}`;
    return `No ${status}transactions${search.trim() ? ` match “${search.trim()}”` : ''}${app.bookName ? ` in ${app.bookName}` : ''}${dates}.`;
  });

  // Select mode (bulk actions). Picks follow their transactions across saves and
  // stay while filters change; a different vault starts afresh.
  const sel = new TxnSelection();
  $effect(() => {
    void app.vault?.id;
    untrack(() => {
      sel.clear();
      sel.active = false;
    });
  });
  $effect(() => {
    void app.revision;
    untrack(() => sel.remap());
  });
  const pickedShown = $derived(sel.active && sel.size ? filtered.filter((t) => sel.has(t)).length : 0);

  function resetFilters() {
    search = '';
    preset = 'all';
    statusFilter = '';
    forecast = false;
    newest = true;
    app.setBook('');
  }
  function closeSearch() {
    search = '';
    ui.searchOpen = false;
  }
</script>

<div class="hero">
  {#if searchShown}
    <div class="search">
      <Icon name="search" size={18} />
      <label class="sr-only" for="txn-search">Search transactions</label>
      <input id="txn-search" type="search" placeholder="Name, account, note or amount" bind:value={search} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" onkeydown={(e) => e.key === 'Escape' && closeSearch()} />
      {#if !wide || search}<button class="icon-btn" type="button" onclick={closeSearch} aria-label="Close search"><Icon name="x" size={18} /></button>{/if}
    </div>
    {#if isQuery}<p class="hint">Reading this as an hledger query.</p>{/if}
  {/if}
  {#if sums && !(sums.in.isZero() && sums.out.isZero())}
    <dl class="sums">
      <div><dt>Out{sums.of}</dt><dd class="num">{money(sums.out.toString())}</dd></div>
      <div class="came"><dt>In</dt><dd class="num">{money(sums.in.toString())}</dd></div>
    </dl>
  {/if}
  <div class="controls">
    <RangeSelect bind:value={preset} bind:begin={customBegin} bind:end={customEnd} options={rangeOptions()} />
    <button class="chip" type="button" aria-expanded={filtersOpen} aria-controls="txn-filters" onclick={() => (filtersOpen = !filtersOpen)}>{#if filterCount}<mark>Filter {filterCount}</mark>{:else}Filter{/if} <Icon name="filter" size={16} /></button>
    <BookSelect />
    <button class="chip" type="button" aria-pressed={sel.active} disabled={app.readOnly} onclick={() => { sel.active = !sel.active; if (!sel.active) sel.clear(); }}>Select</button>
  </div>
</div>
{#if filtersOpen}
  <div class="filters panel" id="txn-filters">
    <label class="field"><span>Status</span>
      <select class="input" bind:value={statusFilter}>
        <option value="">Any</option><option value="*">Cleared</option><option value="!">Pending</option><option value="u">Not cleared</option>
      </select>
    </label>
    <label class="field"><span>Order</span>
      <select class="input" value={newest ? 'new' : 'old'} onchange={(e) => (newest = (e.currentTarget as HTMLSelectElement).value === 'new')}><option value="new">Newest first</option><option value="old">Oldest first</option></select>
    </label>
    <label class="check"><input type="checkbox" bind:checked={forecast} /> Include upcoming (from recurring rules)</label>
  </div>
{/if}

{#if queryError}<p class="qerr neg" role="alert">{queryError}</p>{/if}

{#if !app.revision && app.engineStatus !== 'error'}
  <div aria-busy="true" aria-label="Loading transactions">
    <p class="hint muted">{app.engineStatus === 'starting' ? 'Starting hledger in your browser…' : 'Reading your journal…'}</p>
    <div class="panel">{#each Array(7) as _, i (i)}<div class="sk"><div class="skeleton tile"></div><div class="skeleton" style="flex:1;height:16px"></div><div class="skeleton" style="width:20%;height:16px"></div></div>{/each}</div>
  </div>
{:else if filtered.length === 0}
  <div class="empty panel">
    {#if (app.stats?.transactions ?? 0) === 0}
      <p>Nothing here yet.</p>
      <div class="row-btns">
        <button class="btn primary" type="button" onclick={() => editor.openNew()}><Icon name="plus" /> Add your first transaction</button>
        <a class="btn" href="#/import">Import from your bank</a>
      </div>
    {:else}
      <p>{nothing}</p>
      <button class="btn" type="button" onclick={resetFilters}>Show everything</button>
    {/if}
  </div>
{:else}
  <p class="sr-only" aria-live="polite">{filtered.length} transaction{filtered.length === 1 ? '' : 's'}</p>
  <div class="all">
    {#each groups as g, n (g.month)}
      {@const m = months.get(g.month)}
      <section aria-labelledby="m-{g.month}">
        <header class="month" class:sr-only={n === 0 && !!sums?.of}>
          <h2 id="m-{g.month}">{monthOnly(g.month)}</h2>
          {#if m && !partial(g.month) && !(m.in.isZero() && m.out.isZero())}<p class="num">{money(m.out.toString())} out, {money(m.in.toString())} in</p>{/if}
        </header>
        {#each g.days as day (day.date)}
          <h3 class="day">{#if day.date === today}<strong>Today</strong>,{' '}{:else if day.date === yesterday}<strong>Yesterday</strong>,{' '}{/if}<span class:plain={day.date !== today && day.date !== yesterday}>{longDay(day.date)}</span></h3>
          <ul>
            {#each day.rows as t (t.index + ':' + (t.source?.file ?? 'gen') + t.date)}
              {@const h = head(t)}
              {@const d = splitDescription(t.description)}
              <li>
                {#if sel.active}
                  <label class="row pick" class:on={sel.has(t)}>
                    <input type="checkbox" checked={sel.has(t)} disabled={!pickable(t)} onchange={() => sel.toggle(t)} aria-label="Select {d.payee || 'transaction'}, {t.date}" />
                    <EntryRow {t} {h} {main} title={d.payee} sub={sub(d.note, h)} />
                  </label>
                {:else}
                  <button type="button" class="row" class:on={ui.dock && editor.detailOpen && editor.detail?.index === t.index && !t.generated} onclick={() => editor.show(t)}><EntryRow {t} {h} {main} title={d.payee} sub={sub(d.note, h)} /></button>
                {/if}
              </li>
            {/each}
          </ul>
        {/each}
      </section>
    {/each}
    <div bind:this={sentinel} aria-hidden="true"></div>
    {#if !needsEngine && app.txnsFrom && limit >= filtered.length}
      <p class="older"><button class="btn small" type="button" disabled={app.loadingOlder} onclick={() => app.loadOlder()}>{app.loadingOlder ? 'Loading older…' : 'Load older transactions'}</button></p>
    {/if}
  </div>
{/if}
{#if sel.active && app.revision}<BulkBar {sel} shown={filtered} hidden={sel.size - pickedShown} />{/if}

<style>
  .hero { margin: -14px calc(-1 * var(--gutter)) 0; padding: 4px 20px 16px; background: var(--ink); color: var(--on-ink); --focus: var(--hi); display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .search { display: flex; align-items: center; gap: 8px; background: var(--surface); color: var(--text); border: 1px solid transparent; border-radius: var(--radius); padding-left: 12px; min-width: 0; }
  .search:focus-within { outline: 2px solid var(--focus); outline-offset: 1px; }
  .search input { flex: 1; min-width: 0; border: 0; background: none; outline: none; min-height: var(--tap); }
  .search input::-webkit-search-cancel-button { display: none; }
  .search .icon-btn { color: var(--text); }
  .hint, .qerr { font-size: var(--fs-s); padding: 6px 4px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .hero .hint { padding: 0; color: var(--on-ink-2); }
  .sums { display: flex; flex-wrap: wrap; gap: 4px 28px; margin: 0; }
  .sums dt { font-size: var(--fs-s); color: var(--on-ink-2); }
  .sums dd { margin: 0; font-size: 1.75rem; font-weight: 600; line-height: 1.15; letter-spacing: -0.01em; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .hero :global(.controls :is(.chip, select)) { background-color: var(--ink-2); border-color: transparent; color: var(--on-ink); }
  .hero :global(.controls .chip[aria-pressed='true']) { background: var(--on-ink); color: var(--ink); }
  .hero :global(.dates span) { color: var(--on-ink-2); }
  .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: 12px; align-items: end; margin-top: 12px; max-width: 44rem; }
  .check { grid-column: 1 / -1; display: flex; align-items: center; gap: 10px; min-height: var(--tap); font-size: var(--fs-s); }
  .month { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 12px; padding: 26px 4px 0; }
  .month p { color: var(--text-3); font-size: var(--fs-s); }
  .day { position: sticky; top: calc(54px + var(--safe-t)); z-index: 1; padding: 14px 4px 6px; background: var(--bg); font-size: var(--fs-s); font-weight: 400; color: var(--text-3); }
  .day strong, .plain { color: var(--text); font-weight: 600; }
  ul { list-style: none; margin: 0; padding: 0; background: var(--surface); border-radius: var(--r-l); overflow: hidden; }
  li + li .row::before { content: ''; position: absolute; top: 0; left: 16px; right: 16px; height: 1px; background: var(--border); }
  .row { position: relative; width: 100%; display: block; padding: 11px 16px; border: 0; background: none; text-align: left; font-weight: 400; }
  .row:hover { background: var(--surface-2); }
  .row:focus-visible { outline-offset: -3px; border-radius: var(--r-l); }
  .row.on { background: var(--sel); }
  .pick { cursor: pointer; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 12px; }
  .pick input { width: 22px; height: 22px; }
  .older { display: flex; justify-content: center; padding: 14px; }
  .empty { display: grid; justify-items: start; gap: 12px; margin-top: 14px; padding-block: 22px; }
  .row-btns { display: flex; flex-wrap: wrap; gap: 10px; }
  .sk { display: flex; align-items: center; gap: 12px; padding: 11px 0; }
  .tile { width: 40px; height: 40px; }
  @media (min-width: 960px) {
    .hero { margin: 0; padding: 0 0 4px; background: none; color: inherit; --focus: inherit; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
    .search { flex: 1 1 14rem; max-width: 26rem; border-color: var(--border-strong); }
    .search input { min-height: 38px; }
    .search .icon-btn { width: 38px; height: 38px; }
    .hero .hint { flex: 1 1 100%; order: 3; color: var(--text-3); }
    .hero :global(.controls :is(.chip, select)) { background-color: var(--surface); border-color: var(--border-2); color: var(--text); }
    .hero :global(.controls .chip[aria-pressed='true']) { background: var(--accent); color: var(--accent-text); }
    .hero :global(.dates span) { color: var(--text-2); }
    .sums { order: 2; margin-left: auto; gap: 14px; }
    .sums div { display: flex; gap: 6px; font-size: var(--fs-s); }
    .sums dt { color: var(--text-3); }
    .sums dd { font-size: inherit; line-height: inherit; }
    .came dd { color: var(--pos); }
    .day { top: 64px; }
    .all { container-type: inline-size; }
    .row { padding-block: 8px; }
    /* Room for everything on one line. */
    @container (min-width: 520px) {
      .row :global(.er) { grid-template-columns: auto minmax(0, 1fr) minmax(7rem, auto); }
      .row :global(.main) { grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); align-items: center; gap: 12px; }
      .row :global(.sym) { --s: 34px !important; }
    }
  }
</style>

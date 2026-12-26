<script lang="ts">
  import { listMark } from '$lib/journal/status';
  import type { Txn } from '$lib/contracts/engine';
  import type { MixedAmount } from '$lib/contracts/amount';
  import { dec, formatAmount, isNegative, sumMixed } from '$lib/engine/decimal';
  import { parseQuery } from '$lib/engine/args';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { presetRange, rangeLabel, rangeOptions, monthName, dayParts, type PresetId } from '../lib/periods';
  import { splitDescription, subline } from '../lib/names';
  import { chartCommodity, styleOf } from '../lib/primary';
  import { ui } from '../state/ui.svelte';
  import RangeSelect from '../components/RangeSelect.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import Money from '../components/Money.svelte';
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

  const typeOf = $derived(new Map(app.accounts.map((a) => [a.name, a.type])));
  function acctType(name: string) {
    let n = name;
    while (n) {
      const t = typeOf.get(n);
      if (t) return t;
      const i = n.lastIndexOf(':');
      if (i < 0) break;
      n = n.slice(0, i);
    }
    return /^(assets?|liabilit)/i.test(name) ? 'A' : null;
  }

  const isMoney = (account: string) => ['A', 'L', 'C'].includes(acctType(account) ?? '');

  type Head = { kind: 'in' | 'out' | 'move'; amount: MixedAmount; where: string };
  /** What a bank statement would say: money in, money out, or a move between your own accounts. */
  function headline(t: Txn): Head {
    const real = t.postings.filter((p) => p.type !== 'virtual');
    const cash = real.filter((p) => isMoney(p.account));
    const names = (ps: typeof real) => [...new Set(ps.map((p) => app.short(p.account)))].join(', ');
    if (cash.length && cash.length < real.length) {
      const amount = sumMixed(...cash.map((p) => p.amount));
      const out = amount.length > 0 && amount.every((a) => isNegative(a.quantity));
      const where = [names(real.filter((p) => !isMoney(p.account))), names(cash)].filter(Boolean).join(', ');
      return out ? { kind: 'out', amount: amount.map((a) => ({ ...a, quantity: a.quantity.slice(1) })), where } : { kind: amount.some((a) => isNegative(a.quantity)) || !amount.length ? 'move' : 'in', amount, where };
    }
    const neg = (p: (typeof real)[number]) => p.amount.length > 0 && p.amount.every((a) => isNegative(a.quantity));
    const to = t.postings.filter((p) => !neg(p));
    const from = t.postings.filter(neg);
    return { kind: 'move', amount: sumMixed(...(to.length ? to : t.postings.slice(0, 1)).map((p) => p.amount)), where: [names(from), names(to)].filter(Boolean).join(' → ') };
  }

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
      const h = headline(t);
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
    const out: { month: string; rows: { t: Txn; first: boolean }[] }[] = [];
    let last = '';
    for (const t of filtered.slice(0, limit)) {
      const month = t.date.slice(0, 7);
      if (out[out.length - 1]?.month !== month) out.push({ month, rows: [] });
      out[out.length - 1]!.rows.push({ t, first: t.date !== last });
      last = t.date;
    }
    return out;
  });
  /** The oldest loaded month may be missing its first days. */
  const partial = (month: string) => !needsEngine && !!app.txnsFrom && `${month}-01` < app.txnsFrom;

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

{#if searchShown}
  <div class="search">
    <Icon name="search" size={18} />
    <label class="sr-only" for="txn-search">Search transactions</label>
    <input id="txn-search" type="search" placeholder="Name, account, note or amount" bind:value={search} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" onkeydown={(e) => e.key === 'Escape' && closeSearch()} />
    {#if !wide || search}<button class="icon-btn" type="button" onclick={closeSearch} aria-label="Close search"><Icon name="x" size={18} /></button>{/if}
  </div>
  {#if isQuery}<p class="hint muted">Reading this as an hledger query.</p>{/if}
{/if}

<div class="controls">
  <RangeSelect bind:value={preset} bind:begin={customBegin} bind:end={customEnd} options={rangeOptions()} />
  <button class="chip" type="button" aria-expanded={filtersOpen} aria-controls="txn-filters" onclick={() => (filtersOpen = !filtersOpen)}>{#if filterCount}<mark>Filter {filterCount}</mark>{:else}Filter{/if}</button>
  <BookSelect />
  <button class="chip end" type="button" aria-pressed={sel.active} disabled={app.readOnly} onclick={() => { sel.active = !sel.active; if (!sel.active) sel.clear(); }}>Select</button>
</div>
{#if filtersOpen}
  <div class="filters" id="txn-filters">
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
  <div class="list" aria-busy="true" aria-label="Loading transactions">
    {#each Array(8) as _, i (i)}<div class="sk"><div class="skeleton" style="width:55%;height:14px"></div><div class="skeleton" style="width:20%;height:14px"></div></div>{/each}
    <p class="hint muted">{app.engineStatus === 'starting' ? 'Starting hledger in your browser…' : 'Reading your journal…'}</p>
  </div>
{:else if filtered.length === 0}
  <div class="empty">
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
  <div class="list">
    {#each groups as g (g.month)}
      {@const m = months.get(g.month)}
      <section aria-labelledby="m-{g.month}">
        <header class="month">
          <h2 id="m-{g.month}">{monthName(g.month)}</h2>
          {#if m && !partial(g.month) && !(m.in.isZero() && m.out.isZero())}<p class="num">in {money(m.in.toString())} &nbsp;out {money(m.out.toString())}</p>{/if}
        </header>
        <ul>
          {#each g.rows as { t, first } (t.index + ':' + (t.source?.file ?? 'gen') + t.date)}
            {@const h = headline(t)}
            {@const d = splitDescription(t.description)}
            {@const day = dayParts(t.date)}
            <li>
              {#if sel.active}
                <label class="row pick" class:on={sel.has(t)}>
                  <input type="checkbox" checked={sel.has(t)} disabled={!pickable(t)} onchange={() => sel.toggle(t)} aria-label="Select {d.payee || 'transaction'}, {t.date}" />
                  {@render rowBody(t, h, d)}
                </label>
              {:else}
                <button type="button" class="row" onclick={() => editor.show(t)}>
                  <span class="day"><span class="sr-only">{t.date}</span>{#if first}<span aria-hidden="true"><strong class="num">{day.day}</strong>{day.weekday}</span>{/if}</span>
                  {@render rowBody(t, h, d)}
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/each}
    <div bind:this={sentinel} aria-hidden="true"></div>
    {#if !needsEngine && app.txnsFrom && limit >= filtered.length}
      <p class="older"><button class="btn small" type="button" disabled={app.loadingOlder} onclick={() => app.loadOlder()}>{app.loadingOlder ? 'Loading older…' : 'Load older transactions'}</button></p>
    {/if}
  </div>
{/if}
{#if sel.active && app.revision}<BulkBar {sel} shown={filtered} hidden={sel.size - pickedShown} />{/if}

{#snippet rowBody(t: Txn, h: Head, d: { payee: string; note: string })}
  <span class="main">
    <span class="title">{d.payee || '(no description)'}</span>
    <span class="sub">
      {#if listMark(t, app.onStatement) === '!'}<mark>Pending</mark>{/if}
      {#if t.generated}<mark>Upcoming</mark>{/if}
      {subline(d.note, h.where)}
    </span>
  </span>
  <span class="amt {h.kind}"><Money value={h.amount} signed={h.kind === 'in'} plain={main} /></span>
{/snippet}

<style>
  .search { display: flex; align-items: center; gap: 8px; border: 1px solid var(--border-strong); border-radius: var(--radius); padding-left: 11px; margin: 4px 0; min-width: 0; }
  .search:focus-within { outline: 2px solid var(--focus); outline-offset: -1px; }
  .search input { flex: 1; min-width: 0; border: 0; background: none; outline: none; min-height: var(--tap); }
  .search input::-webkit-search-cancel-button { display: none; }
  .hint, .qerr { font-size: var(--fs-s); padding: 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0 20px; padding-bottom: 6px; }
  .end { margin-left: auto; }
  .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: 12px; align-items: end; padding: 6px 0 14px; max-width: 44rem; }
  .check { grid-column: 1 / -1; display: flex; align-items: center; gap: 10px; min-height: var(--tap); font-size: var(--fs-s); }
  .month {
    position: sticky; top: calc(54px + var(--safe-t)); z-index: 1; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 12px;
    padding: 8px 0 6px; background: var(--bg); border-bottom: 1.5px solid var(--rule); font-size: var(--fs-xs);
  }
  .month h2 { font-size: var(--fs-xs); }
  .month p { color: var(--text-3); }
  section + section { padding-top: 14px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-bottom: 1px solid var(--border); }
  .row {
    width: 100%; display: grid; grid-template-columns: 2.4rem minmax(0, 1fr) auto; align-items: start; gap: 8px;
    padding: 10px 0 9px; border: 0; background: none; text-align: left; min-height: 56px; font-weight: 400;
  }
  .row:hover { background: var(--surface-2); }
  .day { font-size: 0.75rem; color: var(--text-3); }
  .day strong { display: block; font-size: var(--fs-l); line-height: 1.2; color: var(--text); }
  .pick { cursor: pointer; }
  .pick.on { background: var(--warn-soft); }
  .pick input { width: 22px; height: 22px; margin: 8px 4px; }
  .main { display: grid; min-width: 0; gap: 1px; }
  .title { overflow-wrap: anywhere; }
  .sub { font-size: var(--fs-xs); color: var(--text-3); overflow-wrap: anywhere; }
  .amt { max-width: 11rem; }
  .amt.in { color: var(--pos); font-weight: 600; }
  .amt.move { color: var(--text-3); }
  .older { display: flex; justify-content: center; padding: 14px; }
  .empty { display: grid; justify-items: start; gap: 12px; padding: 28px 0; border-top: 1.5px solid var(--rule); }
  .row-btns { display: flex; flex-wrap: wrap; gap: 10px; }
  .sk { display: flex; justify-content: space-between; padding: 20px 0; border-bottom: 1px solid var(--border); }
  @media (min-width: 960px) {
    .month { top: 62px; }
    .search { max-width: 34rem; }
    .row { grid-template-columns: 3.2rem minmax(0, 1fr) auto; padding-inline: 4px; }
  }
</style>

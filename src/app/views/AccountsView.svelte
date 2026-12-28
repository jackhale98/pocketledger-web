<script lang="ts">
  import type { AccountType, BalanceReport } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../state/app.svelte';
  import { valuationOpts } from '../state/settings.svelte';
  import { href } from '../state/router.svelte';
  import Money from '../components/Money.svelte';
  import Icon from '../components/Icon.svelte';
  import Symbol from '../components/Symbol.svelte';
  import ValueIn from '../components/ValueIn.svelte';
  import BookSelect from '../components/BookSelect.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import { accountsView } from '../state/accounts.svelte';

  const FILTERS: { id: string; label: string; types: AccountType[] }[] = [
    { id: 'all', label: 'All', types: [] },
    { id: 'A', label: 'Assets', types: ['A', 'C'] },
    { id: 'L', label: 'Liabilities', types: ['L'] },
    { id: 'E', label: 'Equity', types: ['E', 'V', 'U', 'M'] },
    { id: 'R', label: 'Income', types: ['R', 'G'] },
    { id: 'X', label: 'Expenses', types: ['X'] },
  ];
  const v = accountsView;
  let report = $state.raw<BalanceReport | null>(null);
  let error = $state.raw<EngineCallError | null>(null);
  let attempt = $state(0);

  $effect(() => {
    const engine = app.view;
    const val = valuationOpts();
    const f = FILTERS.find((x) => x.id === v.filter)!;
    const empty = v.showZero;
    void attempt;
    if (!engine) return;
    let on = true;
    const query = f.types.length ? [`type:${f.types.join('')}`] : [];
    engine
      .balance({ tree: true, query, ...val, ...(empty ? { empty: true } : {}) })
      .then((r) => {
        if (!on) return;
        report = r;
        error = null;
      })
      .catch((e) => {
        if (on) error = e;
      });
    return () => (on = false);
  });

  const parents = $derived.by(() => {
    const p = new Set<string>();
    for (const r of report?.rows ?? []) {
      const i = r.account.lastIndexOf(':');
      if (i > 0) p.add(r.account.slice(0, i));
    }
    return p;
  });
  // Default: only the top level expanded (as PocketLedger did).
  const collapsed = $derived(v.collapsed ?? new Set([...parents].filter((p) => p.includes(':'))));
  const rows = $derived.by(() => {
    if (!report) return [];
    const q = v.search.trim().toLowerCase();
    if (q) {
      // Searching shows matching accounts and their parents, fully expanded.
      const hits = report.rows.filter((r) => r.account.toLowerCase().includes(q));
      const keep = new Set(hits.flatMap((r) => r.account.split(':').map((_, i, a) => a.slice(0, i + 1).join(':'))));
      return report.rows.filter((r) => keep.has(r.account)).map((r) => ({ ...r, parent: parents.has(r.account) }));
    }
    return report.rows
      .filter((r) => ![...collapsed].some((c) => r.account.startsWith(c + ':')))
      .map((r) => ({ ...r, parent: parents.has(r.account) }));
  });
  /** A grand total means something for one kind of account, or everything at zero; "All" adds unlike things. */
  const showTotal = $derived(v.filter !== 'all' && !v.search.trim());

  function toggle(a: string) {
    const next = new Set(collapsed);
    if (next.has(a)) next.delete(a);
    else next.add(a);
    v.collapsed = next;
  }
  let more = $state(false);
</script>

<div class="controls">
  {#each FILTERS as f (f.id)}
    <button class="chip" type="button" aria-pressed={v.filter === f.id} onclick={() => (v.filter = f.id)}>{f.label}</button>
  {/each}
</div>
<div class="controls">
  <label class="sr-only" for="acct-search">Find an account</label>
  <input id="acct-search" class="input find" type="search" placeholder="Find an account" bind:value={v.search} autocomplete="off" autocapitalize="off" spellcheck="false" />
  <button class="chip" type="button" aria-expanded={more} onclick={() => (more = !more)}>Options</button>
  <BookSelect />
</div>
{#if more}
  <div class="controls options">
    <ValueIn />
    <label class="check"><input type="checkbox" bind:checked={v.showZero} /> Show empty accounts</label>
    <a class="link" href={href('reconcile')}>Reconcile</a>
    <button class="link" type="button" onclick={() => (v.collapsed = new Set())}>Open all</button>
    <button class="link" type="button" onclick={() => (v.collapsed = new Set(parents))}>Close all</button>
  </div>
{/if}

{#if error}
  <ErrorPanel title="hledger couldn't produce balances" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
  <button class="btn small" type="button" onclick={() => { error = null; attempt++; }}>Try again</button>
{:else if !report}
  <div class="panel">{#each Array(6) as _, i (i)}<div class="sk"><div class="skeleton" style="width:40%;height:14px"></div></div>{/each}</div>
{:else if report.rows.length === 0}
  <div class="panel muted">No accounts with balances.</div>
{:else}
  <div class="panel tree" role="treegrid" aria-label="Account balances">
    {#each rows as r (r.account)}
      <div class="node" role="row" aria-level={r.indent + 1} aria-expanded={r.parent ? !collapsed.has(r.account) : undefined} style:--indent={r.indent}>
        <span role="gridcell" class="name">
          {#if r.parent}
            <button class="twist" type="button" onclick={() => toggle(r.account)} aria-label="{collapsed.has(r.account) ? 'Expand' : 'Collapse'} {r.account}">
              <Icon name={collapsed.has(r.account) ? 'chevron-right' : 'chevron-down'} size={16} />
            </button>
          {:else}<span class="tile"><Symbol sym={app.symbol(r.account)} size={30} /></span>{/if}
          <a href={href('account', r.account)} class="nm" class:top={r.indent === 0}>{r.displayName}</a>
        </span>
        <span role="gridcell" class="val" class:top={r.indent === 0}><Money value={r.amount} /></span>
      </div>
    {/each}
    {#if showTotal}<div class="node sum" role="row">
      <span role="gridcell" class="name"><span class="twist"></span>Total</span>
      <span role="gridcell" class="val"><Money value={report.total} /></span>
    </div>{/if}
  </div>
{/if}

<style>
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .controls + .controls { padding-top: 10px; }
  .controls + .panel { margin-top: 12px; }
  .panel { max-width: 52rem; padding-block: 4px; }
  .muted.panel { padding-block: 16px; }
  .options { gap: 6px 18px; }
  .find { flex: 1 1 9rem; max-width: 20rem; --h: 38px; padding-inline: 10px; }
  .check { display: inline-flex; gap: 8px; align-items: center; font-size: var(--fs-s); min-height: 40px; }
  .node { display: flex; align-items: flex-start; gap: 10px; min-height: 46px; padding: 3px 0 3px calc(var(--indent, 0) * 16px); border-bottom: 1px solid var(--border); }
  .node:last-child { border-bottom: 0; }
  .name { display: flex; align-items: flex-start; min-width: 0; flex: 1; margin-left: -6px; }
  .name a { text-decoration: none; overflow-wrap: anywhere; padding: 9px 0; }
  .name a:hover { text-decoration: underline; }
  .top { font-weight: 600; }
  .twist { width: 28px; height: 40px; flex: none; display: grid; place-items: center; border: 0; background: none; color: var(--text-3); }
  .tile { padding: 5px 10px 0 6px; }
  .val { padding: 9px 0; }
  .sum { font-weight: 600; border-top: 1px solid var(--border-2); border-bottom: 3px double var(--border-strong); margin-top: -1px; }
  .sk { padding: 18px 0; border-bottom: 1px solid var(--border); }
</style>

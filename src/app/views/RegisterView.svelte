<script lang="ts">
  import type { MixedAmount } from '$lib/contracts/amount';
  import type { RegisterRow, Status } from '$lib/contracts/engine';
  import { SvelteMap } from 'svelte/reactivity';
  import { EngineCallError } from '$lib/engine/client';
  import { markOf } from '$lib/journal/status';
  import { app, SaveError } from '../state/app.svelte';
  import { toasts } from '../state/toast.svelte';
  import { markPostings } from '../lib/clearing';
  import { valuationOpts } from '../state/settings.svelte';
  import { editor } from '../state/editor.svelte';
  import { href } from '../state/router.svelte';
  import RenameAccount from '../components/RenameAccount.svelte';
  import Symbol from '../components/Symbol.svelte';
  import SymbolPicker from '../components/SymbolPicker.svelte';
  import Money from '../components/Money.svelte';
  import Tick from '../components/Tick.svelte';
  import ValueIn from '../components/ValueIn.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import { exportCsv } from '../lib/export';
  import { accountQuery } from '$lib/engine/args';
  import { plainDescription, splitDescription, subline } from '../lib/names';
  import { dayParts, monthName, monthOnly, shortDate } from '../lib/periods';
  import { chartCommodity } from '../lib/primary';
  import { todayISO } from '../lib/amounts';
  import { settings } from '../state/settings.svelte';

  let { account }: { account: string } = $props();
  let rows = $state.raw<RegisterRow[] | null>(null);
  let error = $state.raw<EngineCallError | null>(null);
  let limit = $state(200);
  /** Show only the last 12 months (with the running balance carried in) until asked for all. */
  let all = $state(false);
  const since = $derived.by(() => {
    const last = app.stats?.lastDate;
    if (!last || (app.stats?.transactions ?? 0) < 1500) return null;
    const d = new Date(last + 'T00:00:00Z');
    return `${d.getUTCFullYear() - 1}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  });

  $effect(() => {
    const rev = app.revision;
    const val = valuationOpts();
    const acct = account;
    const begin = all ? null : since;
    if (!rev || !app.engine) return;
    let on = true;
    if (acct !== loadedFor) rows = null;
    const engine = app.engine;
    const from = begin ? { period: { begin } } : {};
    engine
      .register(acct, { ...val, ...from, ...(begin ? { accumulation: 'historical' as const } : {}) })
      .then(async (r) => {
        // A row carries only the posting's own mark. The entry's is known for the entries in
        // memory; for older ones, ask which are not cleared.
        const known = new Set(app.txns.map((t) => t.index));
        const older = r.some((x) => x.txnIndex && !x.posting.status && !known.has(x.txnIndex));
        const open = older && app.onStatement(acct) ? await engine.register(acct, { ...from, unmarked: true, pending: true }) : [];
        if (!on) return;
        rows = r;
        openOlder = new Set(open.filter((x) => !x.posting.status).map((x) => x.txnIndex));
        loadedFor = acct;
        loadedRev = rev;
        settle();
        error = null;
      })
      .catch((e) => {
        if (on) error = e;
      });
    return () => (on = false);
  });
  let loadedFor = '';
  let loadedRev = '';
  let openOlder = $state.raw<Set<number>>(new Set());

  // ------------------------------------------------------------------ ticking
  interface Entry { r: RegisterRow; key: string; nth: number; mark: Status }
  const entries = $derived.by((): Entry[] => {
    const header = new Map(app.txns.map((t) => [t.index, t.status]));
    const count = new Map<string, number>();
    return (rows ?? []).map((r) => {
      const at = `${r.txnIndex}|${r.posting.account}`;
      const nth = count.get(at) ?? 0;
      count.set(at, nth + 1);
      const mark = markOf(header.get(r.txnIndex) ?? (openOlder.has(r.txnIndex) ? '' : '*'), r.posting.status);
      return { r, nth, mark, key: `${at}|${nth}` };
    });
  });
  const tickable = $derived(app.onStatement(account));
  /** Ticks shown at once and saved in the background, one save at a time: taps made meanwhile go together in the next. */
  const wanted = new SvelteMap<string, Status>();
  let queue = new Map<string, { e: Entry; status: Status }>();
  let saving = false;
  /** Drop what the list itself now shows. */
  function settle() {
    if (!saving && !queue.size) wanted.clear();
  }
  function toggle(e: Entry) {
    const status: Status = (wanted.get(e.key) ?? e.mark) === '*' ? '' : '*';
    wanted.set(e.key, status);
    queue.set(e.key, { e, status });
    void save();
  }
  async function save() {
    if (saving) return;
    saving = true;
    while (queue.size) {
      const batch = [...queue.values()];
      queue = new Map();
      try {
        for (const status of ['*', ''] as const) {
          const some = batch.filter((b) => b.status === status).map((b) => ({ ...b.e.r, nth: b.e.nth }));
          if (!some.length) continue;
          const what = some.length === 1 ? `“${plainDescription(some[0]!.description)}”` : `${some.length} entries`;
          await markPostings(some, status, `mark ${what} ${status ? 'cleared' : 'not cleared'}`);
          // Ticking is undone by ticking again; a tick taken off by a stray tap is easy to miss.
          if (!status) toasts.show(`${what} no longer cleared`, { action: { label: 'Undo', run: app.undoLast()! } });
        }
      } catch (e) {
        for (const b of batch) if (!queue.has(b.e.key)) wanted.delete(b.e.key);
        toasts.show(e instanceof SaveError ? (e.errors[0]?.message ?? 'Not saved') : (e as Error).message, { tone: 'error' });
      }
    }
    saving = false;
    if (loadedRev === app.revision) settle();
  }
  /** What has cleared so far, to hold against the bank's own figure. */
  let clearedNow = $state.raw<MixedAmount | null>(null);
  $effect(() => {
    const acct = account;
    if (!app.revision || !app.engine || !tickable) return void (clearedNow = null);
    let on = true;
    app.engine
      .balance({ query: [accountQuery(acct)], period: { end: tomorrow }, cleared: true, depth: 1 })
      .then((b) => on && (clearedNow = b.total))
      .catch(() => on && (clearedNow = null));
    return () => (on = false);
  });
  const notCleared = $derived(entries.filter((e) => e.r.txnIndex && e.r.date <= today && (wanted.get(e.key) ?? e.mark) !== '*').length);

  const shown = $derived([...entries].reverse().slice(0, limit));
  const today = todayISO();
  const tomorrow = (() => {
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const months = $derived.by(() => {
    const out: { month: string; rows: { e: Entry; first: boolean }[] }[] = [];
    let last = '';
    for (const e of shown) {
      const r = e.r;
      const month = r.date.slice(0, 7);
      if (out[out.length - 1]?.month !== month) out.push({ month, rows: [] });
      out[out.length - 1]!.rows.push({ e, first: r.date !== last });
      last = r.date;
    }
    return out;
  });
  const parents = $derived(account.split(':').slice(0, -1).map((part, i, all) => ({ part, full: all.slice(0, i + 1).join(':') })));
  const children = $derived(app.accounts.filter((a) => a.name.startsWith(account + ':') && a.name.slice(account.length + 1).indexOf(':') < 0 && a.used));
  /** Entries dated later than today don't count towards today's balance. */
  const upToToday = $derived(rows?.filter((r) => r.date <= today) ?? []);
  const balanceNow = $derived(upToToday.length ? upToToday[upToToday.length - 1]!.balance : []);
  const later = $derived(!!rows && rows.length > upToToday.length);
  const main = $derived(chartCommodity());
  /** The other side of the entry. */
  const others = $derived.by(() => {
    const m = new Map<number, string>();
    for (const t of app.txns) m.set(t.index, [...new Set(t.postings.filter((p) => p.account !== account).map((p) => app.short(p.account)))].join(', '));
    return m;
  });

  async function open(r: RegisterRow) {
    const t = await app.findTxn(r.txnIndex, r.date);
    if (t) editor.show(t);
  }
  let renaming = $state(false);
  let choosing = $state(false);
  /** Green for more and red for less only means something where it is your own money. */
  const ownMoney = $derived(['A', 'C', 'L'].includes(app.accounts.find((a) => a.name === account)?.type ?? 'A'));
</script>

<RenameAccount bind:open={renaming} {account} />
<SymbolPicker bind:open={choosing} {account} />
{#if parents.length}
  <nav class="crumbs" aria-label="Account path">
    {#each parents as c (c.full)}<a href={href('account', c.full)}>{c.part}</a><span aria-hidden="true">:</span>{/each}<span>{account.split(':').pop()}</span>
  </nav>
{/if}

<div class="panel summary">
  <div class="top">
    <div>
      <p class="muted">{settings.v.valuation === 'gain' ? 'Unrealised gain today' : 'Balance today'}</p>
      <p class="big"><Money value={balanceNow} /></p>
    </div>
    <button class="pic" type="button" onclick={() => (choosing = true)} aria-label="Change the symbol of {app.label(account)}" title="Change the symbol"><Symbol sym={app.symbol(account)} size={48} /></button>
  </div>
  {#if later}<p class="muted small">With later-dated entries: <Money value={rows![rows!.length - 1]!.balance} /></p>{/if}
  {#if tickable && rows?.length && clearedNow?.length && notCleared}<p class="muted small">Cleared: <Money value={clearedNow} />, {notCleared} still to clear</p>{/if}
  <div class="actions">
    <a class="chip" href="{href('reconcile')}?account={encodeURIComponent(account)}">Reconcile</a>
    <button class="chip" type="button" onclick={() => exportCsv(['register', '-E', accountQuery(account)], valuationOpts(), `register-${account.replace(/[^\w]+/g, '-')}`)}>Export CSV</button>
    <button class="chip" type="button" onclick={() => (renaming = true)} disabled={app.readOnly}>Rename</button>
    <ValueIn />
  </div>
  {#if children.length}
    <p class="subs"><span class="muted">Includes</span> {#each children as c, i (c.name)}{#if i},&#32;{/if}<a href={href('account', c.name)}>{c.name.slice(account.length + 1)}</a>{/each}</p>
  {/if}
</div>

{#if error}
  <ErrorPanel title="hledger couldn't list this account" errors={error.errors ?? [{ kind: 'internal', message: String(error) }]} />
{:else if !rows}
  <div class="panel">{#each Array(6) as _, i (i)}<div class="sk"><div class="skeleton" style="width:60%;height:14px"></div></div>{/each}</div>
{:else if rows.length === 0}
  <div class="panel muted">Nothing has been entered in this account yet.</div>
{:else}
  {#each months as g, i (g.month)}
    <section aria-labelledby="r-{g.month}">
      <header class="month"><h2 id="r-{g.month}">{monthOnly(g.month)}</h2>{#if i === 0}<p class:ticks={tickable}>amount / balance</p>{/if}</header>
      <ul class="panel">
        {#each g.rows as { e, first } (e.key)}
          {@const r = e.r}
          {@const mark = wanted.get(e.key) ?? e.mark}
          {@const d = splitDescription(r.description)}
          {@const day = dayParts(r.date)}
          <li>
            <button type="button" class="row" onclick={() => open(r)} disabled={!r.txnIndex}>
              <span class="day"><span class="sr-only">{r.date}</span>{#if first}<span aria-hidden="true"><strong class="num">{day.day}</strong>{day.weekday}</span>{/if}</span>
              <span class="main">
                <span class="title">{d.payee || '(no description)'}</span>
                <span class="sub">{#if mark === '!'}<mark>Pending</mark> {/if}{subline(d.note.toLowerCase() === app.short(account).toLowerCase() ? '' : d.note, others.get(r.txnIndex) ?? '', r.posting.account !== account ? `in ${app.short(r.posting.account)}` : '')}</span>
              </span>
              <span class="amt">
                <Money value={r.posting.amount} color={ownMoney} signed={false} plain={main} />
                <small><span class="sr-only">balance </span><Money value={r.balance} plain={main} /></small>
              </span>
            </button>
            {#if tickable && r.txnIndex}<Tick {mark} label="{plainDescription(r.description)}, {shortDate(r.date)}" disabled={app.readOnly} onclick={() => toggle(e)} />{:else if tickable}<span class="notick"></span>{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  {#if rows.length > limit}<p class="more"><button class="btn small" type="button" onclick={() => (limit += 300)}>Show more</button></p>
  {:else if since && !all}<p class="more"><button class="btn small" type="button" onclick={() => (all = true)}>Show entries before {monthName(since)}</button></p>{/if}
{/if}

<style>
  .crumbs { display: flex; gap: 4px; flex-wrap: wrap; font-size: var(--fs-s); color: var(--text-3); }
  .crumbs { padding: 0 4px 8px; }
  .summary { padding-block: 14px; }
  .big { font-size: var(--fs-hero); line-height: 1.15; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .top > div { min-width: 0; }
  .big :global(.money) { text-align: left; }
  .pic { flex: none; padding: 0; border: 0; background: none; border-radius: 12px; }
  .pic:hover { filter: brightness(0.96); }
  .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 12px; }
  .subs { font-size: var(--fs-s); margin-top: 6px; overflow-wrap: anywhere; }
  .month {
    position: sticky; top: calc(54px + var(--safe-t)); z-index: 1; display: flex; justify-content: space-between; align-items: baseline; gap: 12px;
    padding: 16px 4px 6px; background: var(--bg); font-size: var(--fs-s);
  }
  .month h2 { font-size: var(--fs-s); }
  .month p { color: var(--text-3); }
  ul { list-style: none; margin: 0; padding-block: 2px; }
  li { display: flex; }
  li + li { border-top: 1px solid var(--border); }
  .panel { max-width: 60rem; }
  section { max-width: 60rem; }
  .ticks { padding-right: 43px; }
  .notick { width: 31px; flex: none; }
  .row { flex: 1; min-width: 0; display: grid; grid-template-columns: 2.4rem minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 10px 0 9px; border: 0; background: none; text-align: left; min-height: 56px; }
  .row:not(:disabled):hover .title { text-decoration: underline; }
  .row:disabled { cursor: default; color: inherit; }
  .day { font-size: 0.75rem; color: var(--text-3); }
  .day strong { display: block; font-size: var(--fs-l); line-height: 1.2; color: var(--text); }
  .main { display: grid; min-width: 0; gap: 1px; }
  .title, .sub { overflow-wrap: anywhere; }
  .sub, .amt small { font-size: var(--fs-xs); color: var(--text-3); }
  .amt { display: grid; justify-items: end; gap: 1px; }
  .more { display: flex; justify-content: center; padding: 14px; }
  .sk { padding: 20px 0; border-bottom: 1px solid var(--border); }
  .title { font-weight: 600; }
  @media (min-width: 960px) { .month { top: 64px; } .row { grid-template-columns: 3.2rem minmax(0, 1fr) auto; } }
</style>

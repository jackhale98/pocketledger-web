<script lang="ts">
  import type { RegisterRow } from '$lib/contracts/engine';
  import { EngineCallError } from '$lib/engine/client';
  import { app } from '../state/app.svelte';
  import { valuationOpts } from '../state/settings.svelte';
  import { editor } from '../state/editor.svelte';
  import { href } from '../state/router.svelte';
  import RenameAccount from '../components/RenameAccount.svelte';
  import Money from '../components/Money.svelte';
  import ValueIn from '../components/ValueIn.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import { exportCsv } from '../lib/export';
  import { accountQuery } from '$lib/engine/args';
  import { splitDescription, subline } from '../lib/names';
  import { dayParts, monthName } from '../lib/periods';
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
    app.engine
      .register(acct, { ...val, ...(begin ? { period: { begin }, accumulation: 'historical' as const } : {}) })
      .then((r) => {
        if (!on) return;
        rows = r;
        loadedFor = acct;
        error = null;
      })
      .catch((e) => {
        if (on) error = e;
      });
    return () => (on = false);
  });
  let loadedFor = '';
  const shown = $derived(rows ? [...rows].reverse().slice(0, limit) : []);
  const today = todayISO();
  const months = $derived.by(() => {
    const out: { month: string; rows: { r: RegisterRow; first: boolean }[] }[] = [];
    let last = '';
    for (const r of shown) {
      const month = r.date.slice(0, 7);
      if (out[out.length - 1]?.month !== month) out.push({ month, rows: [] });
      out[out.length - 1]!.rows.push({ r, first: r.date !== last });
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
  /** Green for more and red for less only means something where it is your own money. */
  const ownMoney = $derived(['A', 'C', 'L'].includes(app.accounts.find((a) => a.name === account)?.type ?? 'A'));
</script>

<RenameAccount bind:open={renaming} {account} />
{#if parents.length}
  <nav class="crumbs" aria-label="Account path">
    {#each parents as c (c.full)}<a href={href('account', c.full)}>{c.part}</a><span aria-hidden="true">:</span>{/each}<span>{account.split(':').pop()}</span>
  </nav>
{/if}

<div class="summary">
  <p class="muted">{settings.v.valuation === 'gain' ? 'Unrealised gain today' : 'Balance today'}</p>
  <p class="big"><Money value={balanceNow} /></p>
  {#if later}<p class="muted small">With later-dated entries: <Money value={rows![rows!.length - 1]!.balance} /></p>{/if}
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
  <div class="card">{#each Array(6) as _, i (i)}<div class="sk"><div class="skeleton" style="width:60%;height:14px"></div></div>{/each}</div>
{:else if rows.length === 0}
  <div class="card card-pad muted">Nothing has been entered in this account yet.</div>
{:else}
  {#each months as g, i (g.month)}
    <section aria-labelledby="r-{g.month}">
      <header class="month"><h2 id="r-{g.month}">{monthName(g.month)}</h2>{#if i === 0}<p>amount / balance</p>{/if}</header>
      <ul>
        {#each g.rows as { r, first }, k (k)}
          {@const d = splitDescription(r.description)}
          {@const day = dayParts(r.date)}
          <li>
            <button type="button" class="row" onclick={() => open(r)} disabled={!r.txnIndex}>
              <span class="day"><span class="sr-only">{r.date}</span>{#if first}<span aria-hidden="true"><strong class="num">{day.day}</strong>{day.weekday}</span>{/if}</span>
              <span class="main">
                <span class="title">{d.payee || '(no description)'}</span>
                <span class="sub">{#if r.posting.status === '!'}<mark>Pending</mark> {/if}{subline(d.note.toLowerCase() === app.short(account).toLowerCase() ? '' : d.note, others.get(r.txnIndex) ?? '', r.posting.account !== account ? `in ${app.short(r.posting.account)}` : '')}</span>
              </span>
              <span class="amt">
                <Money value={r.posting.amount} color={ownMoney} signed={false} plain={main} />
                <small><span class="sr-only">balance </span><Money value={r.balance} plain={main} /></small>
              </span>
            </button>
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
  .summary { padding: 8px 0 14px; }
  .big { font-size: var(--fs-hero); line-height: 1.15; font-weight: 600; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .actions { display: flex; gap: 0 22px; align-items: center; flex-wrap: wrap; margin-top: 4px; }
  .subs { font-size: var(--fs-s); margin-top: 6px; overflow-wrap: anywhere; }
  .month {
    position: sticky; top: calc(54px + var(--safe-t)); z-index: 1; display: flex; justify-content: space-between; align-items: baseline; gap: 12px;
    padding: 8px 0 6px; background: var(--bg); border-bottom: 1.5px solid var(--rule); font-size: var(--fs-xs);
  }
  .month h2 { font-size: var(--fs-xs); }
  .month p { color: var(--text-3); }
  section + section { padding-top: 14px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-bottom: 1px solid var(--border); }
  .row { width: 100%; display: grid; grid-template-columns: 2.4rem minmax(0, 1fr) auto; gap: 8px; align-items: start; padding: 10px 0 9px; border: 0; background: none; text-align: left; min-height: 56px; }
  .row:not(:disabled):hover { background: var(--surface-2); }
  .row:disabled { cursor: default; color: inherit; }
  .day { font-size: 0.75rem; color: var(--text-3); }
  .day strong { display: block; font-size: var(--fs-l); line-height: 1.2; color: var(--text); }
  .main { display: grid; min-width: 0; gap: 1px; }
  .title, .sub { overflow-wrap: anywhere; }
  .sub, .amt small { font-size: var(--fs-xs); color: var(--text-3); }
  .amt { display: grid; justify-items: end; gap: 1px; }
  .more { display: flex; justify-content: center; padding: 14px; }
  .sk { padding: 20px 0; border-bottom: 1px solid var(--border); }
  @media (min-width: 960px) { .month { top: 62px; } .row { grid-template-columns: 3.2rem minmax(0, 1fr) auto; padding-inline: 4px; } }
</style>

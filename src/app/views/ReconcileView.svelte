<script lang="ts">
  // Reconcile an account against a statement: tick the postings on the statement, match the
  // balance, then mark them cleared and, when it means something, record the balance.
  // Without an account, the accounts there are and how much of each is still to check.
  import { untrack } from 'svelte';
  import type { MixedAmount } from '$lib/contracts/amount';
  import type { RegisterRow } from '$lib/contracts/engine';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { accountQuery } from '$lib/engine/args';
  import { writer } from '$lib/journal/writer';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { href, router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import { journalAmount, parseAmountInput, todayISO, toJournalNumber } from '../lib/amounts';
  import { amountKey, markPostings } from '../lib/clearing';
  import { humanDate, shortDate } from '../lib/periods';
  import { plainDescription } from '../lib/names';
  import { styleOf } from '../lib/primary';
  import Icon from '../components/Icon.svelte';
  import Money from '../components/Money.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';

  type Row = RegisterRow & { key: string };
  const account = $derived(router.route.view === 'reconcile' ? (router.route.query.get('account') ?? '') : '');
  let date = $state(todayISO());
  let target = $state('');
  let commodity = $state('');
  let open = $state.raw<Row[] | null>(null);
  let clearedTotal = $state.raw<MixedAmount>([]);
  /** Ticked postings, by content, so ticks survive a reload. */
  let ticked = $state.raw<Set<string>>(new Set());
  let record = $state(true);
  let anyway = $state(false);
  let busy = $state(false);
  let errors = $state<SaveError | null>(null);
  let search = $state('');
  let errorBox = $state<HTMLElement>();
  $effect(() => errorBox?.scrollIntoView({ block: 'center' }));

  const known = $derived(app.accounts.some((a) => a.name === account));
  const to = (name: string) => `${href('reconcile')}?account=${encodeURIComponent(name)}`;
  /** Two identical postings on a day are two things to tick: number them. */
  function keyed(rows: RegisterRow[]): Row[] {
    const seen = new Map<string, number>();
    return rows.map((r) => {
      const k = `${r.date}|${r.description}|${r.posting.account}|${amountKey(r.posting)}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return { ...r, key: `${k}|${n}` };
    });
  }
  const nextDay = (d: string) => {
    const x = new Date(d + 'T00:00:00Z');
    x.setUTCDate(x.getUTCDate() + 1);
    return x.toISOString().slice(0, 10);
  };

  // ------------------------------------------------------------------ unfinished work
  // Checking a statement means switching to the bank's app and back, and phones throw pages
  // away meanwhile: what was ticked and typed is kept on this device until it is saved.
  interface Kept { date: string; target: string; commodity: string; ticked: string[] }
  /** By id: a sync replaces the record of the open journal, which is no reason to start over. */
  const vaultId = $derived(app.vault?.id ?? '');
  const store = () => `pl:reconcile:${vaultId}`;
  function keptAll(): Record<string, Kept> {
    try {
      return JSON.parse(localStorage.getItem(store()) ?? '{}') as Record<string, Kept>;
    } catch {
      return {};
    }
  }
  let started = $state.raw<Record<string, Kept>>({});
  let current = '';
  $effect(() => {
    const a = account;
    if (!vaultId) return;
    untrack(() => {
      started = keptAll();
      const k = started[a];
      date = k?.date ?? todayISO();
      target = k?.target ?? '';
      commodity = k?.commodity ?? '';
      ticked = new Set(k?.ticked);
      open = null;
      search = '';
      errors = null;
      anyway = false;
      current = a;
    });
  });
  $effect(() => {
    const now: Kept = { date, target, commodity, ticked: [...ticked] };
    const a = account;
    if (!a || a !== current || !vaultId) return;
    const all = keptAll();
    if (now.target.trim() || now.ticked.length) all[a] = now;
    else delete all[a];
    try {
      localStorage.setItem(store(), JSON.stringify(all));
    } catch {
      /* private mode: kept only while this page is open */
    }
  });

  // ------------------------------------------------------------------ the accounts
  interface Line { name: string; todo: number; balance: MixedAmount; checked: string | null }
  let lines = $state.raw<Line[] | null>(null);
  $effect(() => {
    const engine = app.engine;
    if (!app.revision || !engine || account) return;
    let on = true;
    const upTo = { query: ['type:ACL'], period: { end: nextDay(todayISO()) } };
    // The last balance written down for each account, among the entries in memory.
    const checked = new Map<string, string>();
    for (const t of app.txns) for (const p of t.postings) if (p.assertion && t.date > (checked.get(p.account) ?? '')) checked.set(p.account, t.date);
    Promise.all([engine.balance({ ...upTo, empty: true }), engine.balance({ ...upTo, unmarked: true, pending: true, count: true })])
      .then(([all, todo]) => {
        if (!on) return;
        const n = new Map(todo.rows.map((r) => [r.account, Number(r.amount[0]?.quantity ?? 0)]));
        lines = all.rows.map((r) => ({ name: r.account, balance: r.amount, todo: n.get(r.account) ?? 0, checked: checked.get(r.account) ?? null }));
      })
      .catch((e) => {
        if (on) errors = new SaveError([{ kind: 'internal', message: (e as Error).message }]);
      });
    return () => (on = false);
  });
  const groups = $derived([
    { title: 'To check', list: (lines ?? []).filter((l) => l.todo || started[l.name]) },
    { title: 'All cleared', list: (lines ?? []).filter((l) => !l.todo && !started[l.name]) },
  ]);

  $effect(() => {
    const a = account;
    const d = date;
    const engine = app.engine;
    if (!app.revision || !engine || !known || !d) return;
    let on = true;
    const end = nextDay(d);
    // Unmarked and pending postings up to the statement date, and the cleared balance.
    Promise.all([engine.register(a, { period: { end }, unmarked: true, pending: true }), engine.balance({ query: [accountQuery(a)], period: { end }, cleared: true, depth: 1 })])
      .then(([rows, bal]) => {
        if (!on) return;
        open = keyed(rows);
        clearedTotal = bal.total;
        const still = new Set(open.map((r) => r.key));
        ticked = new Set([...ticked].filter((k) => still.has(k)));
      })
      .catch((e) => {
        if (on) errors = new SaveError([{ kind: 'internal', message: (e as Error).message }]);
      });
    return () => (on = false);
  });

  const all = $derived(open ?? []);
  const commodities = $derived([...new Set([...clearedTotal.map((a) => a.commodity), ...all.flatMap((r) => r.posting.amount.map((a) => a.commodity))])]);
  $effect(() => {
    if (!commodities.includes(commodity) && commodities.length) commodity = commodities[0]!;
  });
  const style = $derived(styleOf(commodity || '$'));
  const qty = (r: RegisterRow) => dec(r.posting.amount.find((a) => a.commodity === commodity)?.quantity ?? '0');
  const cleared = $derived(dec(clearedTotal.find((a) => a.commodity === commodity)?.quantity ?? '0'));
  const shown = $derived(search.trim() ? all.filter((r) => `${r.description} ${r.posting.account} ${r.posting.amount.map((a) => a.quantity).join(' ')}`.toLowerCase().includes(search.trim().toLowerCase())) : all);
  const tickedRows = $derived(all.filter((r) => ticked.has(r.key)));
  const left = $derived(all.filter((r) => !ticked.has(r.key) && !qty(r).isZero()));
  const tickedSum = $derived(tickedRows.reduce((s, r) => s.plus(qty(r)), dec(0)));
  /** A card or loan statement says what is owed, as a plain number; the journal holds that as a negative balance. */
  const owed = $derived(app.accounts.find((a) => a.name === account)?.type === 'L');
  const asSaid = (v: ReturnType<typeof dec>) => (owed ? v.neg() : v);
  const typed = $derived(parseAmountInput(target, style.decimalMark));
  const said = $derived(typed.quantity == null ? null : asSaid(dec(typed.quantity)));
  /** What is still to find, as it will be posted to this account. */
  const diff = $derived(said && said.minus(cleared.plus(tickedSum)));
  const matched = $derived(!!diff?.isZero());
  const f = (v: ReturnType<typeof dec>) => formatAmount({ commodity, quantity: v.toString(), style });
  /** hledger's assertion is about the whole balance, so it can only hold when nothing is outstanding. */
  const canRecord = $derived(matched && left.length === 0);
  const subaccounts = $derived(app.accounts.some((a) => a.name.startsWith(account + ':')));

  function toggle(r: Row) {
    const s = new Set(ticked);
    if (s.has(r.key)) s.delete(r.key);
    else s.add(r.key);
    ticked = s;
    anyway = false;
  }
  // ------------------------------------------------------------------ what would make it match
  type Hint = { keys: string[]; on: boolean; text: string } | { text: string; keys?: undefined };
  const named = (r: Row) => `${plainDescription(r.description)} (${shortDate(r.date)})`;
  const hint = $derived.by((): Hint | null => {
    if (!diff || diff.isZero() || !all.length) return null;
    const free = all.filter((r) => !ticked.has(r.key) && !qty(r).isZero());
    const one = (list: Row[], want: typeof diff, on: boolean): Hint | null => {
      const hits = list.filter((r) => qty(r).eq(want));
      if (!hits.length) return null;
      if (new Set(hits.map((r) => r.description)).size === 1) return { keys: [hits[0]!.key], on, text: on ? `${named(hits[0]!)} is for exactly that.` : `Without ${named(hits[0]!)} it matches.` };
      return { text: `${hits.length} ${on ? 'entries' : 'ticked entries'} are for exactly that: ${hits.slice(0, 3).map(named).join(', ')}${hits.length > 3 ? ' and more' : ''}.` };
    };
    const single = one(free, diff, true) ?? one(tickedRows, diff.neg(), false);
    if (single) return single;
    if (free.length > 1 && free.reduce((s, r) => s.plus(qty(r)), dec(0)).eq(diff)) return { keys: free.map((r) => r.key), on: true, text: `All ${free.length} entries left come to exactly that.` };
    // Two together, only when there is no doubt which two.
    if (free.length > 400) return null;
    const by = new Map<string, Row[]>();
    let pair: [Row, Row] | null = null;
    for (const r of free) {
      for (const o of by.get(diff.minus(qty(r)).toString()) ?? []) {
        if (pair) return null;
        pair = [o, r];
      }
      const q = qty(r).toString();
      by.set(q, [...(by.get(q) ?? []), r]);
    }
    return pair && { keys: pair.map((r) => r.key), on: true, text: `${named(pair[0])} and ${named(pair[1])} come to exactly that.` };
  });
  function follow(h: Hint) {
    if (!h.keys) return;
    const s = new Set(ticked);
    for (const k of h.keys) if (h.on) s.add(k);
    else s.delete(k);
    ticked = s;
  }
  /** On the statement but not in the journal: a new entry with this side filled in. */
  function addMissing() {
    editor.openNew({
      date,
      description: '',
      postings: [{ account: '' }, { account, ...(diff && !diff.isZero() ? { amount: toJournalNumber(diff.toString(), style), commodity } : {}) }],
    });
  }

  function flipSign() {
    const v = target.trim();
    target = v.startsWith('-') ? v.slice(1) : `-${v}`;
  }
  async function edit(r: RegisterRow) {
    const t = await app.findTxn(r.txnIndex, r.date);
    if (t) editor.show(t);
  }

  async function finish(withBalance = record) {
    if (!app.vault || !(tickedRows.length || (canRecord && record))) return;
    // Only a balance that was typed can disagree.
    if (diff && !matched && !anyway) {
      anyway = true;
      return;
    }
    busy = true;
    errors = null;
    const count = tickedRows.length;
    const name = app.short(account);
    const complete = matched;
    try {
      await markPostings(tickedRows, '*', `reconcile ${account}`, (files) =>
        withBalance && canRecord && said
          ? writer.apply(
              files,
              writer.planAdd(
                makeSnapshot(files, app.vault!.rootFile),
                {
                  date,
                  status: '*',
                  description: 'Reconciled with statement',
                  postings: [{ account, amount: '0', commodity, assertion: `${subaccounts ? '=*' : '='} ${journalAmount(commodity, said.toString(), style)}` }],
                },
                { targetFile: app.addTargetFile() },
              ),
            )
          : files,
      );
      toasts.show(count ? `${count} cleared in ${name}` : `Balance of ${name} recorded`, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
      ticked = new Set();
      if (complete) target = '';
      anyway = false;
    } catch (e) {
      errors = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      busy = false;
    }
  }
</script>

{#if !account}
  {#if errors}<ErrorPanel title="hledger couldn't list the accounts" errors={errors.errors} />{/if}
  {#if !lines}
    {#if !errors}<div class="card card-pad"><div class="skeleton" style="height:180px"></div></div>{/if}
  {:else if !lines.length}
    <p class="muted sm">Reconciling checks an account against its statement. Accounts appear here once something has been entered in them.</p>
  {:else}
    <p class="muted sm intro">Choose the account you have a statement for.</p>
    {#each groups as g (g.title)}
      {#if g.list.length}
        <section aria-label={g.title}>
          <h2 class="rule">{g.title}</h2>
          <ul>
            {#each g.list as l (l.name)}
              <li><a class="acct" href={to(l.name)}>
                <span class="desc"><span class="nm">{app.short(l.name)}</span><small class="muted">{#if started[l.name]}<mark>Started</mark> {/if}{[l.todo ? `${l.todo} to check` : '', l.checked ? `balance checked ${shortDate(l.checked)}` : ''].filter(Boolean).join(', ')}</small></span>
                <span class="num"><Money value={l.balance} /></span>
                <Icon name="chevron-right" size={18} />
              </a></li>
            {/each}
          </ul>
        </section>
      {/if}
    {/each}
  {/if}
{:else if !known}
  <p class="sm">{app.accounts.length ? `There is no account named ${account}.` : ''} <a href={href('reconcile')}>All accounts</a></p>
{:else}
  <div class="who">
    <h2 title={account}>{app.short(account)}</h2>
    <a class="link" href={href('account', account)}>All its entries</a>
    <a class="link" href={href('reconcile')}>Other accounts</a>
  </div>
  <div class="setup">
    <label class="field"><span>Statement date</span><input class="input" type="date" bind:value={date} /></label>
    <div class="field">
      <label class="label" for="rec-bal">{owed ? 'Owed on the statement' : 'Balance on the statement'}</label>
      <div class="bal">
        <button type="button" class="sign" onclick={flipSign} aria-label="Change the sign">±</button>
        <input id="rec-bal" class="input num" inputmode="decimal" autocomplete="off" bind:value={target} placeholder={f(dec(0))} aria-invalid={!!typed.error} />
        {#if commodities.length > 1}
          <label class="sr-only" for="rec-comm">Currency</label>
          <select id="rec-comm" class="input comm" bind:value={commodity}>{#each commodities as c (c)}<option value={c}>{c}</option>{/each}</select>
        {/if}
      </div>
    </div>
  </div>

  <section aria-label="Not yet cleared">
    <div class="tools">
      <h2>Not cleared by {shortDate(date)}{#if all.length}{' '}<span class="muted">{all.length}</span>{/if}</h2>
      {#if all.length > 8}
        <label class="sr-only" for="rec-search">Find an entry</label>
        <input id="rec-search" class="input search" type="search" placeholder="Find" autocomplete="off" autocapitalize="off" bind:value={search} />
      {/if}
      {#if all.length}<button class="link" type="button" onclick={() => (ticked = ticked.size ? new Set() : new Set(shown.map((r) => r.key)))}>{ticked.size ? 'Untick all' : 'Tick all'}</button>{/if}
    </div>
    {#if open && all.length === 0}<p class="muted sm">Everything up to this date is cleared.</p>{/if}
    <ul>
      {#each shown as r (r.key)}
        <li>
          <label>
            <input type="checkbox" checked={ticked.has(r.key)} onchange={() => toggle(r)} />
            <span class="desc">{plainDescription(r.description)}<small class="muted">{humanDate(r.date)}{#if r.posting.account !== account}, {app.short(r.posting.account)}{/if}{#if r.posting.status === '!'}, <mark>pending</mark>{/if}</small></span>
            <span><Money value={r.posting.amount} color /></span>
          </label>
          <button class="icon-btn" type="button" onclick={() => edit(r)} aria-label="Open {plainDescription(r.description)}"><Icon name="chevron-right" size={18} /></button>
        </li>
      {/each}
    </ul>
    <p class="missing"><button class="link" type="button" onclick={addMissing} disabled={app.readOnly}>Add an entry that’s missing</button></p>
  </section>

  {#if errors}
    <div bind:this={errorBox}><ErrorPanel title="hledger rejected this; nothing was saved" errors={errors.errors} />
    {#if canRecord && record && tickedRows.length}<p class="sm">An entry dated differently can upset the balance check. <button class="link" type="button" disabled={busy} onclick={() => finish(false)}>Clear them without recording the balance</button></p>{/if}</div>
  {/if}
  <div class="finish">
    {#if hint}
      <p class="sm wide" role="status">{hint.text}{#if hint.keys}{' '}<button class="link" type="button" onclick={() => follow(hint!)}>{hint.on ? (hint.keys.length > 1 ? 'Tick them' : 'Tick it') : 'Untick it'}</button>{/if}</p>
    {/if}
    {#if canRecord}
      <label class="check wide"><input type="checkbox" bind:checked={record} /> <span>Record this balance too, so hledger warns you if a later change breaks it</span></label>
    {:else if matched && left.length}
      <p class="muted sm wide">{left.length === 1 ? 'One entry is' : `${left.length} entries are`} still outstanding, so the balance itself won't be recorded: hledger checks the whole account, not just what has cleared.</p>
    {:else if anyway && diff}
      <p class="sm wide" role="status">{f(diff.abs())} is unaccounted for. You can still clear what you ticked and find the rest later.</p>
    {/if}
    <p class="status num" aria-live="polite">
      <span class="diff">{#if diff == null}{ticked.size} ticked{:else if matched}<mark>Matches</mark>{:else}<strong>{f(diff.abs())}</strong> {asSaid(diff).isNegative() ? 'too much' : 'to find'}{/if}</span>
      <small class="muted">Cleared and ticked {f(asSaid(cleared.plus(tickedSum)))}{owed ? ' owed' : ''}</small>
    </p>
    <button class="btn primary" type="button" onclick={() => finish()} disabled={busy || !(tickedRows.length || (canRecord && record)) || app.readOnly}>{busy ? 'Saving…' : !tickedRows.length ? (canRecord ? 'Record the balance' : 'Mark cleared') : anyway && diff && !matched ? `Clear ${tickedRows.length} anyway` : `Mark ${tickedRows.length} cleared`}</button>
  </div>
{/if}

<style>
  .intro { padding: 4px 0 14px; }
  section + section { margin-top: 24px; }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1px solid var(--border-2); }
  .acct { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; padding: 10px 0; text-decoration: none; min-height: 58px; }
  .acct:hover { background: var(--surface-2); }
  .acct > :global(svg) { color: var(--text-3); margin-right: -4px; }
  .who { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 18px; padding: 2px 0 8px; }
  .who h2 { flex: 1 1 auto; overflow-wrap: anywhere; }
  .setup { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr)); gap: 12px; padding: 4px 0 14px; }
  .bal { display: flex; gap: 6px; }
  .bal .input.num { flex: 1; min-width: 0; }
  .sign { width: 40px; flex: none; border: 1px solid var(--border-strong); border-radius: var(--radius); background: none; font-weight: 600; }
  .comm { width: auto; flex: none; }
  .sm { font-size: var(--fs-s); }
  .tools { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; padding: 10px 0 8px; border-top: 1px solid var(--border-2); }
  .tools h2 { flex: 1 1 auto; font-size: var(--fs); }
  .search { width: auto; flex: 0 1 10rem; --h: 38px; padding-inline: 10px; }
  .tools + .sm { padding-bottom: 12px; }
  .missing { padding: 8px 0 14px; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  li { display: flex; align-items: flex-start; border-bottom: 1px solid var(--border); }
  li label { flex: 1; min-width: 0; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; padding: 10px 0; cursor: pointer; }
  .icon-btn { width: 34px; margin-right: -10px; color: var(--text-3); }
  .desc { display: grid; overflow-wrap: anywhere; }
  small { font-size: var(--fs-xs); }
  /* Always in reach: how far off it is, and the button. */
  .finish {
    position: sticky; z-index: 5; bottom: calc(var(--nav-h) + var(--safe-b)); display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px 14px;
    margin: 0 calc(-1 * var(--gutter)); padding: 10px var(--gutter); background: var(--bg); border-top: 1px solid var(--border-2);
  }
  .wide { flex: 1 1 100%; }
  .status { display: grid; }
  .check { display: flex; gap: 12px; align-items: flex-start; font-size: var(--fs-s); }
  @media (min-width: 960px) { .finish { bottom: 0; margin-inline: 0; padding-inline: 0; } }
</style>

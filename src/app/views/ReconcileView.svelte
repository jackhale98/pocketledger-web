<script lang="ts">
  // Reconcile an account against a statement: tick the postings on the statement,
  // match the balance, then mark those postings cleared (posting-level `*`, so the
  // other side of a transfer is untouched) and, when it means something, record the balance.
  import type { RegisterRow, Txn } from '$lib/contracts/engine';
  import { dec, formatAmount } from '$lib/engine/decimal';
  import { accountQuery } from '$lib/engine/args';
  import { draftFromTxn, writer } from '$lib/journal/writer';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import { journalAmount, parseAmountInput, todayISO } from '../lib/amounts';
  import { humanDate, shortDate } from '../lib/periods';
  import { plainDescription } from '../lib/names';
  import { styleOf } from '../lib/primary';
  import Icon from '../components/Icon.svelte';
  import Money from '../components/Money.svelte';
  import Autocomplete from '../components/Autocomplete.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';

  type Row = RegisterRow & { key: string };
  let account = $state(router.route.query.get('account') ?? '');
  let date = $state(todayISO());
  let target = $state('');
  let commodity = $state('');
  let open = $state.raw<Row[] | null>(null);
  let clearedTotal = $state.raw<{ commodity: string; quantity: string }[]>([]);
  /** Ticked postings, by content, so ticks survive a reload. */
  let ticked = $state<Set<string>>(new Set());
  let record = $state(true);
  let anyway = $state(false);
  let busy = $state(false);
  let errors = $state<SaveError | null>(null);
  let search = $state('');

  const assetAccounts = $derived(app.accounts.filter((a) => ['A', 'C', 'L'].includes(a.type ?? '') || /^(assets|liabilities)/.test(a.name)).map((a) => a.name));
  const known = $derived(app.accounts.some((a) => a.name === account));
  const amountKey = (p: { amount: { commodity: string; quantity: string }[] }) => p.amount.map((a) => `${a.commodity} ${dec(a.quantity)}`).join(',');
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
  const typed = $derived(parseAmountInput(target, style.decimalMark));
  const diff = $derived(typed.quantity == null ? null : dec(typed.quantity).minus(cleared.plus(tickedSum)));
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
    if (!matched && !anyway) {
      anyway = true;
      return;
    }
    busy = true;
    errors = null;
    const base = app.files;
    const count = tickedRows.length;
    try {
      const byTxn = new Map<number, { txn: Txn; rows: Row[] }>();
      for (const r of tickedRows) {
        const entry = byTxn.get(r.txnIndex) ?? { txn: (await app.findTxn(r.txnIndex, r.date))!, rows: [] };
        if (!entry.txn?.source) throw new Error(`“${plainDescription(r.description)}” of ${r.date} is no longer where it was. Nothing was changed; try again.`);
        entry.rows.push(r);
        byTxn.set(r.txnIndex, entry);
      }
      // Edit bottom-up so earlier line numbers stay valid.
      const ordered = [...byTxn.values()].sort((a, b) => (a.txn.source!.file === b.txn.source!.file ? b.txn.source!.startLine - a.txn.source!.startLine : a.txn.source!.file < b.txn.source!.file ? -1 : 1));
      let files = { ...base };
      for (const { txn, rows } of ordered) {
        const snap = makeSnapshot(files, app.vault.rootFile);
        const d = draftFromTxn(txn, snap);
        const own = txn.postings.filter((p) => !p.generated);
        const mark = new Set<number>();
        for (const r of rows) {
          const free = (i: number) => !mark.has(i) && d.postings[i]?.account === r.posting.account && d.postings[i]!.status !== '*';
          const same = own.length === d.postings.length ? own.findIndex((p, i) => free(i) && amountKey(p) === amountKey(r.posting)) : -1;
          const i = same >= 0 ? same : d.postings.findIndex((_, k) => free(k));
          if (i >= 0) mark.add(i);
        }
        files = writer.apply(files, writer.planEdit(snap, txn, { ...d, postings: d.postings.map((p, i) => (mark.has(i) ? { ...p, status: '*' as const } : p)) }));
      }
      if (withBalance && canRecord && typed.quantity != null) {
        files = writer.apply(
          files,
          writer.planAdd(
            makeSnapshot(files, app.vault.rootFile),
            {
              date,
              status: '*',
              description: 'Reconciled with statement',
              postings: [{ account, amount: '0', commodity, assertion: `${subaccounts ? '=*' : '='} ${journalAmount(commodity, typed.quantity, style)}` }],
            },
            { targetFile: app.addTargetFile() },
          ),
        );
      }
      await app.commitFiles(files, `reconcile ${account}`, { base });
      toasts.show(count ? `${count} cleared in ${app.short(account)}` : `Balance of ${app.short(account)} recorded`, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
      ticked = new Set();
      anyway = false;
    } catch (e) {
      errors = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      busy = false;
    }
  }
</script>

<div class="setup">
  <div class="field">
    <label class="label" for="rec-acct">Account</label>
    <Autocomplete id="rec-acct" label="Account" bind:value={account} options={assetAccounts} placeholder="assets:checking" />
  </div>
  <label class="field"><span>Statement date</span><input class="input" type="date" bind:value={date} /></label>
  <div class="field">
    <label class="label" for="rec-bal">Balance on the statement</label>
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

{#if !known}
  <p class="muted sm">Choose the account, then copy the date and closing balance from your statement. Tick each entry the statement shows until nothing is left to find.</p>
{:else}
  <div class="status num" aria-live="polite">
    <span>Cleared and ticked <strong>{f(cleared.plus(tickedSum))}</strong></span>
    <span class="diff">{#if diff == null}{ticked.size} ticked{:else if matched}<mark>Matches</mark>{:else}<strong>{f(diff.abs())}</strong> {diff.isNegative() ? 'too much' : 'to find'}{/if}</span>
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
  </section>

  {#if errors}
    <ErrorPanel title="hledger rejected this; nothing was saved" errors={errors.errors} />
    {#if canRecord && record && tickedRows.length}<p class="sm">An entry dated differently can upset the balance check. <button class="link" type="button" disabled={busy} onclick={() => finish(false)}>Clear them without recording the balance</button></p>{/if}
  {/if}
  <div class="finish">
    {#if canRecord}
      <label class="check"><input type="checkbox" bind:checked={record} /> <span>Also record that the balance was {f(dec(typed.quantity ?? 0))}, so hledger warns you if a later change breaks it</span></label>
    {:else if matched && left.length}
      <p class="muted sm">{left.length === 1 ? 'One entry is' : `${left.length} entries are`} still outstanding, so the balance itself won't be recorded: hledger checks the whole account, not just what has cleared.</p>
    {:else if anyway}
      <p class="sm" role="status">{diff ? `${f(diff.abs())} is unaccounted for.` : 'There is no statement balance to compare with.'} You can still clear what you ticked and find the rest later.</p>
    {/if}
    <button class="btn primary" type="button" onclick={() => finish()} disabled={busy || !(tickedRows.length || (canRecord && record)) || app.readOnly}>{!tickedRows.length ? (canRecord ? 'Record the balance' : 'Mark cleared') : anyway && !matched ? `Clear ${tickedRows.length} anyway` : `Mark ${tickedRows.length} cleared`}</button>
  </div>
{/if}

<style>
  .setup { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: 12px; padding: 4px 0 14px; }
  .bal { display: flex; gap: 6px; }
  .bal .input.num { flex: 1; min-width: 0; }
  .sign { width: 40px; flex: none; border: 1px solid var(--border-strong); border-radius: var(--radius); background: none; font-weight: 600; }
  .comm { width: auto; flex: none; }
  .sm { font-size: var(--fs-s); }
  .status { position: sticky; top: calc(54px + var(--safe-t)); z-index: 5; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 16px; padding: 10px 0; background: var(--bg); border-top: 1.5px solid var(--rule); border-bottom: 1px solid var(--border); }
  .tools { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; padding: 12px 0 8px; }
  .tools h2 { flex: 1 1 auto; font-size: var(--fs); }
  .search { width: auto; flex: 0 1 10rem; min-height: 38px; padding: 6px 10px; }
  .tools + .sm { padding-bottom: 12px; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  li { display: flex; align-items: flex-start; border-bottom: 1px solid var(--border); }
  li label { flex: 1; min-width: 0; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; padding: 10px 0; cursor: pointer; }
  .icon-btn { width: 34px; margin-right: -10px; color: var(--text-3); }
  .desc { display: grid; overflow-wrap: anywhere; }
  small { font-size: var(--fs-xs); }
  .finish { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; padding: 16px 0; }
  .finish > :first-child:not(.btn) { flex: 1 1 18rem; max-width: 40rem; }
  .check { display: flex; gap: 12px; align-items: flex-start; font-size: var(--fs-s); }
</style>

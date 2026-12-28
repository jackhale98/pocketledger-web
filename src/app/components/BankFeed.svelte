<script lang="ts">
  // What the bank has and the journal doesn't: new entries to sort and add, entries the person
  // already typed to match, and whether each account ends at the bank's balance.
  import type { CsvPreview, Status, Txn } from '$lib/contracts/engine';
  import { dec, isZero } from '$lib/engine/decimal';
  import { addedTwice, BANK_TAG, FEED_CSV, FEED_RULES, feedCsv, leaveOut, matchTyped, openingBalance, pairTransfers, planFeed, type FeedPlan, type FeedRow } from '$lib/bank/feed';
  import { SIMPLEFIN_CREATE } from '$lib/bank/simplefin';
  import { addCategoryRule } from '$lib/journal/csv-rules';
  import { markOf, setMarks } from '$lib/journal/status';
  import { app, SaveError } from '../state/app.svelte';
  import { bank } from '../state/bank.svelte';
  import { href, router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import { ui } from '../state/ui.svelte';
  import { toJournalNumber } from '../lib/amounts';
  import { accountOf, categoryOf, importedDraft, partsOf, type Chosen } from '../lib/imported';
  import { plainDescription } from '../lib/names';
  import { humanDate } from '../lib/periods';
  import { styleOf } from '../lib/primary';
  import BankConnect from './BankConnect.svelte';
  import ErrorPanel from './ErrorPanel.svelte';
  import ImportRows from './ImportRows.svelte';
  import RuleIdeas from './RuleIdeas.svelte';
  import Money from './Money.svelte';

  let connecting = $state(false);
  let saving = $state(false);
  let error = $state<SaveError | null>(null);

  // ---- hledger's reading of what is new
  /** Rules made here from chosen categories; saved with the entries. */
  let added = $state.raw<{ pattern: string; posting: number; account: string }[]>([]);
  const rules = $derived(added.reduce((r, a) => addCategoryRule(r, a.pattern, a.posting, a.account, 'description'), bank.rules));

  interface Read {
    preview: CsvPreview;
    /** Where each entry came from, in hledger's order. */
    rows: FeedRow[];
    keys: string[];
    /** The journal around those days, and the files it was read from. */
    have: Txn[];
    files: Record<string, string>;
    rules: string;
  }
  let read = $state.raw<Read | null>(null);
  let problem = $state.raw<CsvPreview['errors']>([]);
  let selected = $state<Set<number>>(new Set());
  let chosen = $state<Chosen>({});
  const keyOf = (account: string, id: string) => `${account} ${id}`;
  const idOf = (t: Txn) => {
    const at = t.postings.findIndex((p) => p.tags.some(([k]) => k === BANK_TAG));
    return { at, id: t.postings[at]?.tags.find(([k]) => k === BANK_TAG)?.[1] ?? '' };
  };
  const later = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);

  let run = 0;
  $effect(() => {
    const [rows, text, engine, files] = [bank.rows, rules, app.engine, app.files];
    if (!engine || !app.revision) return;
    const mine = ++run;
    if (!rows.length) {
      read = null;
      problem = [];
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const preview = await engine.csvPreview(FEED_CSV, FEED_RULES, { [FEED_CSV]: feedCsv(rows), [FEED_RULES]: text });
        const have = await engine.transactions({ period: { begin: later(rows[0]!.entry.date, -11), end: later(rows[rows.length - 1]!.entry.date, 5) } });
        if (mine !== run) return;
        const from = new Map(rows.map((r) => [keyOf(r.account, r.entry.id), r]));
        const keys = preview.txns.map((t) => keyOf(t.postings[idOf(t).at]?.account ?? '', idOf(t).id));
        problem = preview.errors.length || keys.every((k) => from.has(k)) ? preview.errors : [{ kind: 'internal', message: `The rules in ${FEED_RULES} must keep each entry's account and its bank-id (the lines starting with account1 and comment1).` }];
        if (problem.length) return void (read = null);
        // Ticks and categories belong to entries, not to places in the list.
        const old = read?.keys ?? [];
        if (old.join('\n') !== keys.join('\n')) {
          const was = keys.map((k) => old.indexOf(k));
          selected = new Set(keys.flatMap((_, i) => (was[i]! < 0 || selected.has(was[i]!) ? [i] : [])));
          chosen = Object.fromEntries(was.flatMap((j, i) => (chosen[j] != null ? [[i, chosen[j]]] : [])));
        }
        read = { preview, rows: keys.map((k) => from.get(k)!), keys, have, files, rules: text };
      } catch (e) {
        if (mine === run) problem = [{ kind: 'internal', message: (e as Error).message }];
      }
    }, 150);
    return () => clearTimeout(timer);
  });
  /** Until hledger has read the latest, nothing can be added. */
  const current = $derived(!bank.rows.length || (!!read && read.files === app.files && read.rules === rules));

  // ---- typed already, and transfers
  /** The person says these are not the entry they typed. */
  let apart = $state.raw(new Set<string>());
  /** Matches not to be made now. */
  let unmatched = $state.raw(new Set<string>());
  const flip = (s: Set<string>, k: string) => {
    const n = new Set(s);
    if (!n.delete(k)) n.add(k);
    return n;
  };
  const items = $derived(
    (read?.preview.txns ?? []).map((t, i) => {
      const a = t.postings[idOf(t).at]!;
      return { account: a.account, commodity: a.amount[0]?.commodity ?? '', quantity: a.amount[0]?.quantity ?? '0', date: t.date, on: read!.rows[i]!.entry.on, category: categoryOf(t) < 0 || partsOf(chosen, i) ? null : accountOf(read!.preview, chosen, i) };
    }),
  );
  const given = $derived(new Set(bank.kept?.data?.accounts.flatMap((a) => a.entries.map((e) => e.id))));
  const typed = $derived.by(() => {
    if (!read) return new Map<number, { txn: Txn; at: number[] }>();
    const at = items.map((_, i) => i).filter((i) => !apart.has(read!.keys[i]!));
    return new Map([...matchTyped(at.map((i) => items[i]!), read.have, given)].map(([k, v]) => [at[k]!, v]));
  });
  const pairs = $derived(pairTransfers(items.map((x, i) => (typed.has(i) ? null : x))));
  const arriving = $derived(new Set(pairs.values()));
  const show = $derived(items.map((_, i) => i).filter((i) => !typed.has(i) && !arriving.has(i)));
  const matches = $derived([...typed].sort((a, b) => a[0] - b[0]));

  // ---- balances
  const mapped = $derived(bank.accounts.flatMap((a) => { const m = bank.mapping.get(a.id); return m?.account ? [{ bank: a, account: m.account, commodity: m.commodity || a.currency }] : []; }));
  /** The connected account a journal account counts towards: a bank's balance covers its subaccounts, unless those are connected themselves. */
  const within = (account: string) => mapped.filter((m) => account === m.account || account.startsWith(`${m.account}:`)).sort((a, b) => b.account.length - a.account.length)[0]?.account;
  const holdsNothing = (account: string) =>
    !app.accounts.some((a) => a.used && within(a.name) === account) || (!app.txnsFrom && !app.txns.some((t) => t.postings.some((p) => within(p.account) === account && p.amount.some((a) => !isZero(a.quantity)))));
  /** An account new to the journal starts with what it held before its first entry here. */
  const openings = $derived(
    bank.ready && current
      ? mapped.filter((m) => holdsNothing(m.account)).map((m) => ({ ...m, quantity: openingBalance(m.bank, items.filter((x) => x.account === m.account)) })).filter((m) => !isZero(m.quantity))
      : [],
  );
  let noOpening = $state.raw(new Set<string>());
  const openingDay = $derived(bank.kept?.from ? later(bank.kept.from, -1) : '');

  let sums = $state.raw<{ files: Record<string, string>; all: Map<string, string>; cleared: Map<string, string> } | null>(null);
  $effect(() => {
    const [accounts, engine, files] = [mapped, app.engine, app.files];
    if (!engine || !app.revision || !accounts.length) return;
    let live = true;
    void (async () => {
      const all = new Map<string, string>();
      const cleared = new Map<string, string>();
      for (const day of new Set(accounts.map((m) => m.bank.balanceDate))) {
        const here = accounts.filter((m) => m.bank.balanceDate === day);
        const query = here.map((m) => `acct:^${m.account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:|$)`);
        for (const [into, opts] of [[all, {}], [cleared, { cleared: true }]] as const) {
          const r = await engine.balance({ query, period: { end: later(day, 1) }, ...opts });
          for (const m of here) into.set(m.account, r.rows.filter((x) => within(x.account) === m.account).flatMap((x) => x.amount.filter((a) => a.commodity === m.commodity)).reduce((sum, a) => sum.plus(dec(a.quantity)), dec('0')).toString());
        }
      }
      if (live) sums = { files, all, cleared };
    })().catch(() => {});
    return () => (live = false);
  });
  /** The same bank entry in the journal more than once. */
  const twice = $derived(bank.kept ? addedTwice(app.entryFiles.map((f) => app.files[f]!)) : []);
  function find(id: string) {
    ui.searchFor = `tag:${BANK_TAG}=^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    router.go('transactions');
  }
  const waiting = $derived(items.length > 0 || openings.length > 0);
  /** How much more the journal has than the bank, once everything listed here is in it. */
  const standing = $derived(
    !sums || !current
      ? []
      : mapped.map((m) => {
          let all = dec(sums!.all.get(m.account) ?? '0').plus(dec(openings.find((o) => o.account === m.account)?.quantity ?? '0'));
          let cleared = dec(sums!.cleared.get(m.account) ?? '0').plus(dec(openings.find((o) => o.account === m.account)?.quantity ?? '0'));
          items.forEach((x, i) => {
            if (x.account !== m.account || x.date > m.bank.balanceDate) return;
            const t = typed.get(i);
            if (!t) all = all.plus(dec(x.quantity));
            if (!t || markOf(t.txn.status, t.txn.postings.filter((p) => !p.generated)[t.at[0]!]!.status) !== '*') cleared = cleared.plus(dec(x.quantity));
          });
          const at = dec(m.bank.balance);
          return { ...m, off: at.equals(all) || at.equals(cleared) ? null : all.minus(at).toString() };
        }),
  );
  const money = (commodity: string, quantity: string) => [{ commodity, quantity, style: styleOf(commodity) }];

  // ---- into the journal
  const adding = $derived(show.filter((i) => selected.has(i)));
  const matching = $derived(matches.filter(([i]) => !unmatched.has(read!.keys[i]!)));
  const starting = $derived(openings.filter((o) => !noOpening.has(o.account)));
  const onlyRules = $derived(rules !== bank.rules && !adding.length && !matching.length && !starting.length);

  async function addAll() {
    error = null;
    saving = true;
    try {
      const base = read?.files ?? app.files;
      const { preview } = read ?? {};
      const adds: FeedPlan['adds'] = adding.map((i) => {
        const t = preview!.txns[i]!;
        let d = importedDraft(preview!, chosen, i);
        const bankAt = idOf(t).at;
        // Lines divided between categories may have pushed the bank's own further down.
        const at = [bankAt + (categoryOf(t) >= 0 && categoryOf(t) < bankAt ? (partsOf(chosen, i)?.length ?? 1) - 1 : 0)];
        const other = pairs.get(i);
        if (other != null) {
          const k = categoryOf(t);
          d.postings[k] = { ...d.postings[k]!, account: items[other]!.account, comment: `${BANK_TAG}: ${idOf(preview!.txns[other]!).id}` };
          at.push(k);
        }
        // The bank vouches for its own side, not for a third account's.
        const status: Status = d.status ?? '';
        d = setMarks({ ...d, status: '' }, at, status, app.onStatement);
        return { draft: d, file: app.targetFor(d.date) };
      });
      const equity = app.accounts.find((a) => /^equity:opening/i.test(a.name))?.name ?? 'equity:opening/closing balances';
      for (const o of starting)
        adds.push({ draft: { date: openingDay, description: 'Opening balance', status: '*', postings: [{ account: o.account, amount: toJournalNumber(o.quantity, styleOf(o.commodity)), commodity: o.commodity }, { account: equity }] }, file: app.targetFor(openingDay) });
      const links = matching.map(([i, t]) => ({ typed: t, id: idOf(preview!.txns[i]!).id, status: preview!.txns[i]!.status }));
      const files = planFeed(base, app.vault!.rootFile, { adds, links, onStatement: app.onStatement });
      if (rules !== base[FEED_RULES]) files[FEED_RULES] = rules;
      // Counted now: once saved, nothing is waiting any more.
      const [n, m, only] = [adding.length, matching.length, onlyRules];
      await app.commitFiles(files, n ? `add ${n} from the bank` : m ? `match ${m} with the bank` : only ? 'rules for bank entries' : 'add opening balances', { base });
      added = [];
      toasts.show([n && `Added ${n}`, m && `${n ? 'matched' : 'Matched'} ${m}`, !n && !m && (only ? 'Saved the rules' : 'Added the opening balance')].filter(Boolean).join(', '), { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
    } catch (e) {
      error = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      saving = false;
    }
  }
  async function neverAdd(i: number, close: () => void) {
    const { bank: from, entry } = read!.rows[i]!;
    const base = app.files;
    close();
    try {
      await app.commitFiles({ ...base, [FEED_RULES]: leaveOut(bank.rules, from.id, entry.id) }, `leave out “${entry.description}”`, { base });
      toasts.show(`Left out “${entry.description}”`, { action: { label: 'Undo', run: app.undoLast()! } });
    } catch (e) {
      toasts.show((e as Error).message, { tone: 'error' });
    }
  }

  const ago = (t: number) => {
    const min = Math.round((Date.now() - t) / 60_000);
    if (min < 1) return 'just now';
    if (min < 60) return min === 1 ? 'a minute ago' : `${min} minutes ago`;
    const d = new Date(t);
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
  };
  const what = $derived([adding.length && `Add ${adding.length}`, matching.length && `${adding.length ? 'match' : 'Match'} ${matching.length}`].filter(Boolean).join(' and ') || (starting.length ? 'Add opening balance' : onlyRules ? 'Save the rules' : 'Add'));
</script>

<section aria-labelledby="bank-h">
  <h2 id="bank-h">From your bank</h2>
  {#if !bank.kept}
    <p class="muted sm intro">{#if bank.possible}New entries from your banks and cards, fetched for you. You look through them before anything is added. For banks in the US and Canada, through a service called SimpleFIN.{:else}Entries can be fetched from your bank once you have <a href="#/settings?add=1">a journal of your own</a>.{/if}</p>
    {#if bank.possible}<p><button class="btn" type="button" onclick={() => (connecting = true)} disabled={app.readOnly}>Connect your bank</button></p>{/if}
  {:else}
    <p class="sm state">
      <span class="muted" role="status">{#if bank.busy}Asking SimpleFIN…{:else if bank.kept.checked}Checked {ago(bank.kept.checked)}{:else}Not checked yet{/if}</span>
      {#if bank.ready}<button class="link" type="button" onclick={bank.check} disabled={bank.busy || app.readOnly}>Check now</button>{/if}
      <button class="link" type="button" onclick={() => (connecting = true)} disabled={app.readOnly}>Accounts</button>
    </p>
    {#if bank.error}<p class="err" role="alert">{bank.error} {#if bank.refused}<button class="link" type="button" onclick={() => (connecting = true)}>Connect again</button>{/if}</p>{/if}
    {#if bank.kept.data?.messages.length}
      <div class="err"><p>SimpleFIN says:</p><ul>{#each bank.kept.data.messages as m (m)}<li>{m}</li>{/each}</ul><a href={SIMPLEFIN_CREATE} target="_blank" rel="noreferrer">Open SimpleFIN</a></div>
    {/if}
    {#if !bank.ready}
      <p class="sm">Next: <button class="link" type="button" onclick={() => (connecting = true)}>choose where your accounts go</button></p>
    {:else}
      {#if bank.undecided.length}<p class="sm"><mark>New at your bank</mark> {bank.undecided.map((a) => a.name).join(', ')}. <button class="link" type="button" onclick={() => (connecting = true)}>Choose where it goes</button></p>{/if}
      {#if twice.length}<p class="sm"><mark>In your journal twice</mark> {twice.length === 1 ? 'One bank entry was' : `${twice.length} bank entries were`} added on two devices. Look at each pair and delete one. {#each twice.slice(0, 5) as id, i (id)}<button class="link" type="button" onclick={() => find(id)}>{twice.length === 1 ? 'Show them' : `Show pair ${i + 1}`}</button>{' '}{/each}</p>{/if}
      {#if problem.length}<ErrorPanel title="hledger can't read the bank's entries with these rules" errors={problem} compact /><p class="sm"><a href="#/files/{FEED_RULES}">See the rules</a></p>{/if}
      {#if bank.rows.length && !read && !problem.length}<div class="skeleton" style="height:200px"></div>{/if}

      {#if read && show.length}
        <ImportRows preview={read.preview} {show} bind:selected bind:chosen onrule={(pattern, posting, account) => (added = [...added, { pattern, posting, account }])} category={(i) => (pairs.has(i) ? `Transfer to ${app.short(items[pairs.get(i)!]!.account)}` : undefined)}>
          {#snippet aside(i)}, {app.short(items[i]!.account)}{/snippet}
          {#snippet more(i, close)}<button class="link" type="button" onclick={() => neverAdd(i, close)}>Never add this one</button>{/snippet}
        </ImportRows>
        <RuleIdeas preview={read.preview} {chosen} {rules} file={FEED_RULES} field="description" onrules={(made) => (added = [...added, ...made])} />
      {/if}

      {#if matches.length}
        <h3>Already in your journal</h3>
        <p class="muted sm intro">{matches.length === 1 ? 'It is not added again. Yours stays as you wrote it' : 'They are not added again. Yours stay as you wrote them'}, marked as cleared by the bank.</p>
        <ul class="rows">
          {#each matches as [i, t] (read!.keys[i])}
            {@const k = read!.keys[i]!}
            <li class:off={unmatched.has(k)}>
              <label class="tick"><input type="checkbox" checked={!unmatched.has(k)} onchange={() => (unmatched = flip(unmatched, k))} aria-label="Match {plainDescription(t.txn.description)}, {t.txn.date}" /></label>
              <span class="desc">{plainDescription(t.txn.description)}<small class="muted">{humanDate(t.txn.date)}, {app.short(items[i]!.account)}. At the bank: {read!.preview.txns[i]!.description}, {humanDate(items[i]!.date)}</small></span>
              <span class="amt"><Money value={money(items[i]!.commodity, items[i]!.quantity)} color /></span>
              <span class="cat"><button class="link" type="button" onclick={() => (apart = flip(apart, k))}>Not the same</button></span>
            </li>
          {/each}
        </ul>
      {/if}

      {#if openings.length}
        <h3>Where your accounts start</h3>
        <ul class="rows">
          {#each openings as o (o.account)}
            <li class:off={noOpening.has(o.account)}>
              <label class="tick"><input type="checkbox" checked={!noOpening.has(o.account)} onchange={() => (noOpening = flip(noOpening, o.account))} aria-label="Add the opening balance of {app.short(o.account)}" /></label>
              <span class="desc"><span class="nm">{app.short(o.account)}</span><small class="muted">Opening balance, {humanDate(openingDay)}</small></span>
              <span class="amt"><Money value={money(o.commodity, o.quantity)} color /></span>
            </li>
          {/each}
        </ul>
      {/if}

      {#if error}<ErrorPanel title="hledger rejected this; nothing was added" errors={error.errors} />{/if}
      {#if waiting}
        <p class="finish"><button class="btn primary" type="button" onclick={addAll} disabled={saving || !current || app.readOnly || !(adding.length || matching.length || starting.length || onlyRules)}>{what}</button></p>
      {:else if !bank.rows.length && !bank.busy}<p>Nothing new.</p>{/if}

      {#if standing.length}
        <ul class="standing" aria-label="Balances at the bank">
          {#each standing as s (s.account)}
            <li><span><span class="nm">{app.short(s.account)}</span><small class="muted">{#if s.off == null}{waiting ? 'Will match the bank once these are in' : 'Matches the bank'}{:else}Your journal {waiting ? 'will have' : 'has'} <Money value={money(s.commodity, s.off.replace('-', ''))} /> {s.off.startsWith('-') ? 'less' : 'more'} than the bank{#if !waiting}. <a href="{href('reconcile')}?account={encodeURIComponent(s.account)}">Reconcile</a>{/if}{/if}</small></span><Money value={money(s.commodity, s.bank.balance)} /></li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/if}
</section>
<BankConnect bind:open={connecting} />

<style>
  section { padding-bottom: 30px; }
  h2 { padding: 6px 0; }
  .intro + p { padding-top: 10px; }
  h3 { font-size: var(--fs); padding: 20px 0 4px; }
  small { font-size: var(--fs-xs); }
  .intro { max-width: 36rem; }
  .sm { font-size: var(--fs-s); }
  .state { display: flex; flex-wrap: wrap; gap: 4px 20px; align-items: center; }
  .err { border-left: 4px solid var(--neg); padding: 2px 0 2px 14px; margin: 8px 0; color: var(--neg); font-size: var(--fs-s); overflow-wrap: anywhere; }
  .err p, .err ul { margin: 0; }
  .err ul { padding-left: 1.2em; }
  .rows, .standing { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  .rows li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; column-gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .tick { grid-row: 1 / span 2; padding-top: 2px; min-height: var(--tap); cursor: pointer; }
  .desc { display: grid; overflow-wrap: anywhere; }
  .off .desc, .off .amt { color: var(--text-3); }
  .amt { text-align: right; }
  .cat { grid-column: 2 / -1; }
  .cat .link { font-weight: 400; min-height: 32px; }
  /* In reach however long the list is. */
  .finish {
    position: sticky; z-index: 5; bottom: calc(var(--nav-h) + var(--safe-b)); margin: 0 calc(-1 * var(--gutter)); padding: 10px var(--gutter);
    background: var(--bg); border-top: 1px solid var(--border-2);
  }
  @media (min-width: 960px) { .finish { bottom: 0; margin-inline: 0; padding-inline: 0; } }
  .standing { max-width: 36rem; margin-top: 10px; }
  .standing li { display: flex; justify-content: space-between; gap: 16px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .standing li > span:first-child { display: grid; }
</style>

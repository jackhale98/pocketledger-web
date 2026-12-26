<script lang="ts">
  // Connect SimpleFIN with a setup token, then say which bank account is which account of the
  // journal. The second half is also where that is changed later.
  import { untrack } from 'svelte';
  import { formatAmount } from '$lib/engine/decimal';
  import { commodityFor, FEED_RULES, guessAccount, writeMapping, type FeedAccount } from '$lib/bank/feed';
  import { SIMPLEFIN_CREATE, type BankAccount } from '$lib/bank/simplefin';
  import { accountNameProblem } from '$lib/journal/rename';
  import { app, SaveError } from '../state/app.svelte';
  import { bank, EARLIEST_DAYS } from '../state/bank.svelte';
  import { toasts } from '../state/toast.svelte';
  import { styleOf } from '../lib/primary';
  import Autocomplete from './Autocomplete.svelte';
  import Sheet from './Sheet.svelte';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let token = $state('');
  let error = $state('');
  let saving = $state(false);
  let leaving = $state(false);
  /** Asking for a token: there is no connection, or it stopped working. */
  const asking = $derived(!bank.kept || bank.refused);

  async function connect() {
    error = '';
    await bank.connect(token);
    // Used up now, whatever came of it, unless SimpleFIN never got it.
    if (bank.kept && !bank.refused && !bank.error) token = '';
  }

  // ---- which account is which
  let to = $state<Record<string, string>>({});
  let from = $state('');
  const used = (names: string[]) => app.accounts.filter((a) => names.includes(a.name));
  const own = $derived(app.accounts.filter((a) => a.type === 'A' || a.type === 'C' || a.type === 'L').map((a) => a.name));
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = iso(new Date());
  const back = (day: string, n: number) => new Date(Date.parse(day) - n * 86_400_000).toISOString().slice(0, 10);
  const earliest = back(today, EARLIEST_DAYS);

  /** Where the person's own entries in these accounts end, a week earlier; else the first whole month in reach. */
  function firstDay(names: string[]): string {
    const ends = names.flatMap((n) => app.txns.findLast((t) => !t.generated && t.date <= today && t.postings.some((p) => p.account === n && p.amount.some((a) => Number(a.quantity) !== 0)))?.date ?? []).sort();
    if (ends.length) return [back(ends[0]!, 7), earliest].sort()[1]!;
    const [y, m, d] = earliest.split('-').map(Number) as [number, number, number];
    return d === 1 ? earliest : iso(new Date(y, m, 1));
  }
  $effect(() => {
    if (!open) return void (leaving = false);
    const accounts = bank.accounts;
    untrack(() => {
      const next = { ...to };
      const taken = new Set([...Object.values(next), ...[...bank.mapping.values()].map((m) => m.account ?? '')].filter(Boolean));
      for (const a of accounts) {
        const said = bank.mapping.get(a.id);
        if (said) next[a.id] ??= said.account ?? '';
        else if (next[a.id] == null) taken.add((next[a.id] = guessAccount(a, app.accounts, taken)));
      }
      to = next;
      if (accounts.length) from ||= bank.kept?.from || firstDay(Object.values(next).filter(Boolean));
    });
  });

  const balanceOf = (a: BankAccount) => formatAmount({ commodity: a.currency, quantity: a.balance, style: { ...styleOf(a.currency), side: 'R', spaced: true, precision: 2 } });

  async function save() {
    error = '';
    const picks = bank.accounts.map((a) => ({ a, account: (to[a.id] ?? '').trim() }));
    const names = picks.map((p) => p.account).filter(Boolean);
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    const bad = names.map((n) => [n, accountNameProblem(n)] as const).find(([, p]) => p);
    if (!names.length) error = 'Choose an account for at least one of them.';
    else if (twice) error = `Two bank accounts can't both go to ${twice}. Give each its own, for example ${twice}:joint.`;
    else if (bad) error = `${bad[0]}: ${bad[1]}`;
    else if (!from || from > today || from < back(today, 400)) error = 'Choose a day in the past year to start from.';
    if (error) return;
    saving = true;
    try {
      const inJournal = app.commodities.map((c) => c.symbol);
      const feed = bank.accounts.map((a) => a.currency);
      const map = new Map<string, FeedAccount>(
        picks.map(({ a, account }) => {
          const before = bank.mapping.get(a.id);
          const inAccount = [...new Set(app.txns.flatMap((t) => t.postings.filter((p) => p.account === account).flatMap((p) => p.amount.map((x) => x.commodity))))];
          return [a.id, { label: [a.name, a.bank].filter(Boolean).join(', '), account: account || null, commodity: !account ? '' : before?.account === account ? before.commodity : commodityFor(a.currency, inAccount, inJournal, feed) }];
        }),
      );
      const base = app.files;
      await app.commitFiles({ ...base, [FEED_RULES]: writeMapping(bank.rules, map) }, 'choose bank accounts', { base });
      await bank.setFrom(from);
      to = {};
      from = '';
      open = false;
    } catch (e) {
      error = e instanceof SaveError ? e.errors[0]!.message : (e as Error).message;
    } finally {
      saving = false;
    }
  }
  async function disconnect() {
    await bank.disconnect();
    to = {};
    from = '';
    open = false;
    toasts.show('Your bank is disconnected. Nothing in your journal changed.', { tone: 'ok' });
  }
</script>

<Sheet bind:open title={asking ? 'Connect your bank' : 'Bank accounts'} keepOpen={!!token || !asking}>
  {#if error || bank.error}<p class="err" role="alert">{error || bank.error}</p>{/if}
  {#if asking}
    {#if !bank.kept && bank.mapping.size}<p>This journal already has bank accounts, connected on another device. A setup token from the same SimpleFIN account is best, so that each entry is known by the same number.</p>{/if}
    <ol>
      <li><a href={SIMPLEFIN_CREATE} target="_blank" rel="noreferrer">Open SimpleFIN</a>, sign up, and add your banks and cards there.</li>
      <li>Make a setup token for a new app, and copy it.</li>
      <li>Paste it here.</li>
    </ol>
    <form id="bank-token" onsubmit={(e) => { e.preventDefault(); void connect(); }}>
      <label class="field"><span>Setup token</span><input class="input mono" type="password" autocomplete="off" bind:value={token} required /></label>
    </form>
    <p class="muted small">SimpleFIN is a separate service, not part of PocketLedger. It costs about $15 a year, paid to them, and works with banks in the US and Canada. It reads your entries and balances through a company called MX, and can't move money.</p>
    <p class="muted small">This browser asks SimpleFIN directly. The connection and what it fetches stay on this device, and only what you add goes into your journal.</p>
  {:else if !bank.accounts.length}
    <p>{bank.busy ? 'Asking SimpleFIN for your accounts…' : 'SimpleFIN has no accounts for this connection yet. Add your banks there, then check again.'}</p>
    {#each bank.kept?.data?.messages ?? [] as m (m)}<p class="err">{m}</p>{/each}
    <p class="row"><a class="link" href={SIMPLEFIN_CREATE} target="_blank" rel="noreferrer">Open SimpleFIN</a> <button class="link" type="button" onclick={bank.check} disabled={bank.busy}>Check again</button></p>
  {:else}
    <p>Which account of your journal is each of these? Leave one empty to leave it out.</p>
    <ul>
      {#each bank.accounts as a, i (a.id)}
        <li>
          <span><strong>{a.name}</strong><small class="muted">{[a.bank, balanceOf(a)].filter(Boolean).join(', ')}</small></span>
          <Autocomplete id="bank-to-{i}" label="Account for {a.name}" bind:value={() => to[a.id] ?? '', (v) => (to[a.id] = v)} options={own} placeholder="left out" />
          {#if to[a.id]?.trim() && !used([to[a.id]!.trim()]).length}<small class="muted">A new account</small>{/if}
        </li>
      {/each}
    </ul>
    <label class="field start"><span>Bring in entries from</span><input class="input" type="date" bind:value={from} max={today} /></label>
    <p class="muted small">Entries you already typed are found and matched, not added twice.</p>
    {#if bank.ready}
      {#if leaving}
        <p class="small">What you added stays in your journal. To stop SimpleFIN reading your banks, switch this app off there too.</p>
        <p class="row"><button class="btn small danger" type="button" onclick={disconnect}>Disconnect</button> <button class="btn small" type="button" onclick={() => (leaving = false)}>Keep it</button></p>
      {:else}<p><button class="link" type="button" onclick={() => (leaving = true)}>Disconnect your bank</button></p>{/if}
    {/if}
  {/if}
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (open = false)}>Cancel</button>
    {#if asking}<button class="btn primary" type="submit" form="bank-token" disabled={bank.busy || !token.trim()}>{bank.busy ? 'Connecting…' : 'Connect'}</button>
    {:else if bank.accounts.length}<button class="btn primary" type="button" onclick={save} disabled={saving || app.readOnly}>Save</button>{/if}
  {/snippet}
</Sheet>

<style>
  ol { margin: 0; padding-left: 1.3em; display: grid; gap: 6px; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  ul li { display: grid; gap: 6px; padding: 12px 0; border-bottom: 1px solid var(--border); }
  li > span { display: grid; overflow-wrap: anywhere; }
  .small, small { font-size: var(--fs-xs); }
  .row { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; }
  .start { max-width: 14rem; }
  .err { border-left: 4px solid var(--neg); padding: 2px 0 2px 14px; color: var(--neg); font-size: var(--fs-s); }
</style>

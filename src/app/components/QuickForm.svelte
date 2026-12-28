<script lang="ts" module>
  import type { Kind } from '../lib/quick';
  /** What the person chose or typed themselves, which nothing else may overwrite. */
  export interface Mine {
    kind: boolean;
    amount: boolean;
    to: boolean;
    from: boolean;
  }
  export type { Kind };
</script>

<script lang="ts">
  // The everyday way to add an entry: how much, who, what for, paid with. It fills in the same two lines as
  // the full form, [where it went, where it came from], and shows the accounts used most; the rest are one tap away.
  import { app } from '../state/app.svelte';
  import { parseAmountInput, todayISO } from '../lib/amounts';
  import { byUse, rootOf, withChosen } from '../lib/quick';
  import { shortDate } from '../lib/periods';
  import { styleOf } from '../lib/primary';
  import AccountPicker from './AccountPicker.svelte';
  import Autocomplete from './Autocomplete.svelte';
  import Icon from './Icon.svelte';
  import Symbol from './Symbol.svelte';

  interface Side {
    account: string;
    amount: string;
    commodity: string;
  }
  let {
    lines = $bindable(),
    kind = $bindable(),
    mine = $bindable(),
    date = $bindable(),
    description = $bindable(),
    usual,
    onwho,
    hint,
  }: {
    lines: Side[];
    kind: Kind;
    mine: Mine;
    date: string;
    description: string;
    /** The commodity to use unless another is chosen. */
    usual: string;
    onwho: (who: string) => void;
    hint: import('svelte').Snippet;
  } = $props();

  const KINDS: [Kind, string][] = [['spent', 'Spent'], ['received', 'Received'], ['moved', 'Moved']];
  function choose(k: Kind) {
    if (k === kind) return;
    // The account money was kept in stays; a category of the other kind can't.
    const side = kind === 'received' || (kind === 'moved' && k === 'received' && lines[0]!.account) ? 0 : 1;
    const money = lines[side]!.account;
    const chosen = side ? mine.from : mine.to;
    const into = k === 'received' || (k === 'moved' && side === 0);
    lines[0]!.account = into ? money : '';
    lines[1]!.account = into ? '' : money;
    kind = k;
    mine = { ...mine, kind: true, to: into && chosen, from: !into && chosen };
  }

  // ---- the accounts to choose from: hledger's own types say which are categories and which hold money
  const parents = $derived(new Set(app.accounts.flatMap((a) => a.name.split(':').slice(1).map((_, i) => a.name.split(':').slice(0, i + 1).join(':')))));
  const all = $derived(app.accounts.filter((a) => a.posted || !parents.has(a.name)).map((a) => a.name));
  const of = (type: string) => all.filter((a) => app.typeOf(a) === type);
  const money = $derived(byUse(app.txns, all.filter(app.isMoney)));
  const spending = $derived(byUse(app.txns, of('X')));
  const earning = $derived(byUse(app.txns, of('R')));
  const names = (types: string) => app.accounts.filter((a) => types.includes(app.typeOf(a.name) ?? '-')).map((a) => a.name);
  const MONEY = $derived([...new Set([rootOf(names('AC'), 'assets'), rootOf(names('L'), 'liabilities')])]);

  type Which = 'to' | 'from';
  interface Ask {
    side: Which;
    title: string;
    tiles: boolean;
    list: string[];
    roots: string[];
  }
  const cat = $derived<Ask>(kind === 'received' ? { side: 'from', title: 'Where from', tiles: true, list: earning, roots: [rootOf(names('R'), 'income')] } : { side: 'to', title: 'What for', tiles: true, list: spending, roots: [rootOf(names('X'), 'expenses')] });
  const acct = (side: Which, title: string): Ask => ({ side, title, tiles: false, list: money, roots: MONEY });
  const asks = $derived<Ask[]>(kind === 'spent' ? [cat, acct('from', 'Paid with')] : kind === 'received' ? [cat, acct('to', 'Paid into')] : [acct('from', 'From'), acct('to', 'To')]);
  const at = (side: Which) => lines[side === 'to' ? 0 : 1]!;
  function pick(side: Which, account: string) {
    at(side).account = account;
    mine = { ...mine, [side]: true };
  }

  let picking = $state(false);
  let asked = $state<Which>('to');
  const ask = $derived(asks.find((a) => a.side === asked) ?? asks[0]!);
  function openList(side: Which) {
    asked = side;
    picking = true;
  }

  // ---- how much
  const line = $derived(lines[0]!);
  const commodity = $derived(line.commodity || usual);
  const style = $derived(styleOf(commodity));
  const typed = $derived(parseAmountInput(line.amount, style.decimalMark));
  const commodities = $derived([...new Set([usual, ...app.commodities.map((c) => c.symbol), commodity])].filter(Boolean));
  /** "€12": the symbol goes where the symbol is chosen. */
  function tidy() {
    if (!typed.commodity || typed.quantity == null) return;
    line.commodity = typed.commodity;
    line.amount = line.amount.replace(typed.commodity, '').replace(/^"\s*"|"\s*"$/, '').trim();
  }

  // ---- when
  const day = (back: number) => new Date(Date.parse(todayISO()) - back * 86400000).toISOString().slice(0, 10);
  const when = $derived(!date ? 'Date' : date === day(0) ? 'Today' : date === day(1) ? 'Yesterday' : date === day(-1) ? 'Tomorrow' : shortDate(date));
  function openDate(e: MouseEvent & { currentTarget: HTMLInputElement }) {
    try {
      e.currentTarget.showPicker?.();
    } catch {
      /* the field still takes typing */
    }
  }
</script>

<div class="seg" role="group" aria-label="What happened">
  {#each KINDS as [k, name] (k)}<button type="button" aria-pressed={kind === k} onclick={() => choose(k)}>{name}</button>{/each}
</div>

<div class="sum" class:after={style.side === 'R'}>
  {#if commodities.length > 1}
    <span class="cur"><span aria-hidden="true">{commodity}</span><Icon name="chevron-down" size={14} /><select aria-label="Currency" value={commodity} onchange={(e) => { line.commodity = e.currentTarget.value; mine = { ...mine, amount: true }; }}>{#each commodities as c (c)}<option value={c}>{c}</option>{/each}</select></span>
  {:else}<span class="cur">{commodity}</span>{/if}
  <!-- svelte-ignore a11y_autofocus -->
  <input class="num" inputmode="decimal" aria-label="Amount" aria-invalid={!!typed.error} autocomplete="off" placeholder={style.decimalMark === ',' ? '0,00' : '0.00'} autofocus bind:value={line.amount} oninput={() => (mine = { ...mine, amount: true })} onchange={tidy} onfocus={(e) => e.currentTarget.select()} />
</div>

<div>
  <div class="who">
    <div class="field"><label class="label" for="q-who">{kind === 'moved' ? 'Description' : 'Who'}</label>
      <Autocomplete id="q-who" label={kind === 'moved' ? 'Description' : 'Who'} bind:value={description} options={app.payees} placeholder={kind === 'spent' ? 'Shop or person' : kind === 'received' ? 'Who paid you' : 'What to call it'} settle onpick={onwho} onnew={onwho} max={5} />
    </div>
    <label class="btn when"><Icon name="calendar" size={18} /><span aria-hidden="true">{when}</span><input type="date" aria-label="Date" required bind:value={date} onclick={openDate} /></label>
  </div>
  {@render hint()}
</div>

{#each asks as a (a.side + a.title)}
  {@const chosen = at(a.side).account}
  {@const max = a.tiles ? 7 : 3}
  <div role="group" aria-label={a.title}>
    <p class="label" aria-hidden="true">{a.title}</p>
    <div class={a.tiles ? 'tiles' : 'accts'}>
      {#each withChosen(a.list, chosen, max) as x (x)}
        {#if a.tiles}
          <button type="button" aria-pressed={x === chosen} title={x} onclick={() => pick(a.side, x)}><Symbol sym={app.symbol(x)} size={52} on={x === chosen} /><span>{app.label(x)}</span></button>
        {:else}
          <button type="button" class="chip" aria-pressed={x === chosen} title={x} onclick={() => pick(a.side, x)}>{app.label(x)}</button>
        {/if}
      {/each}
      {#if a.tiles}
        <button type="button" class="more" aria-haspopup="dialog" onclick={() => openList(a.side)}><span class="all"><Icon name="grid" size={22} /></span><span>{a.list.length > max ? `All ${a.list.length}` : 'Other'}<span class="sr-only"> categories</span></span></button>
      {:else}
        <button type="button" class="chip more" aria-haspopup="dialog" onclick={() => openList(a.side)}>{a.list.length > max ? `All ${a.list.length} accounts` : 'Other account'} <Icon name="chevron-right" size={16} /></button>
      {/if}
    </div>
  </div>
{/each}

<AccountPicker bind:open={picking} title={ask.title} find={ask.tiles ? 'Find a category' : 'Find an account'} accounts={ask.list} others={all.filter((x) => !ask.list.includes(x))} roots={ask.roots} value={at(ask.side).account} balances={!ask.tiles} onpick={(x) => pick(ask.side, x)} />

<style>
  .label { font-size: var(--fs-s); color: var(--text-2); margin-bottom: 6px; display: block; }
  .sum { display: flex; align-items: baseline; gap: 6px; border-bottom: 2px solid var(--accent); min-width: 0; }
  .sum:focus-within { box-shadow: 0 1px 0 var(--accent); }
  .after .cur { order: 2; }
  .sum input { flex: 1; min-width: 0; width: 100%; border: 0; outline: 0; background: none; padding: 0; height: 62px; font-size: 3.2rem !important; font-weight: 600; letter-spacing: -0.02em; color: var(--text); }
  .sum input::placeholder { color: var(--border-strong); opacity: 1; }
  .sum input[aria-invalid='true'] { color: var(--neg); }
  .cur { position: relative; display: inline-flex; align-items: center; gap: 2px; font-size: 1.7rem; color: var(--text-3); white-space: nowrap; }
  .cur select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
  .cur:focus-within { outline: 2px solid var(--focus); outline-offset: 3px; border-radius: var(--r-s); }
  .who { display: flex; align-items: flex-end; gap: 8px; }
  .who .field { flex: 1; min-width: 0; }
  .who .label { margin: 0; }
  .when { position: relative; flex: none; min-height: 0; height: max(var(--tap), 1.4em + 10px); padding: 0 12px; gap: 8px; }
  .when input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
  .when:focus-within { outline: 2px solid var(--focus); outline-offset: 1px; }
  .tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px 6px; }
  .tiles button { display: grid; justify-items: center; align-content: start; gap: 5px; padding: 0; border: 0; background: none; font-size: var(--fs-xs); line-height: 1.2; text-align: center; border-radius: var(--radius); }
  .tiles button > span:last-child { overflow-wrap: anywhere; hyphens: auto; max-width: 100%; }
  .tiles button[aria-pressed='true'] { font-weight: 600; }
  .all { display: grid; place-items: center; width: 52px; height: 52px; border-radius: 13px; border: 1px solid var(--border-strong); background: var(--surface); }
  .tiles .more { color: var(--link); }
  .accts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .accts .chip { min-height: 46px; justify-content: flex-start; white-space: normal; overflow-wrap: anywhere; text-align: left; }
  .accts .more { justify-content: space-between; color: var(--link); border-color: var(--border-strong); }
</style>

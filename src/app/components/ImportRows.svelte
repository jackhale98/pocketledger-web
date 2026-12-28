<script lang="ts">
  // Entries a bank reported, as hledger read them: tick the ones to add, and put each in a
  // category, once or always (which adds a rule). Entries like ones in the journal come with a suggestion.
  import { tick, type Snippet } from 'svelte';
  import type { CsvPreview } from '$lib/contracts/engine';
  import { dec } from '$lib/engine/decimal';
  import { likelyPattern } from '$lib/journal/csv-rules';
  import type { Suggestion } from '$lib/learn/memory';
  import { app } from '../state/app.svelte';
  import { learned } from '../state/learned.svelte';
  import { parseAmountInput, toJournalNumber } from '../lib/amounts';
  import { accountOf, bankOf, categoryOf, divisible, isOpen, isUnknown, partsOf, type Chosen, type Part } from '../lib/imported';
  import { humanDate } from '../lib/periods';
  import { plainDescription, reason } from '../lib/names';
  import { styleOf } from '../lib/primary';
  import Autocomplete from './Autocomplete.svelte';
  import Icon from './Icon.svelte';
  import Money from './Money.svelte';

  let {
    preview,
    show,
    selected = $bindable(),
    chosen = $bindable(),
    done = new Set(),
    onrule,
    aside,
    category: named,
    more,
  }: {
    preview: CsvPreview;
    /** Which entries, in order. */
    show: number[];
    selected: Set<number>;
    chosen: Chosen;
    /** Already in the journal: not counted, not ticked by “Tick new ones”. */
    done?: Set<number>;
    /** Entries containing `pattern` always go to `account`. */
    onrule: (pattern: string, posting: number, account: string) => void;
    /** Next to the date. */
    aside?: Snippet<[number]>;
    /** What to call an entry's category, when not by its account. */
    category?: (i: number) => string | undefined;
    /** Other things to do with one entry. */
    more?: Snippet<[number, () => void]>;
  } = $props();

  const uid = $props.id();
  const accounts = $derived(app.accounts.map((a) => a.name));
  const open = (i: number) => !named?.(i) && isOpen(preview, chosen, i);
  const openCount = $derived(show.filter((i) => !done.has(i) && open(i)).length);
  let editing = $state<number | null>(null);
  let onlyOpenAsked = $state(false);
  /** Once everything has a category there is nothing left to narrow to: show them all. */
  const onlyOpen = $derived(onlyOpenAsked && (openCount > 0 || editing != null));
  const rows = $derived(show.filter((i) => !onlyOpen || i === editing || (open(i) && !done.has(i))));

  // ---- what past entries suggest
  $effect(() => void learned.lookBack());
  const hints = $derived(
    new Map<number, Suggestion>(
      show.flatMap((i) => {
        const t = preview.txns[i]!;
        const s = !done.has(i) && categoryOf(t) >= 0 && open(i) ? learned.suggestFor(t, bankOf(t)) : null;
        return s ? [[i, s]] : [];
      }),
    ),
  );
  /** Put there by a suggestion, so still worth a look. */
  let taken = $state.raw(new Map<number, string>());
  const suggested = (i: number) => taken.has(i) && taken.get(i) === chosen[i] && preview.txns[i]!.postings[categoryOf(preview.txns[i]!)]?.account !== chosen[i];
  function take(which: number[]) {
    chosen = { ...chosen, ...Object.fromEntries(which.map((i) => [i, hints.get(i)!.category])) };
    taken = new Map([...taken, ...which.map((i): [number, string] => [i, String(chosen[i])])]);
  }

  // ---- choosing for one entry
  let category = $state('');
  let always = $state(true);
  let pattern = $state('');
  /** Several categories; the last one takes what is left. */
  let parts = $state<{ account: string; amount: string }[]>([]);
  const whole = $derived(editing == null ? null : divisible(preview.txns[editing]!));
  const mark = $derived(styleOf(whole?.commodity ?? '').decimalMark);
  const typed = $derived(parts.slice(0, -1).map((p) => parseAmountInput(p.amount, mark)));
  const rest = $derived(whole ? typed.reduce((left, p) => (p.quantity == null ? left : left.minus(dec(p.quantity))), dec(whole.quantity)) : dec(0));
  const splitReady = $derived(parts.every((p) => p.account.trim()) && typed.every((p) => p.quantity != null && dec(p.quantity).greaterThan(0) && (!p.commodity || p.commodity === whole?.commodity)) && rest.greaterThan(0));
  const money = (quantity: string) => [{ commodity: whole!.commodity, quantity, style: styleOf(whole!.commodity) }];
  /** At once: a moment later, someone may be typing in another field. */
  const goTo = (id: string) => void tick().then(() => document.getElementById(id)?.focus());
  function edit(i: number) {
    if (editing === i) return void (editing = null);
    const now = accountOf(preview, chosen, i);
    category = isUnknown(now) ? '' : now;
    pattern = likelyPattern(preview.txns[i]!.description);
    always = true;
    editing = i;
    parts = partsOf(chosen, i)?.map((p) => ({ account: p.account, amount: toJournalNumber(p.quantity, styleOf(divisible(preview.txns[i]!)!.commodity)) })) ?? [];
    goTo(parts.length ? `${uid}-part-0` : `${uid}-cat`);
  }
  function split() {
    parts = [{ account: category.trim(), amount: '' }, { account: '', amount: '' }];
    goTo(category.trim() ? `${uid}-amount-0` : `${uid}-part-0`);
  }
  function setCategory() {
    const i = editing;
    if (i == null) return;
    if (parts.length) {
      if (!splitReady) return;
      const all: Part[] = parts.map((p, k) => ({ account: p.account.trim(), quantity: typed[k]?.quantity ?? rest.toString() }));
      chosen = { ...chosen, [i]: all };
    } else {
      const to = category.trim();
      if (!to) return;
      chosen = { ...chosen, [i]: to };
      if (always && pattern.trim()) onrule(pattern, categoryOf(preview.txns[i]!) + 1, to);
    }
    editing = null;
  }
  function toggle(i: number) {
    const s = new Set(selected);
    if (!s.delete(i)) s.add(i);
    selected = s;
  }
</script>

<div class="tools">
  <button class="chip" type="button" aria-pressed={!onlyOpen} onclick={() => (onlyOpenAsked = false)}>All {show.length}</button>
  <button class="chip" type="button" aria-pressed={onlyOpen} disabled={!openCount} onclick={() => (onlyOpenAsked = true)}>No category {openCount}</button>
  <button class="link end" type="button" onclick={() => (selected = selected.size ? new Set() : new Set(show.filter((i) => !done.has(i))))}>{selected.size ? 'Tick none' : 'Tick new ones'}</button>
</div>
{#if hints.size > 1}
  <p class="offer"><span>{hints.size === openCount ? 'All' : hints.size} of {openCount} without a category look like entries in your journal.</span> <button class="btn" type="button" onclick={() => take([...hints.keys()])}>Use {hints.size} suggestions</button></p>
{/if}
<ul class="rows">
  {#each rows as i (i)}
    {@const t = preview.txns[i]!}
    {@const hint = hints.get(i)}
    {@const divided = partsOf(chosen, i)}
    <li class:off={!selected.has(i)}>
      <label class="tick"><input type="checkbox" checked={selected.has(i)} onchange={() => toggle(i)} aria-label="Add {plainDescription(t.description)}, {t.date}" /></label>
      <span class="desc">{plainDescription(t.description)}<small class="muted">{humanDate(t.date)}{@render aside?.(i)}</small></span>
      <span class="amt"><Money value={t.postings[bankOf(t)]?.amount ?? []} color /></span>
      <span class="cat">
        {#if categoryOf(t) < 0}<small class="muted">{t.postings.map((p) => app.short(p.account)).join(', ')}</small>
        {:else if hint && editing !== i}
          <span class="hint"><button class="chip" type="button" onclick={() => take([i])} aria-label="Use {app.label(hint.category)} for {plainDescription(t.description)}"><Icon name="check" size={16} /> {app.label(hint.category)}</button><button class="link" type="button" aria-expanded={false} onclick={() => edit(i)}>Other</button></span>
          <small class="muted">{reason(hint, t.description)}</small>
        {:else}<button class="link" type="button" aria-expanded={editing === i} onclick={() => edit(i)}>{#if named?.(i)}{named(i)}{:else if divided}{divided.map((p) => app.label(p.account)).join(' and ')}{:else if open(i)}<mark>Choose a category</mark>{:else}{app.label(accountOf(preview, chosen, i))}{/if}</button>{#if suggested(i)}<small class="muted">suggested</small>{/if}{/if}
      </span>
      {#if editing === i}
        <form class="edit" onsubmit={(e) => { e.preventDefault(); setCategory(); }}>
          <!-- Above the field: its suggestions cover what is below. -->
          {@render more?.(i, () => (editing = null))}
          {#if parts.length}
            <ul class="parts" aria-label="Split between">
              {#each parts as p, k (k)}
                <li>
                  <Autocomplete id="{uid}-part-{k}" label="Category {k + 1}" bind:value={p.account} options={accounts} placeholder={k ? 'expenses:household' : 'expenses:groceries'} />
                  {#if k < parts.length - 1}<label class="field"><span class="label">Amount {k + 1}</span><input class="input num" id="{uid}-amount-{k}" bind:value={p.amount} inputmode="decimal" autocomplete="off" aria-invalid={!!typed[k]?.error} /></label>
                  {:else}<span class="field"><span class="label">The rest</span><span class="rest" class:neg={!rest.greaterThan(0)}><Money value={money(rest.toString())} /></span></span>{/if}
                </li>
              {/each}
            </ul>
            <span class="two"><button class="link" type="button" onclick={() => (parts = [...parts, { account: '', amount: '' }])}>Add a line</button><button class="link" type="button" onclick={() => { category = parts[0]!.account; parts = []; }}>One category</button></span>
          {:else}
            <Autocomplete id="{uid}-cat" label="Category" bind:value={category} options={accounts} placeholder="expenses:groceries" />
            {#if whole}<span><button class="link" type="button" onclick={split}>Split between categories</button></span>{/if}
            <label class="check"><input type="checkbox" bind:checked={always} /> Always, for anything containing</label>
            <input class="input" aria-label="Text to look for" bind:value={pattern} disabled={!always} autocomplete="off" autocapitalize="off" spellcheck="false" />
          {/if}
          <span class="two"><button class="btn" type="button" onclick={() => (editing = null)}>Cancel</button><button class="btn primary" type="submit" disabled={parts.length ? !splitReady : !category.trim()}>{parts.length ? 'Set categories' : 'Set category'}</button></span>
        </form>
      {/if}
    </li>
  {/each}
</ul>

<style>
  small { font-size: var(--fs-xs); }
  .tools { display: flex; flex-wrap: wrap; gap: 4px 18px; align-items: center; padding: 6px 0 10px; }
  .end { margin-left: auto; }
  .rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border-2); }
  .rows li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; column-gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .tick { grid-row: 1 / span 2; display: grid; justify-items: start; align-items: start; padding-top: 2px; cursor: pointer; min-height: var(--tap); }
  .desc { display: grid; align-content: start; overflow-wrap: anywhere; }
  .off .desc, .off .amt { color: var(--text-3); }
  .amt { text-align: right; }
  .cat { grid-column: 2 / -1; }
  .cat .link { font-weight: 400; min-height: 32px; overflow-wrap: anywhere; }
  .offer { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin: 0; padding: 0 0 12px; font-size: var(--fs-s); }
  .hint { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; }
  .hint .chip { gap: 6px; }
  .cat small { display: block; overflow-wrap: anywhere; }
  .parts { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .rows .parts li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(5.5rem, 8rem); gap: 10px; align-items: end; padding: 0; border: 0; }
  .rest { display: flex; align-items: center; justify-content: flex-end; min-height: var(--tap); }
  .rest.neg { color: var(--neg); }
  .edit { grid-column: 1 / -1; display: grid; gap: 10px; padding: 8px 0 10px; max-width: 30rem; }
  .check { display: flex; gap: 10px; align-items: center; font-size: var(--fs-s); min-height: 32px; }
  .two { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; }
  /* Account names are long: on a phone the amount goes under its category. */
  @media (max-width: 479px) {
    .rows .parts li { grid-template-columns: 1fr; gap: 6px; }
    .rows .parts li + li { border-top: 1px solid var(--border); padding-top: 10px; }
    .rows .parts .field { display: grid; grid-template-columns: 1fr 8rem; align-items: center; }
  }
  @media (min-width: 720px) {
    .rows li { grid-template-columns: 34px minmax(0, 1.4fr) minmax(0, 1fr) auto; }
    .cat { grid-column: 3; grid-row: 1; margin-top: -4px; }
    .amt { grid-column: 4; grid-row: 1; min-width: 6rem; }
    .edit { grid-column: 2 / -1; }
  }
</style>

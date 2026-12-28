<script lang="ts">
  // Entries a bank reported, as hledger read them: tick the ones to add, and put each in a
  // category, once or always (which adds a rule).
  import type { Snippet } from 'svelte';
  import type { CsvPreview } from '$lib/contracts/engine';
  import { likelyPattern } from '$lib/journal/csv-rules';
  import { app } from '../state/app.svelte';
  import { accountOf, bankOf, categoryOf, isOpen, isUnknown, type Chosen } from '../lib/imported';
  import { humanDate } from '../lib/periods';
  import { plainDescription } from '../lib/names';
  import Autocomplete from './Autocomplete.svelte';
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

  let category = $state('');
  let always = $state(true);
  let pattern = $state('');
  function edit(i: number) {
    if (editing === i) return void (editing = null);
    const now = accountOf(preview, chosen, i);
    category = isUnknown(now) ? '' : now;
    pattern = likelyPattern(preview.txns[i]!.description);
    always = true;
    editing = i;
    setTimeout(() => document.getElementById(`${uid}-cat`)?.focus(), 30);
  }
  function setCategory() {
    const i = editing;
    const to = category.trim();
    if (i == null || !to) return;
    chosen = { ...chosen, [i]: to };
    if (always && pattern.trim()) onrule(pattern, categoryOf(preview.txns[i]!) + 1, to);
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
<ul class="rows">
  {#each rows as i (i)}
    {@const t = preview.txns[i]!}
    <li class:off={!selected.has(i)}>
      <label class="tick"><input type="checkbox" checked={selected.has(i)} onchange={() => toggle(i)} aria-label="Add {plainDescription(t.description)}, {t.date}" /></label>
      <span class="desc">{plainDescription(t.description)}<small class="muted">{humanDate(t.date)}{@render aside?.(i)}</small></span>
      <span class="amt"><Money value={t.postings[bankOf(t)]?.amount ?? []} color /></span>
      <span class="cat">
        {#if categoryOf(t) < 0}<small class="muted">{t.postings.map((p) => app.short(p.account)).join(', ')}</small>
        {:else}<button class="link" type="button" aria-expanded={editing === i} onclick={() => edit(i)}>{#if named?.(i)}{named(i)}{:else if open(i)}<mark>Choose a category</mark>{:else}{app.short(accountOf(preview, chosen, i))}{/if}</button>{/if}
      </span>
      {#if editing === i}
        <form class="edit" onsubmit={(e) => { e.preventDefault(); setCategory(); }}>
          <!-- Above the field: its suggestions cover what is below. -->
          {@render more?.(i, () => (editing = null))}
          <Autocomplete id="{uid}-cat" label="Category" bind:value={category} options={accounts} placeholder="expenses:groceries" />
          <label class="check"><input type="checkbox" bind:checked={always} /> Always, for anything containing</label>
          <input class="input" aria-label="Text to look for" bind:value={pattern} disabled={!always} autocomplete="off" autocapitalize="off" spellcheck="false" />
          <span class="two"><button class="btn" type="button" onclick={() => (editing = null)}>Cancel</button><button class="btn primary" type="submit" disabled={!category.trim()}>Set category</button></span>
        </form>
      {/if}
    </li>
  {/each}
</ul>

<style>
  small { font-size: var(--fs-xs); }
  .tools { display: flex; flex-wrap: wrap; gap: 4px 18px; align-items: center; padding-top: 6px; }
  .end { margin-left: auto; }
  .rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border-2); }
  .rows li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; column-gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .tick { grid-row: 1 / span 2; display: grid; justify-items: start; align-items: start; padding-top: 2px; cursor: pointer; min-height: var(--tap); }
  .desc { display: grid; overflow-wrap: anywhere; }
  .off .desc, .off .amt { color: var(--text-3); }
  .amt { text-align: right; }
  .cat { grid-column: 2 / -1; }
  .cat .link { font-weight: 400; min-height: 32px; overflow-wrap: anywhere; }
  .edit { grid-column: 1 / -1; display: grid; gap: 10px; padding: 8px 0 10px; max-width: 30rem; }
  .check { display: flex; gap: 10px; align-items: center; font-size: var(--fs-s); min-height: 32px; }
  .two { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; }
  @media (min-width: 720px) {
    .rows li { grid-template-columns: 34px minmax(0, 1.4fr) minmax(0, 1fr) auto; }
    .cat { grid-column: 3; grid-row: 1; }
    .amt { grid-column: 4; grid-row: 1; min-width: 6rem; }
    .edit { grid-column: 2 / -1; }
  }
</style>

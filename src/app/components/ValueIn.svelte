<script lang="ts">
  // Valuation control: amounts as written, at cost (hledger -B), at market value (-X C, or -V
  // for each commodity's own price currency) or as unrealized gain (--gain -X C).
  import { app } from '../state/app.svelte';
  import { settings, type Valuation } from '../state/settings.svelte';
  /** `stacked`: labels above, full width, to line up with other fields in a grid. */
  let { stacked = false }: { stacked?: boolean } = $props();
  const id = `vi-${Math.random().toString(36).slice(2)}`;
  const MODES: [Valuation, string][] = [
    ['', 'As written'],
    ['cost', 'Cost'],
    ['value', 'Market value'],
    ['gain', 'Unrealized gain'],
  ];
  const priced = $derived(settings.v.valuation === 'value' || settings.v.valuation === 'gain');
</script>

{#if app.commodities.length > 1}
  <div class="vi" class:stacked role="group" aria-label="Valuation">
    <span class="one"><label for={id}>Amounts</label>
    <select {id} class="input" value={settings.v.valuation} onchange={(e) => settings.set('valuation', (e.currentTarget as HTMLSelectElement).value as Valuation)}>
      {#each MODES as [v, l] (v)}<option value={v}>{l}</option>{/each}
    </select></span>
    {#if priced}
      <span class="one">
        <label for="{id}-c">{stacked ? 'In' : 'in'}<span class="sr-only"> currency</span></label>
        <select id="{id}-c" class="input" value={settings.v.valueIn} onchange={(e) => settings.set('valueIn', (e.currentTarget as HTMLSelectElement).value)}>
          <option value="">Price currency</option>
          {#each app.commodities as c (c.symbol)}<option value={c.symbol}>{c.symbol}</option>{/each}
        </select>
      </span>
    {/if}
  </div>
{/if}

<style>
  .vi { display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-xs); color: var(--text-2); font-weight: 600; flex-wrap: wrap; min-width: 0; }
  .one { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; min-width: 0; }
  select { min-height: 34px; padding: 4px 8px; width: auto; max-width: 11rem; font-size: var(--fs-s); }
  .stacked { display: contents; }
  .stacked .one { display: grid; gap: 5px; }
  .stacked label { font-size: var(--fs-xs); font-weight: 600; color: var(--text-2); }
  .stacked select { min-height: var(--tap); padding: 9px 11px; width: 100%; max-width: none; font-size: var(--fs); font-weight: 400; color: var(--text); }
</style>

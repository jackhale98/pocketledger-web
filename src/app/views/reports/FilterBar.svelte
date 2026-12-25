<script lang="ts">
  // One line shared by every report: the dates, the books, and "Filter" for everything else.
  import { reportFilters as f } from '../../state/reports.svelte';
  import BookSelect from '../../components/BookSelect.svelte';
  import RangeSelect from '../../components/RangeSelect.svelte';
  import ValueIn from '../../components/ValueIn.svelte';
  import { rangeOptions } from '../../lib/periods';

  let { interval = false, forecast = false, period = true, query = true, valuation = false }: { interval?: boolean; forecast?: boolean; period?: boolean; query?: boolean; valuation?: boolean } = $props();
  let open = $state(false);
  let draft = $state(f.query);
  let t: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const q = draft;
    clearTimeout(t);
    t = setTimeout(() => {
      if (f.query === q) return;
      f.query = q;
      f.save();
    }, 400);
    return () => clearTimeout(t);
  });
  $effect(() => {
    void [f.preset, f.begin, f.end];
    f.save();
  });
  const on = $derived((query && f.query.trim() ? 1 : 0) + (interval && f.interval !== 'auto' ? 1 : 0) + (forecast && f.forecast ? 1 : 0));
  const hasMore = $derived(query || interval || forecast || valuation);
</script>

<div class="bar">
  {#if period}<RangeSelect bind:value={f.preset} bind:begin={f.begin} bind:end={f.end} options={rangeOptions()} label="Report period" />{/if}
  {#if hasMore}<button class="chip" type="button" aria-expanded={open} onclick={() => (open = !open)}>{#if on}<mark>Filter {on}</mark>{:else}Filter{/if}</button>{/if}
  <BookSelect />
</div>
{#if open && hasMore}
  <div class="more">
    {#if query}
      <label class="field wide"><span>Only entries matching</span>
        <input class="input" type="search" bind:value={draft} placeholder="not:acct:transfers tag:trip" autocomplete="off" autocapitalize="off" spellcheck="false" />
      </label>
    {/if}
    {#if interval}
      <label class="field"><span>Steps</span>
        <select class="input" value={f.interval} onchange={(e) => { f.interval = (e.currentTarget as HTMLSelectElement).value as typeof f.interval; f.save(); }}>
          <option value="auto">To suit the dates</option><option value="daily">Days</option><option value="weekly">Weeks</option><option value="monthly">Months</option><option value="quarterly">Quarters</option><option value="yearly">Years</option>
        </select>
      </label>
    {/if}
    {#if valuation}<ValueIn stacked />{/if}
    {#if forecast}<label class="check"><input type="checkbox" bind:checked={f.forecast} onchange={() => f.save()} /> Include entries expected from recurring rules</label>{/if}
  </div>
{/if}

<style>
  .bar { display: flex; flex-wrap: wrap; gap: 0 20px; align-items: center; padding-bottom: 8px; }
  .more { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 12px; align-items: end; padding: 2px 0 14px; max-width: 46rem; }
  .wide { grid-column: 1 / -1; }
  .check { display: flex; align-items: center; gap: 10px; font-size: var(--fs-s); min-height: var(--tap); grid-column: 1 / -1; }
</style>

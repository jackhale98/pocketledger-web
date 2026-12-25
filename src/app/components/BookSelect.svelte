<script lang="ts">
  // One part of the journal, or everything (shown once Settings says how it is split).
  import { app } from '../state/app.svelte';
</script>

{#if app.bookChoices.length}
  <label class="book" class:on={app.book}>
    <span class="sr-only">Books</span>
    <select value={app.book} onchange={(e) => app.setBook((e.currentTarget as HTMLSelectElement).value)}>
      <option value="">Everything</option>
      {#each app.bookChoices as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
    </select>
  </label>
{/if}

<style>
  .book { min-width: 0; }
  select {
    --arrow: linear-gradient(45deg, transparent 50%, currentColor 50%) right 6px center / 6px 6px no-repeat, linear-gradient(-45deg, transparent 50%, currentColor 50%) right 0 center / 6px 6px no-repeat;
    appearance: none; border: 0; border-bottom: 2px solid transparent; border-radius: 0; min-height: 40px; padding: 0 18px 0 2px; field-sizing: content; background: var(--arrow); color: var(--text-3); font-size: var(--fs-s); font-weight: 600; max-width: 100%; cursor: pointer;
  }
  .on select { color: var(--text); background: var(--arrow), linear-gradient(var(--hi), var(--hi)) 0 calc(50% + 0.45em) / calc(100% - 16px) 0.5em no-repeat; }
  option { background: var(--bg); color: var(--text); }
</style>

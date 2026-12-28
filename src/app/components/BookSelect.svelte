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
    appearance: none; border: 1px solid var(--border-2); border-radius: var(--radius); min-height: 38px; padding: 0 30px 0 12px; field-sizing: content; color: var(--text); font-size: var(--fs-s); font-weight: 600; max-width: 100%; cursor: pointer;
    background: linear-gradient(45deg, transparent 50%, currentColor 50%) right 17px center / 6px 6px no-repeat, linear-gradient(-45deg, transparent 50%, currentColor 50%) right 11px center / 6px 6px no-repeat, var(--surface);
  }
  .on select { background-color: var(--hi); border-color: var(--hi); color: var(--hi-text); }
  option { background: var(--surface); color: var(--text); }
</style>

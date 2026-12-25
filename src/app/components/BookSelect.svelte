<script lang="ts">
  // Business, personal or everything (shown once Settings says what "business" is).
  import { app } from '../state/app.svelte';
  import type { Book } from '../lib/books';
  const b = $derived(app.vault?.books);
</script>

{#if b}
  <label class="book" class:on={app.book}>
    <span class="sr-only">Books</span>
    <select value={app.book} onchange={(e) => app.setBook((e.currentTarget as HTMLSelectElement).value as Book)}>
      <option value="">Everything</option>
      <option value="named">{b.name}</option>
      <option value="other">{b.other}</option>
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

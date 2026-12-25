<script lang="ts">
  // hledger's own error text, verbatim, with file/line and a jump to the source.
  import type { EngineError } from '$lib/contracts/engine';
  import { href } from '../state/router.svelte';

  let { title, errors, compact = false }: { title: string; errors: EngineError[]; compact?: boolean } = $props();
</script>

<section class="err" class:compact role="alert">
  <h2>{title}</h2>
  {#each errors as e, i (i)}
    {#if e.file}<p><a href="{href('files', e.file)}?line={e.line ?? 1}">{e.file}{e.line ? ` line ${e.line}` : ''}</a></p>{/if}
    <pre>{e.message}</pre>
  {/each}
</section>

<style>
  .err { border-left: 4px solid var(--neg); padding: 2px 0 2px 14px; margin: 14px 0; min-width: 0; }
  h2 { font-size: var(--fs); color: var(--neg); margin-bottom: 6px; }
  p { font-size: var(--fs-s); margin: 6px 0 2px; overflow-wrap: anywhere; }
  pre { margin: 0; overflow: auto; font-family: var(--mono); font-size: var(--fs-xs); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
  .compact pre { max-height: 160px; }
</style>

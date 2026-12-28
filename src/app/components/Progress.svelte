<script lang="ts">
  // How much of a goal is used, with a marker for how much of the month has gone.
  let { pct, label, passed = 0, good = false }: { pct: number; label: string; /** 0 to 1. */ passed?: number; /** Going over is good (income). */ good?: boolean } = $props();
</script>

<span class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.min(100, Math.max(0, Math.round(pct)))} aria-label={label}>
  <span class="fill" class:over={pct > 100 && !good} class:good style:width="{Math.min(100, Math.max(0, pct))}%"></span>
  {#if passed > 0 && passed < 1}<span class="today" style:left="{passed * 100}%" title="Today"></span>{/if}
</span>

<style>
  .track { flex: none; width: 100%; display: block; position: relative; height: 10px; margin: 5px 0; border-radius: 5px; background: var(--track); }
  .fill { position: absolute; inset: 0 auto 0 0; border-radius: 5px; background: var(--line); }
  .fill.over { background: var(--neg); }
  .fill.good { background: var(--pos); }
  .today { position: absolute; top: -5px; bottom: -5px; width: 5px; margin-left: -2px; border-radius: 2px; background: var(--hi); border: 1px solid var(--text); }
  :global(:root[data-theme='dark']) .today { border-color: var(--surface); }
</style>

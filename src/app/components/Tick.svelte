<script lang="ts">
  // The tick column of a ledger: an empty box, a tick once cleared, `!` while pending.
  import type { Status } from '$lib/contracts/engine';
  import Icon from './Icon.svelte';
  let { mark, label, disabled = false, onclick }: { mark: Status; /** What is ticked, for screen readers. */ label: string; disabled?: boolean; onclick: () => void } = $props();
</script>

<button type="button" class="tick" role="checkbox" aria-checked={mark === '*'} aria-label="Cleared: {label}{mark === '!' ? ' (pending)' : ''}" title={mark === '*' ? 'Cleared' : 'Mark cleared'} {disabled} {onclick}>
  <span class="box" class:on={mark === '*'} class:pending={mark === '!'} aria-hidden="true">{#if mark === '*'}<Icon name="check" size={18} />{:else if mark === '!'}!{/if}</span>
</button>

<style>
  .tick { width: 42px; min-height: var(--tap); margin-right: -11px; padding: 0; display: grid; place-items: center; border: 0; background: none; flex: none; }
  .box { width: 20px; height: 20px; display: grid; place-items: center; border: 1.5px solid var(--border-strong); border-radius: var(--radius); font-size: var(--fs-s); font-weight: 600; line-height: 1; }
  .box.on { border-color: transparent; color: var(--text-2); }
  .box.pending { background: var(--hi); color: var(--hi-text); border-color: var(--hi-text); }
  @media (hover: hover) { .tick:not(:disabled):hover .box { border-color: var(--text); } }
  .tick:disabled { opacity: 0.55; cursor: default; }
</style>

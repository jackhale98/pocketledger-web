<script lang="ts">
  // The coloured tile beside an entry or an account.
  import type { Sym } from '../lib/symbols';
  import Icon from './Icon.svelte';
  let { sym, size = 40, on = false }: { sym: Sym; size?: number; /** Chosen: the colours swap places. */ on?: boolean } = $props();
</script>

<span class="sym hue-{sym.hue}" class:on style:--s="{size}px" aria-hidden="true">{#if sym.icon}<Icon name={sym.icon} size={Math.round(size * 0.5)} stroke={1.9} />{:else}{sym.letter}{/if}</span>

<style>
  .sym { display: grid; place-items: center; flex: none; width: var(--s); height: var(--s); border-radius: calc(var(--s) * 0.25); background: var(--t); color: var(--k); font-size: calc(var(--s) * 0.42); font-weight: 600; line-height: 1; }
  .on { background: var(--k); color: var(--on-k); }
</style>

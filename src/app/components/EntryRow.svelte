<script lang="ts">
  // One entry in a list: its picture, who, what for and where from, and the amount as a bank statement would show it.
  import type { Txn } from '$lib/contracts/engine';
  import { listMark } from '$lib/journal/status';
  import type { Head } from '../lib/headline';
  import { app } from '../state/app.svelte';
  import Money from './Money.svelte';
  import Symbol from './Symbol.svelte';
  let { t, h, title, sub, main }: { t: Txn; h: Head; title: string; sub: string; /** The usual commodity: written without its symbol. */ main: string } = $props();
  const sym = $derived(h.kind === 'in' ? { icon: 'arrow-in', letter: '', hue: 'in' as const } : h.kind === 'move' ? { icon: 'swap', letter: '', hue: 'grey' as const } : app.symbol(h.about));
</script>

<span class="er">
  <Symbol {sym} />
  <span class="main">
    <span class="title">{title || '(no description)'}</span>
    <span class="sub">
      {#if listMark(t, app.onStatement) === '!'}<mark>Pending</mark>{/if}
      {#if t.generated}<mark>Upcoming</mark>{/if}
      {sub}
    </span>
  </span>
  <span class="amt {h.kind}"><Money value={h.amount} signed={h.kind === 'in'} plain={main} /></span>
</span>

<style>
  .er { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; min-width: 0; }
  .main { display: grid; min-width: 0; gap: 1px; }
  .title { font-weight: 600; overflow-wrap: anywhere; }
  .sub { font-size: var(--fs-s); color: var(--text-3); overflow-wrap: anywhere; }
  .amt { max-width: 11rem; text-align: right; font-weight: 600; }
  .amt.in { color: var(--pos); }
  .amt.move { color: var(--text-3); font-weight: 400; }
</style>

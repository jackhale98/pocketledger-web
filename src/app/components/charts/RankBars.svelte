<script lang="ts">
  // Ranked rows with a bar for size: the name says which (with its picture, for accounts), the length says how much.
  // Everything adds up: a long tail is one "Other" row, and refunds larger than spending are listed without a bar.
  import type { Sym } from '../../lib/symbols';
  import Symbol from '../Symbol.svelte';
  let {
    items,
    format,
    max = 8,
    onpick,
  }: { items: { name: string; label?: string; value: number; sym?: Sym }[]; format: (v: number) => string; max?: number; onpick?: ((name: string) => void) | undefined } = $props();

  let all = $state(false);
  const rows = $derived.by(() => {
    const sorted = items.filter((i) => i.value !== 0).sort((a, b) => b.value - a.value).map((r) => ({ ...r, label: r.label ?? r.name, other: false }));
    if (all || sorted.length <= max) return sorted;
    const rest = sorted.slice(max - 1);
    return [...sorted.slice(0, max - 1), { name: '', label: `${rest.length} more`, sym: undefined, value: rest.reduce((s, r) => s + r.value, 0), other: true }];
  });
  const top = $derived(Math.max(1e-9, ...rows.map((r) => r.value)));
  const total = $derived(items.reduce((s, r) => s + Math.max(0, r.value), 0));
</script>

<ul class="rank">
  {#each rows as r (r.other ? '\u0000' : r.name)}
    <li>
      <button type="button" disabled={!onpick && !r.other} onclick={() => (r.other ? (all = true) : onpick?.(r.name))} title={r.other ? 'Show all' : r.name}>
        {#if r.sym}<Symbol sym={r.sym} size={36} />{:else if r.other && rows[0]?.sym}<span class="gap"></span>{/if}
        <span class="in">
          <span class="name" class:nm={r.sym} class:link={r.other}>{r.label}</span>
          <span class="val num">{format(r.value)} <small>{total && r.value > 0 ? `${Math.round((r.value / total) * 100)}%` : ''}</small></span>
          {#if r.value > 0}<span class="track"><span class="bar {r.sym ? `hue-${r.sym.hue}` : ''}" class:other={r.other} style:width="{(r.value / top) * 100}%"></span></span>{/if}
        </span>
      </button>
    </li>
  {/each}
</ul>

<style>
  .rank { list-style: none; margin: 0; padding: 0; }
  button { width: 100%; display: flex; align-items: center; gap: 12px; padding: 7px 0; border: 0; background: none; text-align: left; }
  button:not(:disabled):hover .name { text-decoration: underline; }
  .gap { width: 36px; flex: none; }
  .in { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 5px 12px; }
  .track { flex: 0 0 100%; height: 6px; border-radius: 3px; background: var(--track); }
  button:disabled { cursor: default; color: inherit; }
  .name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; font-weight: 400; font-size: var(--fs); padding: 0; }
  .val { margin-left: auto; }
  .val small { display: inline-block; min-width: 2.4rem; text-align: right; color: var(--text-3); font-size: var(--fs-xs); }
  .bar { display: block; height: 100%; border-radius: 3px; background: var(--c, var(--line)); }
  .bar.other { background: var(--border-strong); }
</style>

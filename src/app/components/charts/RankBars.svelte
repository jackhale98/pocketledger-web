<script lang="ts">
  // Ranked rows with a bar for size, all in ink: the name says which, the length says how much.
  // Everything adds up: a long tail is one "Other" row, and refunds larger than spending are listed without a bar.
  let {
    items,
    format,
    max = 8,
    onpick,
  }: { items: { name: string; label?: string; value: number }[]; format: (v: number) => string; max?: number; onpick?: ((name: string) => void) | undefined } = $props();

  let all = $state(false);
  const rows = $derived.by(() => {
    const sorted = items.filter((i) => i.value !== 0).sort((a, b) => b.value - a.value).map((r) => ({ ...r, label: r.label ?? r.name, other: false }));
    if (all || sorted.length <= max) return sorted;
    const rest = sorted.slice(max - 1);
    return [...sorted.slice(0, max - 1), { name: '', label: `${rest.length} more`, value: rest.reduce((s, r) => s + r.value, 0), other: true }];
  });
  const top = $derived(Math.max(1e-9, ...rows.map((r) => r.value)));
  const total = $derived(items.reduce((s, r) => s + Math.max(0, r.value), 0));
</script>

<ul class="rank">
  {#each rows as r (r.other ? '\u0000' : r.name)}
    <li>
      <button type="button" disabled={!onpick && !r.other} onclick={() => (r.other ? (all = true) : onpick?.(r.name))} title={r.other ? 'Show all' : r.name}>
        <span class="name" class:link={r.other}>{r.label}</span>
        <span class="val num">{format(r.value)} <small>{total && r.value > 0 ? `${Math.round((r.value / total) * 100)}%` : ''}</small></span>
        {#if r.value > 0}<span class="bar" class:other={r.other} style:width="{(r.value / top) * 100}%"></span>{/if}
      </button>
    </li>
  {/each}
</ul>

<style>
  .rank { list-style: none; margin: 0; padding: 0; }
  li { border-bottom: 1px solid var(--border); }
  button { width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 5px 12px; padding: 9px 0; border: 0; background: none; text-align: left; }
  button:not(:disabled):hover { background: var(--surface-2); }
  button:disabled { cursor: default; color: inherit; }
  .name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; font-weight: 400; font-size: var(--fs); padding: 0; }
  .val { margin-left: auto; }
  .val small { display: inline-block; min-width: 2.4rem; text-align: right; color: var(--text-3); font-size: var(--fs-xs); }
  .bar { flex: none; height: 6px; background: var(--text); }
  .bar.other { background: var(--border-strong); }
</style>

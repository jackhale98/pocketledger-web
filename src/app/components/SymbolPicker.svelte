<script lang="ts">
  // The picture shown for an account on this device. The journal is never touched.
  import { CHOICES, HUES, symbolOf, type Hue } from '../lib/symbols';
  import { app } from '../state/app.svelte';
  import { settings } from '../state/settings.svelte';
  import Sheet from './Sheet.svelte';
  import Symbol from './Symbol.svelte';
  let { open = $bindable(false), account }: { open?: boolean; account: string } = $props();
  const now = $derived(app.symbol(account));
  const own = $derived(!!settings.v.symbols[account]);
  const hue = $derived<Hue>(now.hue === 'in' ? 'green' : now.hue);
  const set = (icon: string, h: Hue) => settings.set('symbols', { ...settings.v.symbols, [account]: { icon, hue: h } });
  function automatic() {
    const { [account]: _gone, ...rest } = settings.v.symbols;
    settings.set('symbols', rest);
  }
  const NAMES: Record<string, string> = { zap: 'Lightning', utensils: 'Knife and fork', cart: 'Shopping cart', repeat: 'Repeat', paw: 'Paw', trend: 'Rising line', work: 'Briefcase', ticket: 'Ticket', child: 'Child', school: 'School', card: 'Card' };
  const called = (s: string) => NAMES[s] ?? s[0]!.toUpperCase() + s.slice(1);
</script>

<Sheet bind:open title="Symbol for {app.label(account)}">
  <p class="muted small">Only for how it looks on this device. Nothing is written into your journal.</p>
  <div class="grid" role="group" aria-label="Symbol">
    <button type="button" aria-pressed={!now.icon} aria-label="First letter, {now.letter}" onclick={() => set('', hue)}><Symbol sym={{ ...now, icon: '', hue }} size={46} on={!now.icon} /></button>
    {#each CHOICES as c (c)}<button type="button" aria-pressed={now.icon === c} aria-label={called(c)} title={called(c)} onclick={() => set(c, hue)}><Symbol sym={{ icon: c, letter: '', hue }} size={46} on={now.icon === c} /></button>{/each}
  </div>
  <div class="hues" role="group" aria-label="Colour">
    {#each HUES as h (h)}<button type="button" class="hue-{h}" aria-pressed={hue === h} aria-label={called(h)} onclick={() => set(now.icon, h)}></button>{/each}
  </div>
  {#snippet footer()}
    {#if own}<button class="btn" type="button" onclick={automatic}>Back to automatic{symbolOf(account, app.typeOf(account)).icon ? '' : ' (first letter)'}</button>{/if}
    <button class="btn primary" type="button" onclick={() => (open = false)}>Done</button>
  {/snippet}
</Sheet>

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(54px, 1fr)); gap: 8px; }
  .grid button { display: grid; place-items: center; padding: 3px; border: 0; background: none; border-radius: var(--r-l); }
  .hues { display: flex; flex-wrap: wrap; gap: 10px; }
  .hues button { width: 40px; height: 40px; border-radius: 50%; border: 3px solid var(--surface); background: var(--c); }
  .hues button[aria-pressed='true'] { box-shadow: 0 0 0 2px var(--text); }
</style>

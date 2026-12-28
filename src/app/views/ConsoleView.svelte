<script lang="ts">
  // Read-only hledger command console. Commands run against the open vault (no -f needed).
  import { splitQuery } from '$lib/engine/args';
  import { app } from '../state/app.svelte';

  interface Entry { cmd: string; out: string; err: string; code: number; ms: number }
  let cmd = $state('balance --tree');
  let history = $state<Entry[]>([]);
  let busy = $state(false);
  const EXAMPLES = ['balance --tree -M', 'register checking', 'stats', 'is -Q', 'bs -V', 'print desc:coffee', 'roi', 'activity -M', 'prices', 'accounts --tree', 'tags', 'check ordereddates'];

  async function run(c = cmd) {
    if (!app.engine || !c.trim()) return;
    busy = true;
    const t0 = performance.now();
    const args = splitQuery(c.trim().replace(/^hledger\s+/, ''));
    const r = await app.engine.raw(args);
    history = [{ cmd: c, out: r.stdout, err: r.stderr, code: r.code, ms: performance.now() - t0 }, ...history].slice(0, 30);
    busy = false;
  }
</script>

<form class="cons" onsubmit={(e) => { e.preventDefault(); void run(); }}>
  <label for="cons-in" class="mono">hledger</label>
  <input id="cons-in" class="mono" bind:value={cmd} autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="hledger command" />
  <button class="btn primary small" type="submit" disabled={busy || !app.ready}>{busy ? 'Running…' : 'Run'}</button>
</form>
<div class="ex" role="group" aria-label="Examples">
  {#each EXAMPLES as e (e)}<button class="link mono" type="button" onclick={() => { cmd = e; void run(e); }}>{e}</button>{/each}
</div>
<p class="muted note">hledger {__ENGINE__.hledger} on the open journal. Commands that write files or use the network are turned off.</p>
{#each history as h, i (i)}
  <section aria-label="Output of {h.cmd}">
    <h2 class="mono">hledger {h.cmd} <span class="muted">{h.code === 0 ? '' : `failed, `}{Math.round(h.ms)} ms</span></h2>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    {#if h.out}<pre tabindex="0">{h.out}</pre>{/if}
    {#if h.err}<pre class="err">{h.err}</pre>{/if}
  </section>
{/each}

<style>
  .cons { display: flex; align-items: center; gap: 10px; border-top: 1px solid var(--border-2); border-bottom: 1px solid var(--border); padding: 6px 0; }
  .cons label { font-weight: 600; }
  input { flex: 1; min-width: 0; border: 0; background: none; height: 40px; font-size: var(--fs); }
  .ex { display: flex; gap: 2px 18px; flex-wrap: wrap; margin: 8px 0; }
  .ex .link { font-weight: 400; min-height: 32px; font-size: var(--fs-xs); }
  .note { font-size: var(--fs-s); margin-bottom: 16px; }
  section { margin-bottom: 18px; border-top: 1px solid var(--border); }
  h2 { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; padding: 8px 0; font-size: var(--fs-xs); overflow-wrap: anywhere; }
  h2 span { font-weight: 400; }
  pre { margin: 0; padding: 4px 0; overflow-x: auto; font-family: var(--mono); font-size: var(--fs-xs); line-height: 1.45; }
  .err { color: var(--neg); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>

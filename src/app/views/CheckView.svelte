<script lang="ts">
  // hledger's checks (`hledger check NAME`). Basic checks always run on load and save.
  import type { EngineError } from '$lib/contracts/engine';
  import { app } from '../state/app.svelte';
  import { settings } from '../state/settings.svelte';
  import { href } from '../state/router.svelte';

  const CHECKS = [
    { id: 'accounts', label: 'Accounts are declared', desc: 'Catches misspelled account names.' },
    { id: 'commodities', label: 'Currencies are declared', desc: 'Catches stray symbols, such as USD beside $.' },
    { id: 'payees', label: 'Payees are declared', desc: 'Every payee is on your list.' },
    { id: 'tags', label: 'Tags are declared', desc: 'Every tag is on your list.' },
    { id: 'ordereddates', label: 'Dates are in order', desc: 'Entries in each file run from oldest to newest.' },
    { id: 'recentassertions', label: 'Balances were checked recently', desc: 'Accounts you reconcile haven\'t been left too long.' },
    { id: 'uniqueleafnames', label: 'Last names are unique', desc: 'No two accounts end in the same word.' },
    { id: 'balanced', label: 'Exchange rates are written down', desc: 'Entries in two currencies state the cost.' },
  ];
  let results = $state<Record<string, EngineError[] | 'running' | undefined>>({});

  async function run(id: string) {
    if (!app.snapshot || !app.engine) return;
    results[id] = 'running';
    results[id] = await app.engine.check(app.snapshot, [id]);
  }
  async function runAll() {
    for (const c of CHECKS) await run(c.id);
  }
  function toggleStrict(id: string, on: boolean) {
    const cur = new Set(settings.v.strictChecks);
    if (on) cur.add(id);
    else cur.delete(id);
    settings.set('strictChecks', [...cur]);
  }
</script>

<p class="intro">Every load and save already checks that entries can be read, balance, and agree with recorded balances. These go further.</p>
<p><button class="btn primary small" type="button" onclick={runAll} disabled={!app.ready}>Run all</button></p>
<ul>
  {#each CHECKS as c (c.id)}
    {@const r = results[c.id]}
    <li>
      <div class="row">
        <span class="t"><strong>{c.label}</strong><small class="muted">{c.desc} <code>{c.id}</code></small></span>
        <span role="status">{#if r === 'running'}<span class="muted">Checking…</span>{:else if r}{#if r.length}<span class="neg">Failed</span>{:else}<span class="pos">Passed</span>{/if}{/if}</span>
        <button class="link" type="button" onclick={() => run(c.id)} disabled={!app.ready} aria-label="Check: {c.label}">Check</button>
      </div>
      <label><input type="checkbox" checked={settings.v.strictChecks.includes(c.id)} onchange={(e) => toggleStrict(c.id, (e.currentTarget as HTMLInputElement).checked)} /> Refuse to save when it fails</label>
      {#if r && r !== 'running' && r.length}
        {#each r as e, i (i)}
          {#if e.file}<a class="loc" href="{href('files', e.file)}?line={e.line ?? 1}">{e.file} line {e.line}</a>{/if}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <pre tabindex="0">{e.message}</pre>
        {/each}
      {/if}
    </li>
  {/each}
</ul>

<style>
  .intro { max-width: 40rem; padding: 4px 0 12px; }
  ul { list-style: none; margin: 14px 0 0; padding: 0; border-top: 1px solid var(--border-2); }
  li { padding: 10px 0; border-bottom: 1px solid var(--border); }
  .row { display: flex; gap: 14px; align-items: flex-start; }
  .t { flex: 1; min-width: 0; display: grid; }
  small { font-size: var(--fs-s); }
  code { font-family: var(--mono); font-size: var(--fs-xs); overflow-wrap: anywhere; }
  label { display: flex; gap: 10px; align-items: center; font-size: var(--fs-s); min-height: 36px; }
  .loc { font-size: var(--fs-s); }
  pre { margin: 4px 0; padding: 10px; background: var(--surface-2); font-family: var(--mono); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>

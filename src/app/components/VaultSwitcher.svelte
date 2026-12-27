<script lang="ts">
  // Which journal is open, and a menu of the others.
  import { app } from '../state/app.svelte';
  import { router } from '../state/router.svelte';
  import { syncState } from '../state/sync.svelte';
  import Icon from './Icon.svelte';

  let open = $state(false);
  let root: HTMLElement | undefined = $state();
  async function choose(id: string) {
    open = false;
    await app.openVault(id);
  }
</script>

<svelte:window onpointerdown={(e) => { if (open && root && !root.contains(e.target as Node)) open = false; }} />
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="vs" bind:this={root} onkeydown={(e) => { if (e.key === 'Escape') open = false; }}>
  <button class="current" type="button" aria-haspopup="menu" aria-expanded={open} onclick={() => (open = !open)} title="Switch journal">
    <span class="name">{app.vault?.name ?? 'No journal'}</span>
    {#if syncState.status === 'syncing'}<small class="muted">syncing</small>{:else if syncState.pending > 0}<small><mark>{syncState.pending} to upload</mark></small>{:else if syncState.git?.changed.length}<small><mark>{syncState.git.changed.length} to commit</mark></small>{:else if syncState.git?.ahead}<small><mark>{syncState.git.ahead} to push</mark></small>{/if}
    <Icon name="chevron-down" size={16} />
  </button>
  {#if open}
    <div class="menu" role="menu">
      {#each app.vaults as v (v.id)}
        <button role="menuitemradio" aria-checked={v.id === app.vault?.id} type="button" onclick={() => choose(v.id)}>{v.name}{#if v.id === app.vault?.id}<Icon name="check" size={16} />{/if}</button>
      {/each}
      <button role="menuitemradio" aria-checked={app.vault?.id === 'demo'} type="button" onclick={() => choose('demo')}>Demo journal{#if app.vault?.id === 'demo'}<Icon name="check" size={16} />{/if}</button>
      <button class="sep" role="menuitem" type="button" onclick={() => { open = false; router.go('settings', '', { add: '1' }); }}>Add a journal</button>
    </div>
  {/if}
</div>

<style>
  .vs { position: relative; }
  .current { width: 100%; display: flex; align-items: center; gap: 10px; min-height: var(--tap); padding: 6px 10px; border-radius: var(--radius); border: 1px solid var(--border-strong); background: none; text-align: left; }
  .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  small { font-size: var(--fs-xs); white-space: nowrap; }
  .menu { position: absolute; z-index: 40; top: calc(100% + 4px); left: 0; right: 0; background: var(--bg); border: 1px solid var(--border-strong); border-radius: var(--radius); box-shadow: var(--lift); }
  .menu button { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: var(--tap); padding: 6px 12px; border: 0; background: none; text-align: left; }
  .menu button:hover { background: var(--surface-2); }
  .menu .sep { border-top: 1px solid var(--border); font-weight: 600; }
</style>

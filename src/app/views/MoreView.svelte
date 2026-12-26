<script lang="ts">
  import { href } from '../state/router.svelte';
  import { app } from '../state/app.svelte';
  import { bank } from '../state/bank.svelte';
  import { syncState } from '../state/sync.svelte';
  import Icon from '../components/Icon.svelte';
  import VaultSwitcher from '../components/VaultSwitcher.svelte';
  let { items }: { items: readonly { view: string; label: string }[] } = $props();
  const DESC: Record<string, string> = {
    statements: 'Balance sheet, income statement, cash flow',
    recurring: 'Rent, salary, goals: what repeats',
    import: 'New entries from your bank, or from a file',
    reconcile: 'Check an account against its statement',
    close: 'Closing entries at year end',
    files: 'The journal itself, as text',
    check: 'hledger’s stricter checks',
    console: 'Type an hledger command',
    settings: 'Journals, sync, display',
  };
</script>

<div class="sw"><VaultSwitcher /></div>
<ul>
  {#each items as n (n.view)}
    <li>
      <a href={href(n.view)}>
        <span><strong>{n.label}</strong><small class="muted">{DESC[n.view] ?? ''}</small></span>
        {#if n.view === 'settings' && (syncState.status === 'error' || syncState.status === 'signin')}<mark>Sync needs a look</mark>{/if}
        {#if n.view === 'import' && bank.rows.length}<mark>{bank.rows.length} new</mark>{/if}
        <Icon name="chevron-right" size={18} />
      </a>
    </li>
  {/each}
</ul>
{#if app.undoStack.length}<p><button class="link" type="button" onclick={() => app.undo()}>Undo “{app.undoStack[app.undoStack.length - 1]?.label}”</button></p>{/if}

<style>
  .sw { padding: 4px 0 14px; max-width: 28rem; }
  ul { list-style: none; margin: 0 0 12px; padding: 0; border-top: 1.5px solid var(--rule); }
  li { border-bottom: 1px solid var(--border); }
  a { display: flex; align-items: center; gap: 12px; padding: 11px 0; text-decoration: none; }
  a:hover strong { text-decoration: underline; }
  a > span { flex: 1; display: grid; min-width: 0; }
  a :global(svg) { color: var(--text-3); flex: none; }
  small { font-size: var(--fs-s); }
</style>

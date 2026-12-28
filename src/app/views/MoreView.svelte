<script lang="ts">
  // What has no place of its own in the bar. On wide screens the sidebar has most of it, so only the tools are listed.
  import { href } from '../state/router.svelte';
  import { app } from '../state/app.svelte';
  import { bank } from '../state/bank.svelte';
  import Icon from '../components/Icon.svelte';
  import SyncNote from '../components/SyncNote.svelte';
  import VaultSwitcher from '../components/VaultSwitcher.svelte';
  const GROUPS: { name: string; phone?: boolean; items: [view: string, label: string, icon: string, what: string][] }[] = [
    {
      name: 'Your money', phone: true,
      items: [
        ['reports', 'Reports', 'trend', 'Where it went, over any dates'],
        ['statements', 'Statements', 'scale', 'Balance sheet, income statement, cash flow'],
        ['import', 'Import', 'upload', 'New entries from your bank, or from a file'],
        ['reconcile', 'Reconcile', 'check', 'Check an account against its statement'],
        ['recurring', 'Recurring rules', 'repeat', 'Rent, salary, goals: what repeats'],
      ],
    },
    {
      name: 'Journal and tools',
      items: [
        ['files', 'Files', 'file', 'The journal itself, as text'],
        ['check', 'Check', 'shield', 'hledger’s stricter checks'],
        ['console', 'Console', 'terminal', 'Type an hledger command'],
        ['close', 'Close year', 'calendar', 'Closing entries at year end'],
      ],
    },
    {
      name: 'This app', phone: true,
      items: [
        ['sync', 'Sync', 'sync', 'What changed, and saving it to Dropbox or GitHub'],
        ['settings', 'Settings', 'settings', 'Journals, display, privacy'],
      ],
    },
  ];
</script>

<div class="sw phone"><VaultSwitcher /></div>
{#each GROUPS as g (g.name)}
  <section class:phone={g.phone}>
    <h2 class="phone">{g.name}</h2>
    <ul class="panel">
      {#each g.items as [view, label, icon, what] (view)}
        <li>
          <a href={href(view)}>
            <Icon name={icon} size={20} stroke={1.8} />
            <span><strong>{label}</strong><small class="muted">{what}</small></span>
            {#if view === 'sync'}<SyncNote />{/if}
            {#if view === 'import' && bank.rows.length}<mark>{bank.rows.length} new</mark>{/if}
            <Icon name="chevron-right" size={18} />
          </a>
        </li>
      {/each}
    </ul>
  </section>
{/each}
{#if app.undoStack.length}<p><button class="link" type="button" onclick={() => app.undo()}>Undo “{app.undoStack[app.undoStack.length - 1]?.label}”</button></p>{/if}

<style>
  .sw { max-width: 28rem; margin-bottom: 14px; }
  section { margin-bottom: 16px; max-width: 44rem; }
  h2 { font-size: var(--fs-s); padding: 0 4px 6px; }
  ul { list-style: none; margin: 0; padding-block: 2px; }
  li + li { border-top: 1px solid var(--border); }
  a { display: flex; align-items: center; gap: 14px; padding: 11px 0; text-decoration: none; }
  a:hover strong { text-decoration: underline; }
  a > span { flex: 1; display: grid; min-width: 0; }
  a :global(svg) { color: var(--text-3); flex: none; }
  small { font-size: var(--fs-s); }
  @media (min-width: 960px) { .phone { display: none; } }
</style>

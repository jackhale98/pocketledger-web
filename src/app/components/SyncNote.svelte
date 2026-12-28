<script lang="ts">
  // How far the journal's changes got, next to a link to the Sync page.
  import { syncState } from '../state/sync.svelte';
  let { short = false }: { short?: boolean } = $props();
</script>

{#if syncState.stuck}<mark>needs a look</mark>
{:else if syncState.status === 'syncing'}<span class="muted">syncing</span>
{:else if syncState.waiting.length}<mark>{syncState.waiting.slice(0, short ? 1 : 3).join(', ')}</mark>{/if}

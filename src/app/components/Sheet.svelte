<script lang="ts">
  // Modal sheet: bottom sheet on phones, centered dialog on wide screens.
  // Uses <dialog> for focus trapping, Esc to close and inert background.
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { enterSheet, leaveSheet } from '../state/history';

  let {
    open = $bindable(false),
    title,
    wide = false,
    keepOpen = false,
    onclose,
    children,
    footer,
  }: { open?: boolean; title: string; wide?: boolean; /** A stray tap outside doesn't close it (something is being typed). */ keepOpen?: boolean; onclose?: () => void; children: Snippet; footer?: Snippet } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  /** The press began outside, not in a field (selecting text can end outside). */
  let pressedOutside = false;
  const id = `sheet-${Math.random().toString(36).slice(2)}`;

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  function close() {
    open = false;
    onclose?.();
  }

  // Browser / Android back closes the sheet instead of leaving the page:
  // opening adds a history entry; going back pops it and closes.
  $effect(() => {
    if (!open || typeof window === 'undefined') return;
    enterSheet(id);
    const onPop = () => {
      if (history.state?.plSheet !== id && open) close();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      leaveSheet(id);
    };
  });
</script>

<dialog
  bind:this={dialog}
  class="sheet"
  class:wide
  aria-labelledby={id}
  onclose={() => open && close()}
  onpointerdown={(e) => (pressedOutside = e.target === dialog)}
  onclick={(e) => e.target === dialog && pressedOutside && !keepOpen && close()}
>
  {#if open}
    <div class="panel">
      <header>
        <h2 {id}>{title}</h2>
        <button class="icon-btn" type="button" onclick={close} aria-label="Close"><Icon name="x" /></button>
      </header>
      <div class="body">{@render children()}</div>
      {#if footer}<footer>{@render footer()}</footer>{/if}
    </div>
  {/if}
</dialog>

<style>
  .sheet {
    border: 0;
    padding: 0;
    margin: auto auto 0;
    width: 100%;
    max-width: 100%;
    max-height: min(92dvh, 92vh);
    background: var(--bg);
    color: var(--text);
    border-top: 1.5px solid var(--rule);
    overflow: hidden;
  }
  .sheet::backdrop {
    background: rgb(8 10 12 / 0.45);
  }
  .panel {
    display: flex;
    flex-direction: column;
    max-height: min(92dvh, 92vh);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 6px 4px var(--gutter);
  }
  h2 {
    font-size: var(--fs-xl);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .body {
    padding: 4px var(--gutter) 18px;
    /* Up and down only: nothing in a sheet may push it sideways. */
    overflow: hidden auto;
    overscroll-behavior: contain;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    align-content: start;
  }
  footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    padding: 12px var(--gutter) calc(12px + var(--safe-b));
    border-top: 1px solid var(--border);
  }
  @media (min-width: 720px) {
    .sheet {
      margin: auto;
      width: min(560px, calc(100vw - 48px));
      max-height: min(86dvh, 900px);
      border: 1.5px solid var(--rule);
      border-radius: var(--radius);
      box-shadow: var(--lift);
    }
    .sheet.wide {
      width: min(820px, calc(100vw - 48px));
    }
    .panel {
      max-height: min(86dvh, 900px);
    }
  }
</style>

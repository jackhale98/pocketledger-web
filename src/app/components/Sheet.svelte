<script lang="ts">
  // Modal sheet: bottom sheet on phones, centered dialog on wide screens; with `dock` it sits beside the
  // page instead when there is room, and the page stays usable.
  // Uses <dialog> for focus trapping, Esc to close and inert background.
  import { untrack, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { enterSheet, leaveSheet } from '../state/history';
  import { ui } from '../state/ui.svelte';

  let {
    open = $bindable(false),
    title,
    wide = false,
    keepOpen = false,
    dock = false,
    paper = false,
    lead,
    onclose,
    children,
    footer,
  }: { open?: boolean; title: string; wide?: boolean; /** A stray tap outside doesn't close it (something is being typed). */ keepOpen?: boolean; dock?: boolean; /** On the page's own paper instead of a white panel (phones). */ paper?: boolean; /** Before the title. */ lead?: Snippet; onclose?: () => void; children: Snippet; footer?: Snippet } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  /** The press began outside, not in a field (selecting text can end outside). */
  let pressedOutside = false;
  let docked = $state(false);
  const id = `sheet-${Math.random().toString(36).slice(2)}`;

  // Decided before it is drawn: opening moves the focus, and the page would scroll to wherever the panel was then.
  $effect.pre(() => {
    if (open) docked = untrack(() => dock && ui.dock);
  });
  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      if (docked) dialog.show();
      else dialog.showModal();
    }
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
  class:docked
  class:paper
  aria-labelledby={id}
  onclose={() => open && close()}
  onkeydown={(e) => { if (docked && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); } }}
  onpointerdown={(e) => (pressedOutside = e.target === dialog)}
  onclick={(e) => e.target === dialog && pressedOutside && !keepOpen && close()}
>
  {#if open}
    <div class="inner">
      <header>
        {@render lead?.()}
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
    --bg: var(--surface);
    --gutter: 18px;
    border: 0;
    padding: 0;
    margin: auto auto 0;
    width: 100%;
    max-width: 100%;
    max-height: min(94dvh, 94vh);
    background: var(--bg);
    color: var(--text);
    border-radius: var(--r-l) var(--r-l) 0 0;
    overflow: hidden;
  }
  .sheet.paper { --bg: var(--page); }
  .sheet::backdrop {
    background: rgb(10 18 34 / 0.55);
  }
  .inner {
    display: flex;
    flex-direction: column;
    max-height: min(94dvh, 94vh);
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 8px 6px var(--gutter);
  }
  h2 {
    flex: 1;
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
  .paper footer { border-top: 0; }
  @media (min-width: 720px) {
    .sheet {
      margin: auto;
      width: min(560px, calc(100vw - 48px));
      max-height: min(86dvh, 900px);
      border-radius: var(--r-l);
      box-shadow: var(--lift);
    }
    .sheet.wide {
      width: min(820px, calc(100vw - 48px));
    }
    .inner {
      max-height: min(86dvh, 900px);
    }
  }
  .sheet.docked {
    --bg: var(--surface);
    position: fixed;
    z-index: 15;
    inset: 14px 20px auto auto;
    margin: 0;
    width: min(392px, calc(100vw - 40px));
    max-height: calc(100dvh - 28px);
    border-radius: var(--r-l);
    box-shadow: none;
  }
  .docked .inner { max-height: calc(100dvh - 28px); }
  /* The window got narrower while it was open: now it lies on top of the page. */
  @media (max-width: 1179px) { .sheet.docked { box-shadow: var(--lift); } }
</style>

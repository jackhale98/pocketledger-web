<script lang="ts">
  // Changed files, each of which opens to show what changed in it.
  import type { Change } from '$lib/git/github-workspace';
  import { diffLines } from '$lib/git/diff';
  import { settings } from '../state/settings.svelte';
  import Icon from './Icon.svelte';

  let { files }: { files: Change[] } = $props();
  /** More lines than anyone reads: shown on request. */
  const MANY = 300;
  const SIGN = { context: ' ', add: '+', remove: '−' };

  /** Opened or closed one by one, against what the person chose for all. */
  let turned = $state<Record<string, boolean>>({});
  let whole = $state<Record<string, boolean>>({});
  $effect(() => {
    void settings.v.showChanges;
    turned = {};
  });
  const list = $derived(
    files.map((f) => ({
      path: f.path,
      state: f.before === null ? 'new' : f.after === null ? 'deleted' : '',
      diff: f.before === undefined ? null : diffLines(f.before, f.after),
    })),
  );
  /** Has a number besides the entry's date: blurred while amounts are hidden. */
  const amounts = (text: string) => /\d/.test(text.replace(/^\d+[-/.]\d+([-/.]\d+)?/, ''));
  const isOpen = (path: string) => turned[path] ?? settings.v.showChanges;
  /** As many stretches as fit, and how many lines that leaves out. */
  function cut(hunks: NonNullable<(typeof list)[number]['diff']>['hunks'], all: boolean) {
    if (all) return { hunks, left: 0 };
    const out = [];
    let [n, left] = [0, 0];
    for (const h of hunks) {
      const room = Math.max(0, MANY - n);
      if (room) out.push(h.slice(0, room));
      left += Math.max(0, h.length - room);
      n += h.length;
    }
    return { hunks: out, left };
  }
</script>

<ul>
  {#each list as f (f.path)}
    {@const open = isOpen(f.path)}
    <li>
      <button class="file" type="button" aria-expanded={open} onclick={() => (turned[f.path] = !open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
        <span class="path">{f.path}</span>
        {#if f.state}<span class="badge">{f.state}</span>{/if}
        {#if f.diff}<span class="n">{#if f.diff.added}<span class="pos">+{f.diff.added}</span>{/if} {#if f.diff.removed}<span class="neg">−{f.diff.removed}</span>{/if}<span class="sr-only"> lines</span></span>{/if}
      </button>
      {#if open}
        {#if !f.diff}<p class="muted small">The version before this is not kept on this device.</p>
        {:else if !f.diff.hunks.length}<p class="muted small">{f.state ? 'The file is empty.' : 'Only line endings changed.'}</p>
        {:else}
          {@const shown = cut(f.diff.hunks, !!whole[f.path])}
          <div class="diff">
            {#each shown.hunks as h, i (i)}
              <div class="hunk">
                {#each h as l, k (k)}
                  <svelte:element this={l.kind === 'add' ? 'ins' : l.kind === 'remove' ? 'del' : 'div'} class="l"
                    ><span class="no" aria-hidden="true">{l.newNo ?? l.oldNo}</span><span class="sign">{SIGN[l.kind]}</span><span class="tx" class:num={amounts(l.text)}
                      >{#if l.mark}{l.text.slice(0, l.mark[0])}<b>{l.text.slice(...l.mark)}</b>{l.text.slice(l.mark[1])}{:else}{l.text || ' '}{/if}</span
                    ></svelte:element>
                {/each}
              </div>
            {/each}
          </div>
          {#if shown.left}<p><button class="link" type="button" onclick={() => (whole[f.path] = true)}>Show {shown.left.toLocaleString()} more lines</button></p>{/if}
        {/if}
      {/if}
    </li>
  {/each}
</ul>

<style>
  ul { list-style: none; margin: 0; padding: 0; width: 100%; border-top: 1px solid var(--border); }
  li { border-bottom: 1px solid var(--border); }
  .file { width: 100%; min-height: var(--tap); display: flex; align-items: center; gap: 8px; padding: 6px 0; border: 0; background: none; text-align: left; }
  .file:hover .path { text-decoration: underline; }
  .file :global(svg) { color: var(--text-3); }
  .path { font-family: var(--mono); font-size: var(--fs-s); min-width: 0; overflow-wrap: anywhere; }
  .n { margin-left: auto; font-size: var(--fs-s); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .small { font-size: var(--fs-s); margin: 0 0 10px 24px; }
  .diff { margin-bottom: 12px; font-family: var(--mono); font-size: var(--fs-xs); line-height: 1.55; }
  .hunk + .hunk { margin-top: 10px; }
  .l { display: grid; grid-template-columns: 5ch 2ch minmax(0, 1fr); text-decoration: none; }
  .no { color: var(--text-3); text-align: right; padding-right: 1ch; user-select: none; }
  .sign { text-align: center; }
  .tx { white-space: pre-wrap; overflow-wrap: anywhere; }
  ins.l { background: var(--pos-soft); }
  del.l { background: var(--neg-soft); }
  b { font-weight: 600; border-radius: 2px; }
  ins b { background: color-mix(in srgb, var(--pos) 24%, transparent); }
  del b { background: color-mix(in srgb, var(--neg) 22%, transparent); }
</style>

<script lang="ts">
  // Settle a text that was changed in two places: for each disputed spot, keep
  // one side or both. Everything else is already merged. Editing by hand stays possible.
  import { hasConflictMarkers, mergeParts, settle, type ConflictChoice } from '$lib/sync';

  let {
    merged,
    mine = 'This device',
    theirs = 'The other version',
    onresult,
  }: { merged: string; mine?: string; theirs?: string; /** The settled text, or null while something is still open. */ onresult: (text: string | null) => void } = $props();

  const parts = $derived(mergeParts(merged));
  const spots = $derived(parts.filter((p) => p.kind === 'conflict'));
  let choices = $state<(ConflictChoice | null)[]>([]);
  let manual = $state<string | null>(null);
  $effect(() => {
    choices = spots.map(() => null);
    manual = null;
  });
  const result = $derived(manual != null ? (hasConflictMarkers(manual) || /^(<{7}|={7}|>{7})/m.test(manual) ? null : manual) : choices.length === spots.length ? settle(parts, choices) : null);
  $effect(() => onresult(result));

  const show = (t: string) => t.replace(/\n+$/, '') || '(removed)';
  const isTxn = (t: string) => /^\d/.test(t);
</script>

{#if manual == null}
  <ol class="spots">
    {#each spots as s, i (i)}
      <li>
        <fieldset>
          <legend>{spots.length > 1 ? `${i + 1} of ${spots.length}: which is right?` : 'Which is right?'}</legend>
          <label class:on={choices[i] === 'local'}>
            <input type="radio" name="spot-{i}" value="local" bind:group={choices[i]} />
            <span class="who">{mine}</span>
            <pre>{show(s.local)}</pre>
          </label>
          <label class:on={choices[i] === 'remote'}>
            <input type="radio" name="spot-{i}" value="remote" bind:group={choices[i]} />
            <span class="who">{theirs}</span>
            <pre>{show(s.remote)}</pre>
          </label>
          {#if isTxn(s.local) && isTxn(s.remote)}
            <label class="both" class:on={choices[i] === 'both'}>
              <input type="radio" name="spot-{i}" value="both" bind:group={choices[i]} />
              <span class="who">Keep both</span>
            </label>
          {/if}
          {#if s.base.trim()}<details><summary>Before either change</summary><pre>{show(s.base)}</pre></details>{/if}
        </fieldset>
      </li>
    {/each}
  </ol>
  <button class="link" type="button" onclick={() => (manual = result ?? merged)}>Edit the text by hand instead</button>
{:else}
  <p class="muted small">Keep what is right between the <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> and <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> lines, then delete those marker lines.</p>
  <label class="sr-only" for="resolve-text">Merged text</label>
  <textarea id="resolve-text" class="input" rows="16" bind:value={manual} spellcheck="false" autocapitalize="off"></textarea>
  <button class="link" type="button" onclick={() => (manual = null)}>Back to choosing</button>
{/if}

<style>
  .spots {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 1.25rem;
  }
  fieldset {
    border: 0;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
    gap: 0.5rem;
  }
  legend {
    font-weight: 600;
    padding: 0 0 0.4rem;
  }
  label {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.35rem 0.6rem;
    align-items: center;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: 0.65rem 0.75rem;
    cursor: pointer;
    min-width: 0;
  }
  label.on {
    border-color: var(--text);
    box-shadow: inset 0 0 0 1px var(--text);
  }
  .both,
  details {
    grid-column: 1 / -1;
  }
  .who {
    font-weight: 600;
  }
  pre {
    grid-column: 1 / -1;
    margin: 0;
    overflow-x: auto;
    font-size: var(--fs-s, 0.85rem);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  textarea {
    font-family: var(--mono);
    font-size: var(--fs-s, 0.85rem);
    white-space: pre;
  }
</style>

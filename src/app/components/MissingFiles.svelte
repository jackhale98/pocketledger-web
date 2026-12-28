<script lang="ts">
  // When hledger can't find an included file, offer to upload it into the vault
  // at the path the include directive expects.
  import type { EngineError } from '$lib/contracts/engine';
  import { normalizePath } from '$lib/journal/close';
  import { app } from '../state/app.svelte';
  import { href } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';

  let { errors }: { errors: EngineError[] } = $props();

  /** Does the path climb out of the folder that is open here? */
  function above(path: string): boolean {
    let depth = 0;
    return path.split('/').some((p) => (depth += p === '..' ? -1 : p === '.' || p === '' ? 0 : 1) < 0);
  }

  /** Missing include targets as vault paths ("2025/*.journal" stays a pattern). */
  const missing = $derived(
    errors.flatMap((e) => {
      const m = /No files were matched by: (.+)/.exec(e.message);
      if (!m) return [];
      const written = m[1]!.trim();
      const dir = e.file?.includes('/') ? e.file.slice(0, e.file.lastIndexOf('/') + 1) : '';
      const full = /^[/~]/.test(written);
      return [{ pattern: full ? written : normalizePath(dir + written), from: e.file ?? '', far: full ? 'full' : above(dir + written) ? 'above' : '' }];
    }),
  );

  const isGlob = (p: string) => /[*?[]/.test(p);

  async function upload(pattern: string, input: HTMLInputElement) {
    const list = [...(input.files ?? [])];
    input.value = '';
    if (!list.length) return;
    const glob = isGlob(pattern);
    const dir = pattern.includes('/') ? pattern.slice(0, pattern.lastIndexOf('/') + 1) : '';
    const base = app.files;
    const next = { ...base };
    for (const f of list) {
      const path = glob || list.length > 1 ? dir + f.name : pattern;
      next[path] = await f.text();
    }
    try {
      // The journal doesn't load yet, so this can't make it worse: save, then re-check.
      await app.commitFiles(next, `add ${list.map((f) => f.name).join(', ')}`, { base, skipValidation: true });
      toasts.show(app.loadErrors.length ? 'Added. hledger still reports a problem (see above).' : 'Added; the journal loads now.', { tone: app.loadErrors.length ? 'info' : 'ok' });
    } catch (e) {
      toasts.show((e as Error).message, { tone: 'error' });
    }
  }
</script>

{#if missing.length}
  <section class="miss" aria-labelledby="miss-h">
    <h2 id="miss-h">Files this journal needs</h2>
    <p class="muted">It includes files that aren't here yet. Add them from your device:</p>
    <ul>
      {#each missing as m (m.pattern)}
        <li>
          <span class="mono">{m.pattern}</span>{#if m.from}<small class="muted"> (included by {m.from})</small>{/if}
          {#if m.far}
            <p class="far">{#if m.far === 'full'}This is a full path, which only works on the computer it was written for. Change it to where the file is from <a href={href('files', m.from)}>{m.from || 'your journal'}</a>, such as <code>include {m.pattern.split('/').pop()}</code>. That works here and on the command line.{:else}This is above the folder you opened. Open the folder that holds everything, and choose the main journal in Settings.{/if}</p>
          {:else}
            <label class="btn small">Choose file{isGlob(m.pattern) ? 's' : ''}
              <input class="sr-only" type="file" multiple={isGlob(m.pattern)} onchange={(e) => upload(m.pattern, e.currentTarget)} />
            </label>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .miss { margin: 14px 0; border-top: 1px solid var(--border-2); padding-top: 10px; }
  h2 { font-size: var(--fs); }
  ul { list-style: none; margin: 8px 0 0; padding: 0; }
  li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 0; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
  li .btn { margin-left: auto; cursor: pointer; }
  .far { flex-basis: 100%; margin: 0; font-size: var(--fs-s); }
  small { font-size: var(--fs-xs); }
</style>

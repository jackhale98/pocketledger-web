<script module lang="ts">
  // Finds the main journal of a place someone opens. When nothing there has a usual ending, it asks:
  // hledger reads any text file as a journal, so only the person knows which one is theirs.
  // Rendered once, by App: opening a folder may take longer than someone stays on Settings.
  import { guessRootFile, isEntryFile, maybeJournals } from '$lib/vault';

  let open = $state(false);
  let choices = $state.raw<string[]>([]);
  let chosen = $state('');
  let answer: ((file: string | null) => void) | null = null;

  function done(file: string | null) {
    open = false;
    answer?.(file);
    answer = null;
  }

  /** `read`: the files there that belong to a journal, given its main file once that is known. `names`: all there are. */
  export async function findMain(read: (main?: string) => Promise<Record<string, string>>, names: () => Promise<string[]>): Promise<{ files: Record<string, string>; root: string | null }> {
    const files = await read();
    const root = guessRootFile(files);
    if (root && isEntryFile(root)) return { files, root };
    const could = maybeJournals(await names());
    if (!could.length) return { files, root: null };
    done(null);
    choices = could;
    chosen = could[0]!;
    open = true;
    const main = await new Promise<string | null>((r) => (answer = r));
    return main ? { files: await read(main), root: main } : { files, root: null };
  }
</script>

<script lang="ts">
  import Sheet from './Sheet.svelte';
</script>

<Sheet bind:open title="Which file is your main journal?" onclose={() => done(null)}>
  <form onsubmit={(e) => { e.preventDefault(); done(chosen); }}>
    <p>Nothing there ends in .journal, .hledger or .ledger. Any other ending works too: choose the file with your entries, or the one that includes the others.</p>
    <label class="field"><span>Main journal</span>
      <select class="input mono" bind:value={chosen}>{#each choices as f (f)}<option value={f}>{f}</option>{/each}</select>
    </label>
  </form>
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => done(null)}>None of these</button>
    <button class="btn primary" type="button" onclick={() => done(chosen)}>Use this file</button>
  {/snippet}
</Sheet>

<style>
  form { display: grid; gap: 14px; }
</style>

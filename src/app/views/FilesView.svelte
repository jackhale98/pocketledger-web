<script lang="ts">
  // Vault files: browse, view with line numbers, edit as text (validated by hledger before saving).
  import type { EngineError } from '$lib/contracts/engine';
  import { chosenTexts } from '../lib/chosen';
  import { makeSnapshot, isJournalFile, isLedgerFile } from '$lib/vault';
  import { deleteFile, renameFile } from '$lib/journal/files';
    import { assertVaultPath, forgetRemoved, removedFiles } from '$lib/sync';
  import { app, SaveError } from '../state/app.svelte';
  import { href, router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import Sheet from '../components/Sheet.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import ConflictPicker from '../components/ConflictPicker.svelte';

  const file = $derived(router.route.param);
  const line = $derived(Number(router.route.query.get('line') ?? 0));
  const text = $derived(file ? (app.files[file] ?? null) : null);
  const lines = $derived(text?.split(/\r?\n/) ?? []);
  let editing = $state(false);
  let draft = $state('');
  let errors = $state<EngineError[]>([]);
  let liveErrors = $state<EngineError[]>([]);
  let saving = $state(false);
  /** The files as they were when editing began: only the difference is saved. */
  let base: Record<string, string> = {};
  /** Someone else changed the same lines meanwhile: both versions, to choose from. */
  let clash = $state<{ merged: string; latest: Record<string, string> } | null>(null);
  let settled = $state<string | null>(null);
  let newName = $state('');

  $effect(() => {
    void file;
    editing = false;
    errors = [];
    clash = null;
    renaming = false;
  });
  $effect(() => {
    if (!line || editing) return;
    requestAnimationFrame(() => document.getElementById(`L${line}`)?.scrollIntoView({ block: 'center' }));
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    if (!editing || !app.vault || !app.engine) return;
    const next = { ...app.files, [file]: draft };
    clearTimeout(timer);
    timer = setTimeout(async () => (liveErrors = await app.engine!.check(makeSnapshot(next, app.vault!.rootFile))), 500);
  });

  function startEdit() {
    draft = text ?? '';
    base = app.files;
    clash = null;
    errors = [];
    editing = true;
  }
  async function save() {
    saving = true;
    errors = [];
    try {
      const eol = (text ?? '').includes('\r\n') ? '\r\n' : '\n';
      // While hledger can't read the journal anyway, allow step-by-step fixes.
      await app.commitFiles({ ...base, [file]: draft.replace(/\r?\n/g, eol) }, `edit ${file}`, { base, skipValidation: app.loadErrors.length > 0 });
      editing = false;
      toasts.show('Saved', { tone: 'ok' });
    } catch (e) {
      const c = e instanceof SaveError ? e.conflicts.find((x) => x.path === file) : undefined;
      if (c?.merged) clash = { merged: c.merged, latest: (e as SaveError).latest };
      else errors = e instanceof SaveError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    } finally {
      saving = false;
    }
  }
  /** Carry on editing from the combined text. */
  function useSettled() {
    if (!clash || settled == null) return;
    draft = settled;
    base = clash.latest;
    clash = null;
    void save();
  }
  function download() {
    const blob = new Blob([text ?? ''], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = file.split('/').pop() ?? 'journal';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function create() {
    const name = newName.trim().replace(/^\/+/, '');
    if (!name || app.files[name] != null) return;
    if (!isLedgerFile(name)) {
      toasts.show('Use a journal, rules or CSV extension (.journal, .rules, .csv…)', { tone: 'error' });
      return;
    }
    try {
      await app.commitFiles({ ...app.files, [name]: `; ${name}\n` }, `create ${name}`);
      newName = '';
      router.go('files', name);
    } catch (e) {
      toasts.show((e as Error).message, { tone: 'error' });
    }
  }
  /** hledger's explanation without the location line and source excerpt. */
  const summary = (msg: string) =>
    msg
      .split('\n')
      .filter((l) => l.trim() && !/^\s*\d*\s*\|/.test(l) && !/^[^\s]+:\d+(-\d+)?(:\d+)?:\s*$/.test(l))
      .slice(0, 2)
      .join(' ');
  // ---- rename, delete, and files a sync removed
  let renaming = $state(false);
  let renameTo = $state('');
  let deleting = $state(false);
  const isRoot = $derived(file === app.vault?.rootFile);
  const isJournal = (f: string) => isJournalFile(f) || /\.(timeclock|timedot)$/i.test(f);
  const ending = (f: string) => /\.[^./]+$/.exec(f)?.[0] ?? '';
  const entries = $derived((text ?? '').split('\n').filter((l) => /^\d/.test(l)).length);
  const renameProblem = $derived.by(() => {
    const to = renameTo.trim();
    if (!to || to === file) return '';
    if (app.files[to] != null) return 'There is already a file with this name.';
    if (!isLedgerFile(to) && ending(to) !== ending(file)) return 'Keep a journal, rules or CSV ending, such as .journal.';
    try {
      assertVaultPath(to);
    } catch {
      return 'This name can\'t be used.';
    }
    return '';
  });
  async function change(next: Record<string, string>, label: string, done: string, then: () => void) {
    const base = app.files;
    saving = true;
    errors = [];
    try {
      const { addTarget } = app.vault!;
      await app.commitFiles(next, label, { base, skipValidation: app.loadErrors.length > 0 });
      if (addTarget && next[addTarget] == null) await app.updateVault({ addTarget: addTarget === file && renaming ? renameTo.trim() : null });
      toasts.show(done, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
      then();
    } catch (e) {
      errors = e instanceof SaveError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    } finally {
      saving = false;
    }
  }
  function rename() {
    const to = renameTo.trim();
    if (!to || to === file || renameProblem || !app.vault) return;
    void change(renameFile(app.files, app.vault.rootFile, file, to), `rename ${file} to ${to}`, `Renamed to ${to}`, () => router.go('files', to));
  }
  function remove() {
    const gone = file;
    deleting = false;
    void change(deleteFile(app.files, gone), `delete ${gone}`, `Deleted ${gone}`, () => router.go('files'));
  }
  type Removed = Awaited<ReturnType<typeof removedFiles>>[number];
  let removed = $state.raw<Removed[]>([]);
  async function loadRemoved() {
    const store = app.getStore();
    removed = store && app.vault && !app.isDemo ? await removedFiles(store, app.vault.id) : [];
  }
  $effect(() => {
    if (!file && app.revision !== null) void loadRemoved();
  });
  async function restore(r: Removed) {
    const path = app.files[r.path] == null ? r.path : r.path.replace(/(\.[^.]+)$/, ' (restored)$1');
    const base = app.files;
    try {
      await app.commitFiles({ ...base, [path]: r.text }, `restore ${path}`, { base, skipValidation: app.loadErrors.length > 0 });
      await forgetRemoved(app.getStore()!, app.vault!.id, $state.snapshot(r));
      await loadRemoved();
      toasts.show(`Restored ${path}`, { tone: 'ok' });
    } catch (e) {
      toasts.show((e as Error).message, { tone: 'error' });
    }
  }
  async function forget(r: Removed) {
    await forgetRemoved(app.getStore()!, app.vault!.id, $state.snapshot(r));
    await loadRemoved();
  }
  const unread = (f: string) => isJournal(f) && !!app.vault && !app.filesRead.has(f);
  const size = (n: number) => (n < 1000 ? `${n} B` : `${Math.round(n / 1000).toLocaleString()} kB`);
  const files = $derived(Object.keys(app.files).sort());
  let uploadDir = $state('');
  async function uploadFiles(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const list = [...(input.files ?? [])];
    input.value = '';
    const dir = uploadDir.trim().replace(/^\/+|\/+$/g, '');
    const base = app.files;
    const next = { ...base };
    const added: string[] = [];
    const { files: texts, skipped } = await chosenTexts(list);
    for (const [name, text] of Object.entries(texts)) {
      const path = (dir ? dir + '/' : '') + name;
      next[path] = text;
      added.push(path);
    }
    if (skipped.length) toasts.show(`${skipped.join(', ')} ${skipped.length === 1 ? "isn't a text file" : "aren't text files"}`, { tone: 'error' });
    if (!added.length) return;
    try {
      await app.commitFiles(next, `upload ${added.join(', ')}`, { base, skipValidation: app.loadErrors.length > 0 });
      toasts.show(`Added ${added.join(', ')}`, { tone: 'ok' });
    } catch (err) {
      toasts.show((err as Error).message, { tone: 'error' });
    }
  }
</script>

{#if !file}
  <ul class="list">
    {#each files as f (f)}
      <li>
        <a href={href('files', f)}>
          <span class="name">{f}{#if f === app.vault?.rootFile}<small class="muted">main journal</small>{:else if unread(f)}<small><mark>not read by hledger</mark></small>{/if}</span>
          <span class="muted size num">{size(app.files[f]?.length ?? 0)}</span>
        </a>
      </li>
    {/each}
  </ul>
  {#if files.some(unread)}<p class="muted note">hledger reads the main journal and the files it includes. Add a line such as <code>include {files.find(unread)}</code> to the main journal to have one read.</p>{/if}

  {#if removed.length}
    <section aria-labelledby="rm-h">
      <h2 id="rm-h" class="rule">Removed by a sync</h2>
      <p class="muted note">These were deleted on another device or in the connected folder. Copies are kept here.</p>
      <ul class="list plain">
        {#each removed as r (r.path + r.at)}
          <li class="gone"><span class="name">{r.path}<small class="muted">{new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</small></span>
            <button class="link" type="button" onclick={() => restore(r)} disabled={app.readOnly}>Restore</button>
            <button class="link" type="button" onclick={() => forget(r)} aria-label="Delete the copy of {r.path}">Delete copy</button></li>
        {/each}
      </ul>
    </section>
  {/if}

  <section aria-labelledby="add-h">
    <h2 id="add-h" class="rule">Add files</h2>
    <form class="new" onsubmit={(e) => { e.preventDefault(); void create(); }}>
      <label class="field"><span>New file</span><input class="input mono" placeholder="2027.journal" bind:value={newName} autocapitalize="off" autocomplete="off" disabled={app.readOnly} /></label>
      <button class="btn" type="submit" disabled={!newName.trim() || app.readOnly}>Create</button>
    </form>
    <div class="new">
      <label class="field"><span>Upload into folder (optional)</span><input class="input mono" placeholder="2025" bind:value={uploadDir} autocapitalize="off" autocomplete="off" disabled={app.readOnly} /></label>
      <label class="btn">Upload<input class="sr-only" type="file" multiple onchange={uploadFiles} disabled={app.readOnly} /></label>
    </div>
  </section>
{:else if text == null}
  <p class="muted">There is no file named {file}. <a href={href('files')}>All files</a></p>
{:else}
  <div class="bar">
    <h2 class="mono">{file}</h2>
    {#if editing}
      <button class="btn small" type="button" onclick={() => (editing = false)}>Cancel</button>
      <button class="btn small primary" type="button" onclick={save} disabled={saving || !!clash || (liveErrors.length > 0 && !app.loadErrors.length)}>{saving ? 'Saving…' : 'Save'}</button>
    {:else}
      <button class="link" type="button" onclick={download}>Download</button>
      {#if !isRoot && !app.readOnly}
        <button class="link" type="button" aria-expanded={renaming} onclick={() => { renaming = !renaming; renameTo = file; }}>Rename</button>
        <button class="link" type="button" onclick={() => (deleting = true)}>Delete</button>
      {/if}
      <button class="btn small primary" type="button" onclick={startEdit} disabled={app.readOnly}>Edit</button>
    {/if}
  </div>
  {#if renaming && !editing}
    <form class="new" onsubmit={(e) => { e.preventDefault(); rename(); }}>
      <label class="field"><span>New name</span><input class="input mono" bind:value={renameTo} autocapitalize="off" autocomplete="off" spellcheck="false" aria-invalid={!!renameProblem} aria-describedby="rn-p" /></label>
      <button class="btn" type="button" onclick={() => (renaming = false)}>Cancel</button>
      <button class="btn primary" type="submit" disabled={saving || !renameTo.trim() || renameTo.trim() === file || !!renameProblem}>Rename</button>
    </form>
    <p id="rn-p" class="note">{#if renameProblem}<span class="neg">{renameProblem}</span>{:else}<span class="muted">Include lines that name this file are updated too.</span>{/if}</p>
  {/if}
  {#if errors.length}<ErrorPanel title="hledger rejected this change; nothing was saved" {errors} compact />{/if}
  {#if editing && clash}
    <section class="clash" aria-label="Changed in two places">
      <p><strong>This part was changed elsewhere while you were editing.</strong> Nothing has been saved or lost: choose what to keep.</p>
      <ConflictPicker merged={clash.merged} mine="Your edit" theirs="The latest version" onresult={(t) => (settled = t)} />
      <button class="btn primary" type="button" disabled={settled == null} onclick={useSettled}>Save</button>
    </section>
  {:else if editing}
    <label class="sr-only" for="file-edit">Contents of {file}</label>
    <textarea id="file-edit" class="input editor" bind:value={draft} spellcheck="false" autocapitalize="off"></textarea>
    <p class="live" role="status">
      {#if liveErrors.length}<span class="neg">{summary(liveErrors[0]!.message)}{liveErrors[0]?.line ? ` (${liveErrors[0].file ?? ''} line ${liveErrors[0].line})` : ''}</span>
      {:else}<span class="muted">hledger can read this.</span>{/if}
    </p>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="code" role="region" aria-label="Contents of {file}" tabindex="0">
      <table>
        <tbody>
          {#each lines as l, i (i)}
            <tr id="L{i + 1}" class:hl={line === i + 1}><td class="ln">{i + 1}</td><td class="tx">{l || ' '}</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{/if}

<Sheet bind:open={deleting} title="Delete {file}?">
  <p>{#if entries}It holds {entries} {entries === 1 ? 'entry' : 'entries'}, which will leave your balances and reports.{:else}It holds no transactions.{/if} {#if app.vault?.provider !== 'local' && !app.isDemo}It is deleted from the connected storage too.{/if} You can undo this right after.</p>
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (deleting = false)}>Cancel</button>
    <button class="btn danger" type="button" onclick={remove}>Delete file</button>
  {/snippet}
</Sheet>

<style>
  .clash { display: grid; gap: 14px; padding: 14px 0; justify-items: start; }
  .clash :global(.spots) { width: 100%; }
  .list { list-style: none; margin: 0 0 8px; padding: 0; border-top: 1.5px solid var(--rule); }
  .list.plain { border-top: 1px solid var(--border); }
  li { border-bottom: 1px solid var(--border); }
  li a { display: flex; gap: 12px; align-items: baseline; padding: 11px 0; text-decoration: none; }
  li a:hover .name { text-decoration: underline; }
  .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .name small { display: block; font-size: var(--fs-xs); }
  .gone { display: flex; gap: 16px; align-items: center; padding: 8px 0; }
  .size { font-size: var(--fs-xs); }
  section { margin-top: 20px; }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1.5px solid var(--rule); }
  .new { display: flex; gap: 10px; align-items: flex-end; max-width: 32rem; margin-bottom: 12px; }
  .new .field { flex: 1; }
  .new .btn { cursor: pointer; }
  .new .btn:focus-within { outline: 2px solid var(--focus); outline-offset: 2px; }
  .note { font-size: var(--fs-s); margin-bottom: 8px; }
  .bar { display: flex; align-items: center; gap: 4px 18px; margin: 2px 0 10px; flex-wrap: wrap; }
  .bar h2 { flex: 1 1 12rem; font-size: var(--fs-s); overflow-wrap: anywhere; }
  @media (max-width: 560px) { .bar h2 { flex-basis: 100%; } .bar > .btn:last-child { margin-left: auto; } }
  .code { overflow: auto; max-height: calc(100dvh - 200px); border-top: 1.5px solid var(--rule); border-bottom: 1px solid var(--border); }
  table { border-collapse: collapse; font-family: var(--mono); font-size: var(--fs-xs); line-height: 1.6; width: 100%; }
  .ln { color: var(--text-3); text-align: right; padding: 0 10px 0 0; user-select: none; position: sticky; left: 0; background: var(--bg); width: 1%; }
  .tx { white-space: pre; padding: 0 12px 0 4px; }
  tr.hl td { background: var(--hi); color: var(--hi-text); }
  .editor { min-height: calc(100dvh - 260px); white-space: pre; overflow-wrap: normal; overflow-x: auto; }
  .live { font-size: var(--fs-s); margin-top: 8px; }
</style>

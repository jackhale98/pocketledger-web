<script lang="ts">
  import { app } from '../state/app.svelte';
  import { settings } from '../state/settings.svelte';
  import { router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import { syncState } from '../state/sync.svelte';
  import { persistStorage, isIOS, isStandalone } from '$lib/pwa/register';
  import { FolderProvider } from '$lib/fsa/provider';
  import { isVaultFile } from '$lib/vault';
  import { newJournalTemplate } from '../lib/template';
  import { guessBooks } from '../lib/books';
  import type { Books } from '$lib/contracts/storage';
  import Sheet from '../components/Sheet.svelte';
  import SyncSettings from '../components/SyncSettings.svelte';
  import Connect from '../components/Connect.svelte';

  let addOpen = $state(router.route.query.get('add') === '1');
  let newOpen = $state(false);
  let newName = $state('Personal');
  let newCommodity = $state('$');
  let persisted = $state<boolean | null>(null);
  let usage = $state('');
  const canFsa = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  $effect(() => {
    navigator.storage?.persisted?.().then((p) => (persisted = p)).catch(() => {});
    navigator.storage?.estimate?.().then((e) => (usage = e.usage ? `${(e.usage / 1048576).toFixed(1)} MB used` : '')).catch(() => {});
  });

  async function createNew() {
    try {
      await app.createVault({ name: newName.trim() || 'Journal', provider: 'local', rootFile: 'main.journal' }, { 'main.journal': newJournalTemplate(newCommodity.trim() || '$') });
      newOpen = false;
      addOpen = false;
      persisted = await persistStorage();
      toasts.show('Journal created', { tone: 'ok' });
      router.go('transactions');
    } catch (e) {
      toasts.show((e as Error).message, { tone: 'error' });
    }
  }

  async function importFiles(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const list = [...(input.files ?? [])];
    const files: Record<string, string> = {};
    for (const f of list) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const path = rel.includes('/') && input.hasAttribute('webkitdirectory') ? rel.split('/').slice(1).join('/') : rel;
      if (isVaultFile(path)) files[path] = await f.text();
    }
    input.value = '';
    if (!Object.keys(files).length) {
      toasts.show('No journal, rules or CSV files found', { tone: 'error' });
      return;
    }
    try {
      const name = list[0]?.name.replace(/\.[^.]+$/, '') ?? 'Imported';
      await app.createVault({ name, provider: 'local' }, files);
      addOpen = false;
      persisted = await persistStorage();
      toasts.show(`Imported ${Object.keys(files).length} file(s)`, { tone: 'ok' });
      router.go('transactions');
    } catch (err) {
      toasts.show((err as Error).message, { tone: 'error' });
    }
  }

  async function openFolder() {
    try {
      const dir = await (window as unknown as { showDirectoryPicker: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({ mode: 'readwrite' });
      const files = await new FolderProvider(dir).files();
      await app.createVault({ name: dir.name, provider: 'fsa' }, files, { synced: true, prepare: async (rec) => app.getStore()!.setSetting(`fsa:${rec.id}`, dir) });
      addOpen = false;
      toasts.show(`Opened ${dir.name}: edits are saved back to the folder`, { tone: 'ok' });
      router.go('transactions');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toasts.show((e as Error).message, { tone: 'error' });
    }
  }

  // ---- rename and remove
  let naming = $state<{ id: string; name: string } | null>(null);
  let removing = $state<{ id: string; name: string; warning: string } | null>(null);
  let namingOpen = $state(false);
  let removingOpen = $state(false);
  async function askRemove(id: string, name: string, provider: string) {
    const waiting = provider === 'local' ? 0 : ((await app.getStore()?.listFiles(id)) ?? []).filter((f) => f.dirty || f.deleted).length;
    const warning =
      provider === 'local'
        ? 'This browser holds the only copy. Download the files first (More, Files) if you want to keep them.'
        : waiting
          ? `${waiting} file${waiting === 1 ? ' has' : 's have'} changes that were never uploaded. They will be lost.`
          : 'Nothing is deleted from Dropbox, GitHub or your folder.';
    removing = { id, name, warning };
    removingOpen = true;
  }
  async function remove() {
    if (!removing) return;
    removingOpen = false;
    await app.deleteVault(removing.id);
  }
  async function rename() {
    const n = naming;
    const name = n?.name.trim();
    if (!n || !name || !app.vault) return;
    namingOpen = false;
    if (app.vault.id === n.id) await app.updateVault({ name });
    else {
      const store = app.getStore();
      const rec = await store?.getVault(n.id);
      if (rec) await store!.putVault({ ...rec, name });
      await app.refreshVaults();
    }
  }

  // ---- business and personal
  const books = $derived(app.vault?.books ?? null);
  function setBooks(patch: Partial<Books> | null) {
    if (!patch) app.setBook('');
    void app.updateVault({ books: patch ? { ...(books ?? guessBooks(app.accounts) ?? { name: 'Business', other: 'Personal', words: ['business'] }), ...patch } : null });
  }
  const bookAccounts = $derived.by(() => {
    const words = new Set((books?.words ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean));
    return app.accounts.filter((a) => a.name.toLowerCase().split(':').some((p) => words.has(p))).map((a) => a.name);
  });

  // ---- tax year
  const months = Array.from({ length: 12 }, (_, i) => new Date(2025, i, 1).toLocaleDateString(undefined, { month: 'long' }));
  const pad = (n: number) => String(n).padStart(2, '0');
  const [tm, td] = $derived(settings.v.yearStart.split('-').map(Number) as [number, number]);
  const daysIn = (m: number) => new Date(2025, m, 0).getDate();
  const setYear = (m: number, d: number) => settings.set('yearStart', `${pad(m)}-${pad(Math.min(d, daysIn(m)))}`);
  const PROVIDER: Record<string, string> = { local: 'This device', fsa: 'Folder on disk', dropbox: 'Dropbox', github: 'GitHub', demo: 'Demo' };
</script>

<section aria-labelledby="j-h">
  <h2 id="j-h" class="rule">Journals <button class="link" type="button" onclick={() => (addOpen = true)}>Add a journal</button></h2>
  <ul class="vaults">
    {#each app.vaults as v (v.id)}
      <li>
        <button class="open" type="button" onclick={() => app.openVault(v.id)} aria-current={v.id === app.vault?.id ? 'true' : undefined}>
          <span>{v.name}</span><small class="muted">{PROVIDER[v.provider]}, {v.rootFile}</small>
        </button>
        <button class="link" type="button" onclick={() => { naming = { id: v.id, name: v.name }; namingOpen = true; }} aria-label="Rename {v.name}">Rename</button>
        <button class="link" type="button" onclick={() => askRemove(v.id, v.name, v.provider)} aria-label="Remove {v.name}">Remove</button>
      </li>
    {/each}
    <li>
      <button class="open" type="button" onclick={() => app.openDemo()} aria-current={app.isDemo ? 'true' : undefined}><span>Demo journal</span><small class="muted">Made-up data. Changes are not kept.</small></button>
    </li>
  </ul>
  {#if app.vault && !app.isDemo}
    <div class="two">
      <label class="field"><span>Main journal</span>
        <select class="input" value={app.vault.rootFile} onchange={(e) => app.updateVault({ rootFile: (e.currentTarget as HTMLSelectElement).value }).then(() => app.reload())}>
          {#each app.engineFiles().filter((f) => /\.(journal|hledger|ledger|j)$/i.test(f)) as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
      <label class="field"><span>New transactions go to</span>
        <select class="input" value={app.vault.addTarget ?? ''} onchange={(e) => app.updateVault({ addTarget: (e.currentTarget as HTMLSelectElement).value || null })}>
          <option value="">The main journal</option>
          {#each app.engineFiles().filter((f) => /\.(journal|hledger|ledger|j)$/i.test(f) && f !== app.vault?.rootFile) as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
    </div>
  {/if}
</section>

{#if app.vault && !app.isDemo}
  <SyncSettings />
{/if}

<section aria-labelledby="b-h">
  <h2 id="b-h" class="rule">Business and personal</h2>
  <label class="check"><input type="checkbox" checked={!!books} onchange={(e) => setBooks((e.currentTarget as HTMLInputElement).checked ? {} : null)} /> <span>This journal holds two sets of books<small class="muted">Lists, reports, budgets and statements get a menu to show one or the other.</small></span></label>
  {#if books}
    <div class="two">
      <label class="field"><span>Call one</span><input class="input" value={books.name} onchange={(e) => setBooks({ name: (e.currentTarget as HTMLInputElement).value.trim() || 'Business' })} /></label>
      <label class="field"><span>and everything else</span><input class="input" value={books.other} onchange={(e) => setBooks({ other: (e.currentTarget as HTMLInputElement).value.trim() || 'Personal' })} /></label>
    </div>
    <label class="field"><span>What marks an entry as {books.name}</span>
      <input class="input" value={books.words.join(', ')} autocapitalize="off" autocomplete="off" spellcheck="false" onchange={(e) => setBooks({ words: (e.currentTarget as HTMLInputElement).value.split(',').map((w) => w.trim()).filter(Boolean) })} />
      <small class="muted">Part of an account name, or a tag. Separate several with commas.</small>
    </label>
    <p class="sm">{#if bookAccounts.length}{bookAccounts.length} account{bookAccounts.length === 1 ? '' : 's'}: {bookAccounts.slice(0, 4).join(', ')}{bookAccounts.length > 4 ? ` and ${bookAccounts.length - 4} more` : ''}.{:else}No account has this in its name yet. Use one like <code>expenses:{books.words[0] ?? 'business'}:travel</code>, or add <code>{books.words[0] ?? 'business'}:</code> to an entry's note.{/if}</p>
  {/if}
</section>

<section aria-labelledby="a-h">
  <h2 id="a-h" class="rule">Display and entry</h2>
  <fieldset class="themes">
    <legend class="label">Theme</legend>
    {#each [['system', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']] as [v, l] (v)}
      <label class="check"><input type="radio" name="theme" value={v} checked={settings.v.theme === v} onchange={() => settings.set('theme', v as 'system')} /> {l}</label>
    {/each}
  </fieldset>
  <label class="check"><input type="checkbox" checked={settings.v.fullNames} onchange={(e) => settings.set('fullNames', (e.currentTarget as HTMLInputElement).checked)} /> <span>Full account names<small class="muted">expenses:food:groceries instead of groceries</small></span></label>
  <label class="check"><input type="checkbox" checked={settings.v.dateOrder} onchange={(e) => settings.set('dateOrder', (e.currentTarget as HTMLInputElement).checked)} /> <span>Keep new entries in date order<small class="muted">Otherwise they go at the end of the file.</small></span></label>
  <fieldset>
    <legend class="label">The tax or financial year starts on</legend>
    <div class="date">
      <select class="input" aria-label="Day" value={td} onchange={(e) => setYear(tm, Number((e.currentTarget as HTMLSelectElement).value))}>{#each Array.from({ length: daysIn(tm) }, (_, i) => i + 1) as d (d)}<option value={d}>{d}</option>{/each}</select>
      <select class="input" aria-label="Month" value={tm} onchange={(e) => setYear(Number((e.currentTarget as HTMLSelectElement).value), td)}>{#each months as m, i (m)}<option value={i + 1}>{m}</option>{/each}</select>
    </div>
    {#if settings.v.yearStart !== '01-01'}<p class="muted sm">“Tax year” is now a choice for reports, statements, budgets and closing the year.</p>{/if}
  </fieldset>
</section>

<section aria-labelledby="s-h">
  <h2 id="s-h" class="rule">Storage and privacy</h2>
  <p>Your journals stay in this browser{app.vault?.provider === 'dropbox' || app.vault?.provider === 'github' ? ' and the service you connected' : ''}. PocketLedger has no server and no analytics, and never downloads prices.</p>
  <p class="muted sm">{persisted ? 'The browser has agreed not to clear them automatically.' : 'The browser may clear them when space runs low.'} {usage}</p>
  {#if !persisted}<button class="btn small" type="button" onclick={async () => (persisted = await persistStorage())}>Ask the browser to keep them</button>{/if}
  {#if isIOS() && !isStandalone()}
    <p class="sm"><mark>On iPhone and iPad</mark>, add PocketLedger to your Home Screen (Share, then Add to Home Screen). Safari may delete data for sites that aren't installed, so connect Dropbox or GitHub too.</p>
  {/if}
</section>

<section aria-labelledby="e-h">
  <h2 id="e-h" class="rule">About</h2>
  <p class="sm">PocketLedger {__APP_VERSION__} with hledger {__ENGINE__.hledger}, by Simon Michael and contributors. Free software under GPL-3.0 or later. <a href="https://github.com/jackhale98/pocketledger-web">Source code</a></p>
  <details>
    <summary>Engine details</summary>
    <dl class="kv">
      <dt>Runs as</dt><dd>WebAssembly, {app.engineMode === 'reactor' ? 'journal read once and kept' : 'one command per report'}</dd>
      <dt>Checksum</dt><dd class="mono">{(app.engineMode === 'reactor' && __ENGINE__.reactor ? __ENGINE__.reactor.sha256 : __ENGINE__.sha256).slice(0, 16)}…</dd>
      <dt>Started in</dt><dd>{app.engineMs ? `${Math.round(app.engineMs)} ms` : app.engineStatus}</dd>
      <dt>Sync</dt><dd>{syncState.status}</dd>
    </dl>
    {#if app.timings.length}
      <ul class="timings mono">{#each app.timings as t, i (i)}<li><span>{t.args}</span><span>{Math.round(t.ms)} ms</span></li>{/each}</ul>
    {/if}
  </details>
</section>

<Connect />

<Sheet bind:open={addOpen} title="Add a journal">
  <div class="choices">
    <button class="choice" type="button" onclick={() => (newOpen = true)}><strong>Start a new journal</strong><small>With common accounts ready to use</small></button>
    <button class="choice" type="button" onclick={() => { addOpen = false; router.go('settings', '', { connect: 'dropbox' }); }}><strong>Dropbox</strong><small>Keeps a folder in step on all your devices</small></button>
    <button class="choice" type="button" onclick={() => { addOpen = false; router.go('settings', '', { connect: 'github' }); }}><strong>GitHub</strong><small>A repository, with every change as a commit</small></button>
    {#if canFsa}
      <button class="choice" type="button" onclick={openFolder}><strong>A folder on this computer</strong><small>Edits the files where they are</small></button>
    {/if}
    <label class="choice"><strong>Copy files into this browser</strong><small>Journal, rules and CSV files</small>
      <input class="sr-only" type="file" multiple accept=".journal,.hledger,.ledger,.j,.rules,.csv,.prices,text/plain" onchange={importFiles} /></label>
    <label class="choice"><strong>Copy a folder into this browser</strong><small>Keeps included files where they belong</small>
      <input class="sr-only" type="file" webkitdirectory multiple onchange={importFiles} /></label>
  </div>
</Sheet>

<Sheet bind:open={newOpen} title="New journal">
  <form class="form" onsubmit={(e) => { e.preventDefault(); void createNew(); }}>
    <label class="field"><span>Name</span><input class="input" bind:value={newName} required /></label>
    <label class="field"><span>Main currency</span><input class="input" bind:value={newCommodity} placeholder="$, EUR, £" autocapitalize="off" /></label>
    <p class="muted sm">Creates <code>main.journal</code> with common accounts, ready to use.</p>
  </form>
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (newOpen = false)}>Cancel</button>
    <button class="btn primary" type="button" onclick={createNew}>Create</button>
  {/snippet}
</Sheet>

<Sheet bind:open={namingOpen} title="Rename journal">
  {#if naming}
    <form onsubmit={(e) => { e.preventDefault(); void rename(); }}>
      <label class="field"><span>Name</span><input class="input" bind:value={naming.name} /></label>
    </form>
  {/if}
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (namingOpen = false)}>Cancel</button>
    <button class="btn primary" type="button" onclick={rename} disabled={!naming?.name.trim()}>Rename</button>
  {/snippet}
</Sheet>

<Sheet bind:open={removingOpen} title="Remove {removing?.name ?? ''}?">
  <p>It disappears from this device. {removing?.warning}</p>
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (removingOpen = false)}>Cancel</button>
    <button class="btn danger" type="button" onclick={remove}>Remove from this device</button>
  {/snippet}
</Sheet>

<style>
  section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin-bottom: 26px; max-width: 44rem; justify-items: start; }
  section > :global(*) { max-width: 100%; }
  .rule { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: var(--fs); padding-top: 8px; min-height: 42px; border-top: 1.5px solid var(--rule); }
  .vaults { width: 100%; list-style: none; margin: 0; padding: 0; }
  .vaults li { display: flex; align-items: center; gap: 16px; border-bottom: 1px solid var(--border); }
  .open { flex: 1; display: grid; text-align: left; padding: 10px 0; border: 0; background: none; min-width: 0; }
  .open span { justify-self: start; }
  .open[aria-current] span { font-weight: 600; background: linear-gradient(var(--hi), var(--hi)) 0 100% / 100% 2px no-repeat; }
  .open small { overflow-wrap: anywhere; }
  .two { width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: 12px; }
  .field { width: 100%; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  .themes { display: flex; flex-wrap: wrap; gap: 0 22px; }
  .date { display: flex; gap: 8px; margin: 6px 0; }
  .date .input { width: auto; }
  .check { display: flex; gap: 12px; align-items: flex-start; min-height: 36px; padding: 6px 0; cursor: pointer; }
  small { display: block; font-size: var(--fs-xs); }
  .sm { font-size: var(--fs-s); overflow-wrap: anywhere; }
  .kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 16px; margin: 10px 0; font-size: var(--fs-s); }
  .kv dt { color: var(--text-3); }
  .kv dd { margin: 0; }
  details { width: 100%; }
  summary { cursor: pointer; font-size: var(--fs-s); font-weight: 600; min-height: 32px; }
  .timings { list-style: none; padding: 0; margin: 8px 0 0; font-size: var(--fs-xs); }
  .timings li { display: flex; justify-content: space-between; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--border); }
  .timings li span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .choices { display: grid; border-top: 1px solid var(--border); }
  .choice { display: grid; padding: 12px 0; border: 0; border-bottom: 1px solid var(--border); background: none; text-align: left; cursor: pointer; }
  .choice:hover strong { text-decoration: underline; }
  .choice:focus-within { outline: 2px solid var(--focus); }
  .choice small { color: var(--text-3); font-size: var(--fs-s); }
  .form { display: grid; gap: 12px; }
  code { font-family: var(--mono); font-size: 0.9em; }
</style>

<script lang="ts">
  import { app } from '../state/app.svelte';
  import { bank } from '../state/bank.svelte';
  import { learned } from '../state/learned.svelte';
  import { settings } from '../state/settings.svelte';
  import { href, router } from '../state/router.svelte';
  import { toasts } from '../state/toast.svelte';
  import { changeEndings, syncState } from '../state/sync.svelte';
  import { persistStorage, isIOS, isStandalone } from '$lib/pwa/register';
  import { FolderProvider } from '$lib/fsa/provider';
  import { belongsTo, guessRootFile, readEndings } from '$lib/vault';
  import { chosenFolder, chosenTexts } from '../lib/chosen';
  import { newJournalTemplate } from '../lib/template';
  import { canSignIn } from '../lib/signin';
  import { bookFilter, guessSets } from '../lib/books';
  import type { Books } from '$lib/contracts/storage';
  import Sheet from '../components/Sheet.svelte';
  import Connect from '../components/Connect.svelte';
  import { findMain } from '../components/MainFile.svelte';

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
    const folder = input.hasAttribute('webkitdirectory');
    input.value = '';
    if (!list.length) return;
    try {
      let files: Record<string, string>;
      let root: string | null;
      if (folder) {
        const from = chosenFolder(list);
        ({ files, root } = await findMain((main) => from.files(main ? belongsTo({ rootFile: main }) : undefined), from.names));
      } else {
        files = (await chosenTexts(list)).files;
        root = guessRootFile(files);
      }
      if (!root) {
        toasts.show(folder ? 'No journal found in that folder' : 'No journal found among those files', { tone: 'error' });
        return;
      }
      const name = (folder && list[0]!.webkitRelativePath.split('/')[0]) || root.split('/').pop()!.replace(/^\./, '').replace(/\.[^.]+$/, '');
      await app.createVault({ name, provider: 'local', rootFile: root }, files);
      addOpen = false;
      persisted = await persistStorage();
      const n = Object.keys(files).length;
      const unread = app.entryFiles.filter((f) => !app.filesRead.has(f)).length;
      toasts.show(`Imported ${n} file${n === 1 ? '' : 's'}. ${n > 1 ? `The main journal is ${root}` : ''}${unread ? `, which doesn't include ${unread} of the others` : ''}`.replace(/\. $/, ''), { tone: 'ok', ...(unread ? { action: { label: 'See files', run: () => router.go('files') } } : {}) });
      router.go('transactions');
    } catch (err) {
      toasts.show((err as Error).message, { tone: 'error' });
    }
  }

  async function openFolder() {
    try {
      const dir = await (window as unknown as { showDirectoryPicker: (o: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker({ mode: 'readwrite' });
      const from = new FolderProvider(dir);
      const { files, root } = await findMain((main) => from.files(main ? belongsTo({ rootFile: main }) : undefined), () => from.names());
      await app.createVault({ name: dir.name, provider: 'fsa', ...(root ? { rootFile: root } : {}) }, files, { synced: true, prepare: async (rec) => app.getStore()!.setSetting(`fsa:${rec.id}`, dir) });
      addOpen = false;
      toasts.show(`Opened ${dir.name}: edits are saved back to the folder`, { tone: 'ok' });
      router.go('transactions');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toasts.show((e as Error).message, { tone: 'error' });
    }
  }

  async function saveEndings(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const endings = readEndings(input.value);
    input.value = endings.join(' ');
    const before = Object.keys(app.files);
    try {
      await changeEndings(endings);
      const found = Object.keys(app.files).filter((f) => !before.includes(f)).length;
      toasts.show(found ? `Found ${found} more file${found === 1 ? '' : 's'}` : endings.length && syncState.status === 'idle' ? 'Saved. No other files end that way yet.' : 'Saved', { tone: 'ok' });
    } catch (err) {
      toasts.show((err as Error).message, { tone: 'error' });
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

  // ---- parts of the journal to look at on their own
  const books = $derived(app.books);
  let tagNames = $state.raw<string[]>([]);
  /** Tags hledger or the app itself gives a meaning to. */
  const OWN = ['type', 'clopen', 'retain', 'lots', 'assert', 't'];
  $effect(() => {
    const engine = app.engine;
    if (!engine || !app.revision) return;
    void engine.raw(['tags']).then((r) => (tagNames = r.code === 0 ? r.stdout.split('\n').map((t) => t.trim()).filter((t) => t && !OWN.includes(t)) : []));
  });
  const splitBy = $derived(!books ? '' : books.tag ? `tag:${books.tag}` : 'query');
  const saveBooks = (b: Books | null) => app.updateVault({ books: b });
  function chooseSplit(by: string) {
    problems = {};
    app.setBook('');
    if (!by) return void saveBooks(null);
    if (by.startsWith('tag:')) return void saveBooks({ tag: by.slice(4), other: books?.other ?? '' });
    const guess = guessSets(app.accounts);
    void saveBooks({ sets: guess.length ? guess : [{ name: 'Business', query: '' }], other: books?.other || 'Personal' });
  }
  /** What hledger says about a set's query it can't read, by the set. */
  let problems = $state.raw<Record<string, string>>({});
  async function setSet(i: number, patch: { name?: string; query?: string } | null) {
    const sets = (books?.sets ?? []).map((s) => ({ ...s }));
    if (!patch) sets.splice(i, 1);
    else sets[i] = { ...(sets[i] ?? { name: '', query: '' }), ...patch };
    const s = sets[i];
    if (patch && s) {
      s.name = s.name.trim() || `Set ${i + 1}`;
      while (sets.some((x, k) => k !== i && x.name === s.name)) s.name += ' 2';
    }
    app.setBook('');
    problems = {};
    await saveBooks({ sets, other: books?.other ?? '' });
  }
  /** How many entries each part has. */
  let counts = $state.raw<(number | null)[]>([]);
  $effect(() => {
    const engine = app.engine;
    const list = app.bookChoices.map((c) => c.id);
    const b = books;
    if (!engine || !app.revision || !b) return;
    let on = true;
    void (async () => {
      const found: (number | null)[] = [];
      const wrong: Record<string, string> = {};
      for (const id of list) {
        // One line for each entry, empty or not (`stats` counts them all whatever the query).
        const r = await engine.raw(['codes', '--empty', ...bookFilter(b, id)]).catch(() => null);
        if (!on) return;
        found.push(r?.code === 0 ? r.stdout.split('\n').length - 1 : null);
        if (r && r.code !== 0 && id !== 'other') wrong[id] = r.stderr.replace(/^hledger: (Error: )?/, '').trim();
      }
      if (on) [counts, problems] = [found, wrong];
    })();
    return () => (on = false);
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
          {#each app.entryFiles as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
      <label class="field"><span>New transactions go to</span>
        <select class="input" value={app.vault.addTarget ?? ''} onchange={(e) => app.updateVault({ addTarget: (e.currentTarget as HTMLSelectElement).value || null })}>
          <option value="">The main journal</option>
          {#each app.entryFiles.filter((f) => f !== app.vault?.rootFile) as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
      {#if app.vault.provider !== 'local'}
        <label class="field"><span>Other file endings to include</span>
          <input class="input mono" value={(app.vault.endings ?? []).join(' ')} placeholder=".txt .dat" onchange={saveEndings} autocapitalize="off" autocomplete="off" spellcheck="false" aria-describedby="endings-hint" />
        </label>
      {/if}
    </div>
    {#if app.vault.provider !== 'local'}
      <p id="endings-hint" class="muted sm">Files ending in .journal, .hledger, .ledger, .j, .rules or .csv are there already, and so is any file your journal includes, whatever it is called.</p>
    {/if}
  {/if}
</section>

{#if app.vault?.remote}
  <p class="sm"><a href={href('sync')}>Sync with {app.vault.remote.kind === 'dropbox' ? 'Dropbox' : 'GitHub'}: what changed, and how it is saved</a></p>
{/if}

<section aria-labelledby="b-h">
  <h2 id="b-h" class="rule">Business and personal</h2>
  <p class="sm">Look at one part of this journal on its own: a business, a client, a rented flat, one person. Use the tags or accounts you already have. Nothing is added to your files.</p>
  <label class="field"><span>Tell them apart by</span>
    <select class="input" value={splitBy} onchange={(e) => chooseSplit((e.currentTarget as HTMLSelectElement).value)}>
      <option value="">Nothing, keep it all together</option>
      {#if tagNames.length || books?.tag}
        <optgroup label="A tag, one part for each value">
          {#each books?.tag && !tagNames.includes(books.tag) ? [books.tag, ...tagNames] : tagNames as t (t)}<option value="tag:{t}">{t}</option>{/each}
        </optgroup>
      {/if}
      <option value="query">Account names or other hledger queries</option>
    </select>
  </label>
  {#if books?.sets}
    <ul class="sets">
      {#each books.sets as s, i (i)}
        <li>
          <label class="field"><span>Name</span><input class="input" value={s.name} onchange={(e) => setSet(i, { name: e.currentTarget.value })} /></label>
          <label class="field"><span>Which entries</span><input class="input mono" value={s.query} placeholder="acct:business" autocapitalize="off" autocomplete="off" spellcheck="false" aria-invalid={!!problems[`=${s.name}`]} onchange={(e) => setSet(i, { query: e.currentTarget.value.trim() })} /></label>
          {#if problems[`=${s.name}`]}<p class="sm neg pre" role="alert">{problems[`=${s.name}`]}</p>{/if}
          {#if books.sets.length > 1}<button class="link" type="button" onclick={() => setSet(i, null)} aria-label="Remove {s.name}">Remove</button>{/if}
        </li>
      {/each}
    </ul>
    <p class="sm muted">Any hledger query: <code>acct:business</code> for accounts with that in their name, <code>tag:client=acme</code> for a tag, <code>acct:rental or tag:rental</code> for either.</p>
    <button class="link" type="button" onclick={() => setSet(books.sets!.length, { name: '', query: '' })}>Add another</button>
  {/if}
  {#if books}
    <label class="field"><span>Call everything else</span><input class="input" value={books.other} placeholder={books.tag ? `No ${books.tag}` : 'Everything else'} onchange={(e) => saveBooks({ ...books, other: e.currentTarget.value.trim() })} /></label>
    {#if app.bookChoices.length}
      <p class="sm">A menu on lists, reports, budgets and statements will offer:</p>
      <ul class="parts" aria-label="Parts of this journal">{#each app.bookChoices as c, i (c.id)}<li><span>{c.name}</span>{#if counts[i] != null}<span class="muted">{counts[i]} {counts[i] === 1 ? 'entry' : 'entries'}</span>{/if}</li>{/each}</ul>
    {/if}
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
  <label class="check"><input type="checkbox" checked={settings.v.suggest} onchange={(e) => settings.set('suggest', (e.currentTarget as HTMLInputElement).checked)} /> <span>Suggest categories from past entries<small class="muted">Learned from this journal, on this device. Nothing is sent anywhere, and you always have the last word.{#if settings.v.suggest && learned.result.asked >= 30}{' '}Tried on your last {learned.result.asked} entries, one at a time: it had a suggestion for {learned.result.offered}{#if learned.result.offered}, and {learned.result.right === learned.result.offered ? 'every one' : `${learned.result.right} of them`} matched what you chose{/if}.{/if}</small></span></label>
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
  <p>Your journals stay in this browser{app.vault?.provider === 'dropbox' || app.vault?.provider === 'github' ? ' and the service you connected' : ''}. No PocketLedger server sees them, there are no analytics, and prices are never downloaded.{#if bank.kept} Because you connected your bank, this browser also asks SimpleFIN for new entries. <a href="#/import">See the connection</a>{/if}</p>
  <p class="muted sm">{persisted ? 'The browser has agreed not to clear them automatically.' : 'The browser may clear them when space runs low.'} {usage}</p>
  {#if !persisted}<button class="btn small" type="button" onclick={async () => (persisted = await persistStorage())}>Ask the browser to keep them</button>{/if}
  {#if isIOS() && !isStandalone()}
    <p class="sm"><mark>On iPhone and iPad</mark>, add PocketLedger to your Home Screen (Share, then Add to Home Screen). Safari may delete data for sites that aren't installed, so connect Dropbox or GitHub too. The app on the Home Screen has its own storage: open or connect your journal there once more.</p>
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
    {#if canSignIn('dropbox')}
      <button class="choice" type="button" onclick={() => { addOpen = false; router.go('settings', '', { connect: 'dropbox' }); }}><strong>Dropbox</strong><small>Keeps a folder in step on all your devices</small></button>
    {/if}
    <button class="choice" type="button" onclick={() => { addOpen = false; router.go('settings', '', { connect: 'github' }); }}><strong>GitHub</strong><small>In step on all your devices, with every change on record</small></button>
    {#if canFsa}
      <button class="choice" type="button" onclick={openFolder}><strong>A folder on this computer</strong><small>Edits the files where they are</small></button>
    {/if}
    <label class="choice"><strong>Copy files into this browser</strong><small>Journals, rules and CSV files, whatever they end in</small>
      <input class="sr-only" type="file" multiple onchange={importFiles} /></label>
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
  .rule { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: var(--fs); padding-top: 8px; min-height: 42px; border-top: 1px solid var(--border-2); }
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
  .sets, .parts { width: 100%; list-style: none; margin: 0; padding: 0; }
  .sets li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto; gap: 8px 12px; align-items: end; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .sets .link { grid-column: 3; grid-row: 1; min-height: var(--tap); }
  @media (max-width: 480px) { .sets li { grid-template-columns: minmax(0, 1fr) auto; } .sets li .field:nth-child(2) { grid-column: 1 / -1; grid-row: 2; } .sets .link { grid-column: 2; } }
  .parts li { display: flex; justify-content: space-between; gap: 16px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: var(--fs-s); overflow-wrap: anywhere; }
  .pre { grid-column: 1 / -1; margin: 0; white-space: pre-wrap; font-family: var(--mono, monospace); }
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

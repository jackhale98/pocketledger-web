<script lang="ts">
  // Entries from the bank: over a connection (BankFeed), or from a CSV file. hledger converts
  // the file with a rules file; the person checks the result, puts each entry in a category
  // (once, or always, which writes the rule), and the chosen ones are added to the journal.
  import type { CsvPreview, Txn } from '$lib/contracts/engine';
  import { writer } from '$lib/journal/writer';
  import { addCategoryRule, alreadyImported, guessRules, ownAccount, withOwnAccount } from '$lib/journal/csv-rules';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { learned } from '../state/learned.svelte';
  import { toasts } from '../state/toast.svelte';
  import { bankOf, importedDraft, type Chosen } from '../lib/imported';
  import { chartCommodity } from '../lib/primary';
  import BankFeed from '../components/BankFeed.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';
  import ImportRows from '../components/ImportRows.svelte';
  import RuleIdeas from '../components/RuleIdeas.svelte';

  let csvPath = $state('');
  let uploaded = $state<{ name: string; text: string } | null>(null);
  let rulesPath = $state('');
  let rulesText = $state('');
  let rulesEdited = $state(false);
  let showRules = $state(false);
  let preview = $state.raw<CsvPreview | null>(null);
  /** What the preview was made from. */
  let readFrom = $state.raw<{ rules: string; text: string | undefined }>({ rules: '', text: '' });
  let existing = $state.raw<Txn[]>([]);
  let busy = $state(false);
  let selected = $state<Set<number>>(new Set());
  let targetFile = $state(app.addTargetFile());
  let error = $state<SaveError | null>(null);
  /** Rules found by the file's name alone could not read it. */
  let misfits = $state(false);

  const csvFiles = $derived(Object.keys(app.files).filter((f) => /\.(csv|tsv|ssv)$/i.test(f)));
  const rulesFiles = $derived(Object.keys(app.files).filter((f) => f.toLowerCase().endsWith('.rules')));
  const journalFiles = $derived(app.entryFiles);
  const csvName = $derived(uploaded ? `import/${uploaded.name}` : csvPath);
  const csvText = $derived(uploaded?.text ?? (csvPath ? app.files[csvPath] : undefined));
  /** Until the preview catches up with an edit, nothing can be added. */
  const current = $derived(!!preview && readFrom.rules === rulesText && readFrom.text === csvText);

  // ---- which rules read this file
  /** The columns name the bank: the same heading next month finds the same rules. */
  const signature = $derived((csvText ?? '').replace(/^\ufeff/, '').split(/\r?\n/, 1)[0]!.slice(0, 300));
  const rulesKey = $derived(`pl:csv-rules:${app.vault?.id ?? ''}`);
  const remembered = () => {
    try {
      return (JSON.parse(localStorage.getItem(rulesKey) ?? '{}') as Record<string, string>)[signature];
    } catch {
      return undefined;
    }
  };
  function remember(path: string) {
    try {
      const all = JSON.parse(localStorage.getItem(rulesKey) ?? '{}') as Record<string, string>;
      localStorage.setItem(rulesKey, JSON.stringify({ ...all, [signature]: path }));
    } catch {
      /* it will be asked again */
    }
  }
  const dayFirst = () => {
    const p = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'numeric' }).formatToParts(new Date(2026, 0, 31));
    return p.findIndex((x) => x.type === 'day') < p.findIndex((x) => x.type === 'month');
  };
  const mainAccount = () => {
    const cash = app.accounts.filter((a) => a.type === 'C' && !app.accounts.some((b) => b.name.startsWith(a.name + ':')));
    const uses = (n: string) => app.txns.filter((t) => t.postings.some((p) => p.account === n)).length;
    return cash.map((a) => a.name).sort((a, b) => uses(b) - uses(a))[0] ?? 'assets:checking';
  };
  /** The account past entries like these are in. */
  let likely = $state<string | null>(null);
  $effect(() => {
    if (preview && !rulesPath && !rulesEdited) likely = learned.accountOf(preview.txns, bankOf) ?? likely;
  });
  const own = $derived(ownAccount(rulesText));
  const owners = $derived.by(() => {
    const all = app.accounts.map((a) => a.name).filter((n) => app.isMoney(n) && !app.accounts.some((b) => b.name.startsWith(`${n}:`)));
    return own && !all.includes(own) ? [own, ...all] : all;
  });
  /** Where rules worked out here are saved: never over a file that is already there. */
  const newRules = $derived.by(() => {
    let path = `${csvName}.rules`;
    for (let n = 2; app.files[path] != null; n++) path = `${csvName.replace(/(\.[^.]+)?$/, `-${n}$1`)}.rules`;
    return path;
  });
  const freshRules = () => guessRules(csvText ?? '', { currency: chartCommodity() || '$', account: likely ?? mainAccount(), dayFirst: dayFirst() });
  $effect(() => {
    const c = csvName;
    if (!c || rulesEdited || csvText == null) return;
    const stem = c.split('/').pop()!.replace(/\.[^.]+$/, '');
    const known = remembered();
    // An uploaded file only shares its name with these; if they don't fit, its columns are read afresh.
    const misfit = uploaded && misfits;
    const found = [known, ...(misfit ? [] : [`${c}.rules`, `${c.replace(/[^/]*$/, '')}${stem}.rules`])].find((g) => g && app.files[g] != null) ?? '';
    rulesPath = found;
    rulesText = found ? app.files[found]! : freshRules();
  });
  function useRules(path: string) {
    rulesPath = path;
    rulesText = path ? (app.files[path] ?? '') : freshRules();
    rulesEdited = true;
  }

  async function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) return;
    uploaded = { name: f.name.replace(/[^\w.\- ]/g, '_'), text: await f.text() };
    input.value = '';
    csvPath = '';
    fresh();
  }
  function fresh() {
    rulesEdited = false;
    misfits = false;
    preview = null;
    chosen = {};
    likely = null;
    error = null;
  }

  // ---- preview
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const c = csvName;
    const rules = rulesText;
    const text = csvText;
    const engine = app.engine;
    if (!c || text == null || !engine || !app.revision) return;
    clearTimeout(timer);
    const mine = ++run;
    timer = setTimeout(async () => {
      busy = true;
      try {
        const rp = rulesPath || newRules;
        const p = await engine.csvPreview(c, rp, { [c]: text, [rp]: rules });
        // Existing transactions in the CSV's date range (hledger query; the loaded window may not reach back that far).
        const dates = p.txns.map((t) => t.date).sort();
        let have: Txn[] = [];
        if (dates.length) {
          const end = new Date(dates[dates.length - 1]! + 'T00:00:00Z');
          end.setUTCDate(end.getUTCDate() + 1);
          have = await engine.transactions({ period: { begin: dates[0]!, end: end.toISOString().slice(0, 10) } });
        }
        if (mine !== run) return;
        if (p.errors.length && uploaded && !misfits && !rulesEdited && rulesPath && rulesPath !== remembered()) {
          misfits = true; // the rules change, and with them this preview
          return;
        }
        const same = preview && preview.txns.length === p.txns.length;
        // Which ones are here already depends on whose entries they are.
        const moved = ownAccount(rules) !== ownAccount(readFrom.rules);
        existing = have;
        preview = p;
        readFrom = { rules, text };
        if (!same) chosen = {};
        if (!same || moved) {
          const dup = alreadyImported(p.txns, have, bankOf);
          selected = new Set(p.txns.map((_, i) => i).filter((i) => !dup.has(i)));
        }
      } catch (e) {
        if (mine === run) preview = { txns: [], texts: [], errors: [{ kind: 'internal', message: (e as Error).message }] };
      } finally {
        if (mine === run) busy = false;
      }
    }, 300);
  });
  const dupes = $derived(preview ? alreadyImported(preview.txns, existing, bankOf) : new Set<number>());

  /** Categories chosen for single entries. */
  let chosen = $state<Chosen>({});
  const hasBalances = $derived(!!preview?.txns.some((t, i) => selected.has(i) && t.postings.some((p) => p.assertion)));

  /** Nothing to add, but the rules were changed. */
  const onlyRules = $derived(selected.size === 0 && rulesEdited && !!rulesText.trim() && rulesText !== app.files[rulesPath || newRules]);

  async function doImport(balances = true) {
    if (!preview || !app.vault) return;
    error = null;
    busy = true;
    try {
      const base = app.files;
      let files = { ...base };
      const take = preview.txns.map((_, i) => i).filter((i) => selected.has(i));
      for (const i of take) {
        const snap = makeSnapshot(files, app.vault.rootFile);
        files = writer.apply(files, writer.planAdd(snap, importedDraft(preview, chosen, i, balances), { targetFile }));
      }
      const rp = rulesPath || newRules;
      if (rulesText.trim()) files[rp] = rulesText;
      await app.commitFiles(files, take.length ? `import ${take.length} from ${csvName.split('/').pop()}` : `rules for ${csvName.split('/').pop()}`, { base });
      remember(rp);
      toasts.show(take.length ? `Added ${take.length} transaction${take.length === 1 ? '' : 's'}` : 'Saved the rules', { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
      uploaded = null;
      csvPath = '';
      fresh();
    } catch (e) {
      error = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      busy = false;
    }
  }
</script>

<BankFeed />
<h2>From a file</h2>
<div class="pick">
  <label class="btn" class:primary={!csvName}>Choose a bank file<input class="sr-only" type="file" accept=".csv,.tsv,.ssv,text/csv" onchange={onFile} /></label>
  {#if csvFiles.length}
    <label class="sr-only" for="csv-pick">CSV in this journal's files</label>
    <select id="csv-pick" class="input" bind:value={csvPath} onchange={() => { uploaded = null; fresh(); }}>
      <option value="">or one from this journal</option>
      {#each csvFiles as f (f)}<option value={f}>{f}</option>{/each}
    </select>
  {/if}
</div>
{#if !csvName}
  <p class="muted sm intro">Download your transactions from your bank as CSV, then choose the file here. You see every entry before anything is added, and the bank file itself is not kept.</p>
{:else}
  <p class="sm"><strong>{csvName.split('/').pop()}</strong>{#if busy}<span class="muted"> hledger is reading it…</span>{/if} <button class="link" type="button" aria-expanded={showRules} onclick={() => (showRules = !showRules)}>{showRules ? 'Hide how it is read' : 'How it is read'}</button></p>
  {#if own && preview && !preview.errors.length}
    <label class="field own"><span class="label">Entries of</span>
      <select class="input" value={own} onchange={(e) => { rulesText = withOwnAccount(rulesText, e.currentTarget.value); rulesEdited = true; }}>
        {#each owners as a (a)}<option value={a}>{app.label(a)}</option>{/each}
      </select>
    </label>
  {/if}

  {#if showRules || preview?.errors.length}
    <section class="rulesbox">
      {#if preview?.errors.length}<ErrorPanel title="hledger can't read this file with these rules" errors={preview.errors} compact />{/if}
      <label class="field"><span>Rules file</span>
        <select class="input" value={rulesPath} onchange={(e) => useRules((e.currentTarget as HTMLSelectElement).value)}>
          <option value="">New: {newRules}</option>
          {#each rulesFiles as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
      <label class="sr-only" for="rules-text">Rules</label>
      <textarea id="rules-text" class="input" rows="12" bind:value={rulesText} oninput={() => (rulesEdited = true)} spellcheck="false" autocapitalize="off"></textarea>
      <p class="muted xs">These are <a href="https://hledger.org/hledger.html#csv" target="_blank" rel="noreferrer">hledger CSV rules</a>. They are saved with the import, so next month's file is read the same way.</p>
    </section>
  {/if}

  {#if preview && !preview.errors.length}
    {#if preview.txns.length === 0}
      <p>hledger found no transactions in this file. Look at how it is read.</p>
    {:else}
      {#key preview.txns.length}<ImportRows
        {preview}
        show={preview.txns.map((_, i) => i)}
        bind:selected
        bind:chosen
        done={dupes}
        onrule={(pattern, posting, account) => { rulesText = addCategoryRule(rulesText, pattern, posting, account); rulesEdited = true; }}
      >
        {#snippet aside(i)}{#if dupes.has(i)}, <mark>already in your journal</mark>{/if}{/snippet}
      </ImportRows>
      <RuleIdeas {preview} {chosen} rules={rulesText} file={rulesPath || newRules} onrules={(made) => { rulesText = made.reduce((r, m) => addCategoryRule(r, m.pattern, m.posting, m.account), rulesText); rulesEdited = true; }} />{/key}

      {#if error}
        <ErrorPanel title="hledger rejected this; nothing was added" errors={error.errors} />
        {#if hasBalances}<p class="sm">The bank's own balances are checked too. If earlier entries are missing they won't match. <button class="link" type="button" onclick={() => doImport(false)} disabled={busy}>Add without checking the bank's balances</button></p>{/if}
      {/if}
      <div class="finish">
        {#if journalFiles.length > 1}
          <label class="field"><span>Add to</span>
            <select class="input" bind:value={targetFile}>{#each journalFiles as f (f)}<option value={f}>{f}</option>{/each}</select>
          </label>
        {/if}
        <button class="btn primary" type="button" disabled={busy || !current || (selected.size === 0 && !onlyRules) || app.readOnly} onclick={() => doImport()}>{#if onlyRules}Save the rules{:else}Add {selected.size} transaction{selected.size === 1 ? '' : 's'}{/if}</button>
      </div>
    {/if}
  {:else if !preview}<div class="skeleton" style="height:200px"></div>{/if}
{/if}

<style>
  h2 { padding-top: 16px; border-top: 1px solid var(--border-2); }
  .own { max-width: 22rem; padding-bottom: 6px; }
  .pick { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; padding: 6px 0 10px; }
  .pick .btn { cursor: pointer; }
  .pick .btn:focus-within { outline: 2px solid var(--focus); outline-offset: 2px; }
  .pick select { width: auto; flex: 0 1 16rem; }
  .intro { max-width: 36rem; }
  .sm { font-size: var(--fs-s); }
  .xs { font-size: var(--fs-xs); }
  .rulesbox { display: grid; gap: 12px; padding: 12px 0; max-width: 46rem; }
  .finish { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-end; padding: 16px 0; }
  .finish .field { flex: 0 1 18rem; }
</style>

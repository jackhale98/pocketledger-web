<script lang="ts">
  // CSV import: hledger converts the bank's file with a rules file; the person
  // checks the result, puts each entry in a category (once, or always, which
  // writes the rule), and the chosen ones are added to the journal.
  import type { CsvPreview, Txn } from '$lib/contracts/engine';
  import type { TxnDraft } from '$lib/contracts/writer';
  import { draftFromText, writer } from '$lib/journal/writer';
  import { addCategoryRule, alreadyImported, guessRules, likelyPattern } from '$lib/journal/csv-rules';
  import { parsePrinted } from '$lib/engine/decode/text';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { toasts } from '../state/toast.svelte';
  import { journalAmount, toJournalNumber } from '../lib/amounts';
  import { chartCommodity, styleOf } from '../lib/primary';
  import { humanDate } from '../lib/periods';
  import { plainDescription } from '../lib/names';
  import Autocomplete from '../components/Autocomplete.svelte';
  import Money from '../components/Money.svelte';
  import ErrorPanel from '../components/ErrorPanel.svelte';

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
  const journalFiles = $derived(app.engineFiles().filter((f) => /\.(journal|hledger|ledger|j)$/i.test(f)));
  const csvName = $derived(uploaded ? `import/${uploaded.name}` : csvPath);
  const csvText = $derived(uploaded?.text ?? (csvPath ? app.files[csvPath] : undefined));
  /** Until the preview catches up with an edit, nothing can be added. */
  const current = $derived(!!preview && readFrom.rules === rulesText && readFrom.text === csvText);
  const accounts = $derived(app.accounts.map((a) => a.name));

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
  /** Where rules worked out here are saved: never over a file that is already there. */
  const newRules = $derived.by(() => {
    let path = `${csvName}.rules`;
    for (let n = 2; app.files[path] != null; n++) path = `${csvName.replace(/(\.[^.]+)?$/, `-${n}$1`)}.rules`;
    return path;
  });
  const freshRules = () => guessRules(csvText ?? '', { currency: chartCommodity() || '$', account: mainAccount(), dayFirst: dayFirst() });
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
    editing = null;
    error = null;
    onlyOpenAsked = false;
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
        existing = have;
        preview = p;
        readFrom = { rules, text };
        if (!same) {
          chosen = {};
          editing = null;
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

  // ---- categories
  const isCategory = (a: string) => /(^|:)unknown$|^(expenses?|income|revenues?)(:|$)/i.test(a) || ['X', 'R', 'G'].includes(app.accounts.find((x) => x.name === a)?.type ?? '');
  /** The posting that says what it was for, in an ordinary two-sided entry; -1 in anything else. */
  function categoryOf(t: Txn): number {
    if (t.postings.length !== 2) return -1;
    return isCategory(t.postings[0]!.account) && !isCategory(t.postings[1]!.account) ? 0 : 1;
  }
  function bankOf(t: Txn): number {
    return categoryOf(t) === 0 ? 1 : 0;
  }
  /** Categories chosen for single entries. */
  let chosen = $state<Record<number, string>>({});
  const accountOf = (i: number) => chosen[i] ?? preview!.txns[i]!.postings[categoryOf(preview!.txns[i]!)]?.account ?? '';
  const isOpen = (i: number) => /(^|:)unknown$/.test(accountOf(i)) || preview!.txns[i]!.postings.some((p) => categoryOf(preview!.txns[i]!) < 0 && /(^|:)unknown$/.test(p.account));
  const openCount = $derived(preview ? preview.txns.filter((_, i) => !dupes.has(i) && isOpen(i)).length : 0);
  let editing = $state<number | null>(null);
  let onlyOpenAsked = $state(false);
  /** Once everything has a category there is nothing left to narrow to: show them all. */
  const onlyOpen = $derived(onlyOpenAsked && (openCount > 0 || editing != null));
  const rows = $derived(preview ? preview.txns.map((t, i) => ({ t, i })).filter(({ i }) => !onlyOpen || i === editing || (isOpen(i) && !dupes.has(i))) : []);

  let category = $state('');
  let always = $state(true);
  let pattern = $state('');
  function edit(i: number) {
    if (editing === i) {
      editing = null;
      return;
    }
    const now = accountOf(i);
    category = /(^|:)unknown$/.test(now) ? '' : now;
    pattern = likelyPattern(preview!.txns[i]!.description);
    always = true;
    editing = i;
    setTimeout(() => document.getElementById('import-cat')?.focus(), 30);
  }
  function setCategory() {
    const i = editing;
    const to = category.trim();
    if (i == null || !to || !preview) return;
    chosen = { ...chosen, [i]: to };
    if (always && pattern.trim()) {
      rulesText = addCategoryRule(rulesText, pattern, categoryOf(preview.txns[i]!) + 1, to);
      rulesEdited = true;
    }
    editing = null;
  }

  // ---- adding to the journal
  /** Write numbers the way the journal does, even when the bank's file uses the other decimal mark. */
  function restyle(text: string): string {
    const m = /^(\s*(?:@@?|==?\*?)\s*)(.+)$/.exec(text);
    if (!m || /[{[]/.test(text)) return text;
    const p = parsePrinted(m[2]!, () => csvMark);
    return m[1]! + journalAmount(p.commodity, p.quantity, styleOf(p.commodity));
  }
  let csvMark: '.' | ',' = '.';
  function draftOf(i: number, balances: boolean): TxnDraft {
    const t = preview!.txns[i]!;
    const text = preview!.texts[i];
    const d: TxnDraft = text
      ? draftFromText(text)
      : { date: t.date, description: t.description, ...(t.status ? { status: t.status } : {}), ...(t.code ? { code: t.code } : {}), postings: t.postings.map((p) => ({ account: p.account })) };
    d.postings.forEach((p, k) => {
      const a = t.postings[k]?.amount[0];
      if (a && (p.amount || !text) && t.postings[k]!.amount.length === 1) {
        csvMark = a.style.decimalMark;
        const known = app.commodities.find((c) => c.symbol === a.commodity)?.style;
        p.amount = toJournalNumber(a.quantity, known ?? a.style);
        p.commodity = a.commodity;
        if (known && known.decimalMark !== a.style.decimalMark) {
          if (p.cost) p.cost = restyle(p.cost);
          if (p.assertion) p.assertion = restyle(p.assertion);
        }
      }
      if (!balances) delete p.assertion;
    });
    const at = categoryOf(t);
    if (at >= 0 && d.postings[at]) d.postings[at]!.account = accountOf(i);
    return d;
  }
  const hasBalances = $derived(!!preview?.txns.some((t, i) => selected.has(i) && t.postings.some((p) => p.assertion)));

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
        files = writer.apply(files, writer.planAdd(snap, draftOf(i, balances), { targetFile }));
      }
      const rp = rulesPath || newRules;
      if (rulesText.trim()) files[rp] = rulesText;
      await app.commitFiles(files, `import ${take.length} from ${csvName.split('/').pop()}`, { base });
      remember(rp);
      toasts.show(`Added ${take.length} transaction${take.length === 1 ? '' : 's'}`, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
      uploaded = null;
      csvPath = '';
      fresh();
    } catch (e) {
      error = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      busy = false;
    }
  }
  function toggle(i: number) {
    const s = new Set(selected);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    selected = s;
  }
</script>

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
      <div class="tools">
        <button class="chip" type="button" aria-pressed={!onlyOpen} onclick={() => (onlyOpenAsked = false)}>All {preview.txns.length}</button>
        <button class="chip" type="button" aria-pressed={onlyOpen} disabled={!openCount} onclick={() => (onlyOpenAsked = true)}>No category {openCount}</button>
        <button class="link end" type="button" onclick={() => (selected = selected.size ? new Set() : new Set(preview!.txns.map((_, i) => i).filter((i) => !dupes.has(i))))}>{selected.size ? 'Tick none' : 'Tick new ones'}</button>
      </div>
      <ul class="rows">
        {#each rows as { t, i } (i)}
          {@const at = categoryOf(t)}
          <li class:off={!selected.has(i)}>
            <label class="tick"><input type="checkbox" checked={selected.has(i)} onchange={() => toggle(i)} aria-label="Add {plainDescription(t.description)}, {t.date}" /></label>
            <span class="desc">{plainDescription(t.description)}<small class="muted">{humanDate(t.date)}{#if dupes.has(i)}, <mark>already in your journal</mark>{/if}</small></span>
            <span class="amt"><Money value={t.postings[bankOf(t)]?.amount ?? []} color /></span>
            <span class="cat">
              {#if at < 0}<small class="muted">{t.postings.map((p) => app.short(p.account)).join(', ')}</small>
              {:else}<button class="link" type="button" aria-expanded={editing === i} onclick={() => edit(i)}>{#if isOpen(i)}<mark>Choose a category</mark>{:else}{app.short(accountOf(i))}{/if}</button>{/if}
            </span>
            {#if editing === i}
              <form class="edit" onsubmit={(e) => { e.preventDefault(); setCategory(); }}>
                <Autocomplete id="import-cat" label="Category" bind:value={category} options={accounts} placeholder="expenses:groceries" />
                <label class="check"><input type="checkbox" bind:checked={always} /> Always, for anything containing</label>
                <input class="input" aria-label="Text to look for" bind:value={pattern} disabled={!always} autocomplete="off" autocapitalize="off" spellcheck="false" />
                <span class="two"><button class="btn" type="button" onclick={() => (editing = null)}>Cancel</button><button class="btn primary" type="submit" disabled={!category.trim()}>Set category</button></span>
              </form>
            {/if}
          </li>
        {/each}
      </ul>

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
        <button class="btn primary" type="button" disabled={busy || !current || selected.size === 0 || app.readOnly} onclick={() => doImport()}>Add {selected.size} transaction{selected.size === 1 ? '' : 's'}</button>
      </div>
    {/if}
  {:else if !preview}<div class="skeleton" style="height:200px"></div>{/if}
{/if}

<style>
  .pick { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; padding: 6px 0 10px; }
  .pick .btn { cursor: pointer; }
  .pick .btn:focus-within { outline: 2px solid var(--focus); outline-offset: 2px; }
  .pick select { width: auto; flex: 0 1 16rem; }
  .intro { max-width: 36rem; }
  .sm { font-size: var(--fs-s); }
  .xs, small { font-size: var(--fs-xs); }
  .rulesbox { display: grid; gap: 12px; padding: 12px 0; max-width: 46rem; }
  .tools { display: flex; flex-wrap: wrap; gap: 0 20px; align-items: center; padding-top: 6px; }
  .end { margin-left: auto; }
  .rows { list-style: none; margin: 0; padding: 0; border-top: 1.5px solid var(--rule); }
  .rows li { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; column-gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--border); }
  .tick { grid-row: 1 / span 2; display: grid; justify-items: start; align-items: start; padding-top: 2px; cursor: pointer; min-height: var(--tap); }
  .desc { display: grid; overflow-wrap: anywhere; }
  .off .desc, .off .amt { color: var(--text-3); }
  .amt { text-align: right; }
  .cat { grid-column: 2 / -1; }
  .cat .link { font-weight: 400; min-height: 32px; overflow-wrap: anywhere; }
  .edit { grid-column: 1 / -1; display: grid; gap: 10px; padding: 8px 0 10px; max-width: 30rem; }
  .check { display: flex; gap: 10px; align-items: center; font-size: var(--fs-s); min-height: 32px; }
  .two { display: flex; gap: 10px; }
  .finish { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-end; padding: 16px 0; }
  .finish .field { flex: 0 1 18rem; }
  @media (min-width: 720px) {
    .rows li { grid-template-columns: 34px minmax(0, 1.4fr) minmax(0, 1fr) auto; }
    .cat { grid-column: 3; grid-row: 1; }
    .amt { grid-column: 4; grid-row: 1; min-width: 6rem; }
    .edit { grid-column: 2 / -1; }
  }
</style>

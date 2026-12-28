<script lang="ts">
  // Year-end close, guided. The entries are hledger's own (`hledger close`,
  // which only prints them); the app appends them verbatim with the writer's
  // append rules and saves through the normal pipeline (hledger validates,
  // one undo step). See src/lib/journal/close.ts.
  import type { Txn } from '$lib/contracts/engine';
  import {
    closeArgs,
    isIncluded,
    nextYearPath,
    parseCloseOutput,
    withoutGainAssertions,
    planClose,
    planInclude,
    priorCloseEntries,
    PRIOR_CLOSE_QUERIES,
    type CloseEntry,
    type CloseMode,
    type ClosePlacement,
    type IncludePlan,
  } from '$lib/journal/close';
  import { isJournalFile } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { toasts } from '../state/toast.svelte';
  import { href } from '../state/router.svelte';
  import { settings } from '../state/settings.svelte';
  import { taxYear } from '../lib/periods';
  import { todayISO } from '../lib/amounts';
  import ErrorPanel from '../components/ErrorPanel.svelte';

  // A year is named by the calendar year it begins in, and may begin on any day (Settings).
  const start = settings.v.yearStart;
  const calendar = start === '01-01';
  const yearOf = (d: string) => Number(taxYear(d).begin.slice(0, 4));
  const thisYear = yearOf(todayISO());
  const firstYear = $derived(app.stats?.firstDate ? yearOf(app.stats.firstDate) : null);
  const lastYear = $derived(app.stats?.lastDate ? yearOf(app.stats.lastDate) : null);
  const years = $derived.by(() => {
    if (firstYear == null || lastYear == null) return [];
    const out: number[] = [];
    for (let y = lastYear; y >= firstYear; y--) out.push(y);
    return out;
  });
  /** The last full year with transactions; else the latest year up to this one. */
  const defaultYear = $derived(years.find((y) => y < thisYear) ?? years.find((y) => y <= thisYear) ?? years[0] ?? thisYear - 1);
  let chosenYear = $state<number | null>(null);
  const year = $derived(chosenYear ?? defaultYear);

  let mode = $state<CloseMode>('migrate');
  let showCosts = $state(false);
  let openingWhere = $state<'next' | 'same' | null>(null);
  let chosenFile = $state('');
  let again = $state(false);

  let loading = $state(false);
  let runError = $state('');
  let entries = $state.raw<CloseEntry[]>([]);
  let prior = $state.raw<Txn[]>([]);
  let yearTxns = $state.raw<Txn[]>([]);
  let busy = $state(false);
  let errors = $state<SaveError | null>(null);

  const first = $derived(`${year}-${start}`);
  const next = $derived(`${year + 1}-${start}`);
  const last = $derived.by(() => {
    const d = new Date(next + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  });
  const long = (d: string) => new Date(d + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const named = (y: number) => (calendar ? String(y) : `${y} to ${y + 1}`);

  const args = $derived(closeArgs(mode, year, { showCosts, start }));
  const root = $derived(app.vault?.rootFile ?? 'main.journal');
  const journals = $derived(Object.keys(app.files).filter(isJournalFile).sort());

  let seq = 0;
  $effect(() => {
    const rev = app.revision;
    const a = args;
    const y = year;
    const m = mode;
    if (!rev || !app.engine) return;
    const engine = app.engine;
    const token = ++seq;
    loading = true;
    runError = '';
    (async () => {
      try {
        const end = `${y + 1}-${start}`;
        const after = new Date(end + 'T00:00:00Z');
        after.setUTCDate(after.getUTCDate() + 1);
        const period = { begin: `${y}-${start}`, end: after.toISOString().slice(0, 10) };
        const out = await engine.raw(a);
        const found: Txn[] = [];
        for (const query of PRIOR_CLOSE_QUERIES) found.push(...(await engine.transactions({ query, period })));
        const inYear = await engine.transactions({ period: { begin: `${y}-${start}`, end } });
        if (token !== seq) return;
        if (out.code !== 0) {
          runError = out.stderr.trim() || `hledger close exited with ${out.code}`;
          entries = [];
        } else entries = withoutGainAssertions(parseCloseOutput(out.stdout), app.accounts.filter((a) => a.type === 'G').map((a) => a.name));
        prior = priorCloseEntries(found, m, y, start);
        yearTxns = inYear;
        again = false;
      } catch (e) {
        if (token === seq) runError = (e as Error).message;
      } finally {
        if (token === seq) loading = false;
      }
    })();
  });

  /** The file holding most of the year's transactions (a year-named file wins ties). */
  const yearFile = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const t of yearTxns) if (t.source && !t.generated) counts.set(t.source.file, (counts.get(t.source.file) ?? 0) + 1);
    const named = app.targetFor(last);
    let best: [string, number] | null = null;
    for (const [f, c] of counts) if (!best || c > best[1] || (c === best[1] && f === named)) best = [f, c];
    return best?.[0] ?? named;
  });
  const closingFile = $derived(chosenFile && app.files[chosenFile] != null ? chosenFile : yearFile);
  const nextFile = $derived.by(() => {
    const byName = app.targetFor(next);
    if (byName !== app.addTargetFile() && byName !== closingFile) return byName;
    return nextYearPath(closingFile, year, root);
  });
  const nextExists = $derived(app.files[nextFile] != null);
  const multiFile = $derived(journals.length > 1 || /^include\s/m.test(app.files[root] ?? ''));
  const where = $derived(openingWhere ?? (nextExists || multiFile ? 'next' : 'same'));
  const openingFile = $derived(mode === 'migrate' && where === 'next' ? nextFile : closingFile);
  const include = $derived<IncludePlan | null>(mode === 'migrate' && where === 'next' && !isIncluded(app.files, root, openingFile) ? planInclude(app.files, root, closingFile, openingFile, year) : null);

  const closing = $derived(entries.find((e) => e.date === last) ?? (mode === 'retain' ? entries[0] : undefined));
  const opening = $derived(mode === 'migrate' ? entries.find((e) => e.date === next) : undefined);
  const placements = $derived.by((): ClosePlacement[] => {
    const out: ClosePlacement[] = [];
    if (closing) out.push({ file: closingFile, entry: closing });
    if (opening) out.push({ file: openingFile, entry: opening });
    return out;
  });
  const nothing = $derived(!loading && !runError && entries.length > 0 && entries.every((e) => !e.hasAmounts));
  const yearNotOver = $derived(year >= thisYear);
  const canApply = $derived(
    !loading && !busy && !runError && !nothing && !app.readOnly && placements.length === (mode === 'migrate' ? 2 : 1) && (prior.length === 0 || again),
  );

  async function applyClose() {
    if (!app.vault) return;
    busy = true;
    errors = null;
    const base = app.files;
    try {
      const plan = planClose(base, app.vault.rootFile, placements, include);
      const label = mode === 'migrate' ? `close ${named(year)} (new year)` : `close ${named(year)} (retain earnings)`;
      chosenYear = year; // the new entries may extend the journal into the next year: stay on this one
      await app.commitFiles(plan.files, label, { base });
      const made = plan.created.length ? ` and started ${plan.created.join(', ')}` : '';
      toasts.show(`Closed ${named(year)}${made}`, { tone: 'ok', action: { label: 'Undo', run: app.undoLast()! } });
    } catch (e) {
      errors = e instanceof SaveError ? e : new SaveError([{ kind: 'internal', message: (e as Error).message }]);
    } finally {
      busy = false;
    }
  }
</script>

<p class="intro">Optional. hledger's reports work across years without closing anything. Close a year if you want a file for each year, or your books to show profit moved into equity.</p>

<section class="setup" aria-label="Close options">
  <label class="field yr"><span>Year</span>
    <select class="input" value={year} onchange={(e) => (chosenYear = Number((e.currentTarget as HTMLSelectElement).value))}>
      {#each years.length ? years : [year] as y (y)}<option value={y}>{named(y)}{y >= thisYear ? ' (not over yet)' : ''}</option>{/each}
    </select>
  </label>
  <p class="muted sm">{long(first)} to {long(last)}. {#if calendar}Years that start on another day: <a href={href('settings')}>Settings</a>{/if}</p>
  <fieldset>
    <legend class="sr-only">What to do</legend>
    <label class="mode">
      <input type="radio" name="close-mode" value="migrate" bind:group={mode} />
      <span><strong>Start a new file for the new year</strong> <small>Moves what you own and owe out on {long(last)} and back in on {long(next)}, so each year's file stands on its own. Income and spending are not touched.</small></span>
    </label>
    <label class="mode">
      <input type="radio" name="close-mode" value="retain" bind:group={mode} />
      <span><strong>Retain earnings</strong> <small>Moves the year's income and spending into <code>equity:retained earnings</code>, as accountants do.</small></span>
    </label>
  </fieldset>
  <p class="sm">Your statements and budgets for {named(year)} stay as they are: PocketLedger leaves these entries out of them.</p>
  <details>
    <summary>Where the entries go</summary>
    <div class="where">
      <label class="field"><span>{mode === 'migrate' ? 'Closing entry, at the end of' : 'At the end of'}</span>
        <select class="input" value={closingFile} onchange={(e) => (chosenFile = (e.currentTarget as HTMLSelectElement).value)}>
          {#each journals as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
      {#if mode === 'migrate'}
        <fieldset>
          <legend class="label">Opening entry</legend>
          <label class="check"><input type="radio" name="open-where" value="next" checked={where === 'next'} onchange={() => (openingWhere = 'next')} /> {nextExists ? `at the end of ${nextFile}` : `in a new file, ${nextFile}`}</label>
          <label class="check"><input type="radio" name="open-where" value="same" checked={where === 'same'} onchange={() => (openingWhere = 'same')} /> after the closing entry, in {closingFile}</label>
        </fieldset>
      {/if}
      <label class="check"><input type="checkbox" bind:checked={showCosts} /> Keep the cost of each purchase of an investment</label>
      <p class="muted xs">hledger's own command: <code>hledger {args.join(' ')}</code></p>
    </div>
  </details>
</section>

{#if yearNotOver}
  <p class="note" role="note"><mark>{named(year)} is not over yet.</mark> Anything you add to it later will contradict the closing entry, and hledger will refuse to save it until you undo the close.</p>
{/if}
{#if prior.length}
  <div class="note" role="alert">
    <p><mark>{named(year)} looks closed already:</mark></p>
    <ul>{#each prior as t (t.index)}<li>{t.date} {t.description}{#if t.source}, {t.source.file} line {t.source.startLine}{/if}</li>{/each}</ul>
    <label class="check"><input type="checkbox" bind:checked={again} /> Close it again anyway</label>
  </div>
{/if}

<section aria-labelledby="pv-h" aria-busy={loading}>
  <h2 id="pv-h">What will be added</h2>
  {#if runError}
    <ErrorPanel title="hledger could not close this year" errors={[{ kind: 'internal', message: runError }]} />
  {:else if loading && !entries.length}
    <p class="muted">Asking hledger…</p>
  {:else if nothing}
    <p class="muted">Nothing to close: every balance hledger would move is already zero.</p>
  {:else}
    <ol class="steps">
      {#if include}
        <li><p>In <a href="{href('files', include.file)}?line={include.beforeLine}">{include.file}</a>, so hledger reads the new file:</p><pre>{include.text.trim()}</pre></li>
      {/if}
      {#each placements as p, i (i)}
        <li>
          <p>{#if app.files[p.file] == null && !placements.slice(0, i).some((q) => q.file === p.file)}A new file, <strong>{p.file}</strong>:{:else}At the end of <a href={href('files', p.file)}>{p.file}</a>:{/if}</p>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <pre tabindex="0" role="region" aria-label="{p.entry.description} entry">{p.entry.text}</pre>
        </li>
      {/each}
    </ol>
  {/if}
</section>

{#if errors}<ErrorPanel title="hledger rejected the closing entries; nothing was saved" errors={errors.errors} />{/if}
<p class="finish"><button class="btn primary" type="button" disabled={!canApply} onclick={applyClose}>{busy ? 'Closing…' : `Close ${named(year)}`}</button></p>

<style>
  .intro { max-width: 40rem; padding: 4px 0 14px; }
  .setup { display: grid; gap: 14px; border-top: 1px solid var(--border-2); padding: 14px 0; max-width: 44rem; }
  .yr { max-width: 16rem; }
  .sm { font-size: var(--fs-s); }
  .xs, small { font-size: var(--fs-xs); }
  h2 { font-size: var(--fs); padding: 10px 0; border-top: 1px solid var(--border-2); }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  .mode { display: flex; gap: 12px; align-items: flex-start; padding: 11px 0; border-bottom: 1px solid var(--border); cursor: pointer; }
  .mode:first-of-type { border-top: 1px solid var(--border); }
  .mode small { display: block; font-size: var(--fs-s); color: var(--text-2); }
  .check { display: flex; gap: 12px; align-items: center; font-size: var(--fs-s); min-height: 36px; overflow-wrap: anywhere; }
  summary { cursor: pointer; font-size: var(--fs-s); font-weight: 600; min-height: 32px; }
  .where { display: grid; gap: 14px; padding: 10px 0; }
  code { overflow-wrap: anywhere; }
  .note { font-size: var(--fs-s); padding: 10px 0; border-top: 1px solid var(--border); max-width: 44rem; }
  .note ul { margin: 6px 0; padding-left: 20px; }
  .steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; font-size: var(--fs-s); }
  pre { margin: 6px 0 0; padding: 12px; max-width: 100%; overflow-x: auto; background: var(--surface-2); font-family: var(--mono); font-size: var(--fs-xs); line-height: 1.5; }
  .finish { padding: 18px 0; }
</style>

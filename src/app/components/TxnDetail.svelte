<script lang="ts">
  import type { Status } from '$lib/contracts/engine';
  import { draftFromText } from '$lib/journal/writer';
  import { withoutIds } from '$lib/bank/feed';
  import { entryMark, markAll, markOf, setMarks } from '$lib/journal/status';
  import { app, SaveError } from '../state/app.svelte';
  import { toasts } from '../state/toast.svelte';
  import { editor } from '../state/editor.svelte';
  import { href } from '../state/router.svelte';
  import { todayISO } from '../lib/amounts';
  import Sheet from './Sheet.svelte';
  import { splitDescription } from '../lib/names';
  import { formatAmount } from '$lib/engine/decimal';
  import Money from './Money.svelte';
  import Icon from './Icon.svelte';
  import Tick from './Tick.svelte';

  const t = $derived(editor.detail);
  const src = $derived(t ? app.sourceText(t, editor.detailFiles) : null);
  let showSource = $state(false);

  function duplicate() {
    if (!t || src == null) return;
    const d = draftFromText(src);
    // A copy keeps accounts, amounts and notes, but starts unmarked on today's date, without
    // balance checks (they would be wrong there), the second date, or the bank's reference:
    // that says this very entry is in the journal.
    const { date2: _d2, status: _s, ...rest } = d;
    editor.openNew({ ...rest, date: todayISO(), postings: d.postings.map(({ assertion: _a, status: _ps, comment, ...p }) => { const note = comment && withoutIds(comment).trim(); return note ? { ...p, comment: note } : p; }) });
  }
  /** Links in tags and notes (a receipt, an invoice): only web addresses are tappable. */
  const links = $derived.by(() => {
    if (!t) return [];
    const out = new Map<string, string>();
    for (const [k, v] of [...t.tags, ...t.postings.flatMap((p) => p.tags)]) if (/^https?:\/\/\S+$/i.test(v.trim())) out.set(v.trim(), k);
    // hledger ends a tag's value at a comma, so take whole addresses from the comments too.
    for (const c of [t.comment, ...t.postings.map((p) => p.comment)])
      for (const m of c.matchAll(/(?:([\w-]+):\s*)?(https?:\/\/[^\s<>"]+)/gi)) {
        const url = m[2]!.replace(/[.,;)]+$/, '');
        if (![...out.keys()].some((u) => url.startsWith(u))) out.set(url, m[1] ?? 'link');
      }
    return [...out].flatMap(([url, name]) => {
      try {
        return [{ url, name, host: new URL(url).host }];
      } catch {
        return [];
      }
    });
  });
  const mark = $derived(t ? entryMark(t, app.onStatement) : '');
  let marking = $state(false);
  /** Tick or untick one line (its place among the lines written in the file), or the whole entry. */
  async function setMark(at: number | 'all', status: Status) {
    if (!t || src == null || marking) return;
    marking = true;
    const was = t;
    try {
      const d = draftFromText(src);
      await app.editTxn(t, at === 'all' ? markAll(d, status) : setMarks(d, [at], status, app.onStatement), editor.detailFiles, `mark “${t.description}” ${status ? 'cleared' : 'not cleared'}`);
      const now = await app.findTxn(was.index, was.date);
      if (!editor.detailOpen || editor.detail !== was) return;
      if (now && now.description === was.description) editor.show(now);
      else editor.detailOpen = false;
    } catch (e) {
      toasts.show(e instanceof SaveError ? (e.errors[0]?.message ?? 'Not saved') : (e as Error).message, { tone: 'error' });
    } finally {
      marking = false;
    }
  }
  /** A line's place among those written in the file (lines added by rules aren't). */
  const writtenAt = (i: number) => t!.postings.slice(0, i).filter((p) => !p.generated).length;
  let confirming = $state(false);
  async function remove() {
    if (!t) return;
    try {
      await app.deleteTxn(t, editor.detailFiles);
      editor.detailOpen = false;
    } catch (e) {
      toasts.show(e instanceof SaveError ? e.errors[0]?.message ?? 'Delete failed' : (e as Error).message, { tone: 'error' });
    } finally {
      confirming = false;
    }
  }
</script>

<Sheet bind:open={editor.detailOpen} title={t ? splitDescription(t.description).payee || '(no description)' : ''} onclose={() => { showSource = false; confirming = false; }}>
  {#if t}
    {@const note = splitDescription(t.description).note}
    <p class="meta">
      <span class="num">{new Date(t.date + 'T00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}{t.date2 ? ` (second date ${t.date2})` : ''}</span>
      {#if mark === '!'}<mark>Pending</mark>{:else}<span class="muted">{mark === '*' ? 'Cleared' : mark === 'part' ? 'Partly cleared' : 'Not cleared'}</span>{/if}
      {#if t.source && mark !== '*'}<button class="link all" type="button" disabled={marking || app.readOnly} onclick={() => setMark('all', '*')}>Mark cleared</button>{/if}
      {#if t.code}<span class="muted">Code {t.code}</span>{/if}
    </p>
    {#if note}<p>{note}</p>{/if}
    <ul class="postings">
      {#each t.postings as p, i (i)}
        <li>
          <a href={href('account', p.account)} onclick={() => (editor.detailOpen = false)}>{p.type === 'virtual' ? `(${p.account})` : p.type === 'balanced-virtual' ? `[${p.account}]` : p.account}</a>
          <span class="amt"><Money value={p.amount} /></span>
          {#if t.source}{#if p.generated}<span></span>{:else}
            {@const m = markOf(t.status, p.status)}
            <span class="mk"><Tick mark={m} label={p.account} disabled={marking || app.readOnly} onclick={() => setMark(writtenAt(i), m === '*' ? '' : '*')} /></span>
          {/if}{/if}
          {#each p.amount.filter((a) => a.cost) as a, k (k)}<span class="sub">{a.cost!.kind === 'total' ? 'for' : 'at'} {formatAmount(a.cost!.amount)}{a.cost!.kind === 'total' ? '' : ' each'}</span>{/each}
          {#if p.assertion}<span class="sub">balance must be {formatAmount(p.assertion.amount)}</span>{/if}
          {#if p.comment.trim()}<span class="sub">{p.comment.trim()}</span>{/if}
          {#if p.generated}<span class="sub">added by an automatic rule</span>{/if}
        </li>
      {/each}
    </ul>
    {#if t.comment.trim()}<p class="comment">{t.comment.trim()}</p>{/if}
    {#each links as l (l.url)}
      <p><a class="btn small" href={l.url} target="_blank" rel="noopener noreferrer">Open {l.name === 'link' ? 'link' : l.name} <span class="muted">{l.host}</span></a></p>
    {/each}
    {#if t.source}
      <p class="loc">
        <a href="{href('files', t.source.file)}?line={t.source.startLine}" onclick={() => (editor.detailOpen = false)}>{t.source.file}, line {t.source.startLine}</a>
        <button class="link" type="button" onclick={() => (showSource = !showSource)}>{showSource ? 'Hide text' : 'Show text'}</button>
      </p>
      {#if showSource && src != null}<pre class="src">{src}</pre>{/if}
    {:else}
      <p class="muted small">Worked out by hledger from a recurring rule; it isn't written in any file.</p>
    {/if}
  {/if}
  {#snippet footer()}
    {#if t?.source}
      {#if confirming}
        <span class="ask">Delete this transaction?</span>
        <button class="btn" type="button" onclick={() => (confirming = false)}>Keep</button>
        <button class="btn danger" type="button" onclick={remove}>Delete</button>
      {:else}
        <button class="icon-btn" type="button" onclick={() => (confirming = true)} disabled={app.readOnly} aria-label="Delete transaction"><Icon name="trash" size={18} /></button>
        <span class="gap"></span>
        <button class="btn" type="button" onclick={() => editor.openEdit(t, true)} disabled={app.readOnly}>Edit text</button>
        <button class="btn" type="button" onclick={duplicate} disabled={app.readOnly}>Duplicate</button>
        <button class="btn primary" type="button" onclick={() => editor.openEdit(t)} disabled={app.readOnly}>Edit</button>
      {/if}
    {/if}
  {/snippet}
</Sheet>

<style>
  .meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: var(--fs-s); }
  .postings { list-style: none; margin: 0; padding: 0; border-top: 1.5px solid var(--rule); }
  .all { padding: 0; font-size: inherit; }
  .mk { margin: -11px 0; }
  li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 1px 8px; padding: 9px 0; border-bottom: 1px solid var(--border); }
  li a { overflow-wrap: anywhere; }
  .sub { grid-column: 1 / -1; font-size: var(--fs-xs); color: var(--text-3); overflow-wrap: anywhere; }
  .comment { white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-s); color: var(--text-2); }
  .loc { display: flex; flex-wrap: wrap; gap: 0 16px; align-items: center; font-size: var(--fs-s); color: var(--text-3); overflow-wrap: anywhere; }
  .src { margin: 0; padding: 12px; background: var(--surface-2); border-radius: var(--radius); overflow-x: auto; font-size: var(--fs-s); }
  .ask { flex: 1; font-size: var(--fs-s); }
  .gap { flex: 1; }
</style>

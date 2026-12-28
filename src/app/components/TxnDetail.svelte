<script lang="ts">
  import type { MixedAmount } from '$lib/contracts/amount';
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
  import { formatAmount, isNegative } from '$lib/engine/decimal';
  import Money from './Money.svelte';
  import Icon from './Icon.svelte';
  import Tick from './Tick.svelte';
  import Symbol from './Symbol.svelte';
  import { headline } from '../lib/headline';
  import { longDay } from '../lib/periods';
  import { narrowed } from '../lib/text';

  const t = $derived(editor.detail);
  const src = $derived(t ? app.sourceText(t, editor.detailFiles) : null);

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
  const h = $derived(t ? headline(t, app.isMoney, (n) => app.short(n)) : null);
  const sym = $derived(!h ? null : h.kind === 'in' ? { icon: 'arrow-in', letter: '', hue: 'in' as const } : h.kind === 'move' ? { icon: 'swap', letter: '', hue: 'grey' as const } : app.symbol(h.about));
  /** What a line of the entry is, in plain words. */
  function role(account: string, amount: MixedAmount): string {
    const out = amount.length > 0 && amount.every((a) => isNegative(a.quantity));
    if (h?.kind === 'move' && t!.postings.every((p) => app.isMoney(p.account))) return out ? 'From' : 'To';
    if (app.isMoney(account)) return out ? 'Paid with' : 'Paid into';
    return app.typeOf(account) === 'R' ? 'Where from' : app.typeOf(account) === 'X' ? 'What for' : out ? 'From' : 'To';
  }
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

<Sheet bind:open={editor.detailOpen} dock title={t ? splitDescription(t.description).payee || '(no description)' : ''} onclose={() => (confirming = false)}>
  {#snippet lead()}{#if sym}<Symbol {sym} size={44} />{/if}{/snippet}
  {#if t && h}
    {@const note = splitDescription(t.description).note}
    <div>
      <p class="muted when">{longDay(t.date)}{t.date2 ? ` (second date ${t.date2})` : ''}</p>
      <p class="big {h.kind}"><Money value={h.amount} signed={h.kind === 'in'} /></p>
    </div>
    <ul class="postings">
      {#each t.postings as p, i (i)}
        <li>
          <span class="role">{role(p.account, p.amount)}</span>
          <a class:nm={p.type === 'regular'} href={href('account', p.account)} title={p.account} onclick={() => (editor.detailOpen = false)}>{p.type === 'virtual' ? `(${app.short(p.account)})` : p.type === 'balanced-virtual' ? `[${app.short(p.account)}]` : app.short(p.account)}</a>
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
      {#if note}<li><span class="role">Note</span><span class="rest">{note}</span></li>{/if}
      {#if t.code}<li><span class="role">Code</span><span class="rest">{t.code}</span></li>{/if}
      <li><span class="role">Status</span><span class="rest">{#if mark === '!'}<mark>Pending</mark>{:else}{mark === '*' ? 'Cleared' : mark === 'part' ? 'Partly cleared' : 'Not cleared'}{/if}{#if t.source && mark !== '*'}<button class="link all" type="button" disabled={marking || app.readOnly} onclick={() => setMark('all', '*')}>Mark cleared</button>{/if}</span></li>
    </ul>
    {#if t.comment.trim()}<p class="comment">{t.comment.trim()}</p>{/if}
    {#each links as l (l.url)}
      <p><a class="btn small" href={l.url} target="_blank" rel="noopener noreferrer">Open {l.name === 'link' ? 'link' : l.name} <span class="muted">{l.host}</span></a></p>
    {/each}
    {#if t.source}
      <div>
        <p class="loc">
          <span>In <a href="{href('files', t.source.file)}?line={t.source.startLine}" onclick={() => (editor.detailOpen = false)}>{t.source.file}, line {t.source.startLine}</a></span>
          <button class="link" type="button" onclick={() => editor.openEdit(t, true)} disabled={app.readOnly}>Edit as text</button>
        </p>
        {#if src != null}<pre class="src">{narrowed(src)}</pre>{/if}
      </div>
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
        <button class="btn grow" type="button" onclick={duplicate} disabled={app.readOnly}>Duplicate</button>
        <button class="btn primary grow" type="button" onclick={() => editor.openEdit(t)} disabled={app.readOnly}>Edit</button>
      {/if}
    {/if}
  {/snippet}
</Sheet>

<style>
  .when { font-size: var(--fs-s); }
  .big { font-size: 2.4rem; font-weight: 600; line-height: 1.15; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .big :global(.money) { text-align: left; }
  .big.in { color: var(--pos); }
  .postings { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  .all { padding: 0; margin-left: 12px; }
  .mk { margin: -11px 0; align-self: center; }
  li { display: grid; grid-template-columns: 5.2rem minmax(0, 1fr) auto auto; gap: 1px 8px; padding: 10px 0; border-bottom: 1px solid var(--border); align-items: baseline; }
  .role { font-size: var(--fs-s); color: var(--text-3); }
  .rest { grid-column: 2 / -1; overflow-wrap: anywhere; }
  li a { overflow-wrap: anywhere; font-weight: 600; justify-self: start; text-decoration: none; }
  li a:hover { text-decoration: underline; }
  .sub { grid-column: 2 / -1; font-size: var(--fs-s); color: var(--text-3); overflow-wrap: anywhere; }
  .comment { white-space: pre-wrap; overflow-wrap: anywhere; font-size: var(--fs-s); color: var(--text-2); }
  .loc { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 16px; align-items: center; font-size: var(--fs-s); color: var(--text-3); overflow-wrap: anywhere; }
  .src { margin: 4px 0 0; padding: 12px; background: var(--page); border-radius: var(--radius); overflow-x: auto; font-size: var(--fs-xs); line-height: 1.55; }
  .ask { flex: 1; font-size: var(--fs-s); }
  .grow { flex: 1; min-height: 48px; }
</style>

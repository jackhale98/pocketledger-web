<script lang="ts">
  // "Anything containing CORNER CAFE goes to Coffee": rules worth keeping, from the categories just chosen and from
  // past entries. Making them only changes the rules' text; hledger then reads the bank's entries again with it.
  import type { CsvPreview } from '$lib/contracts/engine';
  import { addCategoryRule } from '$lib/journal/csv-rules';
  import { covers, pastIdeas, ruleIdeas, type RuleIdea } from '$lib/learn/rules';
  import { app } from '../state/app.svelte';
  import { learned } from '../state/learned.svelte';
  import { bankOf, categoryOf, isUnknown, type Chosen } from '../lib/imported';

  let {
    preview,
    chosen,
    rules,
    file,
    field = '',
    onrules,
  }: {
    preview: CsvPreview;
    chosen: Chosen;
    /** The rules' text now, */
    rules: string;
    /** and the file it is kept in. */
    file: string;
    /** Look only in this column. */
    field?: string;
    onrules: (made: { pattern: string; posting: number; account: string }[]) => void;
  } = $props();

  const lines = $derived(
    preview.txns.flatMap((t, i) => {
      const at = categoryOf(t);
      if (at < 0) return [];
      const read = t.postings[at]!.account;
      const own = chosen[i];
      if (Array.isArray(own)) return [];
      return [{ text: t.description, posting: at + 1, read, own: own && own !== read ? own : null }];
    }),
  );
  const accounts = $derived(new Set(preview.txns.map((t) => t.postings[bankOf(t)]?.account ?? '')));
  const fresh = $derived(
    ruleIdeas(
      lines.flatMap((l) => (l.own ? [{ text: l.text, category: l.own }] : [])),
      lines.flatMap((l) => (!l.own && !isUnknown(l.read) ? [{ text: l.text, category: l.read }] : [])),
      learned.examples,
    ),
  );
  let looking = $state(false);
  const older = $derived.by(() => {
    if (!looking) return [];
    const covered = covers(rules);
    const now = fresh.map((r) => r.pattern.toLowerCase());
    return pastIdeas(learned.examples.filter((e) => accounts.has(e.account)), (text) => covered(text) || now.some((p) => text.toLowerCase().includes(p)));
  });

  const key = (r: RuleIdea) => `${r.pattern}\n${r.category}`;
  let asked = $state<Record<string, boolean>>({});
  /** Seen once is not a habit: such a rule is there to tick, not ticked. Nor are ones for entries that aren't here. */
  const on = (r: RuleIdea) => asked[key(r)] ?? (r.here > 0 && r.here + r.before > 1);
  const ticked = $derived([...fresh, ...older].filter(on));
  const posting = (r: RuleIdea) => lines.find((l) => l.text.toLowerCase().includes(r.pattern.toLowerCase()))?.posting ?? lines[0]?.posting ?? 2;
  const text = $derived(ticked.reduce((t, r) => addCategoryRule(t, r.pattern, posting(r), r.category, field), '').trim());
  let asText = $state(false);
  let made = $state(0);
  function make() {
    made += ticked.length;
    onrules(ticked.map((r) => ({ pattern: r.pattern, posting: posting(r), account: r.category })));
    looking = asText = false;
  }
  const seen = (r: RuleIdea) => [r.here && `${r.here} here`, r.before && `${r.before}${r.of > r.before ? ` of ${r.of}` : ''} before`].filter(Boolean).join(', ');
</script>

{#snippet list(ideas: RuleIdea[])}
  <ul>
    {#each ideas as r (key(r))}
      <li><label><input type="checkbox" checked={on(r)} onchange={(e) => (asked = { ...asked, [key(r)]: e.currentTarget.checked })} /><span><code>{r.pattern}</code> goes to <strong>{app.label(r.category)}</strong><small class="muted">{seen(r)}</small></span></label></li>
    {/each}
  </ul>
{/snippet}

{#if learned.examples.length || fresh.length || made}
  <section aria-labelledby="rules-h">
    <h3 id="rules-h">Remember for next time</h3>
    {#if made}<p role="status">{made} rule{made === 1 ? '' : 's'} added to <code>{file}</code>. {made === 1 ? 'It is' : 'They are'} saved when you add the entries.</p>{/if}
    {#if fresh.length}
      <p class="muted">{made ? 'Not made into a rule:' : 'Rules from the categories you chose. The next entry with the same text is sorted by itself.'}</p>
      {@render list(fresh)}
    {:else if !made}<p class="muted">Choose a category for an entry, and you can make it a rule here.</p>{/if}
    {#if !looking}<p><button class="link" type="button" onclick={() => (looking = true)}>Find rules in past entries</button></p>
    {:else if older.length}
      <h4>From past entries</h4>
      <p class="muted">Names that always went to the same place, and have no rule yet.</p>
      {@render list(older)}
    {:else}<p class="muted">No others in your past entries: nothing else there always goes to one place without a rule.</p>{/if}
    {#if ticked.length}
      {#if asText}<pre>{text}</pre>{/if}
      <p class="do"><button class="btn" type="button" onclick={make} disabled={app.readOnly}>Make {ticked.length} rule{ticked.length === 1 ? '' : 's'}</button><button class="link" type="button" aria-expanded={asText} onclick={() => (asText = !asText)}>{asText ? 'Hide the text' : 'See as text'}</button></p>
    {/if}
  </section>
{/if}

<style>
  section { display: grid; gap: 10px; max-width: 46rem; margin-top: 8px; padding: 18px 0 4px; font-size: var(--fs-s); }
  h3 { font-size: var(--fs); }
  h4 { margin: 0; font-size: var(--fs-s); }
  p { margin: 0; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-top: 1px solid var(--border); }
  li:last-child { border-bottom: 1px solid var(--border); }
  label { display: flex; gap: 12px; align-items: flex-start; padding: 9px 0; cursor: pointer; }
  label span { min-width: 0; overflow-wrap: anywhere; }
  small { display: block; font-size: var(--fs-xs); }
  code { white-space: pre-wrap; }
  pre { margin: 0; padding: 12px; background: var(--surface-2); border-radius: var(--radius); overflow-x: auto; font-size: var(--fs-xs); }
  .do { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; }
</style>

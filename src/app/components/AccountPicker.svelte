<script lang="ts">
  // Every account to choose from: searchable, grouped by the part of the name before the last, with the full
  // name as it is in the journal. A name nobody uses yet can be typed in as a new account.
  import type { MixedAmount } from '$lib/contracts/amount';
  import { accountNameProblem } from '$lib/journal/rename';
  import { capital } from '../lib/names';
  import { grouped } from '../lib/quick';
  import { app } from '../state/app.svelte';
  import { settings } from '../state/settings.svelte';
  import Icon from './Icon.svelte';
  import Money from './Money.svelte';
  import Sheet from './Sheet.svelte';
  import Symbol from './Symbol.svelte';

  let {
    open = $bindable(false),
    title,
    find,
    accounts,
    others = [],
    roots,
    value,
    balances = false,
    onpick,
  }: {
    open?: boolean;
    title: string;
    find: string;
    accounts: string[];
    /** Found by searching only, unless there is nothing else to show (accounts hledger knows no type for). */
    others?: string[];
    /** Where a new one goes when just its last part is typed. */
    roots: string[];
    value: string;
    balances?: boolean;
    onpick: (account: string) => void;
  } = $props();

  let q = $state('');
  $effect(() => {
    if (open) q = '';
  });
  const words = $derived(q.trim().toLowerCase().split(/[\s:]+/).filter(Boolean));
  const has = (a: string) => words.every((w) => a.toLowerCase().includes(w));
  const groups = $derived(grouped([...accounts, ...(words.length || !accounts.length ? others : [])].filter(has)));
  const titles = $derived(groups.map((g) => g.at.split(':').pop() ?? ''));
  /** "Food", and "Food, business" when another group is called food as well. */
  const heading = (i: number) => {
    const at = groups[i]!.at.split(':');
    if (settings.v.fullNames) return groups[i]!.at;
    return capital(titles.filter((t) => t === titles[i]).length > 1 && at.length > 1 ? `${titles[i]}, ${at[at.length - 2]}` : titles[i]!);
  };
  const fresh = $derived.by(() => {
    const t = q.trim().replace(/^:+|:+$/g, '');
    if (!t) return [];
    const known = new Set([...accounts, ...others].map((a) => a.toLowerCase()));
    return (t.includes(':') ? [t] : roots.map((r) => `${r}:${t}`)).filter((a) => !known.has(a.toLowerCase()) && !accountNameProblem(a));
  });

  let held = $state.raw<Map<string, MixedAmount> | null>(null);
  $effect(() => {
    const engine = app.engine;
    if (!open || !balances || !engine || !app.revision) return;
    let on = true;
    engine
      .balance({ query: ['type:AL'] })
      .then((r) => on && (held = new Map(r.rows.map((x) => [x.account, x.amount]))))
      .catch(() => {});
    return () => (on = false);
  });
  function pick(a: string) {
    onpick(a);
    open = false;
  }
  function enter(e: KeyboardEvent) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const only = groups[0]?.accounts[0] ?? fresh[0];
    if (only) pick(only);
  }
</script>

<Sheet bind:open {title} dock paper>
  <label class="search"><Icon name="search" size={18} /><span class="sr-only">{find}</span>
    <!-- svelte-ignore a11y_autofocus -->
    <input type="search" bind:value={q} placeholder={find} autofocus={app.ready && !matchMedia('(pointer: coarse)').matches} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" onkeydown={enter} />
  </label>
  {#each groups as g, i (g.at)}
    <section>
      {#if g.at}<h3>{heading(i)}</h3>{/if}
      <ul>
        {#each g.accounts as a (a)}
          <li><button type="button" class:on={a === value} aria-pressed={a === value} onclick={() => pick(a)}>
            <Symbol sym={app.symbol(a)} size={34} />
            <span class="n"><strong>{app.label(a)}</strong>{#if !settings.v.fullNames}<small>{a}</small>{/if}</span>
            {#if held?.has(a)}<span class="muted"><Money value={held.get(a)!} /></span>{/if}
          </button></li>
        {/each}
      </ul>
    </section>
  {/each}
  {#if fresh.length}
    <ul>{#each fresh as a (a)}<li><button type="button" class="new" onclick={() => pick(a)}>Use “{a}” as a new account</button></li>{/each}</ul>
  {:else if !groups.length}<p class="muted">{words.length ? 'Nothing matches.' : `Type a name, like ${roots[0]}:something.`}</p>{/if}
</Sheet>

<style>
  .search { display: flex; align-items: center; gap: 10px; padding-left: 14px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: var(--surface); color: var(--text-3); position: sticky; top: 0; z-index: 1; }
  .search:focus-within { outline: 2px solid var(--focus); outline-offset: -1px; }
  .search input { flex: 1; min-width: 0; min-height: 46px; border: 0; outline: 0; background: none; color: var(--text); }
  .search input::-webkit-search-cancel-button { display: none; }
  h3 { font-size: var(--fs-s); padding: 0 4px 6px; }
  ul { list-style: none; margin: 0; padding: 0; border-radius: var(--r-l); background: var(--surface); overflow: hidden; }
  button { width: 100%; min-height: 54px; display: flex; align-items: center; gap: 12px; padding: 7px 14px; border: 0; background: none; text-align: left; }
  button:hover { background: var(--surface-2); }
  button:focus-visible { outline-offset: -3px; }
  .on { background: var(--sel); }
  .n { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; }
  small { font-size: var(--fs-xs); color: var(--text-3); }
  .new { color: var(--link); font-weight: 600; overflow-wrap: anywhere; }
  /* Beside the page the panel itself is white already. */
  @media (min-width: 1180px) { ul { margin-inline: -14px; } }
</style>

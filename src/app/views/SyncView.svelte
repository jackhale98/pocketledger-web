<script lang="ts">
  // Where the journal is kept besides this device, and what changed: here, and there.
  import type { FileConflict } from '$lib/contracts/storage';
  import type { Change, ShownCommit } from '$lib/git/github-workspace';
  import { app } from '../state/app.svelte';
  import { href } from '../state/router.svelte';
  import { settings } from '../state/settings.svelte';
  import { syncState, syncNow, gitCommit, gitPull, gitPush, refreshGit, resolveConflict, setByHand, checkResolution, uploadAgain, allowFolder, replaceToken, changedHere, unpushed, incoming, newest } from '../state/sync.svelte';
  import { canSignIn, signIn } from '../lib/signin';
  import ConflictPicker from '../components/ConflictPicker.svelte';
  import FileChanges from '../components/FileChanges.svelte';
  import Sheet from '../components/Sheet.svelte';

  const v = $derived(app.vault);
  let message = $state('Update journal');
  let busy = $state(false);
  let resolving = $state<FileConflict | null>(null);
  let resolvedText = $state<string | null>(null);
  let resolveOpen = $state(false);
  /** hledger's objections to the settled text. */
  let problems = $state<{ path: string; message: string }[]>([]);

  const when = (t: number | null) => (t ? new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'never');
  async function run(fn: () => Promise<unknown>) {
    busy = true;
    try {
      await fn();
    } finally {
      busy = false;
    }
  }
  // ---- what changed
  let here = $state.raw<Change[]>([]);
  let commits = $state.raw<ShownCommit[] | null>(null);
  /** Downloaded when asked for. */
  let coming = $state.raw<Awaited<ReturnType<typeof incoming>>>(null);
  let looking = $state(false);
  let lookFailed = $state('');
  $effect(() => {
    void [syncState.git, syncState.pending, app.files];
    let old = false;
    void Promise.all([changedHere(), unpushed()])
      .then(([h, c]) => {
        if (!old) [here, commits] = [h, c];
      })
      .catch(() => {}); // the status above says what is wrong
    return () => (old = true);
  });
  const behind = $derived(syncState.git?.behind ?? 0);
  // What was shown stays until there is something newer on GitHub.
  $effect(() => {
    void [syncState.git, syncState.lastSync];
    const shown = coming;
    if (shown) void newest().then((id) => id !== shown.at && coming === shown && (coming = null));
  });
  async function look() {
    looking = true;
    lookFailed = '';
    try {
      coming = await incoming();
    } catch (e) {
      lookFailed = navigator.onLine ? (e as Error).message : 'You are offline.';
    } finally {
      looking = false;
    }
  }
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  const day = (t: number) => new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  // ---- Dropbox or GitHub no longer accepts the sign-in or token
  let newToken = $state('');
  let failed = $state('');
  const where = $derived(v?.provider === 'dropbox' ? ('dropbox' as const) : ('github' as const));
  async function again() {
    failed = '';
    await signIn(where, v!.id).catch((e: Error) => (failed = e.message));
  }

  function openResolver(c: FileConflict) {
    resolving = c;
    resolvedText = null;
    problems = [];
    resolveOpen = true;
  }
  async function saveResolution(anyway = false) {
    const c = resolving;
    const text = resolvedText;
    if (!c || text == null) return;
    await run(async () => {
      problems = anyway ? [] : await checkResolution(c, text);
      if (problems.length) return;
      await resolveConflict(c, text);
      resolveOpen = false;
    });
  }
</script>

{#snippet all()}<button class="link" type="button" onclick={() => settings.set('showChanges', !settings.v.showChanges)}>{settings.v.showChanges ? 'Hide changes' : 'Show changes'}</button>{/snippet}

{#snippet history(list: ShownCommit[], files: boolean)}
  <ul class="commits">
    {#each list as c, i (i)}
      {@const [subject, ...rest] = c.message.split('\n')}
      <li>
        <p><strong>{subject}</strong><small class="muted">{c.by ? `${c.by}, ` : ''}{day(c.at)}</small></p>
        {#if rest.join('').trim()}<p class="rest">{rest.join('\n').trim()}</p>{/if}
        {#if c.merge}<p class="muted small">Joins changes from both sides.</p>{:else if files}<FileChanges files={c.files} />{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<!-- What needs an answer comes first. -->
{#if syncState.status === 'signin'}
  <div class="warnbox" role="alert">
    <strong>{v?.provider === 'dropbox' ? 'Dropbox' : 'GitHub'} needs you to sign in again. Your changes are kept here.</strong>
    {#if canSignIn(where)}<button class="btn small primary" type="button" onclick={again}>Sign in with {where === 'dropbox' ? 'Dropbox' : 'GitHub'}</button>{/if}
    {#if failed}<p class="neg small">{failed}</p>{/if}
    {#if where === 'github'}
      <form class="row" onsubmit={(e) => { e.preventDefault(); void run(() => replaceToken(newToken.trim())).then(() => (newToken = '')); }}>
        <input class="input" type="password" autocomplete="off" aria-label="New access token" placeholder="New access token" bind:value={newToken} />
        <button class="btn small" type="submit" disabled={busy || !newToken.trim()}>Use this token</button>
      </form>
    {/if}
  </div>
{/if}
{#if syncState.conflicts.length}
  <div class="warnbox" role="alert">
    <strong>Changed in two places</strong>
    <ul>{#each syncState.conflicts as c (c.path)}<li><span class="mono small">{c.path}</span> <button class="btn small" type="button" onclick={() => openResolver(c)}>Choose</button></li>{/each}</ul>
  </div>
{/if}
{#if syncState.invalid.length}
  <div class="warnbox" role="alert">
    <strong>hledger can't accept the journal as it is now, so uploads are paused.</strong>
    {#each syncState.invalid as i, k (k)}<pre>{i.path}: {i.message}</pre>{/each}
    <p class="small">This can happen when two people's changes don't fit together, such as an older purchase added after a statement balance was recorded. Correct either entry and uploads start again.</p>
  </div>
{/if}

{#if syncState.git}
  <section aria-labelledby="changes-h">
    <h2 id="changes-h">Not committed {#if here.length}{@render all()}{/if}</h2>
    {#if here.length}
      <FileChanges files={here} />
      <form class="row" onsubmit={(e) => { e.preventDefault(); void run(() => gitCommit(message)); }}>
        <label class="sr-only" for="commit-msg">Commit message</label>
        <input id="commit-msg" class="input" bind:value={message} />
        <button class="btn primary" type="submit" disabled={busy || app.readOnly || !message.trim()}>Commit</button>
      </form>
    {:else}<p class="muted">No uncommitted changes.</p>{/if}
  </section>
{/if}

<section aria-labelledby="sync-h">
  <h2 id="sync-h">{v?.remote ? (v.remote.kind === 'dropbox' ? 'Dropbox' : v.remote.transport === 'git' ? 'Repository' : 'GitHub') : v?.provider === 'fsa' ? 'Folder' : 'This device'} <span class="state">{#if syncState.status === 'syncing'}Syncing…{:else if syncState.status === 'offline'}Offline{:else if syncState.status === 'error' || syncState.status === 'gone'}<mark>Not syncing</mark>{:else if syncState.status === 'signin'}<mark>Signed out</mark>{:else if syncState.status === 'permission'}<mark>Needs permission</mark>{:else if v?.remote}Connected{/if}</span></h2>

  {#if app.isDemo}
    <p>The demo is made up and not kept anywhere. <a href="{href('settings')}?add=1">Open or create your journal</a> to keep it in Dropbox or on GitHub.</p>
  {:else if v?.provider === 'local'}
    <p>This journal lives only in this browser. Download its files from <a href={href('files')}>Files</a>, or <a href="{href('settings')}?add=1">add it again from Dropbox or GitHub</a> to have it on other devices too.</p>
  {:else if v?.provider === 'fsa'}
    <p>Changes are written to the folder you opened, and changes made there by other programs are picked up. The browser may ask for permission again after a restart.</p>
    {#if syncState.status === 'permission'}
      <button class="btn small primary" type="button" onclick={() => run(allowFolder)} disabled={busy}>Allow access to the folder</button>
    {:else}
      {#if syncState.message}<p class="neg small">{syncState.message}</p>{/if}
      <button class="btn small" type="button" onclick={() => run(syncNow)} disabled={busy || syncState.status === 'syncing'}>Check the folder now</button>
    {/if}
  {:else if syncState.git}
    {@const { ahead } = syncState.git}
    {#if syncState.message}<p class="neg">{syncState.message}</p>{/if}
    <div class="row">
      <button class="btn" type="button" onclick={() => run(() => gitPull())} disabled={busy || app.readOnly}>Pull{#if behind} <span class="num-in">{behind}</span>{/if}</button>
      <button class="btn" type="button" onclick={() => run(gitPush)} disabled={busy || app.readOnly || !ahead}>Push{#if ahead} <span class="num-in">{ahead}</span>{/if}</button>
      <button class="btn ghost" type="button" onclick={() => run(() => refreshGit(true))} disabled={busy}>Refresh</button>
    </div>
    <p class="muted">{ahead || behind ? [behind && `${count(behind, 'commit')} to pull`, ahead && `${count(ahead, 'commit')} to push`].filter(Boolean).join(', ') : `Nothing to pull or push${syncState.lastSync ? `, checked at ${when(syncState.lastSync)}` : ''}`}.</p>
    {#if behind && v?.remote?.kind === 'github' && v.remote.transport === 'api'}
      <h3>To pull {#if coming?.files.length}{@render all()}{/if}</h3>
      {#if coming}
        {@render history(coming.commits, false)}
        {#if coming.files.length}<FileChanges files={coming.files} />{:else}<p class="muted">They don't change your journal.</p>{/if}
      {:else}
        <button class="btn small" type="button" onclick={look} disabled={looking}>{looking ? 'Looking…' : 'See what is new'}</button>
        {#if lookFailed}<p class="neg small">{lookFailed}</p>{/if}
      {/if}
    {/if}
    {#if commits?.length}
      <h3>To push {@render all()}</h3>
      {@render history(commits, true)}
    {/if}
  {:else}
    {#if syncState.message}<p class="neg">{syncState.message}</p>{/if}
    {#if v?.remote && (v.remote.kind === 'dropbox' || v.remote.transport === 'rest')}
      <dl class="kv">
        <dt>Last sync</dt><dd>{when(syncState.lastSync)}</dd>
        <dt>Waiting to upload</dt><dd>{syncState.pending ? count(syncState.pending, 'file') : 'nothing'}</dd>
      </dl>
      {#if here.length}
        <h3>Not uploaded yet {@render all()}</h3>
        <FileChanges files={here} />
      {/if}
      <div class="row">
        <button class="btn" type="button" onclick={() => run(syncNow)} disabled={busy || syncState.status === 'syncing'}>Sync now</button>
        {#if syncState.status === 'gone'}<button class="btn" type="button" onclick={() => run(uploadAgain)} disabled={busy}>Put this device's files back there</button>{/if}
      </div>
    {/if}
  {/if}
</section>

{#if v?.remote}
  <section aria-labelledby="where-h">
    <h2 id="where-h">Where it is kept</h2>
    <p class="mono small where">{v.remote.kind === 'dropbox' ? `Dropbox${v.remote.folder || '/'}` : `${v.remote.url.replace(/\.git$/, '')}, branch ${v.remote.branch}`}</p>
    {#if v.remote.kind === 'github' && v.remote.transport === 'rest'}
      <p>Every change is saved to GitHub as a commit by itself. <button class="link" type="button" onclick={() => run(() => setByHand(true))} disabled={busy || app.readOnly}>Commit by hand instead</button></p>
    {:else if v.remote.kind === 'github' && v.remote.transport === 'api'}
      <p>You commit, pull and push. Commits stay on this device until you push. <button class="link" type="button" onclick={() => run(() => setByHand(false))} disabled={busy || app.readOnly}>Save every change by itself instead</button></p>
    {/if}
  </section>
{/if}

<Sheet bind:open={resolveOpen} title="Changed in two places" wide>
  {#if resolving}
    <p class="small muted">Everything else in <span class="mono">{resolving.path}</span> is already combined. Choose what to keep here.</p>
    <ConflictPicker merged={resolving.merged} mine="This device" theirs="The other version" onresult={(t) => { resolvedText = t; problems = []; }} />
    {#if problems.length}
      <div class="warnbox" role="alert">
        <strong>hledger can't accept this result yet</strong>
        {#each problems as p, i (i)}<pre>{p.message}</pre>{/each}
        <button class="btn small" type="button" onclick={() => saveResolution(true)}>Save it here anyway and fix it later</button>
        <p class="small">Nothing is uploaded until hledger accepts the journal.</p>
      </div>
    {/if}
  {/if}
  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (resolveOpen = false)}>Cancel</button>
    <button class="btn primary" type="button" disabled={resolvedText == null || busy} onclick={() => saveResolution()}>{busy ? 'Checking…' : 'Save'}</button>
  {/snippet}
</Sheet>

<style>
  section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin-bottom: 30px; max-width: 52rem; justify-items: start; }
  h2 { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: var(--fs); min-height: 42px; border-top: 1px solid var(--border-2); }
  h3 { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 8px; font-size: var(--fs); }
  p { margin: 0; }
  .state { font-weight: 400; font-size: var(--fs-s); color: var(--text-3); }
  .small, small { font-size: var(--fs-s); }
  .kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 16px; margin: 0; }
  .kv dt { color: var(--text-3); }
  .kv dd { margin: 0; }
  .where { overflow-wrap: anywhere; }
  .row { width: 100%; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .row .input { flex: 1; min-width: 160px; max-width: 28rem; }
  .num-in { display: inline-block; min-width: 1.4em; padding: 0 0.3em; background: var(--hi); color: var(--hi-text); border-radius: var(--radius); font-size: var(--fs-xs); text-align: center; }
  .commits { list-style: none; width: 100%; margin: 0; padding: 0; display: grid; gap: 16px; }
  .commits p { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 14px; overflow-wrap: anywhere; }
  .commits .rest { white-space: pre-wrap; color: var(--text-2); font-size: var(--fs-s); }
  .commits li { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .warnbox { max-width: 52rem; margin-bottom: 26px; border-left: 4px solid var(--hi); padding: 4px 0 4px 14px; display: grid; gap: 8px; justify-items: start; }
  .warnbox form { width: 100%; }
  .warnbox ul { width: 100%; list-style: none; padding: 0; margin: 0; }
  .warnbox li { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid var(--border); }
  pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--mono); font-size: var(--fs-xs); }
</style>

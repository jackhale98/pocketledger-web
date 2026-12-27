<script lang="ts">
  import type { FileConflict } from '$lib/contracts/storage';
  import { app } from '../state/app.svelte';
  import { syncState, syncNow, gitCommit, gitPull, gitPush, refreshGit, resolveConflict, setByHand, checkResolution, uploadAgain, allowFolder, replaceToken } from '../state/sync.svelte';
  import { canSignIn, signIn } from '../lib/signin';
  import ConflictPicker from './ConflictPicker.svelte';
  import Sheet from './Sheet.svelte';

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

<section aria-labelledby="sync-h">
  <h2 id="sync-h">Sync <span class="state">{#if syncState.status === 'syncing'}Syncing…{:else if syncState.status === 'offline'}Offline{:else if syncState.status === 'error' || syncState.status === 'gone'}<mark>Not syncing</mark>{:else if syncState.status === 'signin'}<mark>Signed out</mark>{:else if syncState.status === 'permission'}<mark>Needs permission</mark>{:else if v?.provider === 'dropbox' || v?.provider === 'github'}Connected{/if}</span></h2>

  {#if v?.provider === 'local'}
    <p class="muted">This journal lives only in this browser. Download files from <a href="#/files">Files</a>, or add it again from Dropbox or GitHub to sync between devices.</p>
  {:else if v?.provider === 'fsa'}
    <p class="muted">Changes are written to the folder you opened, and changes made there by other programs are picked up. The browser may ask for permission again after a restart.</p>
    {#if syncState.status === 'permission'}
      <button class="btn small primary" type="button" onclick={() => run(allowFolder)} disabled={busy}>Allow access to the folder</button>
    {:else}
      {#if syncState.message}<p class="neg small">{syncState.message}</p>{/if}
      <button class="btn small" type="button" onclick={() => run(syncNow)} disabled={busy || syncState.status === 'syncing'}>Check the folder now</button>
    {/if}
  {:else if v?.remote?.kind === 'dropbox' || (v?.remote?.kind === 'github' && v.remote.transport === 'rest')}
    <dl class="kv">
      <dt>Where</dt><dd class="mono small">{v.remote.kind === 'dropbox' ? `Dropbox${v.remote.folder || '/'}` : `${v.remote.url}, branch ${v.remote.branch}`}</dd>
      <dt>Last sync</dt><dd>{when(syncState.lastSync)}</dd>
      <dt>Waiting to upload</dt><dd>{syncState.pending === 0 ? 'nothing' : syncState.pending === 1 ? '1 file' : `${syncState.pending} files`}</dd>
    </dl>
    {#if syncState.message}<p class="neg small">{syncState.message}</p>{/if}
    <div class="row">
      <button class="btn small" type="button" onclick={() => run(syncNow)} disabled={busy || syncState.status === 'syncing'}>Sync now</button>
      {#if syncState.status === 'gone'}<button class="btn small" type="button" onclick={() => run(uploadAgain)} disabled={busy}>Put this device's files back there</button>{/if}
    </div>
    {#if v.remote.kind === 'github'}<p class="small muted">Every change is a commit of its own. <button class="link" type="button" onclick={() => run(() => setByHand(true))} disabled={busy || app.readOnly}>Commit by hand instead</button></p>{/if}
  {:else if v?.remote?.kind === 'github'}
    <dl class="kv">
      <dt>Repository</dt><dd class="mono small">{v.remote.url}, branch {v.remote.branch}</dd>
      <dt>Ahead / behind</dt><dd>{syncState.git ? `${syncState.git.ahead} / ${syncState.git.behind}` : '…'}</dd>
    </dl>
    {#if syncState.git?.changed.length}
      <ul class="changes">{#each syncState.git.changed as c (c.path)}<li><span class="badge">{c.status}</span> <span class="mono small">{c.path}</span></li>{/each}</ul>
      <div class="row">
        <label class="sr-only" for="commit-msg">Commit message</label>
        <input id="commit-msg" class="input" bind:value={message} />
        <button class="btn small primary" type="button" onclick={() => run(() => gitCommit(message))} disabled={busy || app.readOnly || !message.trim()}>Commit</button>
      </div>
    {:else}<p class="muted small">No uncommitted changes.</p>{/if}
    {#if syncState.message}<p class="neg small">{syncState.message}</p>{/if}
    <div class="row">
      <button class="btn small" type="button" onclick={() => run(() => gitPull())} disabled={busy || app.readOnly}>Pull</button>
      <button class="btn small" type="button" onclick={() => run(gitPush)} disabled={busy || app.readOnly || !syncState.git?.ahead}>Push</button>
      <button class="btn small ghost" type="button" onclick={() => run(() => refreshGit(true))} disabled={busy}>Refresh</button>
    </div>
    {#if v.remote.transport === 'api'}<p class="small muted">Commits stay on this device until you push. <button class="link" type="button" onclick={() => run(() => setByHand(false))} disabled={busy || app.readOnly}>Save every change by itself instead</button></p>{/if}
  {/if}

  {#if syncState.status === 'signin'}
    <div class="warnbox" role="alert">
      <strong>Your changes are kept here and upload once you are signed in.</strong>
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

  {#if syncState.invalid.length}
    <div class="warnbox" role="alert">
      <strong>hledger can't accept the journal as it is now, so uploads are paused.</strong>
      {#each syncState.invalid as i, k (k)}<pre>{i.path}: {i.message}</pre>{/each}
      <p class="small">This can happen when two people's changes don't fit together, such as an older purchase added after a statement balance was recorded. Correct either entry and uploads start again.</p>
    </div>
  {/if}
  {#if syncState.conflicts.length}
    <div class="warnbox" role="alert">
      <strong>Changed in two places</strong>
      <ul>{#each syncState.conflicts as c (c.path)}<li><span class="mono small">{c.path}</span> <button class="btn small" type="button" onclick={() => openResolver(c)}>Choose</button></li>{/each}</ul>
    </div>
  {/if}
</section>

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
  section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin-bottom: 26px; max-width: 44rem; justify-items: start; }
  h2 { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: var(--fs); padding-top: 8px; min-height: 42px; border-top: 1.5px solid var(--rule); }
  .state { font-weight: 400; font-size: var(--fs-s); color: var(--text-3); }
  .kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 16px; margin: 0; font-size: var(--fs-s); }
  .kv dt { color: var(--text-3); }
  .kv dd { margin: 0; overflow-wrap: anywhere; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .row .input { flex: 1; min-width: 160px; }
  .changes { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  .warnbox { width: 100%; border-left: 4px solid var(--hi); padding: 4px 0 4px 14px; display: grid; gap: 8px; justify-items: start; }
  .warnbox form { width: 100%; }
  .warnbox ul { width: 100%; list-style: none; padding: 0; margin: 0; }
  .warnbox li { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid var(--border); }
  pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--mono); font-size: var(--fs-xs); }
</style>

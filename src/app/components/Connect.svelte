<script lang="ts">
  // Connect a journal stored in Dropbox or GitHub. Creates the vault, downloads its
  // files (first sync / clone), picks the root journal, and opens it.
  import { tick, untrack } from 'svelte';
  import type { GitRemote, VaultRecord } from '$lib/contracts/storage';
  import { takeSignInResult, type OAuthTokens } from '$lib/auth';
  import { dropboxAppKey, githubApp, gitProxy } from '$lib/config';
  import { RemoteAuthError } from '$lib/contracts/storage';
  import { DropboxProvider, DropboxSession } from '$lib/dropbox';
  // Not from '$lib/git': its index brings the git library along, which only proxied repositories need.
  import { GitHubRestProvider } from '$lib/git/github-rest';
  import { installUrl, isPublic, listRepos, type GitHubRepo } from '$lib/git/github-repos';
  import { parseRepo, proxyProblem } from '$lib/git/providers';
  import { VaultSyncEngine, localTexts, saveLocal } from '$lib/sync';
  import { belongsTo } from '$lib/vault';
  import { canSignIn, signIn } from '../lib/signin';
  import { newJournalTemplate } from '../lib/template';
  import { app } from '../state/app.svelte';
  import { router } from '../state/router.svelte';
  import { beginByHand, fromClone, githubSession } from '../state/sync.svelte';
  import { toasts } from '../state/toast.svelte';
  import { findMain } from './MainFile.svelte';
  import Sheet from './Sheet.svelte';

  const PENDING = 'pl:connect-dropbox';
  const kind = $derived(router.route.query.get('connect'));
  let open = $state(false);
  let busy = $state(false);
  let error = $state('');

  let name = $state('');
  let folder = $state('/hledger');
  let repo = $state('');
  let branch = $state('main');
  let tokenText = $state('');
  let byHand = $state(false);
  /** Only GitHub lets a web page commit and push without a proxy. */
  const elsewhere = $derived(byHand && ![undefined, 'github.com'].includes(parseRepo(repo)?.host));
  let proxy = $state(gitProxy());
  let author = $state('PocketLedger');
  let email = $state('pocketledger@users.noreply.github.com');

  $effect(() => {
    open = kind === 'dropbox' || kind === 'github';
  });

  // Back from Dropbox sign-in?
  $effect(() => {
    if (kind !== 'dropbox') return;
    const result = takeSignInResult({}, null);
    let pending: { name: string; folder: string } | null = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null');
      sessionStorage.removeItem(PENDING);
    } catch {
      /* ignore */
    }
    if (result?.provider === 'dropbox' && pending) void finishDropbox(pending, result.tokens);
  });

  const store = () => {
    const s = app.getStore();
    if (!s) throw new Error('This browser does not allow local storage.');
    return s;
  };

  /** The place exists but holds no journal: offer to start one there. */
  let empty = $state(false);

  /** A connection that didn't work out leaves nothing behind. */
  async function discard(rec: VaultRecord) {
    await app.deleteVault(rec.id).catch(() => {});
  }

  /** `load`: bring the files that belong to `rec` here. `names`: what else there is. `last`: before it opens. */
  async function finalize(rec: VaultRecord, load: (rec: VaultRecord) => Promise<unknown>, names: () => Promise<string[]>, create = false, last?: (rec: VaultRecord) => Promise<VaultRecord>) {
    const read = async (main = rec.rootFile) => {
      await load({ ...rec, rootFile: main });
      return localTexts(store(), rec.id);
    };
    let { files, root } = await findMain(read, create ? async () => [] : names);
    if (!root && create) {
      root = 'main.journal';
      await saveLocal(store(), rec.id, [{ path: root, text: newJournalTemplate('$') }]);
      files = await localTexts(store(), rec.id);
    }
    if (!root) {
      empty = true;
      throw new Error('No journal was found there. Check the address and the branch or folder, or start a new journal in that place.');
    }
    rec = { ...rec, rootFile: root };
    if (last) rec = await last(rec);
    await store().putVault(rec);
    await app.refreshVaults();
    await app.openVault(rec.id);
    toasts.show(`Connected “${rec.name}” (${Object.keys(files).length} file${Object.keys(files).length === 1 ? '' : 's'})`, { tone: 'ok' });
    // Closed first: a sheet closed by the change of page would go back to Settings.
    open = false;
    await tick();
    router.go('transactions');
  }

  async function startDropbox() {
    error = '';
    if (!dropboxAppKey()) {
      error = 'Dropbox is not configured for this build (PUBLIC_DROPBOX_APP_KEY). See docs/setup-cloud-storage.md.';
      return;
    }
    sessionStorage.setItem(PENDING, JSON.stringify({ name: name.trim() || 'Dropbox', folder: folder.trim() }));
    await signIn('dropbox');
  }

  // ---- GitHub: sign in, then choose among the repositories the app was given
  const HELD = 'pl:connect-github';
  const signInOffered = canSignIn('github');
  let byToken = $state(!signInOffered);
  /** Signed in, repository not chosen yet. Kept for this tab, so that a trip to GitHub to choose repositories doesn't lose it. */
  let held = $state.raw<OAuthTokens | null>(null);
  let repos = $state.raw<GitHubRepo[] | null>(null);
  let find = $state('');
  let picked = $state.raw<GitHubRepo | null>(null);
  const shown = $derived((repos ?? []).filter((r) => r.slug.toLowerCase().includes(find.trim().toLowerCase())));

  function hold(tokens: OAuthTokens | null) {
    held = tokens;
    if (!tokens) repos = picked = null;
    try {
      if (tokens) sessionStorage.setItem(HELD, JSON.stringify(tokens));
      else sessionStorage.removeItem(HELD);
    } catch {
      /* this page only */
    }
  }
  $effect(() => {
    // Once per visit: what it finds must not set it off again.
    if (kind === 'github') untrack(resume);
  });
  function resume() {
    doubt = null;
    accepted = '';
    const back = takeSignInResult({}, null);
    if (back?.provider === 'github') hold(back.tokens);
    else {
      try {
        held = JSON.parse(sessionStorage.getItem(HELD) ?? 'null');
      } catch {
        held = null;
      }
    }
    if (held) void loadRepos();
  }
  async function loadRepos() {
    if (!held) return;
    busy = true;
    error = '';
    try {
      repos = await listRepos(held.accessToken);
    } catch (e) {
      if (e instanceof RemoteAuthError) hold(null);
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  // ---- a journal belongs in a private repository: ask before anything is fetched or kept
  /** The chosen place is public, or nobody can say (only GitHub is asked). `place`: as chosen or typed. */
  let doubt = $state.raw<{ place: string; slug: string; is: 'public' | 'unknown' } | null>(null);
  /** The place the person wants all the same. */
  let accepted = '';
  async function doubtful(place: string, url: string, how: GitRemote['transport'], token: string): Promise<boolean> {
    if (place === accepted) return false;
    const at = parseRepo(url);
    const slug = at ? `${at.owner}/${at.repo}` : place;
    let is: 'public' | 'unknown' | null = null;
    if (at?.host === 'github.com') is = (await isPublic(token, slug)) ? 'public' : null;
    else if (how === 'git') is = 'unknown'; // without a proxy, other hosts are refused further on
    if (is && doubt?.place === place) error = `GitHub still says that ${slug} is public.`;
    doubt = is && { place, slug, is };
    return !!is;
  }
  function useAnyway() {
    accepted = doubt!.place;
    void connectGitHub();
  }
  const focus = (el: HTMLElement) => el.focus();

  function startGitHub() {
    error = '';
    signIn('github').catch((e: Error) => (error = e.message));
  }
  function pick(r: GitHubRepo) {
    picked = r;
    void connectGitHub();
  }
  function leave() {
    hold(null);
    byToken = !signInOffered;
    empty = false;
    doubt = null;
    accepted = '';
    error = '';
    router.go('settings');
  }

  let retryDropbox = $state.raw<(() => void) | null>(null);
  async function finishDropbox(pending: { name: string; folder: string }, tokens: Parameters<DropboxSession['save']>[0], create = false) {
    busy = true;
    error = '';
    empty = false;
    let made: VaultRecord | null = null;
    try {
      const rec: VaultRecord = {
        id: crypto.randomUUID(),
        name: pending.name,
        provider: 'dropbox',
        rootFile: 'main.journal',
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
        remote: { kind: 'dropbox', folder: pending.folder },
      };
      await store().putVault(rec);
      made = rec;
      await new DropboxSession({ store: store(), vaultId: rec.id, appKey: dropboxAppKey() ?? '' }).save(tokens);
      const provider = DropboxProvider.forVault(rec, store(), { appKey: dropboxAppKey() ?? '' });
      const engine = new VaultSyncEngine({ store: store() });
      await finalize(rec, (r) => engine.sync(r, provider), async () => (await provider.list()).map((f) => f.path), create);
    } catch (e) {
      if (made) await discard(made);
      error = (e as Error).message;
      retryDropbox = empty ? () => void finishDropbox(pending, tokens, true) : null;
      open = true;
    } finally {
      busy = false;
    }
  }

  async function connectGitHub(create = false) {
    busy = true;
    error = '';
    empty = false;
    let made: VaultRecord | null = null;
    const chosen = held ? picked : null;
    const place = chosen?.slug ?? repo.trim();
    try {
      const at = parseRepo(place);
      if (!at) throw new Error(`“${place}” is not the address of a repository. It looks like https://github.com/you/finances.`);
      const url = at.url;
      const how = chosen || !byHand ? 'rest' : at.host === 'github.com' ? 'api' : 'git';
      const problem = how === 'git' ? proxyProblem(proxy) : null;
      if (problem) throw new Error(problem);
      if (await doubtful(place, url, how, chosen && held ? held.accessToken : tokenText.trim())) return;
      const rec: VaultRecord = {
        id: crypto.randomUUID(),
        name: (chosen ? chosen.name : name.trim()) || at.repo,
        provider: 'github',
        rootFile: 'main.journal',
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
        remote: {
          kind: 'github',
          url,
          branch: chosen?.branch ?? (branch.trim() || 'main'),
          proxy: how === 'git' ? proxy.trim() : '',
          author: { name: author.trim(), email: email.trim() },
          transport: how === 'git' ? 'git' : 'rest',
        },
      };
      await store().putVault(rec);
      made = rec;
      const session = githubSession(rec.id);
      if (chosen && held) await session.save(held);
      else await session.savePersonalToken(tokenText.trim());
      if (how !== 'git') {
        const engine = new VaultSyncEngine({ store: store() });
        const provider = GitHubRestProvider.fromRemote(rec.remote as never, session.token);
        // By hand starts from the same download.
        const last = async (r: VaultRecord): Promise<VaultRecord> => {
          await beginByHand(r);
          return { ...r, remote: { ...(r.remote as GitRemote), transport: how } };
        };
        await finalize(rec, (r) => engine.sync(r, provider), async () => (await provider.list()).map((f) => f.path), create, how === 'api' ? last : undefined);
      } else {
        const { openGitWorkspace } = await import('$lib/git/browser');
        let now = rec;
        const ws = openGitWorkspace(rec, () => session.token(), { include: (p) => belongsTo(now)(p) });
        await ws.clone();
        const load = async (r: VaultRecord) => {
          now = r;
          await store().putFiles(fromClone(rec.id, await ws.readFiles()));
        };
        await finalize(rec, load, () => ws.names(), create);
      }
      tokenText = '';
      // The journal has the tokens now. A refresh token works once, so nothing else may keep them.
      hold(null);
    } catch (e) {
      if (made) await discard(made);
      else if (chosen && e instanceof RemoteAuthError) hold(null); // the sign-in ran out while choosing
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<Sheet bind:open title={kind === 'github' ? 'Connect GitHub' : 'Connect Dropbox'} onclose={leave}>
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if empty && !busy && (kind === 'github' || retryDropbox)}
    <p><button class="btn small" type="button" onclick={() => (kind === 'github' ? void connectGitHub(true) : retryDropbox?.())}>Start a new journal there</button></p>
  {/if}
  {#if kind === 'github' && doubt}
    {#if doubt.is === 'public'}
      <h3 tabindex="-1" use:focus>{doubt.slug} is public</h3>
      <p>Anyone on the internet can read what is kept there, older versions included: your accounts, amounts, names and notes.</p>
      <p>If it is yours, <a href="https://github.com/{doubt.slug}/settings" target="_blank" rel="noreferrer">make it private on GitHub</a>, then check again.</p>
    {:else}
      <h3 tabindex="-1" use:focus>Is {doubt.slug} private?</h3>
      <p>PocketLedger can only check this on GitHub. In a public repository, anyone on the internet can read your accounts, amounts, names and notes.</p>
    {/if}
    <p><button class="btn small danger" type="button" onclick={useAnyway} disabled={busy}>{doubt.is === 'public' ? 'Use it although it is public' : 'It is private, connect'}</button></p>
  {:else if kind === 'dropbox'}
    <form class="form" onsubmit={(e) => { e.preventDefault(); void startDropbox(); }}>
      <label class="field"><span>Name</span><input class="input" bind:value={name} placeholder="Finances" /></label>
      <label class="field"><span>Folder in Dropbox</span><input class="input mono" bind:value={folder} placeholder="/hledger" /></label>
      <p class="muted small">You'll sign in on dropbox.com. The access token stays in this browser. PocketLedger syncs journal, rules, CSV, price and time files in that folder.</p>
    </form>
  {:else if !byToken && !held}
    <p>You choose on GitHub which repositories PocketLedger may use. It can't see any others.</p>
    <p class="muted small">Signing in goes through a small helper run by this site, which keeps nothing. Your journal goes straight between this browser and GitHub.</p>
    <p><button class="link" type="button" onclick={() => (byToken = true)}>Use an access token instead</button></p>
  {:else if !byToken}
    {#if !repos}
      {#if busy}<p class="muted" role="status">Looking for your repositories…</p>{/if}
    {:else if !repos.length}
      <p>PocketLedger hasn't been given a repository yet. Choose the one for your journal on GitHub, then come back here.</p>
      <p class="muted small">None yet? <a href="https://github.com/new?name=finances&visibility=private" target="_blank" rel="noreferrer">Create a private one</a> first. If someone shares their journal with you, accept their invitation on GitHub, then check again.</p>
    {:else}
      <p id="repos-h">Which repository is your journal in?</p>
      {#if repos.length > 8}<input class="input" type="search" aria-label="Find a repository" placeholder="Find" bind:value={find} />{/if}
      <ul class="repos" aria-labelledby="repos-h">
        {#each shown as r (r.slug)}
          <li><button type="button" onclick={() => pick(r)} disabled={busy || !r.canWrite}>
            <strong>{r.name}</strong>
            <small class="muted">{r.slug.split('/')[0]}{r.canWrite ? '' : ', which you can only look at'}{#if !r.private}, <mark>public: anyone can read it</mark>{/if}{busy && picked === r ? ', downloading…' : ''}</small>
          </button></li>
        {/each}
      </ul>
    {/if}
    {#if repos || error}
      <p class="row">
        {#if githubApp()}<a class={repos?.length ? 'link' : 'btn small primary'} href={installUrl(githubApp()!)}>Choose repositories on GitHub</a>{/if}
        <button class={repos?.length ? 'link' : 'btn small'} type="button" onclick={loadRepos} disabled={busy}>Check again</button>
      </p>
    {/if}
  {:else}
    <form class="form" onsubmit={(e) => { e.preventDefault(); void connectGitHub(); }}>
      <label class="field"><span>Repository address</span><input class="input mono" bind:value={repo} placeholder="https://github.com/you/finances" autocapitalize="off" autocomplete="off" spellcheck="false" aria-describedby="repo-hint" required /></label>
      <p id="repo-hint" class="muted small hint">Copy it from your browser while the repository is open on GitHub. <code>you/finances</code> works too.</p>
      <div class="two">
        <label class="field"><span>Branch</span><input class="input mono" bind:value={branch} /></label>
        <label class="field"><span>Name in PocketLedger</span><input class="input" bind:value={name} placeholder="The repository's name" /></label>
      </div>
      <label class="field"><span>Personal access token</span><input class="input mono" type="password" autocomplete="off" bind:value={tokenText} required /></label>
      <p class="muted small">A fine-grained token with <strong>Contents: read and write</strong> on this repository. It is stored only in this browser.</p>
      <fieldset class="field">
        <legend class="label">How to sync</legend>
        <label class="radio"><input type="radio" bind:group={byHand} value={false} /> <span><strong>Automatic</strong>. Every change is saved to GitHub as a commit by itself.</span></label>
        <label class="radio"><input type="radio" bind:group={byHand} value={true} /> <span><strong>By hand</strong>. You commit, pull and push.</span></label>
      </fieldset>
      {#if elsewhere}
        <label class="field"><span>CORS proxy</span><input class="input mono" bind:value={proxy} placeholder="https://" /></label>
        <p class="muted small">Only GitHub can be reached without one. It sees your token and your journal, so use only one that is yours.</p>
        {#if !gitProxy()}<p class="warn small">This site has none. Deploy the worker in <code>worker/</code> and enter its address. The site must allow it too (PUBLIC_CSP_CONNECT_EXTRA).</p>{/if}
        <div class="two">
          <label class="field"><span>Commit author</span><input class="input" bind:value={author} /></label>
          <label class="field"><span>Email</span><input class="input" bind:value={email} /></label>
        </div>
      {/if}
    </form>
  {/if}
  {#snippet footer()}
    {#if !(kind === 'github' && doubt)}<button class="btn" type="button" onclick={leave}>Cancel</button>{/if}
    {#if kind === 'github' && doubt}
      <button class={doubt.is === 'public' ? 'btn' : 'btn primary'} type="button" onclick={() => ((doubt = null), (error = ''))} disabled={busy}>Choose another</button>
      {#if doubt.is === 'public'}<button class="btn primary" type="button" onclick={() => connectGitHub()} disabled={busy}>{busy ? 'Checking…' : 'Check again'}</button>{/if}
    {:else if kind === 'dropbox'}
      <button class="btn primary" type="button" onclick={startDropbox} disabled={busy}>{busy ? 'Downloading…' : 'Sign in with Dropbox'}</button>
    {:else if !byToken}
      {#if !held}<button class="btn primary" type="button" onclick={startGitHub}>Sign in with GitHub</button>{/if}
    {:else}
      <button class="btn primary" type="button" onclick={() => connectGitHub()} disabled={busy || !repo.trim() || !tokenText.trim()}>{busy ? 'Downloading…' : 'Connect'}</button>
    {/if}
  {/snippet}
</Sheet>

<style>
  .form { display: grid; gap: 12px; }
  .hint { margin-top: -6px; }
  h3 { font-size: var(--fs-l); overflow-wrap: anywhere; outline: none; }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: 10px; }
  fieldset { border: 0; padding: 0; margin: 0; }
  .radio { display: flex; gap: 10px; align-items: flex-start; font-size: var(--fs-s); padding: 6px 0; }
  .radio input { margin-top: 1px; }
  .small, small { font-size: var(--fs-xs); }
  .row { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; }
  .repos { list-style: none; margin: 0 0 12px; padding: 0; border-top: 1px solid var(--border); }
  .repos button { width: 100%; display: grid; padding: 11px 0; border: 0; border-bottom: 1px solid var(--border); background: none; text-align: left; overflow-wrap: anywhere; }
  .repos button:not(:disabled):hover strong { text-decoration: underline; }
  .repos button:disabled strong { color: var(--text-3); }
  .err { border-left: 4px solid var(--neg); padding: 2px 0 2px 14px; color: var(--neg); font-size: var(--fs-s); }
  .warn { color: var(--warn); }
  code { font-family: var(--mono); }
</style>

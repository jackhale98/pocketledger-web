<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import { app } from './state/app.svelte';
  import { router, href } from './state/router.svelte';
  import { editor } from './state/editor.svelte';
  import { settings } from './state/settings.svelte';
  import { ui } from './state/ui.svelte';
  import Icon from './components/Icon.svelte';
  import Toasts from './components/Toasts.svelte';
  import ErrorPanel from './components/ErrorPanel.svelte';
  import MainFile from './components/MainFile.svelte';
  import MissingFiles from './components/MissingFiles.svelte';
  import SyncNote from './components/SyncNote.svelte';
  import TxnEditor from './components/TxnEditor.svelte';
  import TxnDetail from './components/TxnDetail.svelte';
  import VaultSwitcher from './components/VaultSwitcher.svelte';
  import HomeView from './views/HomeView.svelte';
  import TransactionsView from './views/TransactionsView.svelte';
  import AccountsView from './views/AccountsView.svelte';
  import RegisterView from './views/RegisterView.svelte';
  import BudgetView from './views/BudgetView.svelte';
  import MoreView from './views/MoreView.svelte';
  import { startPwa } from '$lib/pwa/register';
  import { startSync, syncState, allowFolder } from './state/sync.svelte';
  import { bank, startBank } from './state/bank.svelte';

  /** The pages people use every day; Reports has no room in the phone's bar and is reached from Home there. */
  const NAV = [
    { view: 'home', label: 'Home', icon: 'home' },
    { view: 'transactions', label: 'Transactions', icon: 'list' },
    { view: 'budget', label: 'Budget', icon: 'target' },
    { view: 'accounts', label: 'Accounts', icon: 'wallet' },
    { view: 'reports', label: 'Reports', icon: 'trend' },
  ] as const;
  const UPKEEP = [
    { view: 'import', label: 'Import', icon: 'upload' },
    { view: 'reconcile', label: 'Reconcile', icon: 'check' },
    { view: 'recurring', label: 'Recurring', icon: 'repeat' },
    { view: 'more', label: 'Journal and tools', icon: 'book' },
  ] as const;
  const TITLES: Record<string, string> = {
    ...Object.fromEntries([...NAV, ...UPKEEP].map((n) => [n.view, n.label])),
    recurring: 'Recurring', statements: 'Statements', close: 'Close year', files: 'Files', check: 'Check', console: 'Console', sync: 'Sync', settings: 'Settings', more: 'More',
  };
  const REPORTS: Record<string, string> = { table: 'Table', account: 'One account', investments: 'Investments', forecast: 'Forecast', prices: 'Prices', stats: 'Statistics' };
  const TOOLS = ['files', 'check', 'console', 'close'];

  const view = $derived(router.route.view);
  /** A page inside another: the way back. */
  const parent = $derived(view === 'account' ? 'accounts' : view === 'statements' || (view === 'reports' && !!REPORTS[router.route.param]) ? 'reports' : TOOLS.includes(view) ? 'more' : '');
  /** On a phone these are inside another page too; the sidebar shows them on their own. */
  const phoneParent = $derived(view === 'reports' ? 'home' : ['import', 'reconcile', 'recurring', 'sync', 'settings'].includes(view) ? 'more' : '');
  const title = $derived(view === 'account' ? app.label(router.route.param) : ((view === 'reports' && REPORTS[router.route.param]) || TITLES[view] || 'Home'));
  const current = (v: string) => (view === v || (v === 'accounts' && view === 'account') || (v === 'reports' && view === 'statements') || (v === 'more' && TOOLS.includes(view)) || (v === 'home' && !TITLES[view] && view !== 'account') ? 'page' : undefined);
  /** These pages draw their own panels; every other page is one. */
  const open = $derived(['home', 'transactions', 'accounts', 'account', 'budget', 'more'].includes(view) || !TITLES[view]);
  /** A form or an entry is open beside the page. */
  const beside = $derived(ui.dock && (editor.open || editor.detailOpen));
  /** The journal is kept somewhere else too, so the way to Sync is on every page. */
  const synced = $derived(!!app.vault?.remote || syncState.stuck);

  function search() {
    router.go('transactions');
    ui.searchOpen = true;
    setTimeout(() => document.getElementById('txn-search')?.focus(), 30);
  }
  // What the cover over a starting app says (src/pages/app.astro).
  $effect(() => {
    const step = app.engineStatus === 'ready' ? 'Opening your journal…' : app.engineDownload === null ? 'Starting hledger…' : app.engineDownload < 100 ? `Downloading hledger: ${app.engineDownload}%` : 'Starting hledger…';
    const at = document.getElementById('pl-step');
    if (at) at.textContent = step;
    const once = document.getElementById('pl-once');
    if (once) once.hidden = app.engineDownload === null;
  });
  // A new page starts at its top, with its name announced.
  let first = true;
  $effect(() => {
    document.title = `${title} · PocketLedger`;
    void [view, router.route.param];
    if (!first) window.scrollTo(0, 0);
    first = false;
  });

  onMount(() => {
    void app.start().finally(() => document.getElementById('pl-loader')?.remove());
    startPwa();
    startSync();
    startBank();
    // Opened from the OS with .journal / .csv files (PWA file handler).
    const lq = (window as unknown as { launchQueue?: { setConsumer(f: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
    lq?.setConsumer(async ({ files }) => {
      if (!files.length) return;
      const texts: Record<string, string> = {};
      for (const h of files) texts[h.name] = await (await h.getFile()).text();
      const journals = Object.keys(texts).filter((n) => !n.endsWith('.csv'));
      if (journals.length) await app.createVault({ name: journals[0]!.replace(/\.[^.]+$/, ''), provider: 'local' }, texts).catch(() => {});
      else router.go('import');
    });
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable], dialog')) return;
      if (e.key === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        editor.openNew();
      } else if (e.key === '/') {
        e.preventDefault();
        search();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'z' && app.undoStack.length) {
        e.preventDefault();
        void app.undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

<a class="skip" href="#main" onclick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
<div class="shell">
  <aside class="sidebar ink" aria-label="Main navigation">
    <VaultSwitcher />
    <button class="btn add" type="button" onclick={() => editor.openNew()} disabled={!app.ready || app.readOnly}>
      <Icon name="plus" size={18} /> New transaction
    </button>
    <nav aria-label="Pages">
      {#each NAV as n (n.view)}{@render link(n)}{/each}
      <p class="cap" id="upkeep">Upkeep</p>
      {#each UPKEEP as n (n.view)}{@render link(n)}{/each}
      <span class="gap"></span>
      {@render link({ view: 'sync', label: 'Sync', icon: syncState.git ? 'git' : 'sync' })}
      {@render link({ view: 'settings', label: 'Settings', icon: 'settings' })}
    </nav>
    <div class="engine-foot">
      {#if app.engineStatus === 'starting'}Starting hledger…
      {:else if app.engineStatus === 'error'}hledger could not start
      {:else}hledger {__ENGINE__.hledger}, running in this browser{/if}
    </div>
  </aside>

  <div class="main-col" class:beside>
    <header class="topbar ink">
      {#if parent || phoneParent}<button class="icon-btn back" class:mobile-only={!parent} type="button" onclick={() => router.back(parent || phoneParent)} aria-label="Back"><Icon name="chevron-left" size={24} /></button>{/if}
      <h1 title={view === 'account' ? router.route.param : undefined}>{#if view === 'more'}<span class="mobile-only">{title}</span><span class="wide-only">Journal and tools</span>{:else}{title}{/if}</h1>
      <div class="top-actions">
        {#if app.loading}<span class="updating" role="status">Updating…</span>{/if}
        {#if app.undoStack.length}
          <button class="icon-btn wide-only" type="button" onclick={() => app.undo()} aria-label="Undo {app.undoStack[app.undoStack.length - 1]?.label}" title="Undo"><Icon name="undo" /></button>
        {/if}
        {#if synced}
          <a class="icon-btn mobile-only" href={href('sync')} aria-current={view === 'sync' ? 'page' : undefined} aria-label={['Sync', syncState.stuck ? 'needs a look' : syncState.waiting.join(', ')].filter(Boolean).join(': ')}>
            <Icon name={syncState.git ? 'git' : 'sync'} />{#if syncState.stuck}<span class="flag">!</span>{:else if syncState.waiting.length}<span class="flag">{parseInt(syncState.waiting[0]!)}</span>{/if}
          </a>
        {/if}
        <button class="icon-btn" type="button" onclick={search} aria-label="Search transactions" title="Search (/)"><Icon name="search" /></button>
        <button class="icon-btn" type="button" aria-pressed={settings.v.hideAmounts} onclick={() => settings.set('hideAmounts', !settings.v.hideAmounts)} aria-label={settings.v.hideAmounts ? 'Show amounts' : 'Hide amounts'} title={settings.v.hideAmounts ? 'Show amounts' : 'Hide amounts'}><Icon name={settings.v.hideAmounts ? 'eye-off' : 'eye'} /></button>
        <a class="icon-btn mobile-only" href={href('more')} aria-current={view === 'more' ? 'page' : undefined} aria-label="More"><Icon name="more" /></a>
      </div>
    </header>

    {#if app.isDemo && !['settings'].includes(view)}
      <div class="banner demo" role="status">
        <span>Demo data. Changes aren't kept.</span>
        <a href="{href('settings')}?add=1">Open or create your journal</a>
      </div>
    {/if}
    {#if app.readOnly}
      <div class="banner warn" role="status">
        <Icon name="lock" /> This vault is open for editing in another tab. This tab is read-only.
        <button class="btn small" type="button" onclick={() => window.dispatchEvent(new CustomEvent('pl:edit-here'))}>Edit here</button>
      </div>
    {/if}
    {#if syncState.status === 'permission'}
      <div class="banner warn" role="status">
        <Icon name="folder" /> The browser needs your permission to read and save this folder again.
        <button class="btn small" type="button" onclick={() => allowFolder()}>Allow access</button>
      </div>
    {:else if syncState.status === 'signin'}
      <div class="banner warn" role="status">
        <Icon name="lock" /> {app.vault?.provider === 'dropbox' ? 'Dropbox' : 'GitHub'} needs you to sign in again. Your changes are kept on this device. <a href={href('sync')}>Sign in</a>
      </div>
    {:else if syncState.status === 'gone'}
      <div class="banner err" role="alert">
        <Icon name="alert" /> The synced folder or branch is empty or missing. Your files are safe on this device. <a href={href('sync')}>What to do</a>
      </div>
    {:else if syncState.conflicts.length}
      <div class="banner err" role="alert">
        <Icon name="alert" /> The same entry was changed in two places. <a href={href('sync')}>Choose which to keep</a>
      </div>
    {:else if app.vault?.conflicted}
      <div class="banner err" role="alert">
        <Icon name="alert" /> Uploads are paused until an error in the journal is fixed. <a href={href('sync')}>See the error</a>
      </div>
    {/if}

    {#if ['home', 'transactions'].includes(view) && bank.rows.length && !app.readOnly}
      <div class="banner bank" role="status"><a href={href('import')}>{bank.rows.length} new from your bank</a></div>
    {/if}

    <main id="main" tabindex="-1">
      {#if app.engineStatus === 'error'}
        <ErrorPanel title="The hledger engine could not start" errors={[{ kind: 'internal', message: app.engineError }]} />
        <p><button class="btn" type="button" onclick={() => location.reload()}>Try again</button></p>
      {:else if app.startError}
        <ErrorPanel title="Your journal could not be opened" errors={[{ kind: 'internal', message: app.startError }]} />
        <p>This browser did not hand it over. PocketLedger has not changed or deleted anything.</p>
        <p><button class="btn" type="button" onclick={() => location.reload()}>Try again</button></p>
      {:else if app.loadErrors.length && !app.revision && !['files', 'sync', 'settings', 'more'].includes(view)}
        <MissingFiles errors={app.loadErrors} />
        <ErrorPanel title="hledger could not read this journal" errors={app.loadErrors} />
        <p class="recover">You can still fix it: edit files in <a href={href('files')}>Files</a>, or switch journals in <a href={href('settings')}>Settings</a>.</p>
      {:else}
        {#if app.loadErrors.length}
          <MissingFiles errors={app.loadErrors} />
          <ErrorPanel title="The latest change could not be read; showing the last good version" errors={app.loadErrors} compact />
        {/if}
        {#if open}
          {#if view === 'transactions'}<TransactionsView />
          {:else if view === 'accounts'}<AccountsView />
          {:else if view === 'account'}<RegisterView account={router.route.param} />
          {:else if view === 'budget'}<BudgetView />
          {:else if view === 'more'}<MoreView />
          {:else}<HomeView />{/if}
        {:else}
          <div class="panel page">
            {#if view === 'reports'}{@render later(import('./views/ReportsView.svelte'), { page: router.route.param || 'overview' })}
            {:else if view === 'recurring'}{@render later(import('./views/ReportsView.svelte'), { page: 'forecast', rulesFirst: true })}
            {:else if view === 'statements'}{@render later(import('./views/StatementsView.svelte'))}
            {:else if view === 'import'}{@render later(import('./views/ImportView.svelte'))}
            {:else if view === 'reconcile'}{@render later(import('./views/ReconcileView.svelte'))}
            {:else if view === 'close'}{@render later(import('./views/CloseYearView.svelte'))}
            {:else if view === 'console'}{@render later(import('./views/ConsoleView.svelte'))}
            {:else if view === 'check'}{@render later(import('./views/CheckView.svelte'))}
            {:else if view === 'files'}{@render later(import('./views/FilesView.svelte'))}
            {:else if view === 'sync'}{@render later(import('./views/SyncView.svelte'))}
            {:else}{@render later(import('./views/SettingsView.svelte'))}{/if}
          </div>
        {/if}
      {/if}
    </main>
  </div>

  <nav class="tabbar" aria-label="Main navigation">
    {#each NAV.slice(0, 4) as n, i (n.view)}
      {#if i === 2}
        <button class="plus" type="button" onclick={() => editor.openNew()} disabled={!app.ready || app.readOnly} aria-label="New transaction"><Icon name="plus" size={26} /></button>
      {/if}
      <a href={href(n.view)} aria-current={current(n.view)}><Icon name={n.icon} size={22} stroke={1.8} /><span>{n.label}</span></a>
    {/each}
  </nav>
</div>

{#snippet link(n: { view: string; label: string; icon: string })}
  <a href={href(n.view)} aria-current={current(n.view)}><Icon name={n.icon} size={18} stroke={1.8} /><span>{n.label}</span>{#if n.view === 'import' && bank.rows.length}<mark class="count">{bank.rows.length} new</mark>{/if}{#if n.view === 'sync'}<span class="count"><SyncNote short /></span>{/if}</a>
{/snippet}

<!-- Pages most visits don't need load when opened. -->
{#snippet later(loading: Promise<{ default: Component<any> }>, props: Record<string, unknown> = {})}
  {#await loading}<div class="skeleton" style="height:200px"></div>{:then page}<page.default {...props} />{:catch}<p>This page could not be loaded. Check your connection and open it again.</p>{/await}
{/snippet}

<TxnEditor />
<TxnDetail />
<MainFile />
<Toasts />

<style>
  .skip { position: absolute; left: -999px; top: 8px; z-index: 100; background: var(--surface); border: 1.5px solid var(--text); border-radius: var(--radius); padding: 8px 12px; }
  .skip:focus { left: 8px; }
  .shell { min-height: 100dvh; display: flex; }
  .main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .ink { background: var(--ink); color: var(--on-ink); --focus: var(--hi); }
  .ink :global(.icon-btn) { color: inherit; }
  .ink :global(.icon-btn:hover), .ink :global(.icon-btn[aria-current]) { background: var(--ink-2); }
  .topbar {
    position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 4px;
    padding: calc(6px + var(--safe-t)) 6px 4px 20px; min-height: 54px;
  }
  .topbar h1 { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .back { margin-left: -14px; }
  .top-actions { display: flex; align-items: center; }
  .top-actions a { position: relative; text-decoration: none; }
  .flag { position: absolute; bottom: 4px; right: -2px; box-shadow: 0 0 0 2px var(--ink); min-width: 17px; padding: 0 4px; background: var(--hi); color: var(--hi-text); font-size: 0.6875rem; font-weight: 600; line-height: 17px; text-align: center; border-radius: var(--r-s); }
  .updating { font-size: var(--fs-xs); margin-right: 6px; }
  main { flex: 1; padding: 14px var(--gutter) calc(var(--nav-h) + 24px + var(--safe-b)); width: 100%; max-width: 1180px; outline: none; }
  .banner { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; padding: 8px 20px; font-size: var(--fs-s); }
  .banner.demo, .banner.bank { background: var(--ink-2); color: var(--on-ink); }
  .banner a { font-weight: 600; }
  .banner.warn { background: var(--hi); color: var(--hi-text); }
  .banner.err { background: var(--neg-soft); color: var(--neg); }
  .recover { font-size: var(--fs-s); color: var(--text-2); }

  .sidebar, .wide-only { display: none; }
  .tabbar {
    position: fixed; z-index: 20; left: 0; right: 0; bottom: 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.45fr) auto minmax(0, 1.1fr) minmax(0, 1.2fr); align-items: center;
    height: calc(var(--nav-h) + var(--safe-b)); padding: 0 2px var(--safe-b); background: var(--surface); border-top: 1px solid var(--border);
  }
  .tabbar a {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; height: 100%; min-width: 0;
    color: var(--text-3); text-decoration: none; font-size: 0.75rem;
  }
  .tabbar span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 2px; }
  .tabbar a[aria-current='page'] { color: var(--text); font-weight: 600; letter-spacing: -0.02em; }
  .tabbar a[aria-current='page'] > span { background: linear-gradient(var(--hi), var(--hi)) 0 100% / 100% 0.45em no-repeat; }
  :global(:root[data-theme='dark']) .tabbar a[aria-current='page'] > span { background-size: 100% 2px; }
  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .tabbar a[aria-current='page'] > span { background-size: 100% 2px; }
  }
  .plus { justify-self: center; width: 54px; height: 54px; border: 0; border-radius: 16px; background: var(--accent); color: var(--accent-text); display: grid; place-items: center; }
  .plus:disabled { opacity: 0.45; }

  /* Up to five icons next to a title. */
  @media (max-width: 400px) {
    .top-actions > :global(.icon-btn) { width: 38px; min-width: 0; }
  }
  @media (max-width: 359px) {
    .tabbar a { font-size: 0.65rem; letter-spacing: -0.03em; }
    .topbar { padding-left: 16px; }
    .topbar h1 { font-size: var(--fs-l); }
    .top-actions > :global(.icon-btn) { width: 36px; }
  }

  @media (min-width: 960px) {
    .tabbar, .mobile-only { display: none; }
    .wide-only { display: inline-grid; }
    main { padding: 12px 28px 40px; }
    .topbar { padding: 12px 20px 8px 28px; background: var(--page); color: var(--text); --focus: inherit; }
    .topbar.ink :global(.icon-btn:hover) { background: var(--surface-3); }
    .banner { margin: 2px 28px 0; border-radius: var(--radius); padding-inline: 14px; }
    .banner.demo, .banner.bank { background: var(--surface-3); color: var(--text); }
    .page { padding: 18px 22px 24px; }
    .beside { padding-right: 420px; }
    .sidebar { display: flex; flex-direction: column; gap: 12px; position: sticky; top: 0; height: 100dvh; width: 224px; flex: none; padding: 16px 14px 14px; }
    .add { width: 100%; border: 0; background: var(--on-ink); color: #17335f; }
    .add:hover { background: #e3eaf7; }
    .sidebar nav { flex: 1; display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; }
    .gap { flex: 1; min-height: 8px; }
    .cap { font-size: var(--fs-xs); color: var(--on-ink-2); padding: 12px 10px 4px; }
    .count { margin-left: auto; font-size: var(--fs-xs); color: var(--on-ink-2); }
    .sidebar nav a { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 4px 10px; border-radius: var(--radius); color: var(--on-ink); text-decoration: none; font-size: var(--fs-s); flex: none; }
    .sidebar nav a:hover { background: var(--ink-2); }
    .sidebar nav a[aria-current='page'] { background: var(--ink-2); font-weight: 600; }
    .sidebar nav a[aria-current='page'] > :global(svg) { color: var(--hi); }
    .engine-foot { font-size: var(--fs-xs); color: var(--on-ink-2); padding: 0 10px; }
    @media (max-height: 780px) {
      /* Room for every page on a laptop. */
      .sidebar { gap: 8px; padding-block: 10px; }
      .sidebar nav a { min-height: 34px; padding-block: 2px; }
      .cap { padding-top: 8px; }
    }
  }
</style>

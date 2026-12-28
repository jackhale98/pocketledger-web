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
  import TransactionsView from './views/TransactionsView.svelte';
  import AccountsView from './views/AccountsView.svelte';
  import RegisterView from './views/RegisterView.svelte';
  import ReportsView from './views/ReportsView.svelte';
  import StatementsView from './views/StatementsView.svelte';
  import BudgetView from './views/BudgetView.svelte';
  import MoreView from './views/MoreView.svelte';
  import ReconcileView from './views/ReconcileView.svelte';
  import CloseYearView from './views/CloseYearView.svelte';
  import ConsoleView from './views/ConsoleView.svelte';
  import CheckView from './views/CheckView.svelte';
  import FilesView from './views/FilesView.svelte';
  import { startPwa } from '$lib/pwa/register';
  import { startSync, syncState, allowFolder } from './state/sync.svelte';
  import { bank, startBank } from './state/bank.svelte';

  const NAV = [
    { view: 'transactions', label: 'Transactions', icon: 'list' },
    { view: 'accounts', label: 'Accounts', icon: 'wallet' },
    { view: 'budget', label: 'Budget', icon: 'bars' },
    { view: 'reports', label: 'Reports', icon: 'trend' },
  ] as const;
  const SECONDARY = [
    { view: 'sync', label: 'Sync', icon: 'sync' },
    { view: 'statements', label: 'Statements', icon: 'scale' },
    { view: 'recurring', label: 'Recurring rules', icon: 'repeat' },
    { view: 'import', label: 'Import', icon: 'upload' },
    { view: 'reconcile', label: 'Reconcile', icon: 'check-circle' },
    { view: 'close', label: 'Close year', icon: 'calendar' },
    { view: 'files', label: 'Files', icon: 'file' },
    { view: 'check', label: 'Check', icon: 'shield' },
    { view: 'console', label: 'Console', icon: 'terminal' },
    { view: 'settings', label: 'Settings', icon: 'settings' },
  ] as const;

  const REPORTS: Record<string, string> = { table: 'Table', account: 'One account', investments: 'Investments', forecast: 'Forecast', prices: 'Prices', stats: 'Statistics' };

  const view = $derived(router.route.view);
  /** A page inside a section: it gets a way back. */
  const inner = $derived(view === 'account' || view === 'statements' || (view === 'reports' && !!REPORTS[router.route.param]));
  const moreActive = $derived(['more', ...SECONDARY.map((s) => s.view)].includes(view as never));
  const title = $derived(
    view === 'account'
      ? app.short(router.route.param)
      : view === 'reports' && REPORTS[router.route.param]
      ? REPORTS[router.route.param]!
      : ([...NAV, ...SECONDARY, { view: 'more', label: 'More' }].find((n) => n.view === view)?.label ?? 'PocketLedger'),
  );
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
  <aside class="sidebar" aria-label="Main navigation">
    <div class="brand">
      <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><rect width="32" height="32" rx="3" fill="var(--accent)" /><path d="M8 9h16M8 15h16" stroke="var(--accent-text)" stroke-width="2.4" /><path d="M8 21.5h16M8 25h16" stroke="var(--hi)" stroke-width="1.8" /></svg>
      <span>PocketLedger</span>
    </div>
    <VaultSwitcher />
    <button class="btn primary add" type="button" onclick={() => editor.openNew()} disabled={!app.ready || app.readOnly}>
      <Icon name="plus" /> New transaction
    </button>
    <nav aria-label="Pages">
      {#each NAV as n (n.view)}
        <a href={href(n.view)} aria-current={view === n.view || (n.view === 'accounts' && view === 'account') ? 'page' : undefined}><span>{n.label}</span></a>
      {/each}
      <div class="sep" role="separator"></div>
      {#each SECONDARY as n (n.view)}
        <a href={href(n.view)} aria-current={view === n.view ? 'page' : undefined}><span>{n.label}</span>{#if n.view === 'import' && bank.rows.length}<mark class="count">{bank.rows.length} new</mark>{/if}{#if n.view === 'sync'}<span class="count"><SyncNote short /></span>{/if}</a>
      {/each}
    </nav>
    <div class="engine-foot">
      {#if app.engineStatus === 'starting'}Starting hledger…
      {:else if app.engineStatus === 'error'}hledger could not start
      {:else}hledger {__ENGINE__.hledger}, running in this browser{/if}
    </div>
  </aside>

  <div class="main-col">
    <header class="topbar">
      {#if inner}<button class="icon-btn back" type="button" onclick={() => router.back(view === 'account' ? 'accounts' : 'reports')} aria-label="Back"><Icon name="chevron-left" size={24} /></button>{/if}
      <h1 title={view === 'account' ? router.route.param : undefined}>{title}</h1>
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
        <a class="icon-btn mobile-only" href={href('more')} aria-current={moreActive ? 'page' : undefined} aria-label="More"><Icon name="more" /></a>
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

    {#if view === 'transactions' && bank.rows.length && !app.readOnly}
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
        {#if view === 'transactions'}<TransactionsView />
        {:else if view === 'accounts'}<AccountsView />
        {:else if view === 'account'}<RegisterView account={router.route.param} />
        {:else if view === 'reports'}<ReportsView page={router.route.param || 'overview'} />
        {:else if view === 'recurring'}<ReportsView page="forecast" rulesFirst />
        {:else if view === 'statements'}<StatementsView />
        {:else if view === 'budget'}<BudgetView />
        {:else if view === 'import'}{@render later(import('./views/ImportView.svelte'))}
        {:else if view === 'reconcile'}<ReconcileView />
        {:else if view === 'close'}<CloseYearView />
        {:else if view === 'console'}<ConsoleView />
        {:else if view === 'check'}<CheckView />
        {:else if view === 'files'}<FilesView />
        {:else if view === 'sync'}{@render later(import('./views/SyncView.svelte'))}
        {:else if view === 'settings'}{@render later(import('./views/SettingsView.svelte'))}
        {:else if view === 'more'}<MoreView items={SECONDARY} />
        {:else}<TransactionsView />{/if}
      {/if}
    </main>
  </div>

  <nav class="tabbar" aria-label="Main navigation">
    {#each NAV as n, i (n.view)}
      {#if i === 2}
        <button class="plus" type="button" onclick={() => editor.openNew()} disabled={!app.ready || app.readOnly} aria-label="New transaction"><Icon name="plus" size={26} /></button>
      {/if}
      <a href={href(n.view)} aria-current={view === n.view || (n.view === 'accounts' && view === 'account') ? 'page' : undefined}><Icon name={n.icon} size={22} stroke={1.7} /><span>{n.label}</span></a>
    {/each}
  </nav>
</div>

<!-- Pages most visits don't need load when opened. -->
{#snippet later(loading: Promise<{ default: Component }>)}
  {#await loading}<div class="skeleton" style="height:200px"></div>{:then page}<page.default />{:catch}<p>This page could not be loaded. Check your connection and open it again.</p>{/await}
{/snippet}

<TxnEditor />
<TxnDetail />
<MainFile />
<Toasts />

<style>
  .skip { position: absolute; left: -999px; top: 8px; z-index: 100; background: var(--bg); border: 1.5px solid var(--rule); padding: 8px 12px; }
  .skip:focus { left: 8px; }
  .shell { min-height: 100dvh; display: flex; }
  .main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .topbar {
    position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 4px;
    padding: calc(6px + var(--safe-t)) 8px 4px var(--gutter); min-height: 54px; background: var(--bg);
  }
  .topbar h1 { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .back { margin-left: -12px; }
  .top-actions { display: flex; align-items: center; }
  .top-actions a { position: relative; text-decoration: none; }
  .flag { position: absolute; bottom: 4px; right: -2px; box-shadow: 0 0 0 2px var(--bg); min-width: 17px; padding: 0 4px; background: var(--hi); color: var(--hi-text); font-size: 0.6875rem; font-weight: 600; line-height: 17px; text-align: center; border-radius: var(--radius); }
  .updating { font-size: var(--fs-xs); color: var(--text-3); margin-right: 6px; }
  main { flex: 1; padding: 6px var(--gutter) calc(var(--nav-h) + 32px + var(--safe-b)); width: 100%; max-width: 1080px; outline: none; }
  .banner { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; padding: 8px var(--gutter); font-size: var(--fs-s); }
  .banner.demo { background: var(--surface-2); color: var(--text-2); }
  .banner.demo a { font-weight: 600; color: var(--text); }
  .banner.bank { background: var(--surface-2); }
  .banner.bank a { font-weight: 600; color: var(--text); }
  .banner.warn { background: var(--hi); color: var(--hi-text); }
  .banner.err { background: var(--neg-soft); color: var(--neg); }
  .recover { font-size: var(--fs-s); color: var(--text-2); }

  .sidebar, .wide-only { display: none; }
  .tabbar {
    position: fixed; z-index: 20; left: 0; right: 0; bottom: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); align-items: center;
    height: calc(var(--nav-h) + var(--safe-b)); padding: 0 2px var(--safe-b); background: var(--bg); border-top: 1.5px solid var(--rule);
  }
  .tabbar a {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; height: 100%; min-width: 0;
    color: var(--text-3); text-decoration: none; font-size: 0.75rem;
  }
  .tabbar span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 2px; }
  .tabbar a[aria-current='page'] { color: var(--text); font-weight: 600; }
  a[aria-current='page'] > span:not(.flag, .count) { background: linear-gradient(var(--hi), var(--hi)) 0 100% / 100% 0.5em no-repeat; }
  :global(:root[data-theme='dark']) a[aria-current='page'] > span:not(.flag, .count) { background-size: 100% 2px; }
  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) a[aria-current='page'] > span:not(.flag, .count) { background-size: 100% 2px; }
  }
  .plus { justify-self: center; width: 50px; height: 50px; border: 0; border-radius: var(--radius); background: var(--accent); color: var(--accent-text); display: grid; place-items: center; }
  .plus:disabled { opacity: 0.45; }

  /* Up to five icons next to a title. */
  @media (max-width: 400px) {
    .top-actions > :global(.icon-btn) { width: 38px; min-width: 0; }
  }
  @media (max-width: 359px) {
    .tabbar a { font-size: 0.6875rem; letter-spacing: -0.02em; }
    .topbar h1 { font-size: var(--fs-l); }
    .top-actions > :global(.icon-btn) { width: 36px; }
  }

  @media (min-width: 960px) {
    .tabbar, .mobile-only { display: none; }
    .wide-only { display: inline-grid; }
    main { padding: 8px 32px 48px; }
    .topbar { padding: 14px 28px 4px 32px; }
    .banner { padding-inline: 32px; }
    .sidebar {
      display: flex; flex-direction: column; gap: 14px; position: sticky; top: 0; height: 100dvh; width: 236px; flex: none;
      padding: 18px 16px; border-right: 1.5px solid var(--rule);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: var(--fs-l); padding: 0 4px; }
    .add { width: 100%; }
    .sidebar nav { display: grid; overflow: auto; }
    .count { margin-left: auto; align-self: center; font-size: var(--fs-xs); }
    .sidebar nav a { display: flex; padding: 7px 4px; color: var(--text-2); text-decoration: none; font-size: var(--fs); }
    .sidebar nav a:hover { color: var(--text); text-decoration: underline; }
    .sidebar nav a[aria-current='page'] { font-weight: 600; color: var(--text); }
    .sep { height: 1px; background: var(--border); margin: 8px 4px; }
    @media (max-height: 780px) {
      /* Room for every page on a laptop. */
      .sidebar { gap: 10px; padding-block: 14px; }
      .sidebar nav a { padding-block: 4px; }
    }
    .engine-foot { margin-top: auto; font-size: var(--fs-xs); color: var(--text-3); padding: 0 4px; }
  }
</style>

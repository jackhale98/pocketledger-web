<script lang="ts">
  // Forecast: hledger's --forecast over the vault's periodic rules (`~ …`).
  // Projected month-end balance for one account, the upcoming generated
  // transactions, and an editor for the rules themselves.
  import type { EngineError, PeriodicReport, RegisterRow, Txn } from '$lib/contracts/engine';
  import type { Patch, PostingDraft, TxnDraft } from '$lib/contracts/writer';
  import type { MixedAmount } from '$lib/contracts/amount';
  import { EngineCallError } from '$lib/engine/client';
  import { formatAmount, sumMixed } from '$lib/engine/decimal';
  import { writer } from '$lib/journal/writer';
  import {
    composePeriod,
    defaultRuleFile,
    findRules,
    formatRule,
    parseRuleHeader,
    planAddRule,
    planAddRuleText,
    planDeleteRule,
    planEditRule,
    planReplaceRuleText,
    ruleCheckWindow,
    ruleFromText,
    ruleStyle,
    splitPeriod,
    validateRule,
    type PeriodicRule,
    type RuleDraft,
  } from '$lib/journal/periodic';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../../state/app.svelte';
  import { marketCurrency } from '../../state/settings.svelte';
  import { editor } from '../../state/editor.svelte';
  import { toasts } from '../../state/toast.svelte';
  import { href } from '../../state/router.svelte';
  import { columnLabel, humanDate } from '../../lib/periods';
  import { chartCommodity, fmtIn, numberIn, otherCommodities, styleOf } from '../../lib/primary';
  import { balanceOf, parseAmountInput, todayISO, toJournalNumber } from '../../lib/amounts';
  import { plainDescription } from '../../lib/names';
  import LineChart from '../../components/charts/LineChart.svelte';
  import Sheet from '../../components/Sheet.svelte';
  import Autocomplete from '../../components/Autocomplete.svelte';
  import ErrorPanel from '../../components/ErrorPanel.svelte';
  import Money from '../../components/Money.svelte';
  import Icon from '../../components/Icon.svelte';

  let { query = [], rulesFirst = false }: { query?: string[]; rulesFirst?: boolean } = $props();

  // ─── Dates ───
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = todayISO();
  const now = new Date();
  const HISTORY_MONTHS = 3;
  const HORIZONS = [
    [3, '3 months'],
    [6, '6 months'],
    [12, '1 year'],
    [24, '2 years'],
  ] as const;
  let months = $state<number>(12);
  /** Exclusive end: the first day of the month after `months` months from now, so every month shown is whole. */
  const horizon = $derived(iso(new Date(now.getFullYear(), now.getMonth() + months + 1, 1)));
  const histBegin = iso(new Date(now.getFullYear(), now.getMonth() - HISTORY_MONTHS, 1));
  const todayLabel = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const forecastPeriod = $derived(`${today}..${horizon}`);
  const lastDayLabel = $derived(new Date(now.getFullYear(), now.getMonth() + months + 1, 0).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }));

  // ─── Account ───
  const acctQuery = (name: string) => `acct:^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(:|$)`;
  const cashAccounts = $derived(app.accounts.filter((a) => a.type === 'C' || a.type === 'A').map((a) => a.name));
  const otherAccounts = $derived(app.accounts.filter((a) => a.type !== 'C' && a.type !== 'A').map((a) => a.name));
  const defaultAccount = $derived(
    app.accounts.find((a) => a.type === 'C')?.name ?? app.accounts.find((a) => a.type === 'A')?.name ?? app.accounts.find((a) => /^assets?(:|$)/i.test(a.name))?.name ?? app.accounts[0]?.name ?? '',
  );
  let picked = $state('');
  const account = $derived(picked && app.accounts.some((a) => a.name === picked) ? picked : defaultAccount);

  // ─── Queries ───
  let report = $state.raw<PeriodicReport | null>(null);
  let path = $state.raw<RegisterRow[]>([]);
  let upcoming = $state.raw<Txn[]>([]);
  let error = $state.raw<EngineCallError | null>(null);
  let loading = $state(false);

  $effect(() => {
    const engine = app.view;
    const acct = account;
    const words = [...query];
    const valueIn = marketCurrency();
    const forecast = forecastPeriod;
    const end = horizon;
    if (!engine || !acct) return;
    let stale = false;
    loading = true;
    const vi = valueIn ? { valueIn } : {};
    (async () => {
      try {
        const filters = [words];
        const [r, reg, txns] = await Promise.all([
          engine.periodicBalance({ query: [acctQuery(acct)], filters, period: { begin: histBegin, end, interval: 'monthly' }, accumulation: 'historical', forecast, ...vi }),
          engine.register(acct, { query: words, period: { begin: today, end }, accumulation: 'historical', forecast, ...vi }),
          engine.transactions({ query: words, period: { begin: today, end }, forecast }),
        ]);
        if (stale) return;
        error = null;
        report = r;
        path = reg;
        upcoming = txns.filter((t) => t.generated);
      } catch (e) {
        if (stale) return;
        error = e instanceof EngineCallError ? e : new EngineCallError([{ kind: 'internal', message: (e as Error).message }]);
      } finally {
        if (!stale) loading = false;
      }
    })();
    return () => {
      stale = true;
    };
  });

  // ─── Projection ───
  /** The chart's commodity: "Value in" if set, else the one the account mostly holds. */
  const commodity = $derived.by(() => {
    if (marketCurrency()) return marketCurrency();
    const last = report?.totals.amounts.at(-1) ?? [];
    const top = [...sumMixed(last)].sort((a, b) => Math.abs(Number(b.quantity)) - Math.abs(Number(a.quantity)))[0];
    return top?.commodity ?? (app.revision ? chartCommodity() : '');
  });
  const fmt = $derived(fmtIn(commodity));
  const labels = $derived(report ? report.columns.map((c) => columnLabel(c.begin, c.end)) : []);
  const values = $derived(report ? report.totals.amounts.map((m) => numberIn(m, commodity)) : []);
  /** First column whose month-end lies after today: projected from here on. */
  const cut = $derived(report ? Math.max(0, report.columns.findIndex((c) => c.end > today)) : 0);
  const hidden = $derived(report ? otherCommodities(report.totals.amounts, commodity) : []);
  const endBalance = $derived(values.at(-1) ?? 0);
  /** Balance today (before anything projected), then every projected step: the lowest point and when. */
  const startBalance = $derived.by(() => {
    const first = path[0];
    if (!first) return endBalance;
    return numberIn(first.balance, commodity) - numberIn(first.posting.amount, commodity);
  });
  const lowest = $derived.by(() => {
    let low = { value: startBalance, date: today };
    for (const r of path) {
      const v = numberIn(r.balance, commodity);
      if (v < low.value) low = { value: v, date: r.date };
    }
    return low;
  });
  const lowMonth = (d: string) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  // Where the projection starts, under the plot (LineChart's plot insets: 48px left, 12px right).
  let plotWidth = $state(0);
  const splitX = $derived.by(() => {
    const n = values.length;
    if (n <= 1 || cut <= 0) return 48;
    return 48 + ((cut - 1) / (n - 1)) * Math.max(10, plotWidth - 60);
  });

  // ─── Upcoming ───
  const SHOW = 40;
  let showAll = $state(false);
  const shown = $derived(showAll ? upcoming : upcoming.slice(0, SHOW));
  const groups = $derived.by(() => {
    const out: { key: string; label: string; txns: Txn[] }[] = [];
    for (const t of shown) {
      const key = t.date.slice(0, 7);
      let g = out[out.length - 1];
      if (!g || g.key !== key) out.push((g = { key, label: lowMonth(t.date), txns: [] }));
      g.txns.push(t);
    }
    return out;
  });
  const touches = (t: Txn) => t.postings.filter((p) => p.account === account || p.account.startsWith(account + ':'));
  const amountOf = (t: Txn): { amount: MixedAmount; own: boolean } => {
    const own = touches(t);
    if (own.length) return { amount: sumMixed(...own.map((p) => p.amount)), own: true };
    return { amount: t.postings[0]?.amount ?? [], own: false };
  };
  const others = (t: Txn) => {
    const names = t.postings.filter((p) => !(p.account === account || p.account.startsWith(account + ':'))).map((p) => app.short(p.account));
    return names.length ? names.join(', ') : t.postings.map((p) => app.short(p.account)).join(', ');
  };

  // ─── Rules ───
  const journalFiles = $derived(app.engineFiles().filter((f) => /\.(journal|hledger|ledger|j)$/i.test(f)));
  const rules = $derived(findRules(app.files, journalFiles));

  function ruleFor(t: Txn): PeriodicRule | undefined {
    return rules.find(
      (r) =>
        r.description.trim() === t.description.trim() &&
        r.postings.length === t.postings.length &&
        r.postings.every((p, i) => p.account === t.postings[i]!.account),
    );
  }

  /** Draft to record a forecast transaction for real: the rule's postings as written when it can be found, else hledger's amounts. */
  function recordDraft(t: Txn): TxnDraft {
    const rule = ruleFor(t);
    const postings: PostingDraft[] = rule
      ? rule.postings.map((p) => ({ ...p }))
      : t.postings.map((p, i) => {
          const d: PostingDraft = { account: p.account };
          if (p.type !== 'regular') d.type = p.type;
          const a = p.amount[0];
          const elide = i === t.postings.length - 1 && t.postings.length === 2;
          if (a && p.amount.length === 1 && !elide) {
            d.amount = toJournalNumber(a.quantity, a.style);
            d.commodity = a.commodity;
          }
          return d;
        });
    const d: TxnDraft = { date: t.date, description: t.description, postings };
    const comment = rule?.comment ?? t.comment.trim();
    if (comment) d.comment = comment;
    return d;
  }

  const amountText = (p: PostingDraft): string => {
    const raw = (p.amount ?? '').trim();
    if (!raw) return '';
    const c = p.commodity ?? defaultCommodity;
    const parsed = parseAmountInput(raw, styleOf(c).decimalMark);
    if (parsed.quantity == null) return `${raw} ${c}`.trim();
    return formatAmount({ commodity: c, quantity: parsed.quantity, style: styleOf(c) });
  };

  let confirmDelete = $state<string | null>(null);
  let listErrors = $state<EngineError[]>([]);
  const ruleKey = (r: PeriodicRule) => `${r.span.file}:${r.span.startLine}`;

  async function removeRule(r: PeriodicRule) {
    confirmDelete = null;
    listErrors = [];
    try {
      await app.applyPatches(planDeleteRule(app.snapshot!, r), `delete rule “${r.description || r.period}”`);
      toasts.show(`Deleted rule “${r.description || r.period}”`, { action: { label: 'Undo', run: app.undoLast()! } });
    } catch (e) {
      listErrors = toErrors(e);
    }
  }

  // ─── Rule editor ───
  type Preset = 'monthly' | 'weekly' | 'biweekly' | 'quarterly' | 'yearly' | 'custom';
  const PRESETS: [Preset, string][] = [
    ['monthly', 'Monthly'],
    ['weekly', 'Weekly'],
    ['biweekly', 'Every 2 weeks'],
    ['quarterly', 'Quarterly'],
    ['yearly', 'Yearly'],
    ['custom', 'Custom'],
  ];
  interface Row {
    key: number;
    account: string;
    amount: string;
    commodity: string;
    keep: Omit<PostingDraft, 'account' | 'amount' | 'commodity'>;
  }
  let rowKey = 0;
  const blankRow = (): Row => ({ key: rowKey++, account: '', amount: '', commodity: '', keep: {} });

  let sheetOpen = $state(false);
  let editing = $state.raw<PeriodicRule | null>(null);
  let preset = $state<Preset>('monthly');
  let customInterval = $state('');
  let from = $state('');
  let to = $state('');
  let description = $state('');
  let comment = $state('');
  /** Comment lines after the inline comment, kept as they were (the form edits the inline comment). */
  let commentRest = $state<string[]>([]);
  let rows = $state<Row[]>([]);
  let textMode = $state(false);
  let ruleText = $state('');
  let targetFile = $state('');
  let formErrors = $state<EngineError[]>([]);
  let saving = $state(false);

  const accountNames = $derived(app.accounts.map((a) => a.name));
  const commodityNames = $derived(app.commodities.map((c) => c.symbol));
  const defaultCommodity = $derived.by(() => {
    const count = new Map<string, number>();
    for (const t of app.txns.slice(-300)) for (const p of t.postings) for (const a of p.amount) count.set(a.commodity, (count.get(a.commodity) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '$';
  });

  const period = $derived(composePeriod({ interval: preset === 'custom' ? customInterval : preset, from, to }));
  const parsedRows = $derived(
    rows.map((r) => {
      const c0 = r.commodity || defaultCommodity;
      const p = parseAmountInput(r.amount, styleOf(c0).decimalMark);
      return { ...p, commodity: p.commodity ?? c0 };
    }),
  );
  const balance = $derived(balanceOf(parsedRows.map((p, i) => ({ quantity: p.quantity, commodity: p.commodity, hasCost: !!rows[i]?.keep.cost }))));
  const inferred = $derived.by(() => {
    if (balance.status !== 'ok' || balance.blanks !== 1) return null;
    const [c, v] = [...balance.sums.entries()][0] ?? [defaultCommodity, null];
    if (!v) return null;
    return formatAmount({ commodity: c, quantity: v.neg().toString(), style: styleOf(c) });
  });
  const unbalancedBy = $derived.by(() => {
    if (balance.status !== 'unbalanced') return '';
    if (balance.blanks > 1) return 'Leave at most one amount blank';
    return [...balance.sums.entries()]
      .filter(([, v]) => !v.isZero())
      .map(([c, v]) => formatAmount({ commodity: c, quantity: v.toString(), style: styleOf(c) }))
      .join(', ');
  });
  const amountErrors = $derived(parsedRows.map((p) => p.error));

  function toDraft(): RuleDraft {
    const postings: PostingDraft[] = [];
    rows.forEach((r, i) => {
      if (!r.account.trim()) return;
      const p = parsedRows[i]!;
      const pd: PostingDraft = { ...r.keep, account: r.account.trim() };
      if (p.quantity != null) {
        pd.amount = toJournalNumber(p.quantity, styleOf(p.commodity));
        pd.commodity = p.commodity;
      }
      postings.push(pd);
    });
    const d: RuleDraft = { period, description: description.trim(), postings };
    if (comment.trim() || commentRest.length) d.comment = [comment.trim(), ...commentRest].join('\n');
    return d;
  }
  const draftProblems = $derived(validateRule(toDraft()));
  const canSave = $derived(
    !saving && (textMode ? ruleText.trim().startsWith('~') : draftProblems.length === 0 && !amountErrors.some(Boolean) && balance.status !== 'unbalanced'),
  );

  function fillForm(d: RuleDraft) {
    const parts = splitPeriod(d.period);
    const known = PRESETS.some(([p]) => p !== 'custom' && p === parts.interval);
    preset = known ? (parts.interval as Preset) : 'custom';
    customInterval = known ? '' : parts.interval;
    from = parts.from;
    to = parts.to;
    description = d.description;
    const c = d.comment === undefined ? [] : d.comment.split('\n');
    comment = c[0] ?? '';
    commentRest = c.slice(1);
    rows = d.postings.map((p) => {
      const { account: a, amount, commodity: c, ...keep } = p;
      return { key: rowKey++, account: a, amount: amount ?? '', commodity: c ?? '', keep };
    });
    while (rows.length < 2) rows.push(blankRow());
  }

  function openRule(r: PeriodicRule | null, copy = false) {
    formErrors = [];
    textMode = false;
    editing = copy ? null : r;
    const snap = app.snapshot;
    targetFile = r && copy ? r.span.file : snap ? defaultRuleFile(snap, journalFiles) : '';
    if (r) {
      fillForm(r);
      ruleText = r.text;
    } else {
      preset = 'monthly';
      customInterval = '';
      from = '';
      to = '';
      description = '';
      comment = '';
      commentRest = [];
      rows = [blankRow(), blankRow()];
      ruleText = '';
    }
    sheetOpen = true;
  }

  function toErrors(e: unknown): EngineError[] {
    if (e instanceof SaveError) return e.errors;
    if (e instanceof EngineCallError) return e.errors;
    return [{ kind: 'internal', message: (e as Error).message }];
  }

  function toggleText() {
    formErrors = [];
    const snap = app.snapshot;
    if (!textMode) {
      if (!snap) return;
      try {
        const d = toDraft();
        if (editing) {
          const p = planEditRule(snap, editing, d);
          ruleText = p[0]?.op === 'replace' ? p[0].text.replace(/\r\n/g, '\n') : editing.text.replace(/\r\n/g, '\n');
        } else ruleText = formatRule(d, { ...ruleStyle(snap, targetFile), eol: '\n' });
      } catch {
        // An incomplete form: start the text from what can be rendered.
        if (!ruleText) ruleText = `~ ${period || 'monthly'}${description.trim() ? `  ${description.trim()}` : ''}\n    `;
      }
      textMode = true;
    } else {
      try {
        fillForm(ruleFromText(ruleText));
        textMode = false;
      } catch (e) {
        formErrors = toErrors(e);
      }
    }
  }

  async function commit(patches: Patch[], label: string, periodExpr: string) {
    if (!app.engine || !app.vault) throw new Error('No vault open');
    if (app.readOnly) throw new SaveError([{ kind: 'internal', message: 'Another tab is editing this vault. Choose “Edit here” to edit in this tab.' }]);
    const base = app.files;
    const next = writer.apply(base, patches);
    // hledger checks a rule's balancing only when it generates transactions: check with a forecast window it occurs in.
    const errs = await app.engine.check(makeSnapshot(next, app.vault.rootFile), ['-I', `--forecast=${ruleCheckWindow(periodExpr, today)}`]);
    if (errs.length) throw new SaveError(errs);
    await app.commitFiles(next, label, { base });
  }

  async function save() {
    const snap = app.snapshot;
    if (!snap) return;
    saving = true;
    formErrors = [];
    try {
      let patches: Patch[];
      let periodExpr = period;
      let name = description.trim() || period;
      if (textMode) {
        const h = parseRuleHeader(ruleText.trim().split(/\r?\n/)[0] ?? '');
        periodExpr = h?.period ?? 'monthly';
        name = h?.description || h?.period || 'rule';
        patches = editing ? planReplaceRuleText(snap, editing, ruleText) : planAddRuleText(snap, ruleText, { targetFile });
      } else {
        const d = toDraft();
        patches = editing ? planEditRule(snap, editing, d) : planAddRule(snap, d, { targetFile });
      }
      if (patches.length) {
        await commit(patches, editing ? `edit rule “${name}”` : `add rule “${name}”`, periodExpr);
        toasts.show(editing ? 'Rule saved' : 'Rule added', { tone: 'ok' });
      }
      sheetOpen = false;
    } catch (e) {
      formErrors = toErrors(e);
    } finally {
      saving = false;
    }
  }

  function flipSign(i: number) {
    const r = rows[i]!;
    const v = r.amount.trim();
    r.amount = v.startsWith('-') ? v.slice(1) : v ? '-' + v : '-';
  }
</script>

<div class="forecast" class:rules-first={rulesFirst}>
  <div class="look">
    <div class="controls">
      <label class="sr-only" for="fc-acct">Account</label>
      <select id="fc-acct" class="input acct" value={account} onchange={(e) => (picked = (e.currentTarget as HTMLSelectElement).value)}>
        {#if cashAccounts.length}
          <optgroup label="Cash and assets">{#each cashAccounts as a (a)}<option value={a}>{app.short(a)}</option>{/each}</optgroup>
        {/if}
        {#if otherAccounts.length}
          <optgroup label="Other accounts">{#each otherAccounts as a (a)}<option value={a}>{app.short(a)}</option>{/each}</optgroup>
        {/if}
      </select>
      <div class="chips" role="group" aria-label="Look ahead">
        {#each HORIZONS as [m, label] (m)}
          <button class="chip" type="button" aria-pressed={months === m} onclick={() => (months = m)}>{label}</button>
        {/each}
      </div>
    </div>

    {#if error}
      <ErrorPanel title="hledger couldn't produce the forecast" errors={error.errors} />
    {:else}
      <section aria-labelledby="fc-chart-h">
        <h2 id="fc-chart-h" class="muted sm">{app.short(account)}, end of {lastDayLabel}</h2>
        <p class="hero num" class:neg={report && endBalance < 0}>{report ? fmt(endBalance) : '…'}</p>
        <p class="sm num">
          {#if report}Lowest point: <strong class:neg={lowest.value < 0}>{fmt(lowest.value)}</strong> {lowest.date === today ? 'today' : `on ${humanDate(lowest.date)}`}{#if lowest.value < 0}. <mark>Below zero</mark>{/if}{:else}&nbsp;{/if}
        </p>
        {#if report && values.length}
          <div class="chart-wrap" bind:clientWidth={plotWidth}>
            <LineChart title="Projected month-end balance of {account}" {labels} {values} format={fmt} prefix={commodity.length === 1 ? commodity : ''} />
            <div class="timeline" aria-hidden="true">
              <span class="actual" style:left="48px" style:width="{Math.max(0, splitX - 48)}px"></span>
              <span class="future" style:left="{splitX}px" style:right="12px"></span>
            </div>
          </div>
          <p class="note">
            <span class="key"><span class="sw actual"></span> Recorded</span>
            <span class="key"><span class="sw future"></span> Expected from {todayLabel}, by your recurring rules</span>
          </p>
          {#if hidden.length}<p class="note muted">Not shown, as there is no price in {commodity}: {hidden.join(', ')}.</p>{/if}
        {:else if report}
          <p class="muted">No balance to project for {app.short(account)}.</p>
        {:else}<div class="skeleton" style="height:220px"></div>{/if}
      </section>

      <section aria-labelledby="fc-up-h">
        <h2 id="fc-up-h" class="rule">Coming up {#if upcoming.length}<span class="muted">{upcoming.length}</span>{/if}</h2>
        {#if loading && !report}
          <div class="skeleton" style="height:120px"></div>
        {:else if upcoming.length === 0}
          <p class="muted sm">{rules.length ? 'Nothing expected by then.' : 'Add rent, salary or subscriptions as recurring rules to see them here.'}</p>
        {:else}
          <p class="sm muted">Tap one to record it when it happens.</p>
          {#each groups as g (g.key)}
            <h3 class="month-h">{g.label}</h3>
            <ul>
              {#each g.txns as t, i (t.date + t.description + i)}
                {@const a = amountOf(t)}
                <li>
                  <button class="up-row" type="button" onclick={() => editor.openNew(recordDraft(t))}>
                    <span class="day num"><span class="sr-only">Record </span>{Number(t.date.slice(8))}</span>
                    <span class="what">
                      <span>{t.description ? plainDescription(t.description) : `Every ${ruleFor(t)?.period ?? 'time'}`}</span>
                      <span class="xs muted">{others(t)}</span>
                    </span>
                    <span class:muted={!a.own}><Money value={a.amount} color={a.own} /></span>
                  </button>
                </li>
              {/each}
            </ul>
          {/each}
          {#if upcoming.length > SHOW}<button class="btn" type="button" onclick={() => (showAll = !showAll)}>{showAll ? 'Show fewer' : `Show all ${upcoming.length}`}</button>{/if}
        {/if}
      </section>
    {/if}
  </div>

  <section class="rules" aria-labelledby="fc-rules-h">
    <h2 id="fc-rules-h" class={rulesFirst ? 'sr-only' : 'rule'}>Recurring rules</h2>
    <p class="sm muted">What you expect every week, month or year. Spending rules are also your budget goals.</p>
    <p class="add"><button class="btn" class:primary={rulesFirst} type="button" onclick={() => openRule(null)} disabled={!app.snapshot || app.readOnly}>Add a rule</button></p>
    {#if listErrors.length}<ErrorPanel title="hledger rejected this change; nothing was saved" errors={listErrors} compact />{/if}
    {#if rules.length}
      <ul>
        {#each rules as r (ruleKey(r))}
          <li class="one">
            <div class="rule-head">
              <span class="what"><strong>{r.description ? plainDescription(r.description) : app.short(r.postings[0]?.account ?? 'Rule')}</strong><span class="xs muted">{r.period}, in <a href="{href('files', r.span.file)}?line={r.span.startLine}">{r.span.file} line {r.span.startLine}</a></span></span>
              <span class="rule-actions">
                <button class="icon-btn" type="button" onclick={() => openRule(r)} aria-label="Edit rule {r.description || r.period}"><Icon name="edit" size={18} /></button>
                <button class="icon-btn" type="button" onclick={() => openRule(r, true)} aria-label="Duplicate rule {r.description || r.period}"><Icon name="copy" size={18} /></button>
                <button class="icon-btn" type="button" aria-expanded={confirmDelete === ruleKey(r)} onclick={() => (confirmDelete = confirmDelete === ruleKey(r) ? null : ruleKey(r))} aria-label="Delete rule {r.description || r.period}"><Icon name="trash" size={18} /></button>
              </span>
            </div>
            {#if confirmDelete === ruleKey(r)}
              <div class="confirm">
                <span>Delete this rule from {r.span.file}?</span>
                <button class="btn small" type="button" onclick={() => (confirmDelete = null)}>Keep</button>
                <button class="btn small danger" type="button" onclick={() => removeRule(r)}>Delete</button>
              </div>
            {/if}
            <ul class="postings">
              {#each r.postings as p, i (i)}
                <li><span title={p.account}>{app.short(p.account)}</span><span class="num" class:muted={!p.amount}>{p.amount ? amountText(p) : 'the rest'}</span></li>
              {/each}
            </ul>
            {#if r.comment?.trim()}<p class="xs muted">{r.comment.trim().replace(/\n/g, ', ')}</p>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>

<Sheet bind:open={sheetOpen} title={editing ? 'Edit recurring rule' : 'New recurring rule'} wide={textMode}>
  {#if formErrors.length}<ErrorPanel title="hledger rejected this rule; nothing was saved" errors={formErrors} compact />{/if}

  <div class="mode">
    <button class="chip" type="button" aria-pressed={!textMode} onclick={() => textMode && toggleText()}>Form</button>
    <button class="chip" type="button" aria-pressed={textMode} onclick={() => !textMode && toggleText()}>Text</button>
    {#if !editing && journalFiles.length > 1}
      <label class="target">
        <span class="sr-only">Save to file</span>
        <select class="input" bind:value={targetFile}>
          {#each journalFiles as f (f)}<option value={f}>{f}</option>{/each}
        </select>
      </label>
    {:else if editing}
      <span class="target muted mono">{editing.span.file}:{editing.span.startLine}</span>
    {/if}
  </div>

  {#if textMode}
    <label class="field">
      <span>Rule text</span>
      <textarea class="input mono" rows="9" bind:value={ruleText} spellcheck="false" aria-describedby="rule-text-help"></textarea>
    </label>
    <p id="rule-text-help" class="hint muted">Starts with <code>~ PERIOD</code>, then two spaces and a description; postings are indented below. hledger checks it when you save.</p>
  {:else}
    <form class="form" onsubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
      <div class="field">
        <label class="label" for="rule-desc">Description</label>
        <input id="rule-desc" class="input" bind:value={description} placeholder="e.g. Rent" autocomplete="off" />
      </div>

      <fieldset class="field">
        <legend class="label">Repeats</legend>
        <div class="presets">
          {#each PRESETS as [v, l] (v)}
            <button class="chip" type="button" aria-pressed={preset === v} onclick={() => (preset = v)}>{l}</button>
          {/each}
        </div>
        {#if preset === 'custom'}
          <label class="sr-only" for="rule-interval">Custom period expression</label>
          <input id="rule-interval" class="input mono" bind:value={customInterval} placeholder="every 15th day of month" autocapitalize="off" spellcheck="false" />
          <p class="hint muted">Any hledger period: <code>every 2 months</code>, <code>every friday</code>, <code>every 15th day of month</code>, <code>every 3rd day of week</code>…</p>
        {/if}
      </fieldset>

      <div class="row2">
        <label class="field"><span>From (optional)</span><input class="input mono" bind:value={from} placeholder="2026-01-01" autocapitalize="off" spellcheck="false" /></label>
        <label class="field"><span>To (optional)</span><input class="input mono" bind:value={to} placeholder="2027-01-01" autocapitalize="off" spellcheck="false" /></label>
      </div>
      <p class="hint muted period">Period: <code>{period || '…'}</code></p>

      <div class="postings-form" role="group" aria-label="Postings">
        <div class="phead"><span>Account</span><span>Amount</span></div>
        {#each rows as r, i (r.key)}
          <div class="posting">
            <Autocomplete id="rule-acct-{r.key}" label="Account {i + 1}" bind:value={r.account} options={accountNames} placeholder="expenses:rent" />
            <div class="pamount">
              <button type="button" class="sign" onclick={() => flipSign(i)} aria-label="Flip sign of amount {i + 1}">±</button>
              <input class="input num" inputmode="decimal" aria-label="Amount {i + 1}" aria-invalid={!!amountErrors[i]} bind:value={r.amount} placeholder={!r.amount && inferred && balance.blanks === 1 ? inferred : 'blank = balance'} />
              <label class="sr-only" for="rule-comm-{r.key}">Commodity {i + 1}</label>
              <input id="rule-comm-{r.key}" class="input comm" list="fc-commodities" bind:value={r.commodity} placeholder={defaultCommodity} />
            </div>
            {#if rows.length > 1}
              <button type="button" class="icon-btn rm" onclick={() => (rows = rows.filter((x) => x.key !== r.key))} aria-label="Remove posting {i + 1}"><Icon name="minus" size={18} /></button>
            {/if}
          </div>
        {/each}
        <datalist id="fc-commodities">{#each commodityNames as c (c)}<option value={c}></option>{/each}</datalist>
        <button type="button" class="btn small ghost" onclick={() => rows.push(blankRow())}><Icon name="plus" size={16} /> Add posting</button>
      </div>

      <label class="field"><span>Comment (optional)</span><input class="input" bind:value={comment} placeholder="note, tag: value" /></label>

      <div class="balance" role="status" aria-live="polite">
        {#if balance.status === 'unbalanced'}
          <span class="badge err">Unbalanced</span> <span class="neg">{unbalancedBy}</span>
        {:else if inferred}
          <span class="badge ok">Balanced</span> <span class="muted">blank posting gets {inferred}</span>
        {:else if balance.status === 'ok'}
          <span class="badge ok">Balanced</span>
        {:else if balance.status === 'unknown'}
          <span class="badge">Several commodities</span> <span class="muted">hledger checks it on save</span>
        {:else}
          <span class="muted">Leave one amount blank and hledger fills it in.</span>
        {/if}
      </div>
      {#if draftProblems.length && rows.some((r) => r.account.trim())}<p class="hint neg">{draftProblems[0]}</p>{/if}
      <button type="submit" hidden aria-label="Save"></button>
    </form>
  {/if}

  {#snippet footer()}
    <button class="btn" type="button" onclick={() => (sheetOpen = false)}>Cancel</button>
    <button class="btn primary" type="button" onclick={save} disabled={!canSave}>{saving ? 'Saving…' : editing ? 'Save' : 'Add rule'}</button>
  {/snippet}
</Sheet>

<style>
  .forecast { display: flex; flex-direction: column; min-width: 0; }
  .rules-first .rules { order: -1; }
  .look, section { min-width: 0; }
  section { margin-bottom: 24px; }
  .controls { display: flex; flex-wrap: wrap; gap: 4px 20px; align-items: center; padding-bottom: 8px; }
  .acct { flex: 1 1 10rem; width: auto; max-width: 22rem; }
  .chips { display: flex; flex-wrap: wrap; gap: 0 20px; }
  .hero { font-size: var(--fs-hero); font-weight: 600; line-height: 1.12; letter-spacing: -0.02em; overflow-wrap: anywhere; }
  .sm { font-size: var(--fs-s); font-weight: 400; }
  .xs { font-size: var(--fs-xs); }
  .rule { font-size: var(--fs); padding: 10px 0; border-top: 1.5px solid var(--rule); }
  .chart-wrap { position: relative; min-width: 0; }
  .timeline { position: relative; height: 5px; margin-top: 2px; }
  .timeline span { position: absolute; top: 0; height: 5px; }
  .actual { background: var(--text); }
  .future { background: repeating-linear-gradient(90deg, var(--text) 0 5px, transparent 5px 9px); }
  .note { font-size: var(--fs-xs); margin-top: 8px; display: flex; flex-wrap: wrap; gap: 4px 14px; }
  .key { display: inline-flex; align-items: center; gap: 6px; }
  .sw { display: inline-block; width: 18px; height: 5px; }
  .month-h { font-size: var(--fs-xs); padding: 14px 0 5px; border-bottom: 1px solid var(--rule); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-bottom: 1px solid var(--border); }
  .up-row { width: 100%; display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: 10px; padding: 9px 0; border: 0; background: none; text-align: left; min-height: var(--tap); }
  .up-row:hover { background: var(--surface-2); }
  .day { color: var(--text-3); }
  .what { display: grid; min-width: 0; overflow-wrap: anywhere; }
  .add { padding: 10px 0 14px; }
  .rules > ul { border-top: 1px solid var(--border); }
  .one { padding: 10px 0; }
  .rule-head { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; }
  .rule-actions { display: flex; flex-shrink: 0; margin: -8px -12px 0 0; }
  .confirm { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: var(--fs-s); padding: 6px 0; }
  .confirm span { flex: 1 1 160px; }
  .postings li { display: flex; justify-content: space-between; gap: 14px; font-size: var(--fs-s); padding: 2px 0; border: 0; color: var(--text-2); }
  .postings li span:first-child { min-width: 0; overflow-wrap: anywhere; }
  .hint { font-size: var(--fs-xs); }
  code { font-family: var(--mono); font-size: 0.92em; }

  /* Sheet form */
  .mode { display: flex; gap: 6px 20px; align-items: center; margin-bottom: 14px; flex-wrap: wrap; }
  .target { margin-left: auto; min-width: 0; font-size: var(--fs-xs); }
  .target select { min-height: 34px; padding: 4px 8px; font-size: var(--fs-s); max-width: 220px; }
  .form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
  fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
  legend { margin-bottom: 2px; }
  .presets { display: flex; flex-wrap: wrap; gap: 0 20px; }
  .presets ~ .input { margin-top: 8px; }
  .row2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
  .period { margin-top: -6px; overflow-wrap: anywhere; }
  .postings-form { display: grid; gap: 10px; }
  .phead { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) 36px; gap: 8px; font-size: var(--fs-xs); font-weight: 600; color: var(--text-2); }
  .posting { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) auto; gap: 8px; align-items: start; }
  .pamount { display: grid; grid-template-columns: auto minmax(0, 1fr) 64px; gap: 4px; }
  .sign { width: 36px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: none; font-weight: 600; }
  .comm { padding: 10px 6px; text-align: center; }
  .rm { width: 36px; height: var(--tap); }
  .balance { display: flex; gap: 8px; align-items: center; font-size: var(--fs-s); min-height: 28px; flex-wrap: wrap; }
  textarea { font-size: var(--fs-s); line-height: 1.5; }
  .postings-form > .btn { justify-self: start; padding-inline: 0; }
  @media (max-width: 560px) {
    .phead { display: none; }
    .posting { grid-template-columns: minmax(0, 1fr) auto; padding-bottom: 10px; border-bottom: 1px dashed var(--border); }
    .posting .pamount { grid-column: 1 / 2; }
    .posting :global(.ac) { grid-column: 1 / 2; }
    .rm { grid-row: 1 / span 2; grid-column: 2; align-self: center; }
  }
</style>

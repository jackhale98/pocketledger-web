<script lang="ts">
  import { untrack } from 'svelte';
  import type { EngineError, Status } from '$lib/contracts/engine';
  import type { PostingDraft, TxnDraft } from '$lib/contracts/writer';
  import type { AmountStyle } from '$lib/contracts/amount';
  import { draftFromText, writer } from '$lib/journal/writer';
  import { dec, formatAmount, styleFor } from '$lib/engine/decimal';
  import { entryMark, markOf, setMarks } from '$lib/journal/status';
  import { getTag, setTag } from '$lib/journal/tags';
  import type { Suggestion } from '$lib/learn/memory';
  import { reason, splitDescription } from '../lib/names';
  import { makeSnapshot } from '$lib/vault';
  import { app, SaveError } from '../state/app.svelte';
  import { editor } from '../state/editor.svelte';
  import { learned } from '../state/learned.svelte';
  import { toasts } from '../state/toast.svelte';
  import { balanceOf, journalAmount, parseAmountInput, todayISO, toJournalNumber, withTypedZeros } from '../lib/amounts';
  import Sheet from './Sheet.svelte';
  import Icon from './Icon.svelte';
  import Autocomplete from './Autocomplete.svelte';
  import ErrorPanel from './ErrorPanel.svelte';
  import QuickForm, { type Mine } from './QuickForm.svelte';
  import { byUse, quickOrder, type Kind } from '../lib/quick';
  import { dayMonth } from '../lib/periods';
  import { narrowed } from '../lib/text';

  interface Row {
    key: number;
    account: string;
    amount: string;
    commodity: string;
    /** Posting note (comment); shown when non-empty or opened. */
    note: string;
    showNote: boolean;
    /** What one unit (or all of it) cost or sold for: hledger's `@` / `@@`. */
    price: string;
    priceKind: '@' | '@@';
    showPrice: boolean;
    /** Untouched parts of an existing posting, kept verbatim (lots like `{$50}` stay in keep.cost). */
    keep: Omit<PostingDraft, 'account' | 'amount' | 'commodity' | 'comment'>;
  }
  /** Everything typed, as kept on this device until saved. */
  interface Form {
    date: string;
    date2: string;
    status: Status;
    description: string;
    code: string;
    comment: string;
    rows: Omit<Row, 'key'>[];
    targetFile: string;
    targetTouched: boolean;
  }

  let key = 0;
  let date = $state(todayISO());
  let date2 = $state('');
  let status = $state<Status>('');
  let description = $state('');
  let code = $state('');
  let comment = $state('');
  let rows = $state<Row[]>([]);
  let showMore = $state(false);
  let raw = $state(false);
  let rawText = $state('');
  let rawErrors = $state<EngineError[]>([]);
  let errors = $state<EngineError[]>([]);
  let errorTitle = $state('');
  let saving = $state(false);
  let targetFile = $state('');
  let autofilled = $state(false);
  let targetTouched = $state(false);
  /** This form was restored from an entry that wasn't finished last time. */
  let restored = $state(false);
  let modeNote = $state('');
  /** The simple form: one amount, from one account to another. Its rows are [where it went, where it came from]. */
  let quick = $state(false);
  let kind = $state<Kind>('spent');
  const NOTHING: Mine = { kind: false, amount: false, to: false, from: false };
  let mine = $state<Mine>({ ...NOTHING });
  let noteOpen = $state(false);
  /** Where the last fill-in came from, and its lines when the simple form can't show them. */
  let like = $state<{ date: string; split: PostingDraft[] | null; others?: Suggestion } | null>(null);
  /** A category filled in from entries that are only like this one: it goes when the name changes. */
  let supposed = '';
  /** The form and text as opened: anything different is unfinished work. */
  let pristine = '';
  /** The form as it was when the text was last made from it (or it from the text). */
  let inStep = '';

  const isEdit = $derived(!!editor.txn);
  const accountNames = $derived(app.accounts.map((a) => a.name));
  const commodityNames = $derived(app.commodities.map((c) => c.symbol));
  const defaultCommodity = $derived.by(() => {
    const count = new Map<string, number>();
    for (const t of app.txns.slice(-300)) for (const p of t.postings) for (const a of p.amount) count.set(a.commodity, (count.get(a.commodity) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '$';
  });
  const styles = $derived(new Map<string, AmountStyle>(app.commodities.filter((c) => c.style).map((c) => [c.symbol, c.style!])));
  const styleOf = (c: string) => styles.get(c) ?? styleFor(c);
  const journalFiles = $derived(app.entryFiles);

  const blank = (): Row => ({ key: key++, account: '', amount: '', commodity: '', note: '', showNote: false, price: '', priceKind: '@', showPrice: false, keep: {} });
  function rowFrom(p: PostingDraft): Row {
    const { account, amount, commodity, comment: note, cost, ...keep } = p;
    // A plain price becomes a field; anything with a lot (`{…}`) is kept exactly as written.
    const m = /^(@@?)\s*([^{}[\]]+)$/.exec(cost?.trim() ?? '');
    return {
      ...blank(), account, amount: amount ?? '', commodity: commodity ?? '', note: note ?? '', showNote: !!note,
      ...(m ? { price: m[2]!.trim(), priceKind: m[1] as '@' | '@@', showPrice: true } : {}),
      keep: { ...keep, ...(cost && !m ? { cost } : {}) },
    };
  }
  /** The tag this journal is split by gets its own field. It is a tag in the note like any other. */
  const splitTag = $derived(app.books?.tag ?? '');
  const otherNote = () => (splitTag ? setTag(comment, splitTag, null) : comment).trim();
  const partOf = $derived(splitTag ? getTag(comment, splitTag) : null);
  /** What is being typed, kept as typed (a space before the next word) while it means what the note says. */
  let partText = $state('');
  const partShown = $derived(partText.replace(/[,\s]+/g, ' ').trim() === (partOf ?? '') ? partText : (partOf ?? ''));
  function setPart(v: string) {
    partText = v;
    comment = setTag(comment, splitTag, v.trim() ? v : null);
  }
  /** The tag is only ever used bare (`business:`): an entry has it or not. */
  const bareTag = $derived(app.bookValues.length > 0 && !app.bookValues.some(Boolean));
  /** The same tag from the entry's lines or its accounts, which hledger counts too. */
  const partFromLines = $derived(splitTag && editor.txn ? [...new Set(editor.txn.postings.flatMap((p) => p.tags).filter(([k, v]) => k.toLowerCase() === splitTag.toLowerCase() && v).map(([, v]) => v))].join(', ') : '');
  const formNow = (): Form => ({ date, date2, status, description, code, comment, rows: rows.map(({ key: _k, ...r }) => ({ ...r, showNote: false, showPrice: false })), targetFile, targetTouched });
  function applyDraft(d: TxnDraft) {
    date = d.date;
    date2 = d.date2 ?? '';
    status = d.status ?? '';
    description = d.description;
    code = d.code ?? '';
    comment = d.comment ?? '';
    rows = d.postings.map(rowFrom);
    showMore = !!(code || otherNote() || date2);
  }

  /** What this is in the simple form, or null when it holds something that form has no field for. */
  function simple() {
    const odd = (r: Row) => !!(r.note.trim() || r.price.trim()) || Object.entries(r.keep).some(([k, v]) => v && !(k === 'type' && v === 'regular'));
    const used = rows.filter((r) => r.account.trim() || r.amount.trim() || odd(r));
    if (isEdit || code || date2 || used.length > 2 || used.some(odd)) return null;
    const quantity = (r: Row) => {
      const p = parseAmountInput(r.amount, styleOf(r.commodity || defaultCommodity).decimalMark);
      return p.quantity == null ? null : Number(p.quantity);
    };
    return quickOrder(used[0] ?? blank(), used[1] ?? blank(), app.isMoney, quantity);
  }
  function toSimple(): boolean {
    const q = simple();
    if (!q) return false;
    rows = [{ ...q.to, amount: q.amount, commodity: q.commodity }, { ...q.from, amount: '', commodity: '' }];
    kind = q.kind;
    mine = { kind: rows.some((r) => !!r.account), amount: !!q.amount, to: !!q.to.account, from: !!q.from.account };
    noteOpen = !!otherNote();
    return (quick = true);
  }
  const canSimplify = $derived(!quick && !raw && !isEdit && !!simple());
  /** Several lines: the total stays where it was paid from (or into), and one of the parts may be left blank. */
  function split() {
    const total = { ...rows[kind === 'received' ? 0 : 1]!, amount: '' };
    const part = { ...rows[kind === 'received' ? 1 : 0]!, amount: '' };
    const q = parsed[0]?.quantity;
    if (q) {
      total.amount = kind === 'received' ? rows[0]!.amount : `-${toJournalNumber(q, styleOf(parsed[0]!.commodity))}`;
      total.commodity = parsed[0]!.commodity === defaultCommodity ? '' : parsed[0]!.commodity;
    }
    part.commodity = total.commodity;
    rows = [part, { ...blank(), commodity: total.commodity }, total];
    allFields();
  }
  function allFields() {
    quick = false;
    like = null;
  }

  // Initialise each time the sheet opens, before it is drawn (the first field takes the focus).
  $effect.pre(() => {
    if (!editor.open) return;
    void editor.txn;
    void editor.initial;
    untrack(init);
  });

  function init() {
    errors = [];
    rawErrors = [];
    modeNote = '';
    autofilled = false;
    restored = false;
    targetTouched = false;
    quick = false;
    like = null;
    mine = { ...NOTHING };
    supposed = '';
    noteOpen = false;
    raw = editor.rawMode;
    applyDraft({ date: todayISO(), description: '', postings: [] });
    let d: TxnDraft | null = editor.initial;
    rawText = '';
    if (editor.txn) {
      rawText = app.sourceText(editor.txn, editor.files) ?? '';
      try {
        d = draftFromText(rawText);
      } catch (e) {
        fail(e);
      }
    }
    targetFile = app.targetFor(d?.date ?? todayISO());
    if (d) applyDraft(d);
    // Added while looking at one part of the journal: it belongs there.
    if (!editor.txn && splitTag && app.book.startsWith('=') && getTag(comment, splitTag) === null) comment = setTag(comment, splitTag, app.book.slice(1));
    if (d && !editor.txn) rawText = asText();
    while (rows.length < 2) rows.push(blank());
    if (!raw && toSimple() && !d) {
      // Paid with what is used most, until something else is chosen.
      const usual = byUse(app.txns, app.accounts.filter((a) => a.posted && app.isMoney(a.name)).map((a) => a.name))[0];
      if (usual) rows[1]!.account = usual;
      kind = 'spent';
      mine = { ...NOTHING };
      supposed = '';
    }
    inStep = pristine = JSON.stringify(formNow());
    untouched = editor.initial || isEdit ? '' : linesNow();
    pristineText = rawText;
    // Pick up where an unfinished entry was left.
    const kept = editor.initial ? null : editor.keptDraft<Form>(sourceNow());
    if (kept) {
      ({ date, date2, status, description, code, comment, targetFile, targetTouched } = kept.form);
      rows = kept.form.rows.map((r) => ({ ...r, key: key++, showNote: !!r.note, showPrice: !!r.price }));
      showMore = !!(code || otherNote() || date2);
      rawText = kept.rawText;
      raw = kept.raw;
      quick = false;
      if (kept.quick && !raw) toSimple();
      inStep = raw ? JSON.stringify(formNow()) : '';
      restored = true;
    }
  }
  let pristineText = '';
  /** The lines the form started with: only these may be filled in over. */
  let untouched = '';
  const linesNow = () => JSON.stringify(rows.map((r) => [r.account, r.amount, r.commodity, r.note]));
  const sourceNow = () => (editor.txn ? (app.sourceText(editor.txn, editor.files) ?? '') : '');
  const dirty = $derived(JSON.stringify(formNow()) !== pristine || (raw && rawText !== pristineText));

  // Keep what is typed on this device: closing the sheet, a stray tap or the phone
  // discarding the page must not lose it.
  $effect(() => {
    if (!editor.open) return;
    const d = { of: sourceNow(), raw, rawText, form: formNow(), quick };
    if (dirty) editor.keepDraft(d.of, d);
    else if (untrack(() => restored)) editor.keepDraft(d.of, null);
  });
  function closed() {
    if (!dirty || saving) return;
    const of = sourceNow();
    toasts.show(isEdit ? 'Your changes are kept until you open this again' : 'Your unfinished entry is kept', { action: { label: 'Throw away', run: () => editor.keepDraft(of, null) } });
  }
  editor.leaving = closed;
  function startOver() {
    editor.keepDraft(sourceNow(), null);
    untrack(init);
  }
  function fail(e: unknown) {
    errors = e instanceof SaveError ? e.errors : [{ kind: 'internal', message: (e as Error).message }];
    errorTitle = e instanceof SaveError && e.conflicts.length ? 'Changed somewhere else' : 'Not saved yet';
  }

  // New entries go to the file for their year (split-by-year journals) unless the user picked one.
  $effect(() => {
    const d = date;
    if (editor.open && !isEdit && !targetTouched) targetFile = untrack(() => app.targetFor(d));
  });

  // Autofill postings from the most recent transaction with the same payee (like `hledger add`).
  async function autofill(payee: string) {
    if (isEdit || (autofilled && !quick)) return;
    type T = import('$lib/contracts/engine').Txn;
    const same = (t: T) => !!t.source && (t.description === payee || splitDescription(t.description).payee === payee);
    let prev = [...app.txns].reverse().find(same);
    if (!prev && app.engine) {
      // Older than the loaded window: ask hledger for this payee's transactions.
      const re = payee.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      prev = (await app.engine.transactions({ query: [`desc:^${re}`] }).catch(() => [])).filter(same).pop();
    }
    if (quick) return prev ? likeLast(prev) : likeOthers(payee);
    if (!prev || (linesNow() !== untouched && rows.some((r) => r.account || r.amount || r.note))) return;
    // From its own text: what was written, without amounts hledger worked out or lines added by rules.
    const text = app.sourceText(prev);
    if (!text) return;
    try {
      const d = draftFromText(text);
      description = d.description;
      rows = d.postings.map(({ comment: _c, assertion: _a, status: _s, ...p }) => rowFrom(p));
      if (rows.length === 2 && rows.every((r) => r.amount) && !rows.some((r) => r.price || r.keep.cost)) rows[1]!.amount = '';
      while (rows.length < 2) rows.push(blank());
      autofilled = true;
    } catch {
      /* unusual text: leave the form as it is */
    }
  }

  /** The simple form: what was typed or chosen stays; the rest is as it was last time. */
  function likeLast(prev: import('$lib/contracts/engine').Txn | undefined) {
    like = null;
    const text = prev && app.sourceText(prev);
    if (!text) return;
    try {
      const lines = draftFromText(text).postings.map(({ comment: _c, assertion: _a, status: _s, ...p }) => p);
      const [a, b] = lines.map(rowFrom);
      const plain = (r: Row | undefined): r is Row => !!r && !r.price && !Object.entries(r.keep).some(([k, v]) => v && !(k === 'type' && v === 'regular'));
      const q = lines.length === 2 && plain(a) && plain(b) ? quickOrder(a, b, app.isMoney, (r) => (r.amount ? Number(parseAmountInput(r.amount, styleOf(r.commodity || defaultCommodity).decimalMark).quantity ?? NaN) : null)) : null;
      if (!q) {
        like = { date: prev.date, split: lines };
        return;
      }
      if (q.kind !== kind && (mine.kind || mine.to || mine.from)) return;
      kind = q.kind;
      if (!mine.to) rows[0]!.account = q.to.account;
      if (!mine.from) rows[1]!.account = q.from.account;
      if (!mine.amount) {
        rows[0]!.amount = q.amount;
        rows[0]!.commodity = q.commodity === defaultCommodity ? '' : q.commodity;
      }
      if (!(mine.to && mine.from && mine.amount)) like = { date: prev.date, split: null };
    } catch {
      /* unusual text: leave the form as it is */
    }
  }
  /** A new name: the category of entries that look like it, when they agree. Who paid how stays open. */
  function likeOthers(payee: string) {
    like = null;
    const side = kind === 'received' ? 1 : 0;
    const own = side ? mine.from : mine.to;
    if (supposed && !own && rows[side]!.account === supposed) rows[side]!.account = '';
    supposed = '';
    if (own || kind === 'moved') return;
    const p = parsed[0];
    const amount = mine.kind && p?.quantity ? Number(p.quantity) * (side ? 1 : -1) : 0;
    const types = mine.kind ? (side ? 'R' : 'X') : 'XR';
    const s = learned.suggest({ text: payee, account: '', commodity: p?.commodity ?? defaultCommodity, amount, date }, (a) => types.includes(app.typeOf(a) ?? '-'));
    if (!s) return;
    if ((app.typeOf(s.category) === 'R') !== (side === 1)) {
      // Money in instead of out: the account it was to be paid with is the one it goes into.
      kind = side ? 'spent' : 'received';
      rows[side]!.account = rows[1 - side]!.account;
      mine = { ...mine, to: mine.from, from: mine.to };
      rows[1 - side]!.account = s.category;
    } else rows[side]!.account = s.category;
    supposed = s.category;
    like = { date: '', split: null, others: s };
  }
  function useSplit() {
    rows = like!.split!.map(rowFrom);
    if (rows.length === 2 && rows.every((r) => r.amount) && !rows.some((r) => r.price || r.keep.cost)) rows[1]!.amount = '';
    allFields();
  }

  const parsed = $derived(
    rows.map((r) => {
      const c0 = r.commodity || defaultCommodity;
      const p = parseAmountInput(r.amount, styleOf(c0).decimalMark);
      return { ...p, commodity: p.commodity ?? c0 };
    }),
  );
  const prices = $derived(
    rows.map((r) => {
      if (!r.price.trim()) return null;
      const p = parseAmountInput(r.price, styleOf(defaultCommodity).decimalMark);
      return { ...p, commodity: p.commodity ?? defaultCommodity };
    }),
  );
  /** What each line counts for when balancing: an amount with a price counts at that price. */
  const counted = $derived(
    parsed.map((p, i) => {
      const price = prices[i];
      const lot = !!rows[i]?.keep.cost;
      if (p.quantity == null || !price?.quantity) return { quantity: p.quantity, commodity: p.commodity, hasCost: lot };
      const q = rows[i]!.priceKind === '@' ? dec(p.quantity).times(price.quantity) : dec(price.quantity).abs().times(p.quantity.startsWith('-') ? -1 : 1);
      return { quantity: q.toString(), commodity: price.commodity, hasCost: lot };
    }),
  );
  const balance = $derived(balanceOf(counted.filter((_, i) => rows[i]?.keep.type !== 'virtual')));
  const inferred = $derived.by(() => {
    if (balance.status !== 'ok' || balance.blanks !== 1) return null;
    const left = [...balance.sums.entries()].filter(([, v]) => !v.isZero());
    if (left.length !== 1) return null;
    const [c, v] = left[0]!;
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
  const amountErrors = $derived(parsed.map((p, i) => p.error ?? prices[i]?.error));
  const filledRows = $derived(rows.filter((r) => r.account.trim()));
  /** Why Save is disabled, in words (null = can save). */
  const blocked = $derived.by(() => {
    if (!date) return 'Choose a date';
    if (!description.trim()) return 'Add a description';
    const orphan = rows.findIndex((r) => !r.account.trim() && r.amount.trim());
    if (orphan >= 0) return `Posting ${orphan + 1} has an amount but no account`;
    const bad = amountErrors.findIndex(Boolean);
    if (bad >= 0) return `Amount ${bad + 1} isn't a number`;
    if (filledRows.length < 2 && !filledRows.some((r) => r.keep.type === 'virtual')) return 'Enter at least two accounts';
    if (balance.status === 'unbalanced') return balance.blanks > 1 ? 'Leave at most one amount blank' : `Off by ${unbalancedBy}`;
    const priceless = rows.findIndex((r) => r.price.trim() && !r.amount.trim());
    if (priceless >= 0) return `Posting ${priceless + 1} has a price but no amount`;
    return null;
  });
  const missing = $derived.by(() => {
    const [to, from] = rows;
    const p = parsed[0];
    if (!to || !from || !p) return '';
    if (p.error) return "The amount isn't a number";
    if (p.quantity == null) return 'Enter the amount';
    if (Number(p.quantity) <= 0) return 'Enter an amount above zero';
    if (!description.trim()) return kind === 'moved' ? 'Add a description' : kind === 'spent' ? 'Say who it went to' : 'Say who it came from';
    if (!to.account) return kind === 'spent' ? 'Choose what it was for' : kind === 'received' ? 'Choose where it was paid into' : 'Choose where it went';
    if (!from.account) return kind === 'spent' ? 'Choose what you paid with' : 'Choose where it came from';
    if (to.account === from.account) return 'Choose two different accounts';
    return date ? null : 'Choose a date';
  });
  const canSave = $derived(!saving && (quick ? missing : blocked) === null);
  const total = $derived(quick && parsed[0]?.quantity && !parsed[0].error ? formatAmount({ commodity: parsed[0].commodity, quantity: parsed[0].quantity, style: styleOf(parsed[0].commodity) }) : '');

  function toDraft(): TxnDraft {
    const postings: PostingDraft[] = [];
    rows.forEach((r, i) => {
      if (!r.account.trim()) return;
      const p = parsed[i]!;
      const pd: PostingDraft = { ...r.keep, account: r.account.trim() };
      if (r.note.trim()) pd.comment = r.note.trim();
      if (p.quantity != null) {
        pd.amount = toJournalNumber(withTypedZeros(p.quantity, r.amount), styleOf(p.commodity));
        pd.commodity = p.commodity;
        const price = prices[i];
        if (price?.quantity) {
          const wrote = /^[\d.,]+$/.test(r.price.trim()) ? journalAmount(price.commodity, price.quantity, styleOf(price.commodity)) : r.price.trim();
          pd.cost = `${r.priceKind} ${wrote}`;
        }
      }
      postings.push(pd);
    });
    const d: TxnDraft = { date, description: description.trim(), postings };
    if (date2) d.date2 = date2;
    if (status) d.status = status;
    if (code.trim()) d.code = code.trim();
    if (comment.trim()) d.comment = comment.replace(/\s+$/, '');
    return d;
  }

  const asText = () => writer.formatTxn(toDraft(), writer.inferStyle(editor.files[editor.txn?.source?.file ?? targetFile] ?? ''));
  const textDraft = $derived.by(() => {
    try {
      // One dated entry and nothing else can go back into the form.
      return rawText.split('\n').filter((l) => /^\S/.test(l) && !/^[;#*]/.test(l)).length === 1 ? draftFromText(rawText.trim()) : null;
    } catch {
      return null;
    }
  });

  async function save() {
    const of = sourceNow();
    saving = true;
    errors = [];
    try {
      const t = editor.txn;
      if (raw) {
        if (t) await app.replaceTxnText(t, rawText, editor.files);
        else await app.applyPatches([{ op: 'append', file: targetFile, text: rawText.replace(/\s+$/, '') }], textDraft ? `add “${textDraft.description}”` : 'add transactions');
      } else if (t) await app.editTxn(t, toDraft(), editor.files);
      else await app.addTxn(toDraft(), targetFile);
      const run = app.undoLast();
      editor.keepDraft(of, null);
      editor.open = false;
      toasts.show(isEdit ? 'Saved' : 'Added', { tone: 'ok', ...(run ? { action: { label: 'Undo', run } } : {}) });
    } catch (e) {
      fail(e);
    } finally {
      saving = false;
    }
  }

  let confirming = $state(false);
  async function remove() {
    if (!editor.txn) return;
    if (!confirming) {
      confirming = true;
      return;
    }
    const of = sourceNow();
    saving = true;
    try {
      await app.deleteTxn(editor.txn, editor.files);
      editor.keepDraft(of, null);
      editor.open = false;
    } catch (e) {
      fail(e);
    } finally {
      saving = false;
      confirming = false;
    }
  }

  let wasQuick = false;
  // Both directions carry what was typed; text nobody changed keeps its own layout.
  function toggleRaw() {
    modeNote = '';
    if (!raw) {
      if (JSON.stringify(formNow()) !== inStep || !rawText) rawText = asText();
      wasQuick = quick;
      quick = false;
    } else if (rawText.trim() !== '') {
      if (!textDraft) {
        modeNote = 'This text holds more than one entry (or something the form has no field for), so it can only be edited as text.';
        return;
      }
      applyDraft(textDraft);
      while (rows.length < 2) rows.push(blank());
    }
    raw = !raw;
    if (!raw && wasQuick) toSimple();
    inStep = JSON.stringify(formNow());
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let checked = $state('');
  $effect(() => {
    if (!raw || !editor.open || !app.engine || !app.vault) return;
    const text = rawText;
    const engine = app.engine;
    const root = app.vault.rootFile;
    clearTimeout(timer);
    let on = true;
    timer = setTimeout(async () => {
      let found: EngineError[];
      try {
        const from = editor.files;
        const files = editor.txn
          ? writer.apply(from, writer.planReplaceText(makeSnapshot(from, root), editor.txn, text))
          : writer.apply(from, [{ op: 'append', file: targetFile, text }]);
        found = text.trim() ? await engine.check(makeSnapshot(files, root)) : [];
      } catch (e) {
        found = [{ kind: 'internal', message: (e as Error).message }];
      }
      if (!on) return;
      rawErrors = found;
      checked = text;
    }, 450);
    return () => (on = false);
  });

  const half = $derived(entryMark({ status, postings: rows.filter((r) => r.account.trim()).map((r) => ({ account: r.account.trim(), status: r.keep.status ?? '' })) }, app.onStatement) === 'part');
  const withMark = (keep: Row['keep'], s: Status | undefined): Row['keep'] => {
    const { status: _s, ...rest } = keep;
    return s ? { ...rest, status: s } : rest;
  };
  function markLine(i: number, cleared: boolean) {
    const d = setMarks({ status, postings: rows.map((r) => ({ account: r.account.trim(), status: r.keep.status ?? '' })) }, [i], cleared ? '*' : '', app.onStatement);
    status = d.status;
    rows.forEach((r, k) => (r.keep = withMark(r.keep, d.postings[k]!.status)));
  }
  function flipSign(i: number) {
    const r = rows[i]!;
    const v = r.amount.trim();
    r.amount = v.startsWith('-') ? v.slice(1) : v ? '-' + v : '-';
  }
</script>

{#snippet fileMenu()}
  <label class="target">
    <span class="sr-only">Save to file</span>
    <select class="input" bind:value={targetFile} onchange={() => (targetTouched = true)}>
      {#each journalFiles as f (f)}<option value={f}>{f}</option>{/each}
    </select>
  </label>
{/snippet}
{#snippet part()}
  {#if splitTag && bareTag}
    <label class="check"><input type="checkbox" checked={partOf !== null} onchange={(e) => (comment = setTag(comment, splitTag, e.currentTarget.checked ? '' : null))} /> {splitTag[0]!.toUpperCase() + splitTag.slice(1)}</label>
  {:else if splitTag}
    <div class="field">
      <label class="label" for="txn-part">{splitTag[0]!.toUpperCase() + splitTag.slice(1)}</label>
      <Autocomplete id="txn-part" label={splitTag} bind:value={() => partShown, setPart} options={app.bookValues.filter(Boolean)} placeholder={partFromLines ? `${partFromLines} (from its lines or accounts)` : app.books?.other || 'None'} />
    </div>
  {/if}
{/snippet}

<Sheet bind:open={editor.open} title={isEdit ? 'Edit' : 'New transaction'} wide={raw} dock paper={quick} keepOpen={dirty} onclose={closed}>
  {#if errors.length}<ErrorPanel title={errorTitle} {errors} compact />{/if}
  {#if restored}<p class="restored"><mark>Unfinished</mark> This is what you had typed last time. <button class="link" type="button" onclick={startOver}>Start over</button></p>{/if}

  {#if !quick}
    <div class="mode">
      <div class="seg" role="group" aria-label="Edit as">
        <button type="button" aria-pressed={!raw} onclick={() => raw && toggleRaw()}>Form</button>
        <button type="button" aria-pressed={raw} onclick={() => !raw && toggleRaw()}>Text</button>
      </div>
      {#if canSimplify}<button class="link" type="button" onclick={toSimple}>Fewer fields</button>{/if}
      {#if !isEdit && journalFiles.length > 1}{@render fileMenu()}{/if}
    </div>
  {/if}
  {#if modeNote}<p class="small" role="status">{modeNote}</p>{/if}

  {#if quick}
    <form class="form quick" onsubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
      <QuickForm bind:lines={rows} bind:kind bind:mine bind:date bind:description usual={defaultCommodity} onwho={autofill}>
        {#snippet hint()}
          <p class="small muted" role="status">{#if like?.split}Last time, on {dayMonth(like.date)}, this had {like.split.length} lines. <button type="button" class="link" onclick={useSplit}>Fill them in</button>{:else if like?.others}{app.label(like.others.category)}, {reason(like.others, description)}{:else if like}Filled in like last time, on {dayMonth(like.date)}{/if}</p>
        {/snippet}
      </QuickForm>
      {@render part()}
      {#if noteOpen}<label class="field"><span>Note</span><textarea class="input note" rows={Math.max(1, comment.split('\n').length)} bind:value={comment}></textarea></label>{/if}
      <div class="links">
        <button type="button" class="link" onclick={split}>Split between {kind === 'moved' ? 'accounts' : 'categories'}</button>
        {#if !noteOpen}<button type="button" class="link" onclick={() => (noteOpen = true)}>Add a note</button>{/if}
        <button type="button" class="link" onclick={allFields}>All fields</button>
      </div>
      <div>
        <div class="goes"><span class="muted">Goes into {#if journalFiles.length > 1}{@render fileMenu()}{:else}{targetFile}{/if}</span><button type="button" class="link" onclick={toggleRaw}>Edit as text</button></div>
        <pre class="preview">{narrowed(asText().trimEnd())}</pre>
      </div>
      <button type="submit" hidden aria-label="Save"></button>
    </form>
  {:else if raw}
    <label class="field">
      <span>Journal text</span>
      <textarea class="input" rows="10" bind:value={rawText} spellcheck="false" autocapitalize="off" aria-describedby="raw-status"></textarea>
    </label>
    <p id="raw-status" class="small" role="status">
      {#if !rawText.trim()}<span class="muted">Type or paste an entry.</span>
      {:else if checked !== rawText}<span class="muted">Checking…</span>
      {:else if rawErrors.length}<span class="neg">hledger: {rawErrors[0]?.message.split('\n').slice(-3).join(' ')}</span>
      {:else}<span class="muted">hledger can read this.</span>{/if}
    </p>
  {:else}
    <form class="form" onsubmit={(e) => { e.preventDefault(); if (canSave) void save(); }}>
      <div class="field">
        <label class="label" for="txn-desc">Description</label>
        <Autocomplete id="txn-desc" label="Description" bind:value={description} options={app.payees} placeholder="Who or what" onpick={autofill} />
      </div>
      <div class="row2">
        <label class="field"><span>Date</span><input class="input" type="date" bind:value={date} required /></label>
        <label class="field"><span>Status</span>
          <select class="input" bind:value={status} onchange={() => rows.forEach((r) => (r.keep = withMark(r.keep, '')))}><option value="">{half ? 'Partly cleared' : 'Not cleared'}</option><option value="!">Pending</option><option value="*">Cleared</option></select>
        </label>
      </div>
      {@render part()}

      <div class="postings" role="group" aria-label="Postings">
        {#each rows as r, i (r.key)}
          <div class="posting" class:more={rows.length > 2}>
            <Autocomplete id="acct-{r.key}" label="Account {i + 1}" bind:value={r.account} options={accountNames} placeholder={i === 0 ? 'expenses:food' : 'assets:checking'} />
            <div class="amt">
              <button type="button" class="sign" onclick={() => flipSign(i)} aria-label="Flip sign of amount {i + 1}">±</button>
              <input
                class="input num"
                inputmode="decimal"
                aria-label="Amount {i + 1}"
                aria-invalid={!!parsed[i]?.error}
                bind:value={r.amount}
                placeholder={!r.amount && inferred && balance.blanks === 1 ? inferred : '0.00'}
              />
              <label class="sr-only" for="comm-{r.key}">Commodity {i + 1}</label>
              <input id="comm-{r.key}" class="input comm" list="pl-commodities" bind:value={r.commodity} placeholder={defaultCommodity} autocapitalize="off" autocorrect="off" spellcheck="false" />
            </div>
            {#if rows.length > 2}
              <button type="button" class="icon-btn rm" onclick={() => (rows = rows.filter((x) => x.key !== r.key))} aria-label="Remove posting {i + 1}"><Icon name="x" size={18} /></button>
            {/if}
            <div class="extras">
              {#if r.keep.type && r.keep.type !== 'regular'}<span class="badge">{r.keep.type === 'virtual' ? '( ) virtual' : '[ ] balanced virtual'}</span>{/if}
              {#if r.keep.cost}<span class="badge">{r.keep.cost}</span>{/if}
              {#if r.keep.assertion}<span class="badge">balance {r.keep.assertion}</span><button type="button" class="link" onclick={() => (r.keep = { ...r.keep, assertion: undefined as never })}>Remove check</button>{/if}
              {#if r.showPrice || (!r.keep.cost && (parsed[i]?.quantity ?? null) !== null && parsed[i]!.commodity !== defaultCommodity)}
                <span class="price">
                  <label class="sr-only" for="pk-{r.key}">Price is</label>
                  <select id="pk-{r.key}" class="input" bind:value={r.priceKind}><option value="@">at, each</option><option value="@@">for, in total</option></select>
                  <input class="input num" inputmode="decimal" aria-label="Price {i + 1}" aria-invalid={!!prices[i]?.error} bind:value={r.price} placeholder={defaultCommodity === '$' ? '$0.00' : `0.00 ${defaultCommodity}`} autocapitalize="off" />
                </span>
              {:else if !r.keep.cost}<button type="button" class="link" onclick={() => (r.showPrice = true)}>Price</button>{/if}
              {#if r.showNote}
                <label class="sr-only" for="note-{r.key}">Note for posting {i + 1}</label>
                <input id="note-{r.key}" class="input pnote" bind:value={r.note} placeholder="Note" />
              {:else}<button type="button" class="link" onclick={() => (r.showNote = true)}>Note</button>{/if}
              {#if isEdit && (app.onStatement(r.account.trim()) || r.keep.status)}
                {@const m = markOf(status, r.keep.status)}
                <label class="mark"><input type="checkbox" checked={m === '*'} onchange={(e) => markLine(i, e.currentTarget.checked)} aria-label="Cleared: {r.account}" /> {#if m === '!'}<mark>Pending</mark>{:else}Cleared{/if}</label>
              {/if}
            </div>
          </div>
        {/each}
        <datalist id="pl-commodities">{#each commodityNames as c (c)}<option value={c}></option>{/each}</datalist>
      </div>
      <div class="under">
        <button type="button" class="link" onclick={() => rows.push(blank())}>Add a line</button>
        <p class="small" role="status" aria-live="polite">
          {#if balance.status === 'unbalanced'}<mark>{balance.blanks > 1 ? unbalancedBy : `Off by ${unbalancedBy}`}</mark>
          {:else if inferred}<span class="muted">The blank amount will be {inferred}</span>
          {:else if balance.status === 'ok'}<span class="muted">Balanced</span>
          {:else if balance.status === 'unknown'}<span class="muted">hledger checks the balance when you save</span>
          {:else}<span class="muted">One amount can be left blank</span>{/if}
        </p>
      </div>

      {#if showMore}
        <label class="field"><span>Note</span><textarea class="input note" rows={Math.max(2, comment.split('\n').length)} bind:value={comment} placeholder="Anything to remember; tags like receipt: https://…"></textarea></label>
        <div class="row2">
          <label class="field"><span>Code</span><input class="input" bind:value={code} placeholder="Check or invoice number" autocapitalize="off" /></label>
          <label class="field"><span>Second date</span><input class="input" type="date" bind:value={date2} /></label>
        </div>
      {:else}
        <button type="button" class="link" onclick={() => (showMore = true)}>Add a note, code or second date</button>
      {/if}
      <button type="submit" hidden aria-label="Save"></button>
    </form>
  {/if}

  {#snippet footer()}
    {#if quick}
      {#if missing && dirty}<span class="why" role="status">{missing}</span>{/if}
      <button class="btn primary big" type="button" onclick={save} disabled={!canSave}>{saving ? 'Saving…' : `Add ${total}`.trim()}</button>
    {:else}
      {#if !raw && blocked && dirty}<span class="why" role="status">{blocked}</span>{/if}
      {#if isEdit}
        <button class="btn danger" type="button" onclick={remove} disabled={saving}>{confirming ? 'Really delete?' : 'Delete'}</button>
        <span class="gap"></span>
      {/if}
      <button class="btn" type="button" onclick={() => { editor.open = false; closed(); }}>Close</button>
      <button class="btn primary" type="button" onclick={save} disabled={raw ? saving || !rawText.trim() || checked !== rawText || (rawErrors.length > 0 && !app.loadErrors.length) : !canSave}>
        {saving ? 'Saving…' : isEdit ? 'Save' : 'Add'}
      </button>
    {/if}
  {/snippet}
</Sheet>

<style>
  .form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; container-type: inline-size; }
  .quick { gap: 16px; }
  .mode { display: flex; gap: 6px 16px; align-items: center; flex-wrap: wrap; }
  .mode .seg { width: 11rem; }
  .mode .seg button { min-height: 36px; }
  .links { display: flex; flex-wrap: wrap; gap: 0 20px; }
  .goes { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0 8px; font-size: var(--fs-s); }
  .goes .target { display: inline-block; margin: 0 2px; vertical-align: middle; }
  .goes .target select { max-width: 11rem; }
  .preview { margin: 2px 0 0; padding: 11px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); font-size: var(--fs-xs); line-height: 1.55; overflow-x: auto; }
  .big { flex: 1; min-height: 54px; font-size: var(--fs); }
  .target { margin-left: auto; min-width: 0; }
  .target select { --h: 36px; padding-inline: 8px; font-size: var(--fs-s); max-width: 220px; }
  .restored { font-size: var(--fs-s); }
  .restored .link { display: inline; }
  .row2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: 12px; }
  .note { min-height: 0; font-family: var(--font); font-size: var(--fs); line-height: 1.4; resize: vertical; }
  .postings { border-top: 1px solid var(--border-2); }
  .posting { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 8px; align-items: start; padding: 10px 0 6px; border-bottom: 1px solid var(--border); }
  .posting.more { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto; }
  .amt { display: grid; grid-template-columns: auto minmax(0, 1fr) minmax(3.4rem, auto); gap: 4px; }
  .amt .num { text-align: right; }
  .sign { width: 38px; border: 1px solid var(--border-strong); border-radius: var(--radius); background: none; }
  .comm { width: 3.6rem; padding: 9px 4px; text-align: center; }
  .extras { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; }
  .extras .link { font-weight: 400; color: var(--text-3); min-height: 32px; }
  .mark { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; min-height: 40px; font-size: var(--fs-s); color: var(--text-2); }
  .price { display: grid; grid-template-columns: auto minmax(0, 8rem); gap: 4px; }
  .price .input, .pnote { --h: 38px; padding-inline: 9px; font-size: var(--fs-s); }
  .pnote { flex: 1 1 11rem; }
  .under { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px 16px; }
  .why { flex: 1 1 100%; font-size: var(--fs-s); }
  .gap { flex: 1; }
  @container (max-width: 480px) {
    .posting { grid-template-columns: minmax(0, 1fr); }
    .posting.more { grid-template-columns: minmax(0, 1fr) auto; }
    .posting > :global(.ac), .amt { grid-column: 1; }
    .rm { grid-row: 1; grid-column: 2; }
  }
</style>

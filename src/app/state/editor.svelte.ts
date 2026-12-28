// Which transaction sheets are open. One editor, one detail view, app-wide.
import type { Txn } from '$lib/contracts/engine';
import type { TxnDraft } from '$lib/contracts/writer';
import { app } from './app.svelte';

/** An unfinished entry, kept on this device until it is saved or thrown away. */
export interface KeptDraft<Form = unknown> {
  /** The source text of the entry being edited; '' for a new one. */
  of: string;
  raw: boolean;
  rawText: string;
  form: Form;
  /** It was in the simple form. */
  quick?: boolean;
}
/** Unfinished work on several entries is kept side by side; the oldest goes first. */
const KEPT = 5;

const draftKey = () => `pl:draft:${app.vault?.id ?? ''}`;

class EditorState {
  open = $state(false);
  /** The transaction being edited; null = new. */
  txn = $state.raw<Txn | null>(null);
  /** The files it was opened from: saving replays the change on the newest ones. */
  files = $state.raw<Record<string, string>>({});
  /** Pre-filled draft (duplicate, forecast). */
  initial = $state.raw<TxnDraft | null>(null);
  /** Open straight into raw-text mode. */
  rawMode = $state(false);

  detailOpen = $state(false);
  detail = $state.raw<Txn | null>(null);
  detailFiles = $state.raw<Record<string, string>>({});

  private start(txn: Txn | null, files: Record<string, string>, initial: TxnDraft | null, raw: boolean) {
    this.txn = txn;
    this.files = files;
    this.initial = initial;
    this.rawMode = raw;
    this.detailOpen = false;
    this.open = true;
  }
  openNew(initial: TxnDraft | null = null) {
    this.start(null, app.files, initial, false);
  }
  openEdit(txn: Txn, raw = false) {
    this.start(txn, this.detail === txn && this.detailOpen ? this.detailFiles : app.files, null, raw);
  }
  /** Called when an entry takes the place of the form beside it. */
  leaving: (() => void) | null = null;
  show(txn: Txn) {
    if (this.open) {
      this.leaving?.();
      this.open = false;
    }
    this.detail = txn;
    this.detailFiles = app.files;
    this.detailOpen = true;
  }

  private kept(): KeptDraft[] {
    try {
      const v = JSON.parse(localStorage.getItem(draftKey()) ?? '[]') as KeptDraft[] | KeptDraft;
      return Array.isArray(v) ? v : [v];
    } catch {
      return [];
    }
  }
  /** What was left unfinished for an entry (`of`: its source text, '' for a new one). */
  keptDraft<F>(of: string): KeptDraft<F> | null {
    return (this.kept().find((d) => d.of === of) as KeptDraft<F> | undefined) ?? null;
  }
  keepDraft(of: string, d: KeptDraft | null) {
    const list = this.kept().filter((k) => k.of !== of);
    if (d) list.push(d);
    try {
      if (list.length) localStorage.setItem(draftKey(), JSON.stringify(list.slice(-KEPT)));
      else localStorage.removeItem(draftKey());
    } catch {
      /* private mode: the draft lives only while the form is open */
    }
  }
}

export const editor = new EditorState();

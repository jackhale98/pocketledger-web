// Marking postings cleared from a list (an account's entries, Reconcile): find each one's
// text again, mark it, and save them all as one change.
import type { Posting, Status, Txn } from '$lib/contracts/engine';
import { dec } from '$lib/engine/decimal';
import { bottomUp } from '$lib/journal/bulk';
import { markOf, setMarks } from '$lib/journal/status';
import { draftFromTxn, writer } from '$lib/journal/writer';
import { makeSnapshot } from '$lib/vault';
import { app } from '../state/app.svelte';
import { plainDescription } from './names';

export interface Markable {
  txnIndex: number;
  date: string;
  description: string;
  posting: Posting;
  /** Which of the entry's lines in this account it is (0 = first), for lists whose amounts are converted. */
  nth?: number;
}

export const amountKey = (p: { amount: { commodity: string; quantity: string }[] }) => p.amount.map((a) => `${a.commodity} ${dec(a.quantity)}`).join(',');

const holds = (t: Txn | undefined, r: Markable): t is Txn => !!t?.source && t.description === r.description && t.postings.some((p) => !p.generated && p.account === r.posting.account);

/** The entry a row came from, as it is now. Numbers shift when a sync brings in entries, so check it is the same one. */
async function entryOf(r: Markable): Promise<Txn> {
  const hit = await app.findTxn(r.txnIndex, r.date);
  if (holds(hit, r)) return hit;
  const others = app.txns.filter((t) => t.date === r.date && holds(t, r) && t.postings.some((p) => p.account === r.posting.account && amountKey(p) === amountKey(r.posting)));
  if (others.length === 1) return others[0]!;
  throw new Error(`“${plainDescription(r.description)}” of ${r.date} is no longer where it was. Nothing was changed; try again.`);
}

/** `also` adds to the same change (a balance to record). */
export async function markPostings(rows: Markable[], status: Status, label: string, also: (files: Record<string, string>) => Record<string, string> = (f) => f): Promise<void> {
  const root = app.vault!.rootFile;
  for (let attempt = 0; ; attempt++) {
    const base = app.files;
    const found = new Map<string, { txn: Txn; rows: Markable[] }>();
    for (const r of rows) {
      const txn = await entryOf(r);
      const at = `${txn.source!.file}:${txn.source!.startLine}`;
      const entry = found.get(at) ?? { txn, rows: [] };
      entry.rows.push(r);
      found.set(at, entry);
    }
    if (app.files !== base && attempt < 3) continue; // a sync came in while looking
    let files = { ...base };
    for (const txn of bottomUp([...found.values()].map((e) => e.txn))) {
      const snap = makeSnapshot(files, root);
      const d = draftFromTxn(txn, snap);
      const own = txn.postings.filter((p) => !p.generated);
      const aligned = own.length === d.postings.length;
      const at = new Set<number>();
      for (const r of found.get(`${txn.source!.file}:${txn.source!.startLine}`)!.rows) {
        const here = d.postings.flatMap((p, i) => (p.account === r.posting.account ? [i] : []));
        const free = here.filter((i) => !at.has(i) && markOf(d.status, d.postings[i]!.status) !== status);
        const i = (aligned ? free.find((k) => amountKey(own[k]!) === amountKey(r.posting)) : undefined) ?? (r.nth != null ? free.find((k) => k === here[r.nth!]) : undefined) ?? free[0];
        if (i != null) at.add(i);
      }
      files = writer.apply(files, writer.planEdit(snap, txn, setMarks(d, at, status, app.onStatement)));
    }
    return app.commitFiles(also(files), label, { base });
  }
}

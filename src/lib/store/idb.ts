// A minimal promise wrapper over IndexedDB: open with an upgrade callback,
// run a transaction, await a request. Enough for the vault store; no
// dependency (Mycelium used Dexie — see docs/SYNC.md for why we don't).

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** The browser never answered. It may the next time. */
export class StorageSilent extends Error {
  override name = 'StorageSilent';
}

/** The browser dropped the connection before anything was done (iPhones do, to an app in the background). */
export class ConnectionLost extends Error {
  override name = 'ConnectionLost';
}

export function openDatabase(
  factory: IDBFactory,
  name: string,
  version: number,
  upgrade: (db: IDBDatabase, oldVersion: number, tx: IDBTransaction) => void,
  patience = 8000,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, version);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new StorageSilent("This browser's storage did not answer."));
    }, patience);
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion, req.transaction!);
    req.onsuccess = () => {
      const db = req.result;
      clearTimeout(timer);
      if (late) return db.close();
      // Let another tab with a newer schema upgrade instead of hanging on us.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => (clearTimeout(timer), reject(req.error ?? new Error(`Could not open ${name}`)));
    req.onblocked = () => reject(new Error(`${name} is open in an older tab; close it and reload`));
  });
}

/**
 * Run `body` inside one transaction and resolve with its return value once
 * the transaction commits. `body` must only issue IndexedDB requests (no
 * awaiting other promises), or the transaction auto-commits early.
 * Rejects with ConnectionLost where repeating it on a new connection is safe.
 */
export function transact<T>(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let result: T;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode);
    } catch (e) {
      reject((e as DOMException).name === 'InvalidStateError' ? new ConnectionLost((e as Error).message) : e);
      return;
    }
    // Something may have been written: only reading is safe to repeat.
    const failed = (e: DOMException | null, or: string) => reject(mode === 'readonly' && e && /connection|database server/i.test(e.message) ? new ConnectionLost(e.message) : (e ?? new Error(or)));
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => failed(tx.error, 'IndexedDB transaction failed');
    tx.onabort = () => failed(tx.error, 'IndexedDB transaction aborted');
    try {
      result = body(tx);
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}

export function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = factory.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

// UI-side Engine: forwards every call to the engine worker.
import type { Engine, EngineError } from '../contracts/engine';
import type { EngineMethod, Request, Response } from './rpc';

export class EngineCallError extends Error {
  constructor(readonly errors: EngineError[]) {
    super(errors.map((e) => e.message).join('\n'));
    this.name = 'EngineCallError';
  }
}

export interface EngineClientOptions {
  wasmUrl: string;
  size?: number;
  sha256?: string;
  reactor?: { wasmUrl: string; size?: number; jsffiUrl: string; sha256: string };
  /** How much of the engine is here, while it is being downloaded. */
  onProgress?: (percent: number) => void;
  onTiming?: (args: string[], ms: number, code: number) => void;
  /** Factory for tests; defaults to the bundled module worker. */
  createWorker?: () => Worker;
}

export type EngineClient = Engine & {
  ready: Promise<{ ms: number; mode: 'cli' | 'reactor' }>;
  terminate(): void;
};

export function createEngineClient(opts: EngineClientOptions): EngineClient {
  const worker =
    opts.createWorker?.() ?? new Worker(new URL('../../worker/engine.worker.ts', import.meta.url), { type: 'module', name: 'hledger' });
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  let readyResolve!: (v: { ms: number; mode: 'cli' | 'reactor' }) => void;
  let readyReject!: (e: unknown) => void;
  const ready = new Promise<{ ms: number; mode: 'cli' | 'reactor' }>((res, rej) => {
    readyResolve = res;
    readyReject = rej;
  });
  worker.onmessage = (ev: MessageEvent<Response>) => {
    const m = ev.data;
    if (m.type === 'ready') readyResolve({ ms: m.ms, mode: m.mode });
    else if (m.type === 'init-error') readyReject(new Error(m.message));
    else if (m.type === 'progress') opts.onProgress?.(m.percent);
    else if (m.type === 'timing') opts.onTiming?.(m.args, m.ms, m.code);
    else if (m.type === 'result') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new EngineCallError(m.errors));
    }
  };
  // The worker itself is gone: nothing it was asked, or will be, gets an answer.
  let dead: EngineCallError | null = null;
  worker.onerror = (e) => {
    dead = new EngineCallError([{ kind: 'internal', message: e.message || 'hledger could not be loaded. Check your connection and try again.' }]);
    readyReject(dead);
    for (const p of pending.values()) p.reject(dead);
    pending.clear();
  };
  const init: Request = { type: 'init', wasmUrl: opts.wasmUrl, ...(opts.size ? { size: opts.size } : {}), ...(opts.sha256 ? { sha256: opts.sha256 } : {}), ...(opts.reactor ? { reactor: opts.reactor } : {}) };
  worker.postMessage(init);

  const call = (method: EngineMethod, args: unknown[]) =>
    new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const req: Request = { type: 'call', id, method, args };
      try {
        worker.postMessage(req);
      } catch (e) {
        // Svelte's reactive arrays and objects can't be cloned to a worker: send plain copies.
        if ((e as DOMException).name !== 'DataCloneError') {
          pending.delete(id);
          throw e;
        }
        worker.postMessage({ ...req, args: JSON.parse(JSON.stringify(args)) as unknown[] });
      }
    });

  const methods: EngineMethod[] = [
    'load', 'check', 'transactions', 'register', 'balance', 'periodicBalance', 'balanceSheet', 'incomeStatement',
    'cashFlow', 'budget', 'accounts', 'commodities', 'payees', 'csvPreview', 'raw', 'version',
  ];
  const client = { ready, terminate: () => worker.terminate() } as EngineClient;
  for (const m of methods) (client as unknown as Record<string, unknown>)[m] = (...args: unknown[]) => call(m, args);
  return client;
}

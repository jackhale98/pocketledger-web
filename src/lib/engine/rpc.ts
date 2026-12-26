// Message protocol between the UI thread and the engine worker.
import type { Engine, EngineError } from '../contracts/engine';

export type EngineMethod = keyof Engine;

export type Request =
  | { type: 'init'; wasmUrl: string; size?: number; sha256?: string; reactor?: { wasmUrl: string; size?: number; jsffiUrl: string; sha256: string } }
  | { type: 'call'; id: number; method: EngineMethod; args: unknown[] };

export type Response =
  | { type: 'ready'; ms: number; mode: 'cli' | 'reactor' }
  | { type: 'init-error'; message: string }
  /** The engine is being downloaded (the first time only). */
  | { type: 'progress'; percent: number }
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; errors: EngineError[] }
  | { type: 'timing'; args: string[]; ms: number; code: number };

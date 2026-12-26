// Getting hledger into the browser: every way it can go wrong has to end, and soon.
import { describe, expect, it, vi } from 'vitest';
import { createEngineClient } from '$lib/engine/client';
import { DownloadError, getEngine } from '$lib/engine/download';

const WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]); // the smallest module there is
const url = 'https://app.example/wasm/hledger.wasm';
const size = WASM.length;

/** A response that sends `parts` and then ends, or falls silent. */
function answer(parts: Uint8Array[], then: 'end' | 'silence' | 'break' = 'end') {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(p);
        if (then === 'end') c.close();
        if (then === 'break') c.error(new TypeError('network'));
      },
    }),
    { headers: { 'Content-Type': 'application/wasm' } },
  );
}

/** Enough of CacheStorage. */
function cacheOf(kept: Record<string, Response> = {}) {
  const cache = {
    match: async (u: string) => kept[u]?.clone(),
    put: async (u: string, r: Response) => void (kept[u] = r),
    delete: async (u: string) => delete kept[u],
  };
  return { kept, caches: { open: async () => cache } as unknown as CacheStorage };
}

describe('getting the engine', () => {
  it('downloads once, says how far it is, and keeps it', async () => {
    const { kept, caches } = cacheOf();
    const get = vi.fn(async () => answer([WASM.slice(0, 3), WASM.slice(3)]));
    const seen: number[] = [];
    expect(await getEngine(url, { size, fetch: get, caches, onProgress: (n) => seen.push(n) })).toBeInstanceOf(WebAssembly.Module);
    expect(seen).toEqual([3, 8]);
    await vi.waitFor(() => expect(kept[url]).toBeDefined());
    expect(await getEngine(url, { size, fetch: get, caches })).toBeInstanceOf(WebAssembly.Module);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('gets it again when the kept copy is damaged', async () => {
    const { kept, caches } = cacheOf({ [url]: new Response('half a file', { headers: { 'Content-Type': 'application/wasm' } }) });
    expect(await getEngine(url, { size, fetch: async () => answer([WASM]), caches })).toBeInstanceOf(WebAssembly.Module);
    await vi.waitFor(async () => expect((await kept[url]!.clone().arrayBuffer()).byteLength).toBe(size));
  });

  it('tries a second time after a connection that breaks, falls silent or is cut short', async () => {
    for (const first of [() => answer([WASM.slice(0, 3)], 'break'), () => answer([WASM.slice(0, 3)], 'silence'), () => answer([WASM.slice(0, 3)])]) {
      const get = vi.fn(async () => answer([WASM])).mockImplementationOnce(async () => first());
      expect(await getEngine(url, { size, fetch: get, caches: undefined, patience: 30 })).toBeInstanceOf(WebAssembly.Module);
      expect(get).toHaveBeenCalledTimes(2);
    }
  });

  it('gives up with a reason, and keeps nothing', async () => {
    const { kept, caches } = cacheOf();
    const silent = vi.fn(() => new Promise<Response>(() => {}));
    await expect(getEngine(url, { size, fetch: silent, caches, patience: 20 })).rejects.toThrow(/Check your connection/);
    expect(silent).toHaveBeenCalledTimes(2);
    // A hotel's sign-in page, sent in its place.
    await expect(getEngine(url, { size, fetch: async () => new Response('<html>Welcome</html>'), caches, patience: 20 })).rejects.toBeInstanceOf(DownloadError);
    await expect(getEngine(url, { size, fetch: async () => new Response('', { status: 404 }), caches })).rejects.toThrow(/HTTP 404/);
    expect(kept).toEqual({});
  });

  it('does without a cache that never answers', async () => {
    vi.useFakeTimers();
    try {
      const got = getEngine(url, { size, fetch: async () => answer([WASM]), caches: { open: () => new Promise(() => {}) } as unknown as CacheStorage });
      await vi.advanceTimersByTimeAsync(3000);
      expect(await got).toBeInstanceOf(WebAssembly.Module);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('a worker that never loads fails what was asked of it, and what is asked later', async () => {
  const worker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
  const engine = createEngineClient({ wasmUrl: url, createWorker: () => worker });
  const asked = engine.payees();
  worker.onerror!({ message: '' } as ErrorEvent);
  await expect(engine.ready).rejects.toThrow(/could not be loaded/);
  await expect(asked).rejects.toThrow(/could not be loaded/);
  await expect(engine.accounts()).rejects.toThrow(/could not be loaded/);
});

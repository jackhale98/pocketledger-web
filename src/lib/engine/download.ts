// Getting hledger into the browser: from the copy kept on the device, or downloaded once,
// with word of how far it is, and an end if the line goes quiet.

/** Shared with the service worker (scripts/sw.js), which answers from it when there is no connection. */
export const ENGINE_CACHE = 'pl-engine';

/** hledger could not be fetched; trying another build of it would not help. */
export class DownloadError extends Error {
  override name = 'DownloadError';
}

export interface DownloadOptions {
  /** Its exact size, known when the site is built: anything else is not the engine. */
  size?: number;
  onProgress?: (loaded: number) => void;
  /** Give up on a connection that sends nothing for this long (ms). */
  patience?: number;
  fetch?: typeof fetch;
  caches?: CacheStorage | undefined;
}

const CONNECTION = 'hledger could not be downloaded. Check your connection and try again.';

/** The promise's result, or `other` when it fails or takes longer than `ms`. */
const orElse = <T, U>(p: Promise<T>, ms: number, other: U): Promise<T | U> =>
  Promise.race([p.catch(() => other), new Promise<U>((done) => setTimeout(() => done(other), ms))]);

/** The engine, compiled. */
export async function getEngine(url: string, o: DownloadOptions = {}): Promise<WebAssembly.Module> {
  const store = 'caches' in o ? o.caches : (globalThis as { caches?: CacheStorage }).caches;
  const cache = store ? await orElse(store.open(ENGINE_CACHE), 3000, null) : null;
  const kept = cache ? await orElse(cache.match(url, { ignoreVary: true }), 3000, undefined) : undefined;
  if (kept) {
    try {
      return await compile(kept);
    } catch {
      await cache!.delete(url).catch(() => false); // damaged: get it again
    }
  }
  const bytes = await download(url, o);
  const module = await WebAssembly.compile(bytes);
  // For the next start, and for starting without a connection. Not waited for.
  void cache?.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } })).catch(() => {});
  return module;
}

async function compile(res: Response): Promise<WebAssembly.Module> {
  if (WebAssembly.compileStreaming && res.headers.get('content-type')?.includes('application/wasm')) return WebAssembly.compileStreaming(res);
  return WebAssembly.compile(await res.arrayBuffer());
}

async function download(url: string, o: DownloadOptions): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await attempt(url, o);
  } catch (e) {
    if (e instanceof DownloadError) throw e;
    // A dropped or silent connection is often fine a moment later.
    return attempt(url, o).catch((again: unknown) => {
      throw again instanceof DownloadError ? again : new DownloadError(CONNECTION);
    });
  }
}

async function attempt(url: string, { size = 0, onProgress, patience = 20_000, fetch: get = fetch }: DownloadOptions): Promise<Uint8Array<ArrayBuffer>> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet!: (e: Error) => void;
  const silence = new Promise<never>((_, no) => (quiet = no));
  silence.catch(() => {});
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      quiet(new Error('The connection went quiet'));
      stop.abort();
    }, patience);
  };
  try {
    heard();
    const res = await Promise.race([get(url, { signal: stop.signal }), silence]);
    if (!res.ok) throw new DownloadError(`hledger could not be downloaded (HTTP ${res.status}). Try again in a few minutes.`);
    let bytes = new Uint8Array(size || 1 << 20);
    let n = 0;
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), silence]);
      if (done) break;
      heard();
      if (n + value.length > bytes.length) {
        const more = new Uint8Array(Math.max(bytes.length * 2, n + value.length));
        more.set(bytes);
        bytes = more;
      }
      bytes.set(value, n);
      n += value.length;
      onProgress?.(n);
    }
    // Cut short, or not hledger at all (a hotel's sign-in page).
    if (size && n !== size) throw new Error(`${n} bytes instead of ${size}`);
    return n === bytes.length ? bytes : bytes.slice(0, n);
  } finally {
    clearTimeout(timer);
  }
}

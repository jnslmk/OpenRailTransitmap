/**
 * Where the rail archive's byte ranges come from.
 *
 * The library's own source leaves every range to the browser's HTTP cache.
 * Chromium takes parallel range requests for one URL through that cache one at
 * a time, and on a slow link it did not keep them. So ranges are asked for
 * past it, in parallel, and kept in Cache Storage under the archive's ETag.
 * The header alone keeps the browser's freshness rules: it says which archive
 * this is.
 */
import { EtagMismatch, FetchSource, type RangeResponse, type Source } from 'pmtiles';

/** Not prefixed `openrail-offline-`, which the service worker clears. */
export const TILE_CACHE = 'openrail-tiles-v1';
/** A long session of panning, well short of what browsers allow a site. */
export const TILE_CACHE_BYTES = 40 * 1024 * 1024;

type Store = {
  cache: Cache;
  /** Bytes held by each entry, oldest first. */
  entries: Map<string, number>;
  total: number;
};

export class CachedSource implements Source {
  private readonly direct: FetchSource;
  private readonly url: string;
  private readonly maxBytes: number;
  private readonly storage: CacheStorage | null | undefined;
  private store: Promise<Store | null> | undefined;
  /** The archive the entries in the store belong to. */
  private etag: string | undefined;
  /** Deduplicate concurrent range fetches (e.g. shared PMTiles leaf directories). */
  private readonly inFlight = new Map<
    string,
    { promise: Promise<RangeResponse>; controller: AbortController; waiters: number }
  >();

  constructor(url: string, options: { maxBytes?: number; storage?: CacheStorage | null } = {}) {
    this.url = url;
    this.maxBytes = options.maxBytes ?? TILE_CACHE_BYTES;
    // Absent outside secure contexts, whatever the types say.
    this.storage = options.storage === undefined ? globalThis.caches : options.storage;
    this.direct = new FetchSource(url);
  }

  getKey() {
    return this.url;
  }

  private storedUrl(key: string): string {
    try {
      return new URL(key, globalThis.location?.href).href;
    } catch {
      return key;
    }
  }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    // The header, or an archive with no ETag the library trusts: without one
    // there is no telling which build a kept range came from.
    if (offset === 0 || !etag) return this.direct.getBytes(offset, length, signal, etag);

    const store = await this.open(etag);
    signal?.throwIfAborted();
    const key = `${this.url}?etag=${encodeURIComponent(etag)}&range=${offset}-${length}`;
    if (store && store.entries.has(this.storedUrl(key))) {
      const data = await this.read(store, key);
      signal?.throwIfAborted();
      if (data?.byteLength === length) return { data, etag };
    }

    let entry = this.inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = (async (): Promise<RangeResponse> => {
        const response = await fetch(this.url, {
          signal: controller.signal,
          cache: 'no-store',
          headers: { range: `bytes=${offset}-${offset + length - 1}` },
        });
        const received = response.headers.get('etag');
        const current = received?.startsWith('W/') ? null : received;
        if (response.status === 416 || (current && current !== etag)) {
          // The archive was replaced. The header has to come past the HTTP cache,
          // or the library's retry reads the old one again.
          this.direct.mustReload = true;
          throw new EtagMismatch(`${this.url} is no longer ${etag}`);
        }
        if (response.status !== 206) throw new Error(`Bad response code: ${response.status}`);
        const data = await response.arrayBuffer();
        // Only what the server vouches for is kept.
        if (store && current === etag && data.byteLength === length) {
          void this.keep(store, key, data.slice(0));
        }
        return {
          data,
          etag: current ?? undefined,
          cacheControl: response.headers.get('cache-control') ?? undefined,
          expires: response.headers.get('expires') ?? undefined,
        };
      })();
      entry = { promise, controller, waiters: 0 };
      const currentEntry = entry;
      this.inFlight.set(key, currentEntry);
      const clear = () => {
        if (this.inFlight.get(key) === currentEntry) this.inFlight.delete(key);
      };
      // Both callbacks settle cleanly so a rejection is never unhandled if all callers abort.
      promise.then(clear, clear);
    }

    entry.waiters++;
    const currentEntry = entry;
    const onCallerAbort = () => {
      currentEntry.waiters--;
      if (currentEntry.waiters <= 0) {
        if (this.inFlight.get(key) === currentEntry) this.inFlight.delete(key);
        currentEntry.controller.abort();
      }
    };
    const response = await raceAbort(currentEntry.promise, signal, onCallerAbort);
    return { ...response, data: response.data.slice(0) };
  }

  /** The cache, holding nothing but the archive called `etag`. Null without one. */
  private open(etag: string): Promise<Store | null> {
    if (this.etag === etag && this.store) return this.store;
    this.etag = etag;
    const earlier = this.store;
    this.store = (async () => {
      try {
        const previous = await earlier;
        const cache = previous?.cache ?? (await this.storage?.open(TILE_CACHE));
        if (!cache) return null;
        const store: Store = { cache, entries: new Map(), total: 0 };
        const mine = `etag=${encodeURIComponent(etag)}&`;
        const stale: Request[] = [];
        for (const request of await cache.keys()) {
          const range = new URL(request.url).search;
          const bytes = Number(/&range=\d+-(\d+)$/.exec(range)?.[1]);
          if (range.startsWith(`?${mine}`) && bytes) {
            store.entries.set(request.url, bytes);
            store.total += bytes;
          } else stale.push(request);
        }
        // Keys carry the ETag, so stale entries can never be served; drop them
        // behind the first range instead of making a returning visitor wait.
        if (stale.length) {
          void Promise.all(stale.map((request) => cache.delete(request).catch(() => {})));
        }
        await this.trim(store, this.maxBytes);
        return store;
      } catch {
        // Private windows and full disks refuse the whole API.
        return null;
      }
    })();
    return this.store;
  }

  private async read(store: Store, key: string): Promise<ArrayBuffer | undefined> {
    try {
      return await (await store.cache.match(key))?.arrayBuffer();
    } catch {
      return undefined;
    }
  }

  private async keep(store: Store, key: string, data: ArrayBuffer) {
    if (data.byteLength > this.maxBytes) return;
    try {
      await store.cache.put(key, new Response(data));
      const stored = this.storedUrl(key);
      store.total += data.byteLength - (store.entries.get(stored) ?? 0);
      store.entries.set(stored, data.byteLength);
      await this.trim(store, this.maxBytes);
    } catch {
      // No room. Give some back, so that newer ranges have a place.
      await this.trim(store, store.total / 2).catch(() => {});
    }
  }

  /** Forget the oldest ranges until no more than `limit` bytes are kept. */
  private async trim(store: Store, limit: number) {
    for (const [key, bytes] of store.entries) {
      if (store.total <= limit) return;
      store.entries.delete(key);
      store.total -= bytes;
      await store.cache.delete(key);
    }
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
}

function raceAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbortCallback?: () => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbortCallback?.();
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      onAbortCallback?.();
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

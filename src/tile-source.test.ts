import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EtagMismatch } from 'pmtiles';
import { CachedSource, TILE_CACHE } from './tile-source.ts';

const URL_ = 'https://example.test/tiles/rail.pmtiles';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Just enough of Cache Storage: entries in insertion order. */
function fakeStorage(options: { full?: boolean; broken?: boolean } = {}) {
  const entries = new Map<string, ArrayBuffer>();
  const opened: string[] = [];
  const cache = {
    keys: () => Promise.resolve([...entries.keys()].map((url) => new Request(url))),
    match: (url: string) =>
      Promise.resolve(entries.has(url) ? new Response(entries.get(url)!.slice(0)) : undefined),
    put: async (url: string, response: Response) => {
      if (options.full) throw new DOMException('full', 'QuotaExceededError');
      entries.set(url, await response.arrayBuffer());
    },
    delete: (key: string | Request) =>
      Promise.resolve(entries.delete(typeof key === 'string' ? key : key.url)),
  };
  return {
    entries,
    opened,
    storage: {
      open: (name: string) => {
        opened.push(name);
        return options.broken ? Promise.reject(new Error('refused')) : Promise.resolve(cache);
      },
    } as unknown as CacheStorage,
  };
}

/** A server of one archive whose bytes are its offsets, replaceable mid-test. */
function fakeServer(etag: string | null = '"a"') {
  const server = { etag, requests: [] as { range: string; cache?: RequestCache }[] };
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range')!;
    server.requests.push({ range, cache: init.cache });
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range)!.map(Number);
    const data = new Uint8Array(to - from + 1).map((_, i) => (from + i) % 251);
    return Promise.resolve(
      new Response(data, {
        status: 206,
        headers: server.etag ? { etag: server.etag } : {},
      }),
    );
  }) as typeof fetch;
  return server;
}

const source = (fake: ReturnType<typeof fakeStorage>, maxBytes?: number) =>
  new CachedSource(URL_, { storage: fake.storage, maxBytes });
/** Ranges are stored without holding up the answer. */
const settled = () => new Promise((resolve) => setImmediate(resolve));
const bytes = (data: ArrayBuffer) => [...new Uint8Array(data)];

test('a range is fetched past the HTTP cache once, then read back from storage', async () => {
  const server = fakeServer();
  const cache = fakeStorage();
  const first = await source(cache).getBytes(100, 4, undefined, '"a"');
  await settled();
  const again = await source(cache).getBytes(100, 4, undefined, '"a"');
  assert.deepEqual(bytes(first.data), [100, 101, 102, 103]);
  assert.deepEqual(bytes(again.data), bytes(first.data));
  assert.equal(again.etag, '"a"');
  assert.deepEqual(server.requests, [{ range: 'bytes=100-103', cache: 'no-store' }]);
  assert.deepEqual(cache.opened, [TILE_CACHE, TILE_CACHE]);
});

test('parallel ranges are all asked for at once', async () => {
  const server = fakeServer();
  const s = source(fakeStorage());
  const reads = Promise.all([1, 2, 3].map((i) => s.getBytes(i * 10, 2, undefined, '"a"')));
  await reads;
  assert.equal(server.requests.length, 3);
});

test('the header and an archive without a strong ETag are left to the library', async () => {
  const server = fakeServer('W/"a"');
  const cache = fakeStorage();
  const s = source(cache);
  const header = await s.getBytes(0, 8);
  assert.equal(header.etag, undefined, 'a weak ETag says nothing about ranges');
  await s.getBytes(100, 4);
  await s.getBytes(100, 4);
  await settled();
  assert.equal(server.requests.length, 3);
  assert.equal(cache.entries.size, 0);
  assert.ok(server.requests.every((r) => r.cache !== 'no-store'));
});

test('a range the server does not vouch for is not kept', async () => {
  fakeServer(null);
  const cache = fakeStorage();
  const { data } = await source(cache).getBytes(100, 4, undefined, '"a"');
  await settled();
  assert.equal(data.byteLength, 4);
  assert.equal(cache.entries.size, 0);
});

test('an archive replaced mid-session is refused, and its header read afresh', async () => {
  const server = fakeServer();
  const cache = fakeStorage();
  const s = source(cache);
  await s.getBytes(100, 4, undefined, '"a"');
  await settled();
  server.etag = '"b"';
  await assert.rejects(s.getBytes(200, 4, undefined, '"a"'), EtagMismatch);
  await s.getBytes(0, 8);
  assert.equal(server.requests.at(-1)!.cache, 'reload');

  // What the old archive left behind goes with the first range of the new one.
  await s.getBytes(100, 4, undefined, '"b"');
  await settled();
  assert.deepEqual(
    [...cache.entries.keys()],
    [`${URL_}?etag=${encodeURIComponent('"b"')}&range=100-4`],
  );
});

test('older entries are dropped to keep within the bound, across sessions', async () => {
  const server = fakeServer();
  const cache = fakeStorage();
  const s = source(cache, 250);
  for (const offset of [1000, 2000, 3000]) {
    await s.getBytes(offset, 100, undefined, '"a"');
    await settled();
  }
  const offsets = () => [...cache.entries.keys()].map((k) => /range=(\d+)/.exec(k)![1]);
  assert.deepEqual(offsets(), ['2000', '3000']);

  const later = source(cache, 150);
  await later.getBytes(3000, 100, undefined, '"a"');
  assert.deepEqual(offsets(), ['3000']);
  assert.equal(server.requests.length, 3);

  await later.getBytes(5000, 200, undefined, '"a"');
  await settled();
  assert.deepEqual(offsets(), ['3000'], 'a range above the bound is not kept at all');
});

for (const [name, options] of [
  ['full', { full: true }],
  ['refused', { broken: true }],
] as const) {
  test(`with storage ${name} the ranges still arrive`, async () => {
    const server = fakeServer();
    const s = source(fakeStorage(options));
    for (let i = 0; i < 2; i++) {
      const { data } = await s.getBytes(100, 4, undefined, '"a"');
      assert.equal(data.byteLength, 4);
      await settled();
    }
    assert.equal(server.requests.length, 2);
  });
}

test('without Cache Storage the ranges still arrive in parallel', async () => {
  const server = fakeServer();
  const s = new CachedSource(URL_, { storage: null });
  await s.getBytes(100, 4, undefined, '"a"');
  assert.deepEqual(server.requests, [{ range: 'bytes=100-103', cache: 'no-store' }]);
});

test('stale archive entries are deleted in the background without blocking the first range', async () => {
  fakeServer('"b"');
  const staleKey = `${URL_}?etag=${encodeURIComponent('"a"')}&range=100-4`;
  let finishDelete!: () => void;
  const deleted: string[] = [];
  const entries = new Map<string, ArrayBuffer>([[staleKey, new ArrayBuffer(4)]]);
  const cache = {
    keys: () => Promise.resolve([...entries.keys()].map((url) => new Request(url))),
    match: (url: string) =>
      Promise.resolve(entries.has(url) ? new Response(entries.get(url)!.slice(0)) : undefined),
    put: async (url: string, response: Response) => {
      entries.set(url, await response.arrayBuffer());
    },
    delete: (key: string | Request) => {
      const url = typeof key === 'string' ? key : key.url;
      deleted.push(url);
      return new Promise<boolean>((resolve) => {
        finishDelete = () => resolve(entries.delete(url));
      });
    },
  };
  const s = new CachedSource(URL_, {
    storage: { open: () => Promise.resolve(cache) } as unknown as CacheStorage,
  });
  const result = await s.getBytes(200, 4, undefined, '"b"');
  assert.equal(result.data.byteLength, 4);
  assert.deepEqual(deleted, [staleKey]);
  assert.ok(entries.has(staleKey), 'getBytes resolved before delete finished');
  finishDelete();
  await settled();
  assert.ok(!entries.has(staleKey));
});

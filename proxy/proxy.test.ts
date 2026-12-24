import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { packWay, type PackedNetwork } from '../shared/disruption-network.ts';
import { operatingPoints, simplify } from '../pipeline/disruption-network.ts';
import type { DisruptionFeed } from '../shared/disruptions.ts';
import { cached } from './cache.ts';
import { normalise, type RawDisruption } from './normalise.ts';
import { createApp, createFeed, parseNetwork } from './server.ts';

const packed: PackedNetwork = {
  version: 1,
  points: { AA: [8, 50], 'B  B': [8.02, 50], 'BB X': [8.02, 50], CC: [9, 51] },
  ways: [
    packWay({
      id: '1',
      ref: '2800',
      coords: [
        [8, 50],
        [8.01, 50.001],
        [8.02, 50],
      ],
    }),
  ],
};
const network = parseNetwork(gzipSync(JSON.stringify(packed)));

const place = (ril100: string, langname: string) => ({ ril100, langname });
const record = (over: Partial<RawDisruption> = {}): RawDisruption => ({
  key: 'BZI_1',
  cause: 'Störung am Fahrweg',
  subcause: 'Weichenstörung',
  text: 'Text ',
  wirkungenMitVerkehrsarten: [
    { wirkung: 'AUSFALL', verkehrsarten: ['SPNV', 'SGV'] },
    { wirkung: 'UMLEITUNG', verkehrsarten: ['SGV'] },
  ],
  gleisEinschraenkung: 'SCHWER',
  zeitraum: { beginn: '2026-12-23T10:00:00', ende: '2026-12-23T12:00:00' },
  betriebsstellen: [],
  abschnitte: [
    { von: place('AA', 'A'), bis: place('BB  X', 'B'), streckennummer: 2800 },
    { von: place('BB  X', 'B'), bis: place('AA', 'A'), streckennummer: 2800 },
  ],
  koordinaten: [],
  geschlossen: false,
  abgelaufen: false,
  ...over,
});

test('a section is routed along the track once, whichever way DB lists it', () => {
  const d = normalise(record(), network)!;
  assert.equal(d.section, 'A \u2013 B');
  assert.deepEqual(d.geometry, [
    {
      type: 'LineString',
      coordinates: [
        [8, 50],
        [8.01, 50.001],
        [8.02, 50],
      ],
    },
  ]);
  assert.deepEqual(d.effects, [{ effect: 'cancelled', modes: ['regional', 'freight'] }]);
  assert.equal(d.severe, true);
});

test('ends with no track between them are marked, never joined by a chord', () => {
  const abschnitte = [{ von: place('AA', 'A'), bis: place('CC', 'C'), streckennummer: 1 }];
  const d = normalise(record({ abschnitte }), network)!;
  assert.deepEqual(
    d.geometry.map((g) => g.type),
    ['Point', 'Point'],
  );
});

test("DB's own coordinates are the last resort", () => {
  const d = normalise(record({ koordinaten: [{ x: 0, y: 0 }] }), null)!;
  assert.deepEqual(d.geometry, [{ type: 'Point', coordinates: [0, 0] }]);
});

test('finished and freight-only records are left out', () => {
  assert.equal(normalise(record({ abgelaufen: true }), network), null);
  assert.equal(normalise(record({ geschlossen: true }), network), null);
  const freight = [{ wirkung: 'AUSFALL', verkehrsarten: ['SGV'] }];
  assert.equal(normalise(record({ wirkungenMitVerkehrsarten: freight }), network), null);
});

test('DB is read once a minute, and the last answer outlives a failure', async () => {
  let time = 0;
  let calls = 0;
  const get = cached(
    () => (++calls > 1 ? Promise.reject(new Error('down')) : Promise.resolve(calls)),
    { now: () => time, onError: () => {} },
  );
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  time = 59_000;
  await get();
  assert.equal(calls, 1);
  time = 61_000;
  const after = await get();
  assert.equal(calls, 2);
  assert.equal(after!.value, 1);
  assert.equal(after!.fetchedAt.getTime(), 0);
});

test('the endpoint answers the map and no other origin', async (t) => {
  const origin = 'https://map.example';
  const app = createApp(
    createFeed(
      () => Promise.resolve([record()]),
      () => network,
    ),
    [origin],
  );
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const ours = await fetch(`${base}/disruptions`, { headers: { origin } });
  assert.equal(ours.headers.get('access-control-allow-origin'), origin);
  assert.equal(((await ours.json()) as DisruptionFeed).disruptions.length, 1);
  const theirs = await fetch(`${base}/disruptions`, {
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(theirs.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${base}/disruptions`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
});

test('with no reading yet the endpoint says so', async (t) => {
  const down = createFeed(
    () => Promise.reject(new Error('down')),
    () => null,
    { onError: () => {} },
  );
  const app = createApp(down, []);
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const res = await fetch(`http://127.0.0.1:${(app.address() as AddressInfo).port}/disruptions`);
  assert.equal(res.status, 503);
});

test('a station outranks a stop position carrying the same code', () => {
  const feature = (at: [number, number], railway: string, code: string) => ({
    geometry: { coordinates: at },
    properties: { railway, 'railway:ref': code },
  });
  assert.deepEqual(
    operatingPoints([
      feature([1, 1], 'stop', 'AA'),
      feature([2, 2], 'station', 'AA; BWP  G'),
      feature([3, 3], 'stop', 'AA'),
    ]),
    { AA: [2, 2], 'BWP G': [2, 2] },
  );
});

test('a U-Bahn station does not stand for a DB code', () => {
  const at = (lon: number, tags: Record<string, string>) => ({
    geometry: { coordinates: [lon, 50] as [number, number] },
    properties: { railway: 'station', ...tags },
  });
  assert.deepEqual(
    operatingPoints([
      at(11, { 'railway:ref': 'HB', station: 'subway', subway: 'yes' }),
      at(9, { 'railway:ref': 'HB', train: 'yes' }),
      at(13, { 'railway:ref': 'BPAF', station: 'light_rail', light_rail: 'yes', subway: 'yes' }),
    ]),
    { HB: [9, 50], BPAF: [13, 50] },
  );
});

test('simplifying keeps the vertex another way ends on', () => {
  const [main] = simplify([
    {
      id: '1',
      coords: [
        [8, 50],
        [8.001, 50],
        [8.002, 50],
        [8.003, 50],
      ],
    },
    {
      id: '2',
      coords: [
        [8.002, 50],
        [8.002, 50.01],
      ],
    },
  ]);
  assert.deepEqual(main.coords, [
    [8, 50],
    [8.002, 50],
    [8.003, 50],
  ]);
});

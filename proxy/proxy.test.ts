import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { packWay, type PackedNetwork } from '../shared/disruption-network.ts';
import { operatingPointData, simplify } from '../pipeline/disruption-network.ts';
import type { DisruptionBypassesResponse, DisruptionFeed } from '../shared/disruptions.ts';
import type { StationFacilities, StationFacilitiesBatch } from '../shared/station-facilities.ts';
import { cached } from './cache.ts';
import {
  buildFastaIndex,
  buildStadaIndex,
  createDbApi,
  parseTimetablePath,
  type RawFastaFacility,
  type RawStadaStation,
} from './db-api.ts';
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
    operatingPointData([
      feature([1, 1], 'stop', 'AA'),
      feature([2, 2], 'station', 'AA; BWP  G'),
      feature([3, 3], 'stop', 'AA'),
    ]).points,
    { AA: [2, 2], 'BWP G': [2, 2] },
  );
});

test('a U-Bahn station does not stand for a DB code', () => {
  const at = (lon: number, tags: Record<string, string>) => ({
    geometry: { coordinates: [lon, 50] as [number, number] },
    properties: { railway: 'station', ...tags },
  });
  assert.deepEqual(
    operatingPointData([
      at(11, { 'railway:ref': 'HB', station: 'subway', subway: 'yes' }),
      at(9, { 'railway:ref': 'HB', train: 'yes' }),
      at(13, { 'railway:ref': 'BPAF', station: 'light_rail', light_rail: 'yes', subway: 'yes' }),
    ]).points,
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

test('rail bypass avoids both direct and parallel tracks and picks via stations', async (t) => {
  const bypassPacked: PackedNetwork = {
    version: 1,
    points: {
      AA: [8.0, 50.0],
      BB: [8.1, 50.0],
      HHI: [8.05, 50.05],
    },
    names: {
      AA: 'Alpha Hbf',
      BB: 'Beta Hbf',
      HHI: 'Hildesheim Hbf',
    },
    ways: [
      packWay({
        id: 'direct-1',
        ref: '2800',
        coords: [
          [8.0, 50.0],
          [8.05, 50.0],
          [8.1, 50.0],
        ],
      }),
      // Parallel track 2 (~11 m north) - must also be avoided by corridor check!
      packWay({
        id: 'direct-2',
        ref: '2800',
        coords: [
          [8.0, 50.0],
          [8.05, 50.0001],
          [8.1, 50.0],
        ],
      }),
      packWay({
        id: 'bypass-1',
        ref: '1770',
        coords: [
          [8.0, 50.0],
          [8.025, 50.025],
          [8.05, 50.05],
        ],
      }),
      packWay({
        id: 'bypass-2',
        ref: '1770',
        coords: [
          [8.05, 50.05],
          [8.075, 50.025],
          [8.1, 50.0],
        ],
      }),
    ],
  };
  const bypassNet = parseNetwork(gzipSync(JSON.stringify(bypassPacked)));
  const rec = record({
    abschnitte: [
      { von: place('AA', 'Alpha Hbf'), bis: place('BB', 'Beta Hbf'), streckennummer: 2800 },
    ],
  });
  const d = normalise(rec, bypassNet)!;
  assert.ok(d.bypasses && d.bypasses.length === 1, 'expected one computed rail bypass');
  assert.equal(d.bypasses[0].from, 'Alpha Hbf');
  assert.equal(d.bypasses[0].to, 'Beta Hbf');
  assert.ok(d.bypasses[0].detourKm > d.bypasses[0].directKm);
  assert.deepEqual(
    d.bypasses[0].via.map((v) => v.name),
    ['Hildesheim Hbf'],
  );

  const origin = 'https://map.example';
  const app = createApp(
    createFeed(
      () => Promise.resolve([rec]),
      () => bypassNet,
    ),
    [origin],
  );
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/disruptions/bypasses?id=BZI_1`, { headers: { origin } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as DisruptionBypassesResponse;
  assert.equal(body.bypasses.BZI_1?.length, 1);
  assert.equal(body.bypasses.BZI_1[0].via[0].name, 'Hildesheim Hbf');
});

test('rail bypass excludes 2-vertex simplified parallel tracks', () => {
  const simplifiedPacked: PackedNetwork = {
    version: 1,
    points: {
      AA: [10.0, 52.0],
      BB: [10.0, 52.2],
      HHI: [10.15, 52.1],
    },
    names: {
      AA: 'Alpha Hbf',
      BB: 'Beta Hbf',
      HHI: 'Hildesheim Hbf',
    },
    ways: [
      // Direct simplified 2-vertex edge (~22 km)
      packWay({
        id: 'direct-1',
        ref: '1732',
        coords: [
          [10.0, 52.0],
          [10.0, 52.2],
        ],
      }),
      // Parallel 2-vertex edge (~35 m east)
      packWay({
        id: 'direct-2',
        ref: '1732',
        coords: [
          [10.0, 52.0],
          [10.0005, 52.2],
        ],
      }),
      packWay({
        id: 'direct-2-join',
        ref: '1732',
        coords: [
          [10.0005, 52.2],
          [10.0, 52.2],
        ],
      }),
      // Eastern detour via Hildesheim
      packWay({
        id: 'bypass-1',
        ref: '1770',
        coords: [
          [10.0, 52.0],
          [10.15, 52.1],
        ],
      }),
      packWay({
        id: 'bypass-2',
        ref: '1770',
        coords: [
          [10.15, 52.1],
          [10.0, 52.2],
        ],
      }),
    ],
  };
  const simplifiedNet = parseNetwork(gzipSync(JSON.stringify(simplifiedPacked)));
  const rec = record({
    abschnitte: [
      { von: place('AA', 'Alpha Hbf'), bis: place('BB', 'Beta Hbf'), streckennummer: 1732 },
    ],
  });
  const d = normalise(rec, simplifiedNet)!;
  assert.ok(d.bypasses && d.bypasses.length === 1, 'expected rail bypass around 2-vertex parallel');
  assert.deepEqual(
    d.bypasses[0].via.map((v) => v.name),
    ['Hildesheim Hbf'],
  );
});

const sampleStada: RawStadaStation[] = [
  {
    number: 2545,
    name: 'Hannover Hbf',
    category: 1,
    evaNumbers: [
      {
        number: 8000152,
        isMain: true,
        geographicCoordinates: { coordinates: [9.7417, 52.3767] },
      },
    ],
    ril100Identifiers: [{ rilIdentifier: 'HH  ', isMain: true }],
    hasSteplessAccess: 'yes',
    hasBicycleParking: true,
    hasLockerSystem: true,
    hasWiFi: true,
  },
  {
    number: 2770,
    name: 'Hildesheim Hbf',
    category: 2,
    evaNumbers: [
      {
        number: 8000169,
        isMain: true,
        geographicCoordinates: { coordinates: [8.01, 50.05] },
      },
    ],
    ril100Identifiers: [{ rilIdentifier: 'HHI', isMain: true }],
    hasSteplessAccess: 'partial',
    hasBicycleParking: true,
    hasLockerSystem: false,
    hasWiFi: false,
  },
  {
    number: 9999,
    name: 'Fallback Station',
    category: 5,
    evaNumbers: [{ number: 8009999, isMain: true }],
    ril100Identifiers: [
      { rilIdentifier: 'XFAL', geographicCoordinates: { coordinates: [8.5, 50.5] } },
    ],
    hasSteplessAccess: 'no',
  },
];

const sampleFasta: RawFastaFacility[] = [
  {
    equipmentnumber: 1,
    type: 'ELEVATOR',
    description: 'zu Gleis 1/2',
    state: 'ACTIVE',
    stationnumber: 2545,
  },
  {
    equipmentnumber: 2,
    type: 'ESCALATOR',
    description: 'Mittelgang',
    state: 'UNKNOWN',
    stationnumber: 2545,
  },
  {
    equipmentnumber: 3,
    type: 'ELEVATOR',
    description: 'zu Gleis 7/8',
    state: 'INACTIVE',
    stateExplanation: 'Wartung',
    stationnumber: 2545,
  },
];

test('StaDa and FaSta indices map EVA/RIL100 and sort outages cleanly', () => {
  const stada = buildStadaIndex(sampleStada);
  assert.equal(stada.byEva.get('8000152')?.name, 'Hannover Hbf');
  assert.equal(stada.byEva.get('8000152')?.steplessAccess, 'yes');
  assert.equal(stada.byEva.get('8000169')?.steplessAccess, 'partial');
  assert.deepEqual(stada.ril100Coords['HH'], [9.7417, 52.3767]);
  assert.deepEqual(stada.ril100Coords['XFAL'], [8.5, 50.5]);

  const fasta = buildFastaIndex(sampleFasta);
  const hannover = fasta.byStationNumber.get(2545)!;
  assert.equal(hannover.elevatorsTotal, 2);
  assert.equal(hannover.escalatorsTotal, 1);
  assert.equal(hannover.outages.length, 2);
  assert.equal(hannover.outages[0].id, 3);
  assert.equal(hannover.outages[0].state, 'inactive');
  assert.equal(hannover.outages[1].id, 2);
  assert.equal(hannover.outages[1].state, 'unknown');
});

test('StaDa RIL100 coordinates supplement OSM gaps when placing disruptions', () => {
  const stada = buildStadaIndex(sampleStada);
  const d = normalise(
    record({
      abschnitte: [],
      betriebsstellen: [place('XFAL', 'Fallback Station')],
    }),
    network,
    stada,
  )!;
  assert.deepEqual(d.geometry, [{ type: 'Point', coordinates: [8.5, 50.5] }]);
});

test('parseTimetablePath validates allowed subpaths and rejects traversal', () => {
  assert.ok(parseTimetablePath('/plan/8000152/261223/18'));
  assert.ok(parseTimetablePath('/fchg/8000152'));
  assert.ok(parseTimetablePath('/station/Hannover%20Hbf'));
  assert.equal(parseTimetablePath('/plan/8000152/bad/18'), null);
  assert.equal(parseTimetablePath('/fchg/abc'), null);
  assert.equal(parseTimetablePath('/station/..%2Fsecret'), null);
  assert.equal(parseTimetablePath('/other/8000152'), null);
});

test('DB API endpoints degrade gracefully when unconfigured and serve data when configured', async (t) => {
  const origin = 'https://map.example';

  const unconfiguredApp = createApp(
    createFeed(
      () => Promise.resolve([record()]),
      () => network,
    ),
    [origin],
  );
  await new Promise<void>((resolve) => unconfiguredApp.listen(0, resolve));
  t.after(() => unconfiguredApp.close());
  const base0 = `http://127.0.0.1:${(unconfiguredApp.address() as AddressInfo).port}`;

  const health0 = (await (await fetch(`${base0}/healthz`)).json()) as {
    ok: boolean;
    dbApiConfigured: boolean;
  };
  assert.equal(health0.ok, true);
  assert.equal(health0.dbApiConfigured, false);
  assert.equal((await fetch(`${base0}/stations/8000152`, { headers: { origin } })).status, 503);
  assert.equal(
    (await fetch(`${base0}/timetables/fchg/8000152`, { headers: { origin } })).status,
    503,
  );

  let timetableHits = 0;
  const mockFetch: typeof fetch = (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/station-data/v2/stations')) {
      return Promise.resolve(
        new Response(JSON.stringify({ result: sampleStada }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/fasta/v2/facilities')) {
      return Promise.resolve(
        new Response(JSON.stringify(sampleFasta), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url.includes('/timetables/v1/fchg/8000152')) {
      timetableHits++;
      return Promise.resolve(
        new Response('<timetable station="Hannover Hbf"/>', {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        }),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };

  const dbApi = createDbApi({ clientId: 'cid', apiKey: 'key', fetchImpl: mockFetch });
  const app = createApp(
    createFeed(
      () => Promise.resolve([record()]),
      () => network,
      { stada: () => dbApi.getStadaIndex() },
    ),
    [origin],
    undefined,
    dbApi,
  );
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const stRes = await fetch(`${base}/stations/8000152`, { headers: { origin } });
  assert.equal(stRes.status, 200);
  assert.equal(stRes.headers.get('access-control-allow-origin'), origin);
  const stBody = (await stRes.json()) as StationFacilities;
  assert.equal(stBody.name, 'Hannover Hbf');
  assert.equal(stBody.facilities?.outages.length, 2);

  assert.equal((await fetch(`${base}/stations/not-an-eva`)).status, 400);
  assert.equal((await fetch(`${base}/stations/8000000`)).status, 404);

  const batchRes = await fetch(`${base}/stations?evas=8000152,8000169`, { headers: { origin } });
  assert.equal(batchRes.status, 200);
  const batchBody = (await batchRes.json()) as StationFacilitiesBatch;
  assert.deepEqual(Object.keys(batchBody.stations).sort(), ['8000152', '8000169']);

  const tt1 = await fetch(`${base}/timetables/fchg/8000152`, { headers: { origin } });
  assert.equal(tt1.status, 200);
  assert.match(tt1.headers.get('content-type') ?? '', /xml/);
  assert.equal(await tt1.text(), '<timetable station="Hannover Hbf"/>');
  const tt2 = await fetch(`${base}/timetables/fchg/8000152`, { headers: { origin } });
  assert.equal(tt2.status, 200);
  assert.equal(timetableHits, 1, 'second timetable request should hit in-memory cache');

  for (const [path, contentType, maxAge] of [
    ['/stations/8000152', 'application/json', 60],
    ['/timetables/fchg/8000152', 'application/xml', 30],
  ] as const) {
    const head = await fetch(`${base}${path}`, {
      method: 'HEAD',
      headers: { origin, 'accept-encoding': 'gzip' },
    });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), `${contentType}; charset=utf-8`);
    assert.equal(head.headers.get('content-encoding'), 'gzip');
    assert.equal(head.headers.get('cache-control'), `public, max-age=${maxAge}`);
    assert.equal(head.headers.get('vary'), 'Origin, Accept-Encoding');
    assert.equal(head.headers.get('access-control-allow-origin'), origin);
    assert.equal(await head.text(), '');
  }

  assert.equal((await fetch(`${base}/timetables/bad/path`)).status, 400);
});

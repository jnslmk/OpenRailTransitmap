import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from './server.ts';
import {
  createTrainPositionLookup,
  matchBoardEntries,
  parsePositionQuery,
  parseReportedPosition,
  TrainPositionUpstreamError,
  tripDirection,
  type BoardEntry,
  type VendoCall,
  type VendoFetch,
  type VendoResponse,
  type VendoTrip,
  type TrainPositionQuery,
} from './train-position.ts';

const AT = Date.parse('2027-01-02T12:31:00Z'); // 13:31 in Berlin, winter.
const NOW = Date.parse('2027-01-02T12:44:50Z');
const POSITION = {
  lat: 52.266615,
  lon: 9.031365,
  speed: 139.8,
  timestamp: '2027-01-02T12:44:00Z',
};
const POSITION_POINT = {
  latitude: POSITION.lat,
  longitude: POSITION.lon,
  letzteAktualisierung: POSITION.timestamp,
  quelle: 'SENSOR',
  geschwindigkeit: POSITION.speed,
};
const STATION_ID = 'A=1@O=Hannover Hbf@X=9741017@Y=52376764@U=80@L=8000152@i=U×008013552@';
const STATION_RESULT = {
  locationId: STATION_ID,
  locationType: 'ST',
  name: 'Hannover Hbf',
  evaNr: '8000152',
  coordinates: { latitude: 52.37708, longitude: 9.741763 },
  stationId: '2545',
};

function query(more: Partial<TrainPositionQuery> = {}): TrainPositionQuery {
  return {
    eva: '8000152',
    stop: 'Hannover Hbf',
    label: 'ICE 547',
    mode: 'longdistance',
    at: AT,
    side: 'dp',
    beyond: 'Berlin Ostbahnhof',
    ...more,
  };
}

function boardEntries(): BoardEntry[] {
  return [
    {
      abfrageOrt: { name: 'Hannover Hbf', evaNr: '8000152' },
      abgangsDatum: '2027-01-02T13:31:00+01:00',
      zuglaufId: 'ice-547',
      zugnummer: '547',
      verkehrsmittelNummer: '547',
      mitteltext: 'ICE 547',
      produktGattung: 'ICE',
    },
    {
      abfrageOrt: { name: 'Hannover Hbf', evaNr: '8000152' },
      abgangsDatum: '2027-01-02T13:31:00+01:00',
      zuglaufId: 'ice-548',
      zugnummer: '548',
      verkehrsmittelNummer: '548',
      mitteltext: 'ICE 548',
      produktGattung: 'ICE',
    },
    {
      abfrageOrt: { name: 'Hannover Hbf', evaNr: '8000152' },
      abgangsDatum: '2027-01-02T13:36:00+01:00',
      zuglaufId: 're2-82819',
      zugnummer: '82819',
      verkehrsmittelNummer: '82819',
      mitteltext: 'RE2',
      produktGattung: 'RB',
    },
    {
      abfrageOrt: { name: 'Hannover Hbf', evaNr: '8000152' },
      abgangsDatum: '2027-01-02T13:33:00+01:00',
      zuglaufId: 's1',
      zugnummer: '34134',
      verkehrsmittelNummer: '34134',
      mitteltext: 'S1',
      produktGattung: 'SBAHN',
    },
  ];
}

function trip(haltNames: string[], point: unknown = POSITION_POINT): VendoTrip {
  return {
    halte: haltNames.map((name) => ({ ort: { name } })),
    echtzeitPositionVorhanden: true,
    echtzeitposition: { position: point },
  };
}

const DEFAULT_TRIPS: Record<string, VendoTrip> = {
  'ice-547': trip([
    'Hannover Hbf',
    'Braunschweig Hbf',
    'Magdeburg Hbf',
    'Potsdam Hbf',
    'Berlin Hbf',
    'Berlin Ostbahnhof',
  ]),
  'ice-548': trip(['Hannover Hbf', 'Berlin Ostbahnhof']),
  're2-82819': trip(['Hannover Hbf', 'Haste', 'Göttingen']),
  s1: trip(['Hannover Hbf', 'Haste']),
};

function fakeDb(
  options: {
    entries?: BoardEntry[];
    trips?: Record<string, VendoTrip>;
    positions?: unknown;
    tripStatus?: number;
    failOn?: 'location' | 'board' | 'trip';
    networkError?: boolean;
    locations?: (suchbegriff: string) => unknown[];
  } = {},
) {
  const calls: VendoCall[] = [];
  const get: VendoFetch = (call) => {
    calls.push(call);
    if (options.networkError) return Promise.reject(new Error('socket closed'));
    if (options.failOn === 'location' && call.path === '/location/search') {
      return Promise.resolve({ status: 503, body: 'unavailable' });
    }
    if (options.failOn === 'board' && call.path.startsWith('/bahnhofstafel/')) {
      return Promise.resolve({ status: 503, body: 'unavailable' });
    }
    if (options.failOn === 'trip' && call.path.startsWith('/zuglauf/')) {
      return Promise.resolve({ status: 503, body: 'unavailable' });
    }
    if (call.path === '/location/search') {
      const term = (call.payload as { searchTerm?: string } | undefined)?.searchTerm ?? '';
      return Promise.resolve({
        status: 200,
        body: options.locations ? options.locations(term) : [STATION_RESULT],
      });
    }
    if (call.path === '/bahnhofstafel/abfahrt') {
      return Promise.resolve({
        status: 200,
        body: { bahnhofstafelAbfahrtPositionen: options.entries ?? boardEntries() },
      });
    }
    if (call.path === '/bahnhofstafel/ankunft') {
      return Promise.resolve({
        status: 200,
        body: { bahnhofstafelAnkunftPositionen: options.entries ?? boardEntries() },
      });
    }
    if (call.path.startsWith('/zuglauf/')) {
      if (options.tripStatus) {
        return Promise.resolve({ status: options.tripStatus, body: null });
      }
      const id = decodeURIComponent(call.path.slice('/zuglauf/'.length));
      const trips = { ...DEFAULT_TRIPS, ...options.trips };
      const body = trips[id];
      if (!body) return Promise.resolve({ status: 404, body: null });
      if (options.positions !== undefined) {
        return Promise.resolve({
          status: 200,
          body: {
            ...body,
            echtzeitposition: { position: options.positions },
          },
        });
      }
      return Promise.resolve({ status: 200, body });
    }
    return Promise.resolve({ status: 404, body: null });
  };
  return { get, calls };
}

test('position queries require every field and reject control characters', () => {
  const base = new URLSearchParams({
    eva: '8000152',
    stop: 'Hannover Hbf',
    label: 'ICE 547',
    mode: 'longdistance',
    at: new Date(AT).toISOString(),
    side: 'dp',
    beyond: 'Berlin Ostbahnhof',
  });
  assert.deepEqual(parsePositionQuery(base), query());
  for (const [key, value] of [
    ['eva', '800152'],
    ['eva', 'abcdefg'],
    ['stop', ''],
    ['stop', 'Hannover\nHbf'],
    ['label', ''],
    ['label', 'ICE\n547'],
    ['mode', 'tram'],
    ['at', 'not-a-date'],
    ['side', 'both'],
    ['beyond', ''],
    ['beyond', 'x'.repeat(129)],
  ] as const) {
    const params = new URLSearchParams(base);
    params.set(key, value);
    assert.equal(parsePositionQuery(params), null, `${key}=${JSON.stringify(value)}`);
  }
});

test('board entries match by product, number, line, minute and station', () => {
  const station = { eva: '8000152', name: 'Hannover Hbf' };
  assert.equal(matchBoardEntries(boardEntries(), query(), station)[0]?.zuglaufId, 'ice-547');
  assert.equal(
    matchBoardEntries(
      boardEntries(),
      query({
        label: 'RE2 (82819)',
        mode: 'regional',
        at: Date.parse('2027-01-02T12:36:00Z'),
        beyond: 'Göttingen',
      }),
      station,
    )[0]?.zuglaufId,
    're2-82819',
  );
  assert.equal(
    matchBoardEntries(
      boardEntries(),
      query({
        label: 'S1',
        mode: 'suburban',
        at: Date.parse('2027-01-02T12:33:00Z'),
        beyond: 'Haste',
      }),
      station,
    )[0]?.zuglaufId,
    's1',
  );
  // The wrong minute, product, station or train number does not match.
  assert.equal(
    matchBoardEntries(boardEntries(), query({ at: AT + 6 * 60_000 }), station).length,
    0,
  );
  assert.equal(matchBoardEntries(boardEntries(), query({ label: 'ICE 999' }), station).length, 0);
  assert.equal(
    matchBoardEntries(
      boardEntries().map((entry) => ({
        ...entry,
        abfrageOrt: { name: 'Göttingen', evaNr: '8000128' },
      })),
      query(),
      station,
    ).length,
    0,
  );
});

test('trip direction accepts the stop beyond on the correct side and rejects the other', () => {
  const station = { eva: '8000152', name: 'Hannover Hbf' };
  assert.equal(tripDirection(DEFAULT_TRIPS['ice-547'], query(), station), 'strong');
  assert.equal(
    tripDirection(DEFAULT_TRIPS['ice-547'], query({ beyond: 'Hannover Hbf' }), station),
    null,
  );
  assert.equal(
    tripDirection(DEFAULT_TRIPS['ice-547'], query({ beyond: 'Unbekannt' }), station),
    'weak',
  );

  const arriving = trip(['Berlin Ostbahnhof', 'Magdeburg Hbf', 'Hannover Hbf']);
  const arrivalQuery = query({ side: 'ar', beyond: 'Berlin Ostbahnhof' });
  assert.equal(tripDirection(arriving, arrivalQuery, station), 'strong');
  // The same path read as a departure puts Berlin beyond the wrong end.
  assert.equal(tripDirection(arriving, query(), station), null);
  // A trip that does not stop at the queried station is rejected.
  assert.equal(tripDirection(trip(['Göttingen', 'Haste']), query(), station), null);
});

test('a station whose EVA number is wrong resolves by its name', async () => {
  const göttingenId = 'A=1@O=Göttingen@X=9926069@Y=51536812@U=80@L=8000128@i=U×008013552@';
  const göttingen = {
    locationId: göttingenId,
    locationType: 'ST',
    name: 'Göttingen',
    evaNr: '8000128',
  };
  const db = fakeDb({
    locations: (term) =>
      term === '8013050'
        ? [
            {
              locationId: 'A=2@O=8013 AA Zwolle, Hortensiastraat@X=6111487@Y=52502721@',
              locationType: 'ADR',
              name: '8013 AA Zwolle, Hortensiastraat',
            },
          ]
        : [göttingen],
    entries: [
      {
        abfrageOrt: { name: 'Göttingen', evaNr: '8000128' },
        abgangsDatum: '2027-01-02T13:31:00+01:00',
        zuglaufId: 'ice-547',
        zugnummer: '547',
        mitteltext: 'ICE 547',
        produktGattung: 'ICE',
      },
    ],
    trips: {
      'ice-547': trip(['Göttingen', 'Hannover Hbf', 'Berlin Ostbahnhof']),
    },
  });
  const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
  assert.deepEqual(
    await lookup(query({ eva: '8013050', stop: 'Göttingen', beyond: 'Berlin Ostbahnhof' })),
    {
      lat: POSITION.lat,
      lon: POSITION.lon,
      timestamp: POSITION.timestamp,
    },
  );
  assert.equal(db.calls.length, 4);
  assert.deepEqual(db.calls[0].payload, {
    searchTerm: '8013050',
    locationTypes: ['ST', 'ALL'],
    maxResults: 10,
  });
  assert.deepEqual(db.calls[1].payload, {
    searchTerm: 'Göttingen',
    locationTypes: ['ST', 'ALL'],
    maxResults: 10,
  });
  assert.equal(
    (db.calls[2].payload as { ursprungsBahnhofId: string }).ursprungsBahnhofId,
    göttingenId,
  );
});

test('an EVA that names another station or an address is no match', async () => {
  for (const station of [
    {
      locationId: 'A=1@O=Wangen@X=1@Y=2@L=8013240@',
      locationType: 'ST',
      name: 'Wangen(Unstrut)',
      evaNr: '8013240',
    },
    {
      locationId: 'A=2@O=8021 AA Zwolle',
      locationType: 'ADR',
      name: '8021 AA Zwolle, Turfmarkt',
    },
  ]) {
    const db = fakeDb({
      locations: () => [station],
    });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query({ eva: '8013240', stop: 'Braunschweig Hbf' })), null);
    assert.equal(db.calls.length, 2); // EVA lookup and name lookup; no board or trip.
  }
});

test('the lookup resolves a station, reads its board and returns the fresh position', async () => {
  const db = fakeDb();
  const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
  const position = await lookup(query());
  assert.deepEqual(position, {
    lat: POSITION.lat,
    lon: POSITION.lon,
    timestamp: POSITION.timestamp,
  });
  assert.equal(db.calls.length, 3);
  assert.equal(db.calls[0].method, 'POST');
  assert.equal(db.calls[0].path, '/location/search');
  assert.equal(db.calls[0].contentType, 'application/x.db.vendo.mob.location.v3+json');
  const board = db.calls[1];
  assert.equal(board.path, '/bahnhofstafel/abfahrt');
  assert.deepEqual(board.payload, {
    anfragezeit: '13:26',
    datum: '2027-01-02',
    ursprungsBahnhofId: STATION_ID,
    verkehrsmittel: [
      'HOCHGESCHWINDIGKEITSZUEGE',
      'INTERCITYUNDEUROCITYZUEGE',
      'INTERREGIOUNDSCHNELLZUEGE',
    ],
  });
  assert.equal(db.calls[2].method, 'GET');
  assert.equal(db.calls[2].path, '/zuglauf/ice-547');
  assert.equal(db.calls[2].contentType, 'application/x.db.vendo.mob.zuglauf.v2+json');
});

test('an arrival board uses ankunft and matches an arriving run', async () => {
  const arrivals: BoardEntry[] = [
    {
      abfrageOrt: { name: 'Hannover Hbf', evaNr: '8000152' },
      ankunftsDatum: '2027-01-02T13:31:00+01:00',
      zuglaufId: 'ice-547-arr',
      zugnummer: '547',
      mitteltext: 'ICE 547',
      produktGattung: 'ICE',
    },
  ];
  const db = fakeDb({
    entries: arrivals,
    trips: {
      'ice-547-arr': trip(['Berlin Ostbahnhof', 'Magdeburg Hbf', 'Hannover Hbf']),
    },
  });
  const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
  assert.deepEqual(await lookup(query({ side: 'ar', beyond: 'Berlin Ostbahnhof' })), {
    lat: POSITION.lat,
    lon: POSITION.lon,
    timestamp: POSITION.timestamp,
  });
  assert.equal(db.calls[1].path, '/bahnhofstafel/ankunft');
});

test('a cached lookup answers again without asking DB', async () => {
  const db = fakeDb();
  let now = NOW;
  const lookup = createTrainPositionLookup({ get: db.get, now: () => now, ttlMs: 15_000 });
  await lookup(query());
  await lookup(query());
  assert.equal(db.calls.length, 3);
  now += 15_000;
  await lookup(query());
  assert.equal(db.calls.length, 6);
});

test('ambiguous board candidates and missing direction stops are no match', async () => {
  const first = boardEntries()[0];
  const duplicate = { ...first, zuglaufId: 'ice-547-copy' };
  const ambiguous = fakeDb({
    entries: [first, duplicate],
    trips: {
      'ice-547-copy': DEFAULT_TRIPS['ice-547'],
    },
  });
  const ambiguousLookup = createTrainPositionLookup({ get: ambiguous.get, now: () => NOW });
  assert.equal(await ambiguousLookup(query()), null);

  // A lone candidate still works where DB's path left out the stop beyond.
  const short = { ...first, zuglaufId: 'ice-547-short' };
  const shortDb = fakeDb({
    entries: [short],
    trips: { 'ice-547-short': trip(['Hannover Hbf', 'Berlin Hbf']) },
  });
  const shortLookup = createTrainPositionLookup({ get: shortDb.get, now: () => NOW });
  assert.equal((await shortLookup(query()))?.timestamp, POSITION.timestamp);
  // Two candidates with no way to tell direction apart are discarded.
  const unclearDb = fakeDb({
    entries: [short, { ...short, zuglaufId: 'ice-547-short-2' }],
    trips: {
      'ice-547-short': trip(['Hannover Hbf', 'Berlin Hbf']),
      'ice-547-short-2': trip(['Hannover Hbf', 'Berlin Hbf']),
    },
  });
  const unclearLookup = createTrainPositionLookup({ get: unclearDb.get, now: () => NOW });
  assert.equal(await unclearLookup(query()), null);
});

test('stale, future and malformed reports yield no position', async () => {
  for (const timestamp of [
    '2027-01-02T12:42:49Z', // 121 seconds old
    '2027-01-02T12:46:00Z', // 70 seconds in the future
  ]) {
    const db = fakeDb({ positions: { ...POSITION_POINT, letzteAktualisierung: timestamp } });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query()), null, timestamp);
  }
  for (const position of [
    null,
    { ...POSITION_POINT, latitude: '52' },
    { ...POSITION_POINT, longitude: 200 },
    { ...POSITION_POINT, letzteAktualisierung: 'soon' },
  ]) {
    const db = fakeDb({ positions: position });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query()), null);
  }
  assert.equal(
    parseReportedPosition({
      echtzeitPositionVorhanden: false,
      echtzeitposition: { position: POSITION_POINT },
    }),
    null,
  );
  // A run endpoint that does not know the trip is a routine miss.
  const missing = fakeDb({ tripStatus: 404 });
  const lookup = createTrainPositionLookup({ get: missing.get, now: () => NOW });
  assert.equal(await lookup(query()), null);
});

test('upstream failures reject and are not served from the cache', async () => {
  for (const failOn of ['location', 'board', 'trip'] as const) {
    const db = fakeDb({ failOn });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    await assert.rejects(() => lookup(query()), TrainPositionUpstreamError);
  }
  const network = fakeDb({ networkError: true });
  const networkLookup = createTrainPositionLookup({ get: network.get, now: () => NOW });
  await assert.rejects(() => networkLookup(query()), TrainPositionUpstreamError);

  let fail = true;
  const db = fakeDb();
  const get: VendoFetch = (call, signal): Promise<VendoResponse> =>
    fail ? Promise.resolve({ status: 403, body: 'OPS_BLOCKED' }) : db.get(call, signal);
  const lookup = createTrainPositionLookup({ get, now: () => NOW });
  await assert.rejects(() => lookup(query()), TrainPositionUpstreamError);
  fail = false;
  const position = await lookup(query());
  assert.equal(position?.timestamp, POSITION.timestamp);
});

test('busy lookups reject rather than queue without bound', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: VendoCall[] = [];
  const get: VendoFetch = async (call) => {
    calls.push(call);
    if (call.path === '/location/search') {
      await gate;
      return { status: 200, body: [STATION_RESULT] };
    }
    if (call.path.startsWith('/bahnhofstafel/')) {
      return { status: 200, body: { bahnhofstafelAbfahrtPositionen: [] } };
    }
    return { status: 404, body: null };
  };
  const lookup = createTrainPositionLookup({
    get,
    now: () => NOW,
    maxConcurrent: 1,
    maxQueued: 0,
  });
  const first = lookup(query());
  const second = lookup(query({ label: 'ICE 548' }));
  await assert.rejects(() => second, TrainPositionUpstreamError);
  release();
  assert.equal(await first, null);
  assert.equal(calls.filter((call) => call.path === '/location/search').length, 1);
  assert.equal(calls.filter((call) => call.path === '/bahnhofstafel/abfahrt').length, 1);
});

test('GET /train-position validates, caches and maps upstream failures', async (t) => {
  t.mock.method(console, 'error', () => {});
  const origin = 'https://map.example';
  let fail = false;
  const app = createApp(
    () => Promise.resolve(null),
    [origin],
    undefined,
    undefined,
    undefined,
    undefined,
    (request) => {
      if (fail) return Promise.reject(new TrainPositionUpstreamError('down'));
      return Promise.resolve(
        request.label === 'ICE 548'
          ? null
          : { lat: POSITION.lat, lon: POSITION.lon, timestamp: POSITION.timestamp },
      );
    },
  );
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const params = new URLSearchParams({
    eva: '8000152',
    stop: 'Hannover Hbf',
    label: 'ICE 547',
    mode: 'longdistance',
    at: new Date(AT).toISOString(),
    side: 'dp',
    beyond: 'Berlin Ostbahnhof',
  });

  const ok = await fetch(`${base}/train-position?${params}`, { headers: { origin } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  assert.equal(ok.headers.get('cache-control'), 'public, max-age=15');
  assert.deepEqual(await ok.json(), {
    position: { lat: POSITION.lat, lon: POSITION.lon, timestamp: POSITION.timestamp },
  });

  const noMatchParams = new URLSearchParams(params);
  noMatchParams.set('label', 'ICE 548');
  const noMatch = await fetch(`${base}/train-position?${noMatchParams}`, {
    headers: { origin },
  });
  assert.equal(noMatch.status, 200);
  assert.equal(noMatch.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await noMatch.json(), { position: null });

  assert.equal((await fetch(`${base}/train-position?eva=1`)).status, 400);

  fail = true;
  const failed = await fetch(`${base}/train-position?${params}`, { headers: { origin } });
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('access-control-allow-origin'), origin);
});

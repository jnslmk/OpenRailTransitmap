import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from './server.ts';
import {
  createTrainPositionLookup,
  parsePositionQuery,
  selectBoardEntry,
  TrainPositionUpstreamError,
  type BoardEntry,
  type DbWebGet,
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
const STATION = {
  extId: '8000152',
  id: 'A=1@O=Hannover Hbf@X=9741017@Y=52376764@U=80@L=8000152@p=1798478651@i=U×008013552@',
  lat: 52.37708,
  lon: 9.741763,
  name: 'Hannover Hbf',
  products: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'TRAM'],
  type: 'ST',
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
      bahnhofsId: '8000152',
      zeit: '2027-01-02T13:31:00',
      ueber: [
        'Hannover Hbf',
        'Braunschweig Hbf',
        'Magdeburg Hbf',
        'Potsdam Hbf',
        'Berlin Hbf',
        'Berlin Ostbahnhof',
      ],
      journeyId: 'ice-547',
      terminus: 'Berlin Ostbahnhof',
      verkehrmittel: {
        name: 'ICE 547',
        linienNummer: '10',
        mittelText: 'ICE 547',
        langText: 'ICE 547',
        produktGattung: 'ICE',
      },
    },
    {
      bahnhofsId: '8000152',
      zeit: '2027-01-02T13:31:00',
      ueber: ['Hannover Hbf', 'Berlin Ostbahnhof'],
      journeyId: 'ice-548',
      terminus: 'Berlin Ostbahnhof',
      verkehrmittel: {
        name: 'ICE 548',
        linienNummer: '10',
        mittelText: 'ICE 548',
        langText: 'ICE 548',
        produktGattung: 'ICE',
      },
    },
    {
      bahnhofsId: '8000152',
      zeit: '2027-01-02T13:36:00',
      ueber: ['Hannover Hbf', 'Göttingen'],
      journeyId: 're2-82819',
      terminus: 'Göttingen',
      verkehrmittel: {
        name: '82819',
        linienNummer: 'RE2',
        mittelText: 'RE2',
        langText: 'RE2 (82819)',
        produktGattung: 'REGIONAL',
      },
    },
    {
      bahnhofsId: '8000152',
      zeit: '2027-01-02T13:33:00',
      ueber: ['Hannover Hbf', 'Haste'],
      journeyId: 's1',
      terminus: 'Haste',
      verkehrmittel: {
        name: 'S1',
        linienNummer: 'S1',
        mittelText: 'S1',
        langText: 'S1',
        produktGattung: 'SBAHN',
      },
    },
  ];
}

function fakeDb(
  options: {
    entries?: BoardEntry[];
    positionBody?: unknown;
    positionStatus?: number;
    fahrtDetails?: unknown;
    failOn?: string;
    networkError?: boolean;
    stations?: (suchbegriff: string) => unknown[];
  } = {},
) {
  const calls: string[] = [];
  const get: DbWebGet = (path) => {
    calls.push(path);
    if (options.networkError) return Promise.reject(new Error('socket closed'));
    if (options.failOn && path.includes(options.failOn)) {
      return Promise.resolve({ status: 503, body: 'unavailable' });
    }
    if (path.startsWith('/web/api/reiseloesung/orte?')) {
      const suchbegriff =
        new URL(path, 'https://www.bahn.de').searchParams.get('suchbegriff') ?? '';
      return Promise.resolve({
        status: 200,
        body: options.stations ? options.stations(suchbegriff) : [STATION],
      });
    }
    if (path.startsWith('/web/api/reiseloesung/abfahrten?')) {
      return Promise.resolve({ status: 200, body: { entries: options.entries ?? boardEntries() } });
    }
    if (path.startsWith('/web/api/reiseloesung/ankuenfte?')) {
      return Promise.resolve({ status: 200, body: { entries: options.entries ?? boardEntries() } });
    }
    if (path.startsWith('/web/api/reiseloesung/fahrt?')) {
      return Promise.resolve({
        status: 200,
        body: {
          echtzeitPositionDetails: options.fahrtDetails ?? {
            riFahrtId: '20270102-885a5f2d-652a-3ef4-9cbf-bba9272a2605',
            position: POSITION,
          },
        },
      });
    }
    if (path.startsWith('/web/api/reiseloesung/position/')) {
      return Promise.resolve({
        status: options.positionStatus ?? 200,
        body: options.positionBody ?? { position: POSITION },
      });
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

test('a board entry matches by product, number, line, minute and direction', () => {
  assert.equal(selectBoardEntry(boardEntries(), query(), 'Hannover Hbf')?.journeyId, 'ice-547');
  assert.equal(
    selectBoardEntry(
      boardEntries(),
      query({
        label: 'RE2 (82819)',
        mode: 'regional',
        at: Date.parse('2027-01-02T12:36:00Z'),
        beyond: 'Göttingen',
      }),
      'Hannover Hbf',
    )?.journeyId,
    're2-82819',
  );
  assert.equal(
    selectBoardEntry(
      boardEntries(),
      query({
        label: 'S1',
        mode: 'suburban',
        at: Date.parse('2027-01-02T12:33:00Z'),
        beyond: 'Haste',
      }),
      'Hannover Hbf',
    )?.journeyId,
    's1',
  );
  // A train departing for the opposite direction does not match.
  assert.equal(
    selectBoardEntry(
      boardEntries(),
      query({ beyond: 'Hannover Hbf' }),
      'Hannover Hbf',
    ),
    null,
  );
  // The wrong minute, product or station does not match.
  assert.equal(
    selectBoardEntry(boardEntries(), query({ at: AT + 6 * 60_000 }), 'Hannover Hbf'),
    null,
  );
  assert.equal(
    selectBoardEntry(boardEntries(), query({ label: 'ICE 999' }), 'Hannover Hbf'),
    null,
  );
  assert.equal(
    selectBoardEntry(
      boardEntries().map((entry) => ({ ...entry, bahnhofsId: '612467' })),
      query(),
      '',
    ),
    null,
  );
});

test('an arriving train is matched on an arrivals path ending at its stop', () => {
  const arrivals: BoardEntry[] = [
    {
      bahnhofsId: '8000152',
      zeit: '2027-01-02T13:31:00',
      ueber: ['Berlin Ostbahnhof', 'Magdeburg Hbf', 'Hannover Hbf'],
      journeyId: 'ice-547-arr',
      terminus: 'Berlin Ostbahnhof',
      verkehrmittel: {
        name: 'ICE 547',
        linienNummer: '10',
        mittelText: 'ICE 547',
        langText: 'ICE 547',
        produktGattung: 'ICE',
      },
    },
  ];
  const arriving = query({ side: 'ar', beyond: 'Berlin Ostbahnhof' });
  assert.equal(selectBoardEntry(arrivals, arriving, 'Hannover Hbf')?.journeyId, 'ice-547-arr');
  // The same path read as a departure puts Berlin beyond the wrong end.
  const departure = query({ side: 'dp', beyond: 'Berlin Ostbahnhof' });
  assert.equal(selectBoardEntry(arrivals, departure, 'Hannover Hbf'), null);
});

test('ambiguous board candidates and missing direction stops are no match', () => {
  const first = boardEntries()[0];
  const duplicate = { ...first, journeyId: 'ice-547-copy' };
  const ambiguous = query();
  assert.equal(selectBoardEntry([first, duplicate], ambiguous, 'Hannover Hbf'), null);

  // A lone candidate still works where DB's truncated path left out the stop.
  const short = { ...first, ueber: ['Hannover Hbf'] };
  assert.equal(
    selectBoardEntry([short], query({ beyond: 'Berlin Ostbahnhof' }), 'Hannover Hbf')?.journeyId,
    'ice-547',
  );
  // Two candidates with no way to tell direction apart are discarded.
  assert.equal(
    selectBoardEntry(
      [short, { ...duplicate, ueber: ['Hannover Hbf'] }],
      query({ beyond: 'Berlin Ostbahnhof' }),
      'Hannover Hbf',
    ),
    null,
  );
});

test('a station whose EVA number is wrong resolves by its name', async () => {
  const göttingen = {
    extId: '8000128',
    id: 'A=1@O=Göttingen@X=9926069@Y=51536812@U=80@L=8000128@p=1798478651@i=U×008013552@',
    name: 'Göttingen',
    type: 'ST',
  };
  const db = fakeDb({
    entries: boardEntries().map((entry) => ({
      ...entry,
      bahnhofsId: '8000128',
      ueber: ['Göttingen', 'Berlin Ostbahnhof'],
    })),
    stations: (suchbegriff) => {
      if (suchbegriff === '8013050') {
        return [
          {
            id: 'A=2@O=8013 AA Zwolle, Hortensiastraat@X=6111487@Y=52502721@',
            name: '8013 AA Zwolle, Hortensiastraat',
            type: 'ADR',
          },
        ];
      }
      return [göttingen];
    },
  });
  const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
  assert.deepEqual(await lookup(query({ eva: '8013050', stop: 'Göttingen' })), {
    lat: POSITION.lat,
    lon: POSITION.lon,
    timestamp: POSITION.timestamp,
  });
  assert.equal(db.calls.length, 4);
  assert.match(db.calls[0], /suchbegriff=8013050&typ=ALL&limit=10$/);
  assert.match(db.calls[1], /suchbegriff=G%C3%B6ttingen&typ=ALL&limit=10$/);
  const board = new URL(db.calls[2], 'https://www.bahn.de');
  assert.equal(board.searchParams.get('ortExtId'), '8000128');
  assert.equal(board.searchParams.get('ortId'), göttingen.id);
});

test('an EVA that names another station or an address is no match', async () => {
  for (const station of [
    { extId: '8013240', id: 'A=1@O=Wangen', name: 'Wangen(Unstrut)', type: 'ST' },
    {
      id: 'A=2@O=8021 AA Zwolle',
      name: '8021 AA Zwolle, Turfmarkt',
      type: 'ADR',
    },
  ]) {
    const db = fakeDb({
      stations: () => [station],
    });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query({ eva: '8013240', stop: 'Braunschweig Hbf' })), null);
    assert.equal(db.calls.length, 2); // EVA lookup and name lookup; no board or journey.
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
  assert.match(db.calls[0], /^\/web\/api\/reiseloesung\/orte\?suchbegriff=8000152&typ=ALL&limit=10$/);
  const board = new URL(db.calls[1], 'https://www.bahn.de');
  assert.equal(board.pathname, '/web/api/reiseloesung/abfahrten');
  assert.equal(board.searchParams.get('datum'), '2027-01-02');
  assert.equal(board.searchParams.get('zeit'), '13:26:00'); // five minutes before the stop
  assert.equal(board.searchParams.get('ortExtId'), '8000152');
  assert.equal(board.searchParams.get('ortId'), STATION.id);
  assert.equal(board.searchParams.get('mitVias'), 'true');
  assert.equal(board.searchParams.get('maxVias'), '8');
  assert.deepEqual(board.searchParams.getAll('verkehrsmittel[]'), ['ICE', 'EC_IC', 'IR']);
  assert.match(db.calls[2], /^\/web\/api\/reiseloesung\/fahrt\?journeyId=ice-547&poly=true$/);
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

test('a missing position on the journey falls back to the position endpoint', async () => {
  const db = fakeDb({
    fahrtDetails: { riFahrtId: '20270102-9d1743d4-1992-331f-b675-90e6d0949543' },
    positionBody: { position: POSITION },
  });
  const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
  assert.deepEqual(await lookup(query()), {
    lat: POSITION.lat,
    lon: POSITION.lon,
    timestamp: POSITION.timestamp,
  });
  assert.match(
    db.calls[3],
    /^\/web\/api\/reiseloesung\/position\/20270102-9d1743d4-1992-331f-b675-90e6d0949543$/,
  );
});

test('stale, future and malformed reports yield no position', async () => {
  for (const timestamp of [
    '2027-01-02T12:42:49Z', // 121 seconds old
    '2027-01-02T12:46:00Z', // 70 seconds in the future
  ]) {
    const db = fakeDb({
      fahrtDetails: { riFahrtId: 'missing' },
      positionBody: { position: { ...POSITION, timestamp } },
    });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query()), null, timestamp);
  }
  for (const body of [
    { position: null },
    { position: { ...POSITION, lat: '52' } },
    { position: { ...POSITION, lon: 200 } },
    { position: { ...POSITION, timestamp: 'soon' } },
  ]) {
    const db = fakeDb({ fahrtDetails: { riFahrtId: 'missing' }, positionBody: body });
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    assert.equal(await lookup(query()), null);
  }
  // A position endpoint that does not know the journey is a routine miss.
  const missing = fakeDb({
    fahrtDetails: { riFahrtId: 'missing' },
    positionStatus: 404,
  });
  const lookup = createTrainPositionLookup({ get: missing.get, now: () => NOW });
  assert.equal(await lookup(query()), null);
});

test('upstream failures reject and are not served from the cache', async () => {
  for (const options of [{ failOn: 'orte' }, { failOn: 'abfahrten' }, { networkError: true }]) {
    const db = fakeDb(options);
    const lookup = createTrainPositionLookup({ get: db.get, now: () => NOW });
    await assert.rejects(() => lookup(query()), TrainPositionUpstreamError);
  }
  let fail = true;
  const db = fakeDb();
  const get: DbWebGet = (path, signal) =>
    fail ? Promise.resolve({ status: 403, body: 'OPS_BLOCKED' }) : db.get(path, signal);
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
  const calls: string[] = [];
  const get: DbWebGet = async (path) => {
    calls.push(path);
    if (path.startsWith('/web/api/reiseloesung/orte?')) {
      await gate;
      return { status: 200, body: [STATION] };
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
  assert.equal(calls.filter((path) => path.includes('/orte?')).length, 1);
  assert.equal(calls.filter((path) => path.includes('/abfahrten?')).length, 1);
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

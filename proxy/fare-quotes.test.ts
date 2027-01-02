import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from './server.ts';
import {
  createFareQuoteService,
  FARE_QUOTE_PROFILE,
  FareQuoteUpstreamError,
  parseDbFareResponse,
  parseFareQuoteRequest,
  type FareQuotePost,
  type FareQuoteRequest,
  type FareQuoteService,
} from './fare-quotes.ts';

const HANNOVER = {
  id: 'de:hannover',
  name: 'Hannover Hauptbahnhof',
  lat: 52.3767,
  lon: 9.7417,
};
const BREMEN = { id: 'de:bremen', name: 'Bremen Hbf', lat: 53.0837, lon: 8.8137 };
const NIENBURG = { id: 'de:nienburg', name: 'Nienburg(Weser)', lat: 52.64537, lon: 9.217692 };
const OLDENBURG = {
  id: 'de:oldenburg',
  name: 'Oldenburg(Oldb) Hbf',
  lat: 53.1441,
  lon: 8.2227,
};

const stations = {
  [HANNOVER.id]: { name: HANNOVER.name, lat: HANNOVER.lat, lon: HANNOVER.lon },
  [BREMEN.id]: { name: BREMEN.name, lat: BREMEN.lat, lon: BREMEN.lon },
  [NIENBURG.id]: { name: NIENBURG.name, lat: NIENBURG.lat, lon: NIENBURG.lon },
  [OLDENBURG.id]: { name: OLDENBURG.name, lat: OLDENBURG.lat, lon: OLDENBURG.lon },
};

const ride = [
  {
    tripId: 'run-1',
    calls: [
      [HANNOVER.id, '2027-01-04T09:45:00.000Z'],
      [NIENBURG.id, '2027-01-04T10:12:00.000Z'],
      [BREMEN.id, '2027-01-04T10:50:00.000Z'],
    ] as [string, string][],
  },
];

const dbStation = (name: string, lat: number, lon: number, evaNr: string) => ({
  name,
  evaNr,
  locationId: `A=1@O=${name}`,
  position: { latitude: lat, longitude: lon },
});

const dbLocation = (name: string, lat: number, lon: number, evaNr: string) => ({
  locationId: `A=1@O=${name}`,
  locationType: 'ST',
  name,
  evaNr,
  coordinates: { latitude: lat, longitude: lon },
});

const hannoverDb = dbStation('Hannover Hbf', HANNOVER.lat, HANNOVER.lon, '8000152');
const bremenDb = dbStation('Bremen Hbf', BREMEN.lat, BREMEN.lon, '8000050');
const oldenburgDb = dbStation('Oldenburg(Oldb)Hbf', OLDENBURG.lat, OLDENBURG.lon, '8000291');
const nienburgDb = dbStation('Nienburg(Weser)', 52.64537, 9.217692, '8000279');

const dbHalt = (station: ReturnType<typeof dbStation>, at?: string, depart?: string) => ({
  ort: station,
  ...(at ? { ankunftsDatum: at } : {}),
  ...(depart ? { abgangsDatum: depart } : {}),
});

function extendedConnection(price = 31, partial = false) {
  return {
    verbindung: {
      verbindungsAbschnitte: [
        {
          typ: 'FAHRZEUG',
          mitteltext: 'IC 2432',
          zuglaufId: 'zug-2432',
          halte: [
            dbHalt(hannoverDb, undefined, '2027-01-04T10:45:00+01:00'),
            dbHalt(nienburgDb, '2027-01-04T11:11:00+01:00', '2027-01-04T11:12:00+01:00'),
            dbHalt(bremenDb, '2027-01-04T11:50:00+01:00', '2027-01-04T11:55:00+01:00'),
            dbHalt(oldenburgDb, '2027-01-04T12:20:00+01:00'),
          ],
        },
      ],
    },
    angebote: {
      preise: {
        istTeilpreis: partial,
        gesamt: { ab: { waehrung: 'EUR', betrag: price } },
      },
    },
  };
}

function fakeDb(options: { fail?: 'location' | 'search' } = {}) {
  const calls: { path: string; payload: unknown }[] = [];
  const locations = [
    dbLocation('Hannover Hbf', HANNOVER.lat, HANNOVER.lon, '8000152'),
    dbLocation('Bremen Hbf', BREMEN.lat, BREMEN.lon, '8000050'),
    dbLocation('Oldenburg(Oldb)Hbf', OLDENBURG.lat, OLDENBURG.lon, '8000291'),
  ];
  const post: FareQuotePost = (path, _contentType, payload) => {
    calls.push({ path, payload });
    if (path === '/location/search') {
      if (options.fail === 'location') {
        return Promise.resolve({ status: 503, body: 'unavailable' });
      }
      const { searchTerm } = payload as { searchTerm: string };
      const hit = locations.find((entry) =>
        entry.name.toLowerCase().startsWith(searchTerm.toLowerCase().replace(/ hbf$/i, '')),
      );
      return Promise.resolve({ status: 200, body: JSON.stringify(hit ? [hit] : []) });
    }
    if (path === '/angebote/fahrplan') {
      if (options.fail === 'search') {
        return Promise.resolve({ status: 503, body: 'unavailable' });
      }
      const { reiseHin } = payload as { reiseHin: { wunsch: { zielLocationId: string } } };
      const toBremen = reiseHin.wunsch.zielLocationId.endsWith('Bremen Hbf');
      const connections = [extendedConnection(31), extendedConnection(25, true)];
      if (toBremen) {
        for (const connection of connections)
          connection.verbindung.verbindungsAbschnitte[0].halte.pop();
      }
      return Promise.resolve({
        status: 200,
        body: JSON.stringify({ verbindungen: connections }),
      });
    }
    return Promise.resolve({ status: 404, body: 'not found' });
  };
  return { post, calls };
}

function requestWith(extraOption = false): FareQuoteRequest {
  const candidate = extraOption
    ? {
        url: 'https://www.bahn.de/',
        from: HANNOVER.name,
        to: OLDENBURG.name,
        fromId: HANNOVER.id,
        toId: OLDENBURG.id,
        departure: '2027-01-04T09:45:00.000Z',
        extra: {
          train: 'RE 1',
          via: BREMEN.name,
          tripId: 'extra-run',
          viaId: BREMEN.id,
          at: '2027-01-04T10:55:00.000Z',
          before: false,
        },
      }
    : {
        url: 'https://www.bahn.de/',
        from: HANNOVER.name,
        to: OLDENBURG.name,
        fromId: HANNOVER.id,
        toId: OLDENBURG.id,
        departure: '2027-01-04T09:45:00.000Z',
      };
  return { profile: FARE_QUOTE_PROFILE, ride, candidates: [candidate], stations };
}

test('fare quote request validation rejects bad profiles, calls and station keys', () => {
  assert.ok(parseFareQuoteRequest(requestWith()));
  assert.equal(parseFareQuoteRequest({ ...requestWith(), profile: 'other' }), null);
  assert.equal(
    parseFareQuoteRequest({
      ...requestWith(),
      ride: [
        {
          tripId: 'run',
          calls: [
            ['a', '2027-01-04T10:00:00Z'],
            ['b', '2027-01-04T09:00:00Z'],
          ],
        },
      ],
    }),
    null,
  );
  assert.equal(
    parseFareQuoteRequest({
      ...requestWith(),
      stations: JSON.parse('{"__proto__":{"name":"Bad"}}') as unknown,
    }),
    null,
  );
  assert.equal(
    parseFareQuoteRequest({ ...requestWith(), stations: { a: { name: 'A', lat: 200 } } }),
    null,
  );
});

test('DB fare response keeps priced rows, the partial flag and merged split trains', () => {
  const first = extendedConnection(31).verbindung.verbindungsAbschnitte[0];
  const firstSegment = {
    ...first,
    halte: first.halte.slice(0, 3),
  };
  const split = {
    verbindung: {
      verbindungsAbschnitte: [
        firstSegment,
        {
          ...first,
          abgangsOrt: bremenDb,
          ankunftsOrt: oldenburgDb,
          halte: [
            dbHalt(bremenDb, '2027-01-04T11:50:00+01:00', '2027-01-04T11:55:00+01:00'),
            dbHalt(oldenburgDb, '2027-01-04T12:20:00+01:00'),
          ],
        },
      ],
    },
    angebote: {
      preise: {
        istTeilpreis: true,
        gesamt: { ab: { waehrung: 'EUR', betrag: 18.5 } },
      },
    },
  };
  const parsed = parseDbFareResponse(JSON.stringify({ verbindungen: [split] }), 'now');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].cents, 1850);
  assert.equal(parsed[0].partial, true);
  assert.equal(parsed[0].trains.length, 1);
  assert.deepEqual(
    parsed[0].trains[0].calls.map((halt) => halt.station.name),
    ['Hannover Hbf', 'Nienburg(Weser)', 'Bremen Hbf', 'Oldenburg(Oldb)Hbf'],
  );
});

test('DB fares map to the requested ride and one-sided extension, with honest coverage', async () => {
  const db = fakeDb();
  const service = createFareQuoteService({
    post: db.post,
    now: () => Date.parse('2027-01-04T08:00:00Z'),
    concurrency: 2,
    onError: () => {},
  });
  const result = await service.quote(requestWith(), new AbortController().signal);

  assert.equal(result.profile, FARE_QUOTE_PROFILE);
  const baseline = result.quotes.filter((quote) => quote.candidate === -1);
  const candidate = result.quotes.filter((quote) => quote.candidate === 0);
  assert.equal(baseline.length, 2);
  assert.equal(candidate.length, 2);

  const baselineList = baseline.find((quote) => quote.coverage === 'list')!;
  assert.equal(baselineList.cents, 3100);
  assert.equal(baselineList.capturedAt, '2027-01-04T08:00:00.000Z');
  assert.equal(baselineList.available, true);
  assert.equal(baselineList.omission, 'unknown');
  assert.equal(baselineList.trains.length, 1);
  assert.equal(baselineList.trains[0].tripId, 'run-1');
  assert.deepEqual(baselineList.trains[0].calls, ride[0].calls);

  const partial = baseline.find((quote) => quote.coverage === 'partial')!;
  assert.equal(partial.cents, 2500);
  assert.equal(partial.omission, 'unknown');

  const candidateList = candidate.find((quote) => quote.coverage === 'list')!;
  assert.deepEqual(candidateList.trains[0].calls, [
    [HANNOVER.id, '2027-01-04T09:45:00.000Z'],
    [NIENBURG.id, '2027-01-04T10:12:00.000Z'],
    [BREMEN.id, '2027-01-04T10:50:00.000Z'],
    [OLDENBURG.id, '2027-01-04T11:20:00.000Z'],
  ]);

  const searchCalls = db.calls.filter((call) => call.path === '/angebote/fahrplan');
  const targets = searchCalls
    .map((call) => {
      const { reiseHin } = call.payload as {
        reiseHin: { wunsch: { zielLocationId: string } };
      };
      return reiseHin.wunsch.zielLocationId;
    })
    .sort();
  assert.deepEqual(targets, [
    dbLocation('Bremen Hbf', BREMEN.lat, BREMEN.lon, '8000050').locationId,
    dbLocation('Oldenburg(Oldb)Hbf', OLDENBURG.lat, OLDENBURG.lon, '8000291').locationId,
  ]);
});

test('a detached extra train is kept as its own agreed run beside the ridden train', async () => {
  const db = fakeDb();
  const dbBase = db.post;
  const post: FareQuotePost = (path, contentType, payload) => {
    if (path === '/angebote/fahrplan') {
      const { reiseHin } = payload as {
        reiseHin: { wunsch: { zielLocationId: string } };
      };
      if (reiseHin.wunsch.zielLocationId.endsWith('Oldenburg(Oldb)Hbf')) {
        return Promise.resolve({
          status: 200,
          body: JSON.stringify({
            verbindungen: [
              {
                verbindung: {
                  verbindungsAbschnitte: [
                    {
                      typ: 'FAHRZEUG',
                      mitteltext: 'IC 2432',
                      zuglaufId: 'zug-ride',
                      halte: [
                        dbHalt(hannoverDb, undefined, '2027-01-04T10:45:00+01:00'),
                        dbHalt(
                          nienburgDb,
                          '2027-01-04T11:11:00+01:00',
                          '2027-01-04T11:12:00+01:00',
                        ),
                        dbHalt(bremenDb, '2027-01-04T11:50:00+01:00'),
                      ],
                    },
                    {
                      typ: 'FAHRZEUG',
                      mitteltext: 'RE 1',
                      zuglaufId: 'zug-extra',
                      halte: [
                        dbHalt(bremenDb, undefined, '2027-01-04T11:55:00+01:00'),
                        dbHalt(oldenburgDb, '2027-01-04T12:20:00+01:00'),
                      ],
                    },
                  ],
                },
                angebote: {
                  preise: {
                    istTeilpreis: false,
                    gesamt: { ab: { waehrung: 'EUR', betrag: 28 } },
                  },
                },
              },
            ],
          }),
        });
      }
    }
    return dbBase(path, contentType, payload, new AbortController().signal);
  };
  const service = createFareQuoteService({ post, onError: () => {} });
  const result = await service.quote(requestWith(true), new AbortController().signal);
  const quote = result.quotes.find((row) => row.candidate === 0)!;
  assert.equal(quote.cents, 2800);
  assert.deepEqual(
    quote.trains.map((train) => train.tripId),
    ['run-1', 'extra-run'],
  );
  assert.deepEqual(quote.trains[1].calls, [
    [BREMEN.id, '2027-01-04T10:55:00.000Z'],
    [OLDENBURG.id, '2027-01-04T11:20:00.000Z'],
  ]);
});

test('a baseline-only request matches the booked half and its departure after a dwell', async () => {
  const db = fakeDb();
  const connection = extendedConnection();
  const [wholeRun] = connection.verbindung.verbindungsAbschnitte;
  const withBooking = (startsAtSplit: boolean, value: number) => ({
    ...extendedConnection(value),
    verbindung: {
      verbindungsAbschnitte: [
        {
          ...wholeRun,
          abgangsOrt: startsAtSplit ? bremenDb : hannoverDb,
          abgangsDatum: startsAtSplit ? '2027-01-04T11:55:00+01:00' : '2027-01-04T10:45:00+01:00',
          ankunftsOrt: oldenburgDb,
          ankunftsDatum: '2027-01-04T12:20:00+01:00',
          // The intermediate halt may omit its departure even when the booked section has one.
          halte: wholeRun.halte.map((halt, index) =>
            index === 2 ? dbHalt(bremenDb, halt.ankunftsDatum) : halt,
          ),
        },
      ],
    },
  });
  const post: FareQuotePost = (path, contentType, payload, signal) =>
    path === '/location/search'
      ? db.post(path, contentType, payload, signal)
      : Promise.resolve({
          status: 200,
          body: JSON.stringify({ verbindungen: [withBooking(false, 10), withBooking(true, 20)] }),
        });
  const service = createFareQuoteService({ post });
  const request: FareQuoteRequest = {
    ...requestWith(),
    candidates: [],
    ride: [
      {
        tripId: 'run-1',
        calls: [
          [BREMEN.id, '2027-01-04T10:55:00.000Z'],
          [OLDENBURG.id, '2027-01-04T11:20:00.000Z'],
        ],
      },
    ],
  };
  const result = await service.quote(request, new AbortController().signal);
  assert.deepEqual(
    result.quotes.map(({ candidate, cents }) => [candidate, cents]),
    [[-1, 2000]],
  );
  assert.deepEqual(result.quotes[0].trains, request.ride);

  request.ride[0].calls[0][1] = '2027-01-04T10:50:00.000Z';
  const wrongTime = await service.quote(request, new AbortController().signal);
  assert.deepEqual(wrongTime.quotes, []);
});

test('baseline quotes reject wrong or ambiguous schedules and unestablished booking bounds', async () => {
  const db = fakeDb();
  const request = { ...requestWith(), candidates: [] };
  const booked = (price = 20) => {
    const connection = extendedConnection(price);
    const [train] = connection.verbindung.verbindungsAbschnitte;
    return {
      ...connection,
      verbindung: {
        verbindungsAbschnitte: [
          {
            ...train,
            abgangsOrt: hannoverDb,
            ankunftsOrt: bremenDb,
            abgangsDatum: '2027-01-04T10:45:00+01:00',
            ankunftsDatum: '2027-01-04T11:50:00+01:00',
          },
        ],
      },
    };
  };
  const quote = (connections: unknown[], quoteRequest = request) => {
    const post: FareQuotePost = (path, contentType, payload, signal) =>
      path === '/location/search'
        ? db.post(path, contentType, payload, signal)
        : Promise.resolve({ status: 200, body: JSON.stringify({ verbindungen: connections }) });
    return createFareQuoteService({ post }).quote(quoteRequest, new AbortController().signal);
  };

  const matching = await quote([booked(20), booked(15)]);
  assert.deepEqual(
    matching.quotes.map(({ cents }) => cents),
    [2000, 1500],
  );

  const differentRun = booked(5);
  differentRun.verbindung.verbindungsAbschnitte[0].zuglaufId = 'different-train';
  assert.deepEqual((await quote([booked(), differentRun])).quotes, []);

  const differentTime = booked();
  const wrongTrain = differentTime.verbindung.verbindungsAbschnitte[0];
  wrongTrain.halte[2].ankunftsDatum = wrongTrain.ankunftsDatum = '2027-01-04T11:51:00+01:00';
  assert.deepEqual((await quote([differentTime])).quotes, []);

  const conflictingBooking = booked();
  conflictingBooking.verbindung.verbindungsAbschnitte[0].ankunftsDatum =
    '2027-01-04T12:15:00+01:00';
  assert.deepEqual((await quote([conflictingBooking])).quotes, []);
  assert.deepEqual((await quote([extendedConnection()])).quotes, []);

  const [first, , last] = ride[0].calls;
  assert.deepEqual(
    (await quote([booked()], { ...request, ride: [{ ...ride[0], calls: [first, last] }] })).quotes,
    [],
  );
});

test('location and result caches avoid repeat DB searches and expire', async () => {
  const db = fakeDb();
  let now = Date.parse('2027-01-04T08:00:00Z');
  const service = createFareQuoteService({
    post: db.post,
    now: () => now,
    locationCacheTtlMs: 1_000,
    resultCacheTtlMs: 500,
    onError: () => {},
  });
  const signal = new AbortController().signal;
  const count = (path: string) => db.calls.filter((call) => call.path === path).length;
  const first = await service.quote(requestWith(), signal);
  assert.equal(count('/location/search'), 3);
  assert.equal(count('/angebote/fahrplan'), 2);
  const callsAfterFirst = db.calls.length;
  const second = await service.quote(requestWith(), signal);
  assert.equal(db.calls.length, callsAfterFirst);
  assert.deepEqual(second, first);

  now += 600;
  await service.quote(requestWith(), signal);
  assert.equal(count('/location/search'), 3);
  assert.equal(count('/angebote/fahrplan'), 4);

  now += 1_000;
  await service.quote(requestWith(), signal);
  assert.equal(count('/location/search'), 6);
  assert.equal(count('/angebote/fahrplan'), 6);
});

test('an aborted lookup does not cancel a concurrent request', async () => {
  const db = fakeDb();
  let firstLocationStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    firstLocationStarted = resolve;
  });
  let locationCalls = 0;
  const post: FareQuotePost = (path, contentType, payload, signal) => {
    if (path === '/location/search') {
      locationCalls++;
      if (locationCalls === 1) {
        firstLocationStarted();
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new Error('aborted'));
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        });
      }
    }
    return db.post(path, contentType, payload, signal);
  };
  const service = createFareQuoteService({ post, onError: () => {} });
  const firstController = new AbortController();
  const first = service.quote(requestWith(), firstController.signal);
  await firstStarted;
  const second = service.quote(requestWith(), new AbortController().signal);
  firstController.abort(new Error('client went away'));
  await assert.rejects(first);
  const result = await second;
  assert.ok(result.quotes.length > 0);
});

test('no station match yields no quote, and upstream failures are reported', async () => {
  const db = fakeDb();
  const service = createFareQuoteService({ post: db.post, onError: () => {} });
  const missing: FareQuoteRequest = {
    profile: FARE_QUOTE_PROFILE,
    ride: [
      {
        tripId: 'run-1',
        calls: [
          ['de:unknown', '2027-01-04T09:45:00.000Z'],
          [BREMEN.id, '2027-01-04T10:50:00.000Z'],
        ],
      },
    ],
    candidates: [],
    stations: {
      'de:unknown': { name: 'Nowhere', lat: 10, lon: 10 },
      [BREMEN.id]: stations[BREMEN.id],
    },
  };
  const empty = await service.quote(missing, new AbortController().signal);
  assert.deepEqual(empty.quotes, []);
  assert.equal(
    db.calls.filter((call) => call.path === '/angebote/fahrplan').length,
    0,
    'an unresolved endpoint must not trigger a fare search',
  );

  for (const fail of ['location', 'search'] as const) {
    const broken = fakeDb({ fail });
    const failing = createFareQuoteService({ post: broken.post, onError: () => {} });
    await assert.rejects(
      () => failing.quote(requestWith(), new AbortController().signal),
      FareQuoteUpstreamError,
    );
  }
});

test('POST /fare-quotes validates requests, handles preflight and maps upstream failures', async (t) => {
  t.mock.method(console, 'error', () => {});
  const origin = 'https://map.example';
  let seenProfile = '';
  let serverError = false;
  const service: FareQuoteService = {
    quote: (request) => {
      seenProfile = request.profile;
      if (serverError) return Promise.reject(new FareQuoteUpstreamError('down'));
      return Promise.resolve({ profile: request.profile, quotes: [] });
    },
  };
  const app = createApp(
    () => Promise.resolve(null),
    [origin],
    undefined,
    undefined,
    undefined,
    service,
  );
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const body = JSON.stringify(requestWith());

  const preflight = await fetch(`${base}/fare-quotes`, {
    method: 'OPTIONS',
    headers: {
      origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Content-Type/i);

  const evilPreflight = await fetch(`${base}/fare-quotes`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evilPreflight.status, 403);
  assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);

  const ok = await fetch(`${base}/fare-quotes`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(seenProfile, FARE_QUOTE_PROFILE);
  assert.deepEqual(await ok.json(), { profile: FARE_QUOTE_PROFILE, quotes: [] });

  assert.equal(
    (
      await fetch(`${base}/fare-quotes`, {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(`${base}/fare-quotes`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: '{not json',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(`${base}/fare-quotes`, {
        method: 'POST',
        headers: { origin, 'content-type': 'text/plain' },
        body,
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await fetch(`${base}/fare-quotes`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ profile: FARE_QUOTE_PROFILE, ride: [], candidates: [] }),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(`${base}/fare-quotes`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: 'x'.repeat(128 * 1024 + 1),
      })
    ).status,
    413,
  );
  const wrongMethod = await fetch(`${base}/fare-quotes`, { headers: { origin } });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST, OPTIONS');

  serverError = true;
  const failed = await fetch(`${base}/fare-quotes`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body,
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('access-control-allow-origin'), origin);
});

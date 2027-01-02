import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBikeRouteOptions } from '../shared/bike-routing.ts';
import { clearBikeRouteCache, setBikeApiUrlForTest } from './bike-routing.ts';
import {
  bookingLink,
  geocode,
  isDeutschlandTicketEligible,
  journeyIdentity,
  plan,
  placeFromLonLat,
  LiveDataError,
  NO_BIKE,
  type Itinerary,
  type PlanQuery,
} from './routing.ts';

test('city searches prefer their main railway station without replacing specific places', async (t) => {
  const areas = [{ name: 'Berlin', adminLevel: 4, default: true }];
  const city = {
    type: 'PLACE',
    category: 'place_6',
    name: 'Berlin',
    lat: 52.517,
    lon: 13.395,
    country: 'DE',
    areas,
  };
  const stop = {
    type: 'STOP',
    name: 'Berlin Ostbf',
    id: 'ostbf',
    lat: 52.51,
    lon: 13.435,
    country: 'DE',
    areas,
    modes: ['REGIONAL_RAIL'],
  };
  const main = { ...stop, name: 'Berlin Hbf', id: 'hbf' };
  let response = [
    city,
    { ...main, country: 'US', id: 'foreign' },
    { ...main, modes: ['BUS'], id: 'bus' },
    stop,
    main,
  ];
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(response)));
  const signal = new AbortController().signal;

  const [preferred] = await geocode('  berlin  ', signal, 1);
  assert.equal(preferred.name, 'Berlin Hbf');
  assert.equal(preferred.stopId, 'hbf');

  const braunschweigAreas = [{ name: 'Braunschweig', adminLevel: 8, default: true }];
  const braunschweig = { ...city, name: 'Braunschweig', areas: braunschweigAreas };
  const braunschweigHbf = {
    ...main,
    name: 'Braunschweig Hbf',
    id: 'braunschweig-hbf',
    areas: braunschweigAreas,
  };
  response = [braunschweig, { ...braunschweigHbf, areas, id: 'other-city' }, braunschweigHbf];
  const [partialCity] = await geocode('  bRaUnScH  ', signal, 1);
  assert.equal(partialCity.name, 'Braunschweig Hbf');
  assert.equal(partialCity.stopId, braunschweigHbf.id);
  assert.equal(partialCity.kind, 'STOP');

  response = [city, main];
  assert.equal((await geocode('Berlin Ostbahnhof', signal))[0].kind, 'PLACE');

  response = [city, stop];
  assert.equal((await geocode('Berlin', signal))[0].stopId, 'ostbf');

  response = [city, { ...main, modes: ['BUS'], id: 'bus' }];
  assert.equal((await geocode('Berlin', signal))[0].kind, 'PLACE');

  response = [stop, main];
  assert.equal((await geocode('Berlin Ostbahnhof', signal))[0].stopId, 'ostbf');
  assert.equal((await geocode('Berlin Ost', signal))[0].stopId, 'ostbf');

  const address = { ...city, type: 'ADDRESS', name: 'Berlin, Invalidenstraße 1' };
  response = [address, main];
  assert.equal((await geocode(address.name, signal))[0].kind, 'ADDRESS');
  assert.equal((await geocode('Berlin, Invaliden', signal))[0].kind, 'ADDRESS');

  const poi = { ...city, category: 'tourism', name: 'Berlin Museum' };
  response = [poi, main];
  assert.equal((await geocode('Berlin', signal))[0].name, poi.name);
});

test('nearby duplicate stop suggestions are grouped before the limit and prefer mainline rail', async (t) => {
  const hub = {
    type: 'STOP',
    name: 'Hannover Hauptbahnhof',
    country: 'DE',
    areas: [{ name: 'Hannover' }],
    lat: 52.3769,
    lon: 9.741,
  };
  const results = [
    { ...hub, id: 'tram', modes: ['TRAM'] },
    { ...hub, type: 'PLACE', category: 'none', lon: 9.7401, id: 'station-platform' },
    { ...hub, type: 'PLACE', category: 'none', lat: 52.3795, id: 'far-station-platform' },
    { ...hub, lon: 9.7414, id: 'regional', modes: ['REGIONAL_RAIL'] },
    { ...hub, name: 'Hannover Hauptbahnhof/ZOB', id: 'zob', modes: ['COACH'] },
    { ...hub, lon: 9.7418, id: 'mainline', modes: ['HIGHSPEED_RAIL', 'REGIONAL_RAIL'] },
    { ...hub, lat: 52.39, id: 'distinct', modes: ['BUS'] },
  ];
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(results)));
  const places = await geocode('Hannover Hbf', new AbortController().signal, 3);
  assert.deepEqual(
    places.map((place) => place.stopId),
    ['mainline', 'zob', 'distinct'],
  );

  results.splice(
    0,
    results.length,
    { ...hub, id: 'tram', modes: ['TRAM'] },
    { ...hub, lat: hub.lat + 0.002, id: 'regional', modes: ['REGIONAL_RAIL'] },
    { ...hub, lat: hub.lat + 0.004, id: 'mainline', modes: ['HIGHSPEED_RAIL'] },
  );
  const separated = await geocode('Hannover Hbf', new AbortController().signal);
  assert.deepEqual(
    separated.map((place) => place.stopId),
    ['regional', 'mainline'],
  );
});

test('whole-trip walking and cycling are offered with bike access off', async (t) => {
  const from = placeFromLonLat(9.95234, 53.56552, 'Langenfelder Straße 74');
  const to = placeFromLonLat(9.97584, 53.56192, 'Hamburg Messe');
  const startTime = '2026-12-29T15:49:00Z';
  const trip = (mode: string, duration: number) => ({
    startTime,
    endTime: new Date(Date.parse(startTime) + duration * 1000).toISOString(),
    duration,
    legs: [{ mode, duration, from, to }],
  });
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json({
        itineraries: [trip('METRO', 1500)],
        direct: [trip('BIKE', 525), trip('WALK', 1823)],
      }),
    ),
  );
  const result = await plan(
    {
      from,
      to,
      time: new Date(startTime),
      arriveBy: false,
      modes: new Set(['SUBWAY']),
      bike: NO_BIKE,
    },
    new AbortController().signal,
    true,
  );
  assert.equal(fetch.mock.callCount(), 1);
  const url = fetch.mock.calls[0].arguments[0];
  assert.ok(typeof url === 'string');
  const params = new URL(url).searchParams;
  assert.equal(params.get('directModes'), 'WALK,BIKE');
  assert.equal(params.get('maxDirectTime'), '3600');
  assert.equal(params.has('preTransitModes'), false);
  assert.deepEqual(
    result.itineraries.map((it) => [it.legs[0].mode, it.direct]),
    [
      ['METRO', false],
      ['BIKE', true],
      ['WALK', true],
    ],
  );
});

test('a shared service survives changed live time and bike access geometry', async (t) => {
  const from = { name: 'Origin', lat: 52.37694, lon: 9.741 };
  const station = { ...from, name: 'Hannover Hbf', stopId: 'H' };
  const to = { name: 'Hamburg Hbf', lat: 53.55, lon: 10, stopId: 'HH' };
  const start = '2026-12-20T08:36:00Z';
  const end = '2026-12-20T09:57:00Z';
  const trip = {
    mode: 'HIGHSPEED_RAIL',
    tripId: 'ICE686',
    scheduledStartTime: start,
    scheduledEndTime: end,
    from: { ...station, departure: 'invalid', departureTimestampReason: 'OBSERVED' },
    to: { ...to, arrival: end },
  };
  const ride = { mode: 'BIKE', from, to: station };
  let legs: (typeof ride | typeof trip)[] = [ride, trip];
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json({ itineraries: [{ startTime: start, endTime: end, legs }] })),
  );
  const query: PlanQuery = {
    time: new Date(start),
    arriveBy: false,
    from: placeFromLonLat(from.lon, from.lat, from.name),
    to: placeFromLonLat(to.lon, to.lat, to.name),
    modes: new Set(['HIGHSPEED_RAIL']),
    bike: { maxRideSeconds: 1800, carriage: false },
  };
  const read = async () => (await plan(query, new AbortController().signal, true)).itineraries[0];
  const initial = await read();
  assert.deepEqual(initial.legs[1].from.actual, new Date(start));
  assert.equal(initial.legs[1].from.departureObserved, undefined);
  const original = journeyIdentity(initial);
  legs = [
    { ...ride, from: { ...from, lat: 52.3769 } },
    { ...trip, from: { ...trip.from, departure: '2026-12-20T08:41:00Z' } },
  ];
  const updated = await read();
  assert.equal(updated.legs[1].from.departureObserved, true);
  assert.equal(journeyIdentity(updated), original);
  legs = [ride, { ...trip, tripId: 'ICE688' }];
  assert.notEqual(journeyIdentity(await read()), original);
});

test('german city queries beat foreign homonyms and fall back to Hbf lookup when mainline station is missing', async (t) => {
  const halleSaaleAreas = [{ name: 'Halle (Saale)', adminLevel: 6, default: true }];
  const halleBeStop = {
    type: 'STOP',
    name: 'Halle',
    id: 'be-sncb_S8814308',
    lat: 50.733,
    lon: 4.241,
    country: 'BE',
    areas: [{ name: 'Halle', adminLevel: 8, default: true }],
    modes: ['REGIONAL_RAIL', 'SUBURBAN', 'BUS'],
  };
  const halleDeCity = {
    type: 'PLACE',
    category: 'place_6',
    name: 'Halle',
    lat: 51.482,
    lon: 11.969,
    country: 'DE',
    areas: halleSaaleAreas,
  };
  const halleZoo = {
    type: 'STOP',
    name: 'Halle Zoo',
    id: 'de-DELFI_de:15002:8080610',
    lat: 51.503,
    lon: 11.969,
    country: 'DE',
    areas: halleSaaleAreas,
    modes: ['SUBURBAN'],
  };
  const halleHbf = {
    type: 'STOP',
    name: 'Halle (Saale), Hauptbahnhof',
    id: 'de-DELFI_de:15002:8010159',
    lat: 51.477,
    lon: 11.987,
    country: 'DE',
    areas: halleSaaleAreas,
    modes: ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'REGIONAL_RAIL', 'SUBURBAN'],
  };

  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('type=STOP')) {
      return Promise.resolve(Response.json([halleHbf]));
    }
    return Promise.resolve(Response.json([halleBeStop, halleDeCity, halleZoo]));
  });

  const signal = new AbortController().signal;
  const [resolved] = await geocode('Halle', signal, 3);
  assert.equal(resolved.name, 'Halle (Saale), Hauptbahnhof');
  assert.equal(resolved.stopId, 'de-DELFI_de:15002:8010159');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /text=Halle\+%28Saale%29\+Hbf/);
});

test('german city searches upgrade ZOB synonym labels to Hauptbahnhof without rewriting explicit ZOB queries', async (t) => {
  const hannoverAreas = [{ name: 'Hannover', adminLevel: 8, default: true }];
  const hannoverCity = {
    type: 'PLACE',
    category: 'place_6',
    name: 'Hannover',
    lat: 52.374,
    lon: 9.738,
    country: 'DE',
    areas: hannoverAreas,
  };
  const hannoverZob = {
    type: 'STOP',
    name: 'Hannover ZOB',
    id: 'de-DELFI_de:03241:8000152',
    lat: 52.377,
    lon: 9.742,
    country: 'DE',
    areas: hannoverAreas,
    modes: ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'REGIONAL_RAIL', 'SUBURBAN', 'BUS'],
  };
  const hannoverHbf = {
    ...hannoverZob,
    name: 'Hannover Hauptbahnhof',
  };

  const ulmAreas = [{ name: 'Ulm', adminLevel: 8, default: true }];
  const ulmCity = {
    type: 'PLACE',
    category: 'place_6',
    name: 'Ulm',
    lat: 48.398,
    lon: 9.991,
    country: 'DE',
    areas: ulmAreas,
  };
  const ulmZob = {
    type: 'STOP',
    name: 'Ulm ZOB',
    id: 'de-DELFI_de:08421:8000170',
    lat: 48.399,
    lon: 9.982,
    country: 'DE',
    areas: ulmAreas,
    modes: ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'REGIONAL_RAIL', 'BUS'],
  };
  const ulmHbf = {
    ...ulmZob,
    name: 'Ulm, Hauptbahnhof',
  };
  const ulmOst = {
    type: 'STOP',
    name: 'Ulm Ost',
    id: 'de-DELFI_de:08421:1056',
    lat: 48.407,
    lon: 10.011,
    country: 'DE',
    areas: ulmAreas,
    modes: ['REGIONAL_RAIL'],
  };

  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const params = new URL(url).searchParams;
    const text = params.get('text') ?? '';
    const type = params.get('type');
    if (type === 'STOP' && text === 'Hannover Hbf') {
      return Promise.resolve(Response.json([hannoverHbf]));
    }
    if (type === 'STOP' && text === 'Ulm Hbf') {
      return Promise.resolve(Response.json([ulmHbf]));
    }
    if (text === 'Hannover') {
      return Promise.resolve(Response.json([hannoverCity, hannoverZob]));
    }
    if (text === 'Ulm') {
      // Include a regional-only sibling stop (Ulm Ost) to ensure the long-distance
      // ZOB cluster still wins and gets upgraded to Ulm, Hauptbahnhof.
      return Promise.resolve(Response.json([ulmZob, ulmCity, ulmOst]));
    }
    if (text === 'Hannover ZOB') {
      return Promise.resolve(Response.json([hannoverZob, hannoverCity]));
    }
    return Promise.resolve(Response.json([]));
  });

  const signal = new AbortController().signal;

  // 1. PLACE first + ZOB mainline STOP upgrades to Hauptbahnhof
  const hannoverResults = await geocode('Hannover', signal, 3);
  assert.equal(hannoverResults[0].name, 'Hannover Hauptbahnhof');
  assert.equal(hannoverResults[0].stopId, hannoverHbf.id);
  assert.equal(
    hannoverResults.filter((p) => p.stopId === hannoverHbf.id).length,
    1,
    'upgraded stop replaces the ZOB entry without duplicating it',
  );
  assert.equal(calls.length, 2);
  assert.match(calls[1], /text=Hannover\+Hbf/);
  assert.match(calls[1], /type=STOP/);

  // 2. ZOB mainline STOP first + matching German PLACE second upgrades to Hauptbahnhof
  calls.length = 0;
  const ulmResults = await geocode('Ulm', signal, 3);
  assert.equal(ulmResults[0].name, 'Ulm, Hauptbahnhof');
  assert.equal(ulmResults[0].stopId, ulmHbf.id);
  assert.equal(ulmResults.filter((p) => p.stopId === ulmHbf.id).length, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /text=Ulm\+Hbf/);
  assert.match(calls[1], /type=STOP/);

  // 3. Explicit "Hannover ZOB" search does NOT rewrite to Hauptbahnhof
  calls.length = 0;
  const explicitZob = await geocode('Hannover ZOB', signal, 3);
  assert.equal(explicitZob[0].name, 'Hannover ZOB');
  assert.equal(explicitZob[0].stopId, hannoverZob.id);
  assert.equal(calls.length, 1);
});

const routeQuery = (name: string): PlanQuery => ({
  from: placeFromLonLat(9.732, 52.376, name),
  to: placeFromLonLat(10.2, 52.35, 'Destination'),
  time: new Date('2026-10-03T09:00:00Z'),
  arriveBy: false,
  modes: new Set(['REGIONAL_RAIL']),
  bike: { maxRideSeconds: 1800, carriage: false },
});

const routeResponse = (line: string) => ({
  itineraries: [
    {
      startTime: '2026-10-03T09:00:00Z',
      endTime: '2026-10-03T10:00:00Z',
      legs: [
        {
          mode: 'REGIONAL_RAIL',
          routeShortName: line,
          from: { departure: '2026-10-03T09:00:00Z', track: '2' },
          to: { arrival: '2026-10-03T10:00:00Z' },
        },
      ],
    },
  ],
  nextPageCursor: 'later',
});

test('boarding fields keep missing and nominal values apart', async (t) => {
  const q = routeQuery('Boarding');
  q.from.lon = 9.737;
  const rawLeg = (extra: Record<string, unknown>) => ({
    mode: 'REGIONAL_RAIL',
    routeShortName: 'RE1',
    from: { departure: '2026-10-03T09:00:00Z' },
    to: { arrival: '2026-10-03T10:00:00Z' },
    ...extra,
  });
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json({
        itineraries: [
          {
            startTime: '2026-10-03T09:00:00Z',
            endTime: '2026-10-03T10:00:00Z',
            legs: [
              rawLeg({
                bikesAllowed: true,
                wheelchairAccessible: 'ACCESSIBLE',
                reservation: 'NONE',
              }),
              rawLeg({
                bikesAllowed: false,
                wheelchairAccessible: 'NOT_ACCESSIBLE',
                reservation: 'COMPULSORY',
              }),
              rawLeg({}),
            ],
          },
        ],
      }),
    ),
  );
  const legs = (await plan(q, new AbortController().signal, true)).itineraries[0].legs;
  assert.deepEqual(
    legs.map((leg) => [leg.bikesAllowed, leg.wheelchairAccessible, leg.reservation]),
    [
      [true, true, 'not_required'],
      [null, null, 'may_be_required'],
      [null, null, null],
    ],
  );
});

test('route cache expires exactly two minutes after the response body completes', async (t) => {
  // Distinct coordinates keep these public-interface tests independent of the cache.
  const q = routeQuery('TTL');
  q.from.lon = 9.733;
  let now = 1_000;
  t.mock.method(Date, 'now', () => now);
  let completeBody!: () => void;
  const bodyReady = new Promise<void>((resolve) => {
    completeBody = resolve;
  });
  let calls = 0;
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    if (++calls === 1) {
      const response = Response.json({});
      t.mock.method(response, 'json', async () => {
        await bodyReady;
        return routeResponse('RE1');
      });
      return Promise.resolve(response);
    }
    return Promise.resolve(Response.json(routeResponse('RE9')));
  });
  const signal = new AbortController().signal;
  const pending = plan(q, signal);
  now = 61_000;
  completeBody();
  const initial = await pending;
  assert.equal(initial.itineraries[0].legs[0].line, 'RE1');

  now = 180_999;
  const withinQuarterHour = {
    ...q,
    time: new Date('2026-10-03T09:14:59Z'),
  };
  assert.equal((await plan(withinQuarterHour, signal)).itineraries[0].legs[0].line, 'RE1');
  assert.equal(fetch.mock.callCount(), 1);

  now = 181_000;
  assert.equal(fetch.mock.callCount(), 1, 'expiry alone does not request anything');
  const expired = await plan(q, signal);
  assert.equal(expired.itineraries[0].legs[0].line, 'RE9');
  assert.equal(fetch.mock.callCount(), 2, 'cache reads do not extend the TTL');
});

test('explicit refresh replaces fresh journeys and empty results; failures remain retryable', async (t) => {
  const q = routeQuery('Refresh');
  q.from.lon = 9.734;
  t.mock.method(Date, 'now', () => 10_000);
  let response = routeResponse('RE1');
  let status = 200;
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json(response, { status })),
  );
  const signal = new AbortController().signal;
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE1');

  response = routeResponse('RE9');
  response.itineraries[0].legs[0].from = {
    departure: '2026-10-03T09:10:00Z',
    track: '4',
  };
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE1');
  assert.equal(fetch.mock.callCount(), 1);
  const refreshed = await plan(q, signal, true);
  assert.equal(refreshed.itineraries[0].legs[0].line, 'RE9');
  assert.equal(refreshed.itineraries[0].legs[0].from.track, '4');
  assert.equal(
    refreshed.itineraries[0].legs[0].from.actual?.toISOString(),
    '2026-10-03T09:10:00.000Z',
  );
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE9');
  assert.equal(fetch.mock.callCount(), 2);

  response = { ...response, itineraries: [] };
  assert.deepEqual((await plan(q, signal, true)).itineraries, []);
  response = routeResponse('RE2');
  assert.deepEqual((await plan(q, signal)).itineraries, []);
  assert.equal((await plan(q, signal, true)).itineraries[0].legs[0].line, 'RE2');

  status = 503;
  await assert.rejects(plan(q, signal, true), LiveDataError);
  status = 200;
  response = routeResponse('RE3');
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE3');
  assert.equal(fetch.mock.callCount(), 6, 'failed refresh does not restore the old cached journey');
});

test('route caching keeps query variants separate and stays bounded', async (t) => {
  const q = routeQuery('Variants');
  q.from.lon = 9.735;
  t.mock.method(Date, 'now', () => 20_000);
  let calls = 0;
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(Response.json(routeResponse(`RE${++calls}`))),
  );
  const signal = new AbortController().signal;
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE1');
  const variants: PlanQuery[] = [
    { ...q, time: new Date('2026-10-03T09:15:00Z') },
    { ...q, arriveBy: true },
    { ...q, modes: new Set(['BUS']) },
    { ...q, bike: { ...q.bike, maxRideSeconds: 3600 } },
    { ...q, bike: { ...q.bike, carriage: true } },
    { ...q, pageCursor: 'later' },
  ];
  for (const [index, variant] of variants.entries()) {
    assert.equal((await plan(variant, signal)).itineraries[0].legs[0].line, `RE${index + 2}`);
  }
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE1');
  assert.equal(fetch.mock.callCount(), 7);
  for (let i = 0; i < 24; i++) await plan({ ...q, pageCursor: `page-${i}` }, signal);
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE32');
});

test('a cancelled refresh does not cache a late response over the next search', async (t) => {
  const q = routeQuery('Cancellation');
  q.from.lon = 9.736;
  t.mock.method(Date, 'now', () => 30_000);
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  let calls = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    ++calls === 2 ? pending : Response.json(routeResponse('RE9')),
  );
  const signal = new AbortController().signal;
  await plan(q, signal);
  const ac = new AbortController();
  const refresh = plan(q, ac.signal, true);
  ac.abort();
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE9');
  complete(Response.json(routeResponse('RE1')));
  await assert.rejects(refresh, { name: 'AbortError' });
  assert.equal((await plan(q, signal)).itineraries[0].legs[0].line, 'RE9');
  assert.equal(fetch.mock.callCount(), 3);
});

test('plan parses MOTIS fareTransfers and builds bahn.de / FlixBus booking links', async (t) => {
  const q = routeQuery('Fares');
  q.from.lon = 9.737;
  t.mock.method(Date, 'now', () => 40_000);
  t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(
      Response.json({
        itineraries: [
          {
            startTime: '2026-12-14T08:58:00Z',
            endTime: '2026-12-14T11:23:00Z',
            transfers: 1,
            fareTransfers: [
              {
                effectiveFareLegProducts: [[[{ price: { amount: 43.99, currency: 'EUR' } }]]],
              },
            ],
            legs: [
              {
                mode: 'HIGHSPEED_RAIL',
                routeShortName: 'ICE 652',
                agencyName: 'DB Fernverkehr AG',
                from: {
                  name: 'Braunschweig Hbf',
                  lat: 52.2521,
                  lon: 10.5402,
                  departure: '2026-12-14T08:58:00Z',
                },
                to: {
                  name: 'Oldenburg(Oldb) Hbf',
                  lat: 53.1443,
                  lon: 8.2227,
                  arrival: '2026-12-14T11:23:00Z',
                },
              },
            ],
          },
        ],
      }),
    ),
  );

  const signal = new AbortController().signal;
  const { itineraries } = await plan(q, signal);
  const it = itineraries[0];
  assert.deepEqual(it.fare, { amount: 43.99, currency: 'EUR', partial: false });
  assert.equal(isDeutschlandTicketEligible(it), false);

  const link = bookingLink(it);
  assert.ok(link);
  assert.equal(link.provider, 'bahn');
  assert.match(link.url, /^https:\/\/www\.bahn\.de\/buchung\/fahrplan\/suche#/);
  const hash = new URLSearchParams(link.url.split('#')[1]);
  assert.equal(hash.get('so'), 'Braunschweig Hbf');
  assert.equal(hash.get('zo'), 'Oldenburg(Oldb) Hbf');
  assert.equal(hash.get('hd'), '2026-12-14T09:58:00');
  assert.equal(hash.get('vm'), null);

  const regionalIt: Itinerary = {
    ...it,
    legs: [{ ...it.legs[0], mode: 'REGIONAL_RAIL', line: 'RE60', operator: 'WestfalenBahn' }],
  };
  assert.equal(isDeutschlandTicketEligible(regionalIt), true);
  const regionalLink = bookingLink(regionalIt);
  assert.ok(regionalLink);
  const regionalHash = new URLSearchParams(regionalLink.url.split('#')[1]);
  assert.equal(regionalHash.get('vm'), '03,04,05,06,07,08,09');

  const flixCoachIt: Itinerary = {
    ...it,
    legs: [{ ...it.legs[0], mode: 'COACH', line: 'FlixBus 182', operator: 'FlixBus' }],
  };
  assert.equal(isDeutschlandTicketEligible(flixCoachIt), false);
  assert.deepEqual(bookingLink(flixCoachIt), {
    url: 'https://shop.flixbus.de/',
    provider: 'flix',
  });
  const otherCoach = { ...flixCoachIt.legs[0], operator: 'UAB Kautra', line: 'M-4003' };
  assert.equal(bookingLink({ ...it, legs: [otherCoach] }), null);
  assert.equal(bookingLink({ ...it, legs: [...it.legs, otherCoach] }), null);
});

test('plan requests minTransferTime=4 and numItineraries=10', async (t) => {
  const q = routeQuery('PlanParams');
  q.from.lon = 9.738;
  t.mock.method(Date, 'now', () => 50_000);
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    urls.push(String(input));
    return Promise.resolve(Response.json(routeResponse('ICE 1')));
  });

  const signal = new AbortController().signal;
  await plan(q, signal);

  assert.equal(urls.length, 1);
  const params = new URL(urls[0]).searchParams;
  assert.equal(params.get('minTransferTime'), '4');
  assert.equal(params.get('numItineraries'), '10');
});

test('arrive-by recommends the safer Bremen connection when the latest journey has no transfer slack', async (t) => {
  const time = (hhmm: string) => `2026-12-27T${hhmm}:00+01:00`;
  const connection = (departure: string, line: string, bremen: string, walkMinutes: number) => ({
    startTime: time(departure),
    endTime: time('13:11'),
    transfers: 1,
    legs: [
      {
        mode: 'REGIONAL_RAIL',
        routeShortName: line,
        from: { departure: time(departure) },
        to: { arrival: time(bremen) },
      },
      { mode: 'WALK', duration: walkMinutes * 60 },
      {
        mode: 'REGIONAL_RAIL',
        routeShortName: 'RE4',
        from: { departure: time('11:33') },
        to: { arrival: time('13:11') },
      },
    ],
  });
  const early = routeResponse('Early').itineraries[0];
  const tight = connection('10:11', 'RS3', '11:28', 5);
  const buffered = connection('10:00', 'RE1', '11:05', 8);
  const ice = {
    ...routeResponse('ICE 616').itineraries[0],
    startTime: time('10:00'),
    endTime: time('12:34'),
    transfers: 0,
    legs: [
      {
        mode: 'HIGHSPEED_RAIL',
        routeShortName: 'ICE 616',
        from: { departure: time('10:00') },
        to: { arrival: time('12:34') },
      },
    ],
  };
  const minima: string[] = [];
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  let stallSupplemental = false;
  t.mock.method(globalThis, 'fetch', (input: string | URL, init?: RequestInit) => {
    const params = new URL(input).searchParams;
    const min = params.get('minTransferTime')!;
    minima.push(min);
    if (min === '8') {
      assert.equal(params.get('transitModes'), 'REGIONAL_RAIL');
      if (stallSupplemental) {
        const error = new DOMException('The operation timed out', 'TimeoutError');
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(error), { once: true });
          timeout.abort(error);
        });
      }
      return Promise.resolve(
        Response.json({
          itineraries: [early, buffered, tight],
          previousPageCursor: 'buffered-earlier',
        }),
      );
    }
    return Promise.resolve(
      Response.json({
        itineraries: [early, ice, tight],
        previousPageCursor: 'earlier',
        nextPageCursor: 'later',
      }),
    );
  });
  const q: PlanQuery = {
    ...routeQuery('Bremen'),
    arriveBy: true,
    time: new Date(time('13:30')),
    modes: new Set(['REGIONAL_RAIL', 'HIGHSPEED_RAIL']),
  };
  const signal = new AbortController().signal;
  const lines = (itineraries: Itinerary[]) => itineraries.map((i) => i.legs[0].line);
  const result = await plan(q, signal, true);
  assert.deepEqual(minima, ['4', '8']);
  assert.deepEqual(lines(result.itineraries), ['RE1', 'Early', 'ICE 616', 'RS3']);
  assert.equal(result.earlierCursor, 'earlier');
  assert.equal(result.laterCursor, 'later');

  assert.deepEqual(lines((await plan(q, signal)).itineraries), lines(result.itineraries));
  assert.deepEqual(minima, ['4', '8'], 'the cache includes the additional journey');
  assert.deepEqual(lines((await plan({ ...q, pageCursor: 'earlier' }, signal)).itineraries), [
    'Early',
    'ICE 616',
    'RS3',
  ]);
  assert.deepEqual(minima, ['4', '8', '4']);

  stallSupplemental = true;
  assert.deepEqual(lines((await plan(q, signal, true)).itineraries), ['ICE 616', 'Early', 'RS3']);
  assert.deepEqual(minima, ['4', '8', '4', '4', '8']);
});

test('an end whose stop id is gone is planned from its position', async (t) => {
  const asked: [string | null, string | null][] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const params = new URL(input).searchParams;
    asked.push([params.get('fromPlace'), params.get('toPlace')]);
    const dead = [params.get('fromPlace'), params.get('toPlace')].find((p) => p?.startsWith('x_'));
    return Promise.resolve(
      dead
        ? Response.json({ error: `Could not find timetable location "${dead}"` }, { status: 404 })
        : Response.json({ itineraries: [] }),
    );
  });
  const stop = (stopId: string, lat: number) => ({
    ...placeFromLonLat(9, lat, stopId),
    stopId,
  });
  const query: PlanQuery = {
    from: stop('x_from', 51),
    to: stop('x_to', 52),
    time: new Date('2026-12-24T10:00:00Z'),
    arriveBy: false,
    modes: new Set(['TRAM']),
    bike: { maxRideSeconds: 0, carriage: false },
  };

  await plan(query, new AbortController().signal);
  assert.deepEqual(asked, [
    ['x_from', 'x_to'],
    ['51,9', 'x_to'],
    ['51,9', '52,9'],
  ]);
});

test('a feed that is gone takes its stop id out of the plan', async (t) => {
  const asked: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const from = new URL(input).searchParams.get('fromPlace');
    asked.push(from);
    return Promise.resolve(
      from?.startsWith('ch-old_')
        ? Response.json({ error: 'unknown feed id "ch-old"' }, { status: 404 })
        : Response.json({ itineraries: [] }),
    );
  });
  await plan(
    {
      from: { ...placeFromLonLat(8, 47, 'A'), stopId: 'ch-old_1' },
      to: placeFromLonLat(9, 48, 'B'),
      time: new Date('2026-12-24T10:00:00Z'),
      arriveBy: false,
      modes: new Set(['TRAM']),
      bike: { maxRideSeconds: 0, carriage: false },
    },
    new AbortController().signal,
  );
  assert.deepEqual(asked, ['ch-old_1', '47,8']);
});

test('standalone bike mode routes through BRouter without calling Transitous', async (t) => {
  setBikeApiUrlForTest('https://bike-api.example');
  clearBikeRouteCache();
  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    return Promise.resolve(
      Response.json({
        summary: {
          engine: 'brouter',
          profileVersion: '2026-01-v1',
          options: normalizeBikeRouteOptions({ preset: 'gravel', avoidHills: 'avoid' }),
          distanceM: 12400,
          durationS: 2520,
          ascentM: 145,
          descentM: 130,
          surface: { pavedPct: 40, compactedPct: 50, unpavedPct: 10, unknownPct: 0 },
          bikeRoutePct: 72,
          signalCount: 3,
        },
        geometry: [
          [9.741, 52.3767],
          [9.6982, 52.3912],
        ],
      }),
    );
  });

  try {
    const res = await plan(
      {
        from: placeFromLonLat(9.741, 52.3767, 'Hannover Hbf'),
        to: placeFromLonLat(9.6982, 52.3912, 'Herrenhäuser Gärten'),
        time: new Date('2026-11-18T10:00:00Z'),
        arriveBy: false,
        modes: new Set(['REGIONAL_RAIL']),
        bike: NO_BIKE,
        travelMode: 'bike',
        bikeRoute: normalizeBikeRouteOptions({ preset: 'gravel', avoidHills: 'avoid' }),
      },
      new AbortController().signal,
      true,
    );
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].startsWith('https://bike-api.example/bike-route?'));
    assert.equal(res.itineraries.length, 1);
    assert.equal(res.itineraries[0].direct, true);
    assert.equal(res.itineraries[0].legs[0].bikeSummary?.ascentM, 145);
    assert.match(
      journeyIdentity(res.itineraries[0]),
      /"brouter","gravel:gravel:prefer:normal:avoid"/,
    );
  } finally {
    setBikeApiUrlForTest(undefined);
    clearBikeRouteCache();
  }
});

test('compare mode calls Transitous with directModes=WALK in parallel with BRouter and keeps transit on bike error', async (t) => {
  setBikeApiUrlForTest('https://bike-api.example');
  clearBikeRouteCache();
  const seenUrls: string[] = [];
  const start = '2026-11-18T10:00:00Z';
  const end = '2026-11-18T10:25:00Z';
  const from = placeFromLonLat(9.741, 52.3767, 'Hannover Hbf');
  const to = placeFromLonLat(9.6982, 52.3912, 'Herrenhäuser Gärten');

  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.startsWith('https://bike-api.example/bike-route')) {
      return Promise.resolve(
        new Response(JSON.stringify({ reason: 'too-far', maxDistanceKm: 150, error: 'too far' }), {
          status: 422,
        }),
      );
    }
    return Promise.resolve(
      Response.json({
        itineraries: [
          {
            startTime: start,
            endTime: end,
            duration: 1500,
            legs: [{ mode: 'REGIONAL_RAIL', duration: 1500, from, to }],
          },
        ],
        direct: [
          {
            startTime: start,
            endTime: end,
            duration: 3000,
            legs: [{ mode: 'WALK', duration: 3000, from, to }],
          },
        ],
      }),
    );
  });

  try {
    const res = await plan(
      {
        from,
        to,
        time: new Date(start),
        arriveBy: false,
        modes: new Set(['REGIONAL_RAIL']),
        bike: NO_BIKE,
        travelMode: 'compare',
        bikeRoute: normalizeBikeRouteOptions({ preset: 'road' }),
      },
      new AbortController().signal,
      true,
    );
    const transitUrl = seenUrls.find((u) => u.includes('api.transitous.org'));
    assert.ok(transitUrl, 'expected Transitous call in compare mode');
    assert.equal(new URL(transitUrl).searchParams.get('directModes'), 'WALK');
    assert.equal(res.itineraries.length, 2);
    assert.ok(res.bikeError instanceof LiveDataError);
    assert.equal(res.bikeError.reason, 'too-far');
  } finally {
    setBikeApiUrlForTest(undefined);
    clearBikeRouteCache();
  }
});

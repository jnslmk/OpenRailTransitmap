import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchBookingPrices } from './booking-quotes.ts';
import { at, evening, leg } from './journey-fixture.test-util.ts';

const signal = new AbortController().signal;
const endpoint = 'https://quotes.example/compare';
const itinerary = evening([leg('Board', '18:20', 'Leave', '19:00')]);
const options = [
  {
    url: 'https://www.bahn.de/',
    from: 'Board',
    to: 'Farther',
    fromId: 'Board',
    toId: 'Farther',
    fromLat: 52.4,
    fromLon: 9.7,
    toLat: 52.5,
    toLon: 9.8,
    departure: at('18:20').toISOString(),
  },
];
const route = {
  tripId: 'Board-Leave',
  calls: [
    ['Board', at('18:20').toISOString()],
    ['Leave', at('19:00').toISOString()],
  ],
};
const extended = { ...route, calls: [...route.calls, ['Farther', at('19:30').toISOString()]] };

test('only fresh matching alternatives acquire a price, and explicit coverage outranks a list floor', async (context) => {
  const full = {
    candidate: 0,
    trains: [extended],
    cents: 1899,
    available: true,
    coverage: 'full',
    product: 'Super Sparpreis Aktion',
    capturedAt: new Date().toISOString(),
    omission: 'allowed',
  };
  context.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    assert.equal(typeof init.body, 'string');
    const { profile, stations } = JSON.parse(init.body as string) as {
      profile: string;
      stations: Record<string, { name: string; lat?: number; lon?: number }>;
    };
    assert.deepEqual(stations, {
      Board: { name: 'Board', lat: 52.4, lon: 9.7 },
      Leave: { name: 'Leave', lat: 52.4, lon: 9.7 },
      Farther: { name: 'Farther', lat: 52.5, lon: 9.8 },
    });
    return Promise.resolve(
      Response.json({
        profile,
        quotes: [
          { ...full, candidate: -1, cents: 2399, trains: [route], coverage: 'list' },
          { ...full, cents: 999, trains: [{ ...extended, tripId: 'different-run' }] },
          {
            ...full,
            cents: 699,
            trains: [{ ...extended, calls: [extended.calls[0], extended.calls[2]] }],
          },
          { ...full, cents: 599, capturedAt: '2000-01-01T00:00:00Z' },
          { ...full, cents: 499, coverage: 'partial' },
          { ...full, cents: 399, coverage: 'list' },
          full,
        ],
      }),
    );
  });

  const result = await fetchBookingPrices(itinerary, options, signal, endpoint);
  assert.equal(result?.baseline?.cents, 2399);
  assert.equal(result?.baseline?.coverage, 'list');
  assert.equal(result?.alternatives[0]?.cents, 1899);
  assert.equal(result?.alternatives[0]?.omission, 'unknown', 'permission requires a source');
});

test('missing quote service keeps DB search links usable without manufacturing a fare', async (context) => {
  const mock = context.mock.method(globalThis, 'fetch');
  assert.equal(await fetchBookingPrices(itinerary, options, signal, ''), null);
  assert.equal(mock.mock.callCount(), 0);
});

test('extra transfer station metadata is included in the quote request', async (context) => {
  const extendedOptions = [
    {
      ...options[0],
      fromId: 'Board',
      toId: 'Farther',
      extra: {
        train: 'IC 2008',
        via: 'Transfer',
        tripId: 'onward',
        viaId: 'Transfer',
        viaLat: 52.45,
        viaLon: 9.75,
        at: at('19:25').toISOString(),
        before: false,
      },
    },
  ];
  context.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as {
      profile: string;
      stations: Record<string, { name: string; lat?: number; lon?: number }>;
    };
    assert.deepEqual(body.stations.Transfer, {
      name: 'Transfer',
      lat: 52.45,
      lon: 9.75,
    });
    return Promise.resolve(Response.json({ profile: body.profile, quotes: [] }));
  });
  const result = await fetchBookingPrices(itinerary, extendedOptions, signal, endpoint);
  assert.deepEqual(result, { baseline: undefined, alternatives: [undefined] });
});

test('coordinate sentinel 0,0 is omitted from quote station metadata', async (context) => {
  const base = leg('Board', '18:20', 'Leave', '19:00');
  const zeroItinerary = evening([
    {
      ...base,
      from: { ...base.from, lat: 0, lon: 0 },
      to: { ...base.to, lat: 0, lon: 0 },
    },
  ]);
  const zeroOptions = [{ ...options[0], fromLat: 0, fromLon: 0, toLat: 0, toLon: 0 }];
  context.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as {
      profile: string;
      stations: Record<string, { name: string; lat?: number; lon?: number }>;
    };
    assert.deepEqual(body.stations, {
      Board: { name: 'Board' },
      Leave: { name: 'Leave' },
      Farther: { name: 'Farther' },
    });
    return Promise.resolve(Response.json({ profile: body.profile, quotes: [] }));
  });
  const result = await fetchBookingPrices(zeroItinerary, zeroOptions, signal, endpoint);
  assert.deepEqual(result, { baseline: undefined, alternatives: [undefined] });
});

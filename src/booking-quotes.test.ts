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
    const { profile } = JSON.parse(init.body as string) as { profile: string };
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

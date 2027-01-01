import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findBookingAlternatives } from './booking-alternatives.ts';
import { at, evening, leg } from './journey-fixture.test-util.ts';

const call = (name: string, arrival: string, departure = arrival) => ({
  name,
  stopId: name,
  lat: 52.4,
  lon: 9.7,
  scheduledArrival: at(arrival).toISOString(),
  scheduledDeparture: at(departure).toISOString(),
});

test('longer DB searches use the selected run and retain a distinct onward train to the same destination', async (context) => {
  const ride = evening([leg('Board', ['18:20', '18:28'], 'Leave', '19:00')]);
  const board = call('Board', '18:18', '18:20');
  const leave = call('Leave', '19:00', '19:07');
  const transfer = call('Transfer', '19:20', '19:28');
  const final = call('Farther', '19:58');
  const stop = { ...call('Earlier', '18:00', '18:02'), lat: 0, lon: 0 };
  const calls = [board, leave, transfer];
  context.mock.method(globalThis, 'fetch', (input: string) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname.endsWith('/trip')) {
      assert.equal(searchParams.get('tripId'), 'Board-Leave');
      return Promise.resolve(
        Response.json({ legs: [{ from: stop, to: final, intermediateStops: calls }] }),
      );
    }
    const event = {
      tripId: 'onward',
      tripShortName: 'IC 2008',
      mode: 'LONG_DISTANCE',
      place: call('Transfer', '19:23', '19:25'),
      nextStops: [call('Farther', '19:44'), call('Too far', '21:05')],
    };
    return Promise.resolve(
      Response.json({
        stopTimes:
          searchParams.get('stopId') === 'Transfer'
            ? [
                event,
                { ...event, tripId: 'Board-Leave', tripShortName: 'Already ridden' },
                { ...event, tripId: 'too-early', place: call('Transfer', '19:20', '19:24') },
              ]
            : [],
      }),
    );
  });

  const { options, incomplete } = await findBookingAlternatives(ride, new AbortController().signal);
  assert.equal(incomplete, false);
  assert.deepEqual(
    options.map(({ from, to, extra }) => [from, to, extra?.train]),
    [
      ['Earlier', 'Leave', undefined],
      ['Board', 'Transfer', undefined],
      ['Board', 'Farther', undefined],
      ['Board', 'Farther', 'IC 2008'],
    ],
  );
  assert.equal(options[0].fromLat, undefined);
  assert.equal(options[0].fromLon, undefined);
  assert.equal(options[3].extra?.via, 'Transfer');
  assert.equal(options[2].toLat, 52.4);
  assert.equal(options[2].toLon, 9.7);
  assert.equal(options[3].extra?.viaLat, 52.4);
  assert.equal(options[3].extra?.viaLon, 9.7);
  const departure = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('hd');
  assert.equal(departure(options[0].url), '2026-11-18T18:02:00');
  assert.equal(departure(options[3].url), '2026-11-18T18:20:00');
});

test('a bus itinerary does not request rail booking alternatives', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch');
  const ride = evening([leg('A', '18:20', 'B', '19:00', { mode: 'BUS' })]);
  assert.deepEqual(await findBookingAlternatives(ride, new AbortController().signal), {
    options: [],
    incomplete: false,
  });
  assert.equal(fetch.mock.callCount(), 0);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, evening, leg, walk } from './journey-fixture.test-util.ts';
import {
  canRefresh,
  isCurrent,
  overlayTrip,
  refreshJourney,
  refreshPlatforms,
  withLegs,
  type RawJourneyTrip,
} from './journey-live.ts';
import { journeyNow } from './journey-now.ts';
import { journeyIdentity } from './routing.ts';

const iso = (clock: string) => at(clock).toISOString();
const later = (clock: string, minutes: number) => new Date(at(clock).getTime() + minutes * 60_000);

const train = leg('B', '18:20', 'D', '19:00');
/** The whole run of that train, which starts before and ends after the leg. */
const run = (delay = 0): RawJourneyTrip => {
  const call = (name: string, clock: string) => ({
    name,
    stopId: name,
    scheduledArrival: iso(clock),
    scheduledDeparture: iso(clock),
    arrival: later(clock, delay).toISOString(),
    departure: later(clock, delay).toISOString(),
  });
  return {
    legs: [
      {
        realTime: delay > 0,
        cancelled: false,
        from: call('A', '18:00'),
        intermediateStops: [call('B', '18:20'), call('C', '18:40'), call('D', '19:00')],
        to: call('E', '19:30'),
      },
    ],
  };
};

test('a trip is laid over the stretch of it that is ridden', () => {
  const next = overlayTrip(train, run(7))!;
  assert.equal(next.realTime, true);
  assert.equal(next.from.actual?.getTime(), at('18:27').getTime());
  assert.equal(next.to.actual?.getTime(), at('19:07').getTime());
  assert.equal(next.from.scheduled?.getTime(), at('18:20').getTime(), 'the plan stays');
  assert.deepEqual(
    next.intermediateStops.map((s) => s.name),
    ['C'],
  );
});

test('another run of the same line is not mistaken for this one', () => {
  assert.equal(overlayTrip(leg('B', '18:21', 'D', '19:01'), run()), null);
  assert.equal(overlayTrip(train, { legs: [] }), null);
});

test('a platform that differs from the one published before has changed', () => {
  const before = { ...train, from: { ...train.from, track: '9' } };
  const trip = run();
  trip.legs![0].intermediateStops![0].track = '11';
  const next = overlayTrip(before, trip)!;
  assert.deepEqual([next.from.track, next.from.scheduledTrack], ['11', '9']);
  // Silence about it is not news.
  assert.equal(overlayTrip(before, run())!.from.track, '9');
});

test('a stop left out is as bad as a cancelled train', () => {
  const trip = run(3);
  trip.legs![0].intermediateStops![2].cancelled = true;
  assert.equal(overlayTrip(train, trip)!.cancelled, true);
});

test('the walks and the arrival move with the train before them', () => {
  const it = evening([walk('Home', 'B', '18:10', 5), train, walk('D', 'Goal', '19:00', 6)]);
  const next = withLegs(it, new Map([[1, overlayTrip(train, run(7))!]]));
  assert.equal(next.start.getTime(), at('18:10').getTime());
  assert.equal(next.end.getTime(), at('19:13').getTime());
  assert.equal(next.legs[2].from.actual?.getTime(), at('19:07').getTime());
  assert.equal(next.seconds, 63 * 60);
  assert.equal(journeyIdentity(next), journeyIdentity(it), 'it is still the same journey');
});

test('the way to a first service that now leaves earlier starts earlier too', () => {
  const late = overlayTrip(train, run(10))!;
  const it = evening([walk('Home', 'B', '18:20', 10), late]);
  const next = withLegs(it, new Map([[1, overlayTrip(late, run(2))!]]));
  assert.equal(next.start.getTime(), at('18:12').getTime());
  assert.equal(next.legs[0].from.actual?.getTime(), at('18:12').getTime());
  assert.equal(next.legs[0].to.actual?.getTime(), at('18:22').getTime(), 'there as it leaves');
  assert.equal(journeyNow(next, at('18:11')).phase, 'leave');
  assert.equal(journeyNow(next, at('18:23')).phase, 'ride');
  // Time in hand is used up before anyone is hurried.
  const early = evening([walk('Home', 'B', '18:05', 10), late]);
  const same = withLegs(early, new Map([[1, overlayTrip(late, run(2))!]]));
  assert.equal(same.start.getTime(), at('18:05').getTime());
});

test("another stop's time in the same minute is not taken for this one's", () => {
  const trip = run(5);
  const stop = trip.legs![0].intermediateStops![0];
  Object.assign(stop, { name: 'X', stopId: 'X', lat: 52.5, lon: 9.7 });
  assert.equal(overlayTrip(train, trip), null);
  // The same stop under another id and name is, going by where it lies.
  Object.assign(stop, { lat: 52.401, lon: 9.7 });
  assert.equal(overlayTrip(train, trip)!.from.actual?.getTime(), at('18:25').getTime());
});

test('only the stretch that is ridden says whether the train runs', () => {
  const [whole] = run(4).legs!;
  const [b, c, d] = whole.intermediateStops!;
  const parts = (ridden: boolean, rest: boolean): RawJourneyTrip => ({
    legs: [
      { realTime: true, cancelled: rest, from: whole.from, to: b },
      { realTime: false, cancelled: ridden, from: b, intermediateStops: [c], to: d },
      { realTime: true, cancelled: rest, from: d, to: whole.to },
    ],
  });
  const runs = overlayTrip(train, parts(false, true))!;
  assert.deepEqual([runs.cancelled, runs.realTime], [false, false]);
  assert.equal(overlayTrip(train, parts(true, false))!.cancelled, true);
});

test('only a journey near its time is worth asking about', () => {
  const it = evening([train]);
  assert.ok(!isCurrent(it, at('15:19')));
  assert.ok(isCurrent(it, at('15:20')));
  assert.ok(isCurrent(it, at('19:30')));
  assert.ok(!isCurrent(it, at('19:31')));
  assert.ok(canRefresh(it, at('18:00')));
  assert.ok(!canRefresh(evening([{ ...train, tripId: undefined }]), at('18:00')));
});

test('a refresh asks once per service still to come, and is all or nothing', async (t) => {
  const it = evening([leg('X', '15:00', 'Y', '16:00'), train]);
  const asked: string[] = [];
  let ok = true;
  t.mock.method(globalThis, 'fetch', (url: string) => {
    asked.push(new URL(url).searchParams.get('tripId')!);
    return Promise.resolve(ok ? Response.json(run(7)) : new Response('', { status: 503 }));
  });
  const next = await refreshJourney(it, at('18:00'), new AbortController().signal);
  assert.deepEqual(asked, ['B-D'], 'not the one that is over');
  assert.equal(next.legs[1].realTime, true);
  ok = false;
  await assert.rejects(refreshJourney(it, at('18:00'), new AbortController().signal));
});

test("another day's platform is never what a train was moved from", () => {
  const usual = { ...train.from, track: '9', trackUsual: true, trackLookedUp: true };
  const trip = run();
  trip.legs![0].intermediateStops![0].track = '4';
  const next = overlayTrip({ ...train, from: usual }, trip)!;
  assert.equal(next.from.track, '4');
  assert.equal(next.from.scheduledTrack, null);
  assert.equal(next.from.trackUsual, false);
  assert.equal(overlayTrip({ ...train, from: usual }, run())!.from.track, '9', 'kept meanwhile');
});

test('a platform Transitous does not have is looked up again, and kept if that fails', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('18:00') });
  let changes = '<timetable/>';
  let down = false;
  t.mock.method(globalThis, 'fetch', (url: string) => {
    if (down) return Promise.resolve(new Response('', { status: 503 }));
    const body = url.includes('/station/')
      ? '<stations><station name="Bstadt" eva="8000001"/></stations>'
      : url.includes('/plan/')
        ? '<timetable><s id="x-1"><tl c="RE" n="7"/><dp pt="2611181820" pp="5" l="RE1" ppth="D"/></s></timetable>'
        : changes;
    return Promise.resolve(new Response(body));
  });
  const from = {
    ...train.from,
    name: 'Bstadt',
    stopId: 'de-1',
    track: '5',
    scheduledTrack: '5',
    trackLookedUp: true,
  };
  const it = evening([{ ...train, from }]);
  assert.equal(await refreshPlatforms(it, new Date()), null, 'nothing new');

  changes = '<timetable><s id="x-1"><dp cp="7"/></s></timetable>';
  t.mock.timers.tick(2 * 60_000);
  const moved = await refreshPlatforms(it, new Date());
  assert.equal(moved?.legs[0].from.track, '7');
  assert.equal(moved?.legs[0].from.scheduledTrack, '5');
  assert.equal(it.legs[0].from.track, '5', 'the journey on show is not written to');

  down = true;
  t.mock.timers.tick(2 * 60_000);
  assert.equal(await refreshPlatforms(moved, new Date()), null);
});

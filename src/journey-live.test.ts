import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { at, evening, leg, walk } from './journey-fixture.test-util.ts';
import {
  canRefresh,
  fetchTripStops,
  isCurrent,
  overlayTrip,
  refreshJourney,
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
  const estimated = { ...train, estimate: { from: { minutes: 3, warn: false }, to: null } };
  const next = overlayTrip(estimated, run(7))!;
  assert.equal(next.realTime, true);
  // It was worked out from the times before.
  assert.equal(next.estimate, undefined);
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

test('trip stops use the selected run and exclude the ridden stretch', async (context) => {
  const asked: string[] = [];
  let delay = 7;
  context.mock.method(globalThis, 'fetch', (input: string) => {
    const url = new URL(input);
    assert.equal(url.pathname, '/api/v6/trip');
    asked.push(url.searchParams.get('tripId')!);
    return Promise.resolve(Response.json(run(delay)));
  });
  const signal = new AbortController().signal;
  const stops = await fetchTripStops(train, signal);
  assert.deepEqual(
    stops?.before.map((stop) => stop.name),
    ['A'],
  );
  assert.deepEqual(
    stops?.after.map((stop) => stop.name),
    ['E'],
  );
  assert.equal(stops?.after[0].actual?.getTime(), at('19:37').getTime());
  assert.equal(stops?.after[0].realTime, true);
  delay = 0;
  assert.equal((await fetchTripStops(train, signal))?.after[0].realTime, false);
  assert.equal(await fetchTripStops(leg('B', '18:21', 'D', '19:01'), signal), null);
  assert.equal(await fetchTripStops({ ...train, tripId: undefined }, signal), null);
  assert.deepEqual(asked, ['B-D', 'B-D', 'B-D']);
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

test('the walks and both ends of the journey move with the train', () => {
  const it = evening([walk('Home', 'B', '18:10', 5), train, walk('D', 'Goal', '19:00', 6)]);
  const next = withLegs(it, new Map([[1, overlayTrip(train, run(7))!]]));
  assert.equal(next.start.getTime(), at('18:17').getTime());
  assert.equal(next.end.getTime(), at('19:13').getTime());
  assert.equal(next.legs[2].from.actual?.getTime(), at('19:07').getTime());
  assert.equal(next.seconds, 56 * 60);
  assert.equal(journeyIdentity(next), journeyIdentity(it), 'it is still the same journey');
});

test('the way to the first service moves with it, sooner as well as later', () => {
  const late = overlayTrip(train, run(10))!;
  const it = evening([walk('Home', 'B', '18:20', 10), late]);
  const next = withLegs(it, new Map([[1, overlayTrip(late, run(2))!]]));
  assert.equal(next.start.getTime(), at('18:12').getTime());
  assert.equal(next.legs[0].from.actual?.getTime(), at('18:12').getTime());
  assert.equal(next.legs[0].to.actual?.getTime(), at('18:22').getTime(), 'there as it leaves');
  assert.equal(journeyNow(next, at('18:11')).phase, 'leave');
  assert.equal(journeyNow(next, at('18:23')).phase, 'ride');
  const back = withLegs(next, new Map([[1, overlayTrip(late, run(10))!]]));
  assert.equal(back.start.getTime(), it.start.getTime());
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
    if (url.includes('iris') || url.includes('/timetables/'))
      return Promise.resolve(new Response('', { status: 503 }));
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
  const usual = { ...train.from, track: '9', trackUsual: true };
  const trip = run();
  trip.legs![0].intermediateStops![0].track = '4';
  const next = overlayTrip({ ...train, from: usual }, trip)!;
  assert.equal(next.from.track, '4');
  assert.equal(next.from.scheduledTrack, null);
  assert.equal(next.from.trackUsual, false);
  assert.equal(overlayTrip({ ...train, from: usual }, run())!.from.track, '9', 'kept meanwhile');
});

/** Answers for the train from Deutsche Bahn, whose trip here is always on time. */
function serveBoth(context: TestContext, name: string) {
  const db = { changes: '', down: false };
  context.mock.timers.enable({ apis: ['Date'], now: at('18:00') });
  context.mock.method(globalThis, 'fetch', (url: string) => {
    if (!url.includes('iris') && !url.includes('/timetables/'))
      return Promise.resolve(Response.json(run()));
    if (db.down) return Promise.resolve(new Response('', { status: 503 }));
    const body = url.includes('/station/')
      ? url.endsWith(name)
        ? `<stations><station name="${name}" eva="80${name.length}0001"/></stations>`
        : '<stations/>'
      : url.includes('/plan/')
        ? '<timetable><s id="x-1-1"><tl c="RE" n="7"/><dp pt="2611181820" pp="5" l="RE1" ppth="D"/></s></timetable>'
        : `<timetable>${db.changes}</timetable>`;
    return Promise.resolve(new Response(body));
  });
  const from = { ...train.from, name };
  const it = evening([walk('Home', name, '18:10', 10), { ...train, from }]);
  return { db, it, ask: (of = it) => refreshJourney(of, new Date(), new AbortController().signal) };
}

test("a refresh brings Deutsche Bahn's word along, and does not drift", async (context) => {
  const { db, it, ask } = serveBoth(context, 'Bstadt');
  db.changes = '<s id="x-1-1"><dp ct="2611181830" cp="7"/></s>';
  let next = it;
  for (let i = 0; i < 3; i++) {
    next = await ask(next);
    assert.equal(next.start.getTime(), at('18:20').getTime(), 'the walk follows the train');
    assert.equal(next.legs[1].from.actual?.getTime(), at('18:30').getTime());
    assert.equal(next.end.getTime(), at('19:10').getTime());
    assert.deepEqual([next.legs[1].from.track, next.legs[1].from.scheduledTrack], ['7', '5']);
    context.mock.timers.tick(2 * 60_000);
  }
  assert.equal(it.legs[1].from.track, null, 'the journey on show is not written to');
  assert.equal(it.start.getTime(), at('18:10').getTime());
});

test('a train Deutsche Bahn cancelled is not back because it stops answering', async (context) => {
  const { db, ask } = serveBoth(context, 'Bneustadt');
  db.changes = '<s id="x-1-1"><dp cs="c"/></s>';
  const next = await ask();
  assert.equal(next.legs[1].cancelled, true);
  db.down = true;
  context.mock.timers.tick(2 * 60_000);
  await assert.rejects(ask(next));
});

test('one station falling silent does not undo what only it knew', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: at('18:00') });
  let silent = false;
  context.mock.method(globalThis, 'fetch', (url: string) => {
    if (!url.includes('iris') && !url.includes('/timetables/'))
      return Promise.resolve(Response.json(run()));
    const ends = url.includes('Zielheim') || url.includes('8099002');
    if (url.includes('/station/')) {
      const [name, eva] = ends ? ['Zielheim', '8099002'] : ['Startheim', '8099001'];
      return Promise.resolve(
        new Response(`<stations><station name="${name}" eva="${eva}"/></stations>`),
      );
    }
    if (ends && silent) return Promise.resolve(new Response('', { status: 503 }));
    const call = ends
      ? '<s id="y-1-2"><tl c="RE" n="7"/><ar pt="2611181900" pp="3" l="RE1" ppth="Startheim"/></s>'
      : '<s id="y-1-1"><tl c="RE" n="7"/><dp pt="2611181820" pp="5" l="RE1" ppth="Zielheim"/></s>';
    const change = ends ? '<s id="y-1-2"><ar cs="c"/></s>' : '';
    return Promise.resolve(
      new Response(`<timetable>${url.includes('/plan/') ? call : change}</timetable>`),
    );
  });
  const it = evening([
    {
      ...train,
      from: { ...train.from, name: 'Startheim' },
      to: { ...train.to, name: 'Zielheim' },
    },
  ]);
  const ask = (of: typeof it) => refreshJourney(of, new Date(), new AbortController().signal);
  const next = await ask(it);
  assert.deepEqual(next.legs[0].dbLive, { from: true, to: true });
  assert.equal(next.legs[0].cancelled, true);
  silent = true;
  context.mock.timers.tick(2 * 60_000);
  await assert.rejects(ask(next), /no longer answers/);
});

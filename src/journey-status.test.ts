import assert from 'node:assert/strict';
import { test } from 'node:test';
import { journeyView } from './itinerary.ts';
import {
  changeRoom,
  changesState,
  journeyProblems,
  journeyTiming,
  offToday,
  platformExpected,
  spareMinutes,
  stopTiming,
} from './journey-status.ts';
import { evening, at, leg, walk } from './journey-fixture.test-util.ts';
import type { LegPlace } from './routing.ts';

const place = (scheduled: Date | null, actual: Date | null = scheduled) =>
  ({ scheduled, actual }) as LegPlace;

test('a time is live only when its service reports, never because it is there', () => {
  const same = place(at('18:01'));
  assert.equal(stopTiming(same, false).state, 'planned');
  assert.equal(stopTiming(same, true).state, 'onTime');
  const late = place(at('18:01'), at('18:06'));
  assert.deepEqual([stopTiming(late, true).state, stopTiming(late, true).minutes], ['late', 5]);
  assert.equal(stopTiming(late, false).state, 'planned');
  const early = stopTiming(place(at('18:01'), at('17:59')), true);
  assert.deepEqual([early.state, early.minutes], ['early', 2]);
  assert.equal(stopTiming(place(null, at('18:01')), true).state, 'planned');
});

test('lateness is counted between the clock times shown', () => {
  // 18:01:50 to 18:02:10 is twenty seconds, but reads as a minute.
  const planned = new Date(at('18:01').getTime() + 50_000);
  const actual = new Date(planned.getTime() + 20_000);
  assert.equal(stopTiming(place(planned, actual), true).minutes, 1);
});

const change = (arrives: string, leaves: string, walkMinutes: number) => {
  const it = evening([
    leg('A', '17:00', 'B', arrives),
    walk('B', 'B', arrives, walkMinutes),
    leg('B', leaves, 'C', '20:00'),
  ]);
  return journeyView(it).interchanges[0];
};

test('spare time is what the walk leaves, and running out of it has names', () => {
  assert.equal(spareMinutes(change('18:12', '18:17', 5)), 0);
  assert.equal(changeRoom(change('18:12', '18:17', 5)), 'tight');
  assert.equal(changeRoom(change('18:10', '18:17', 5)), 'tight');
  assert.equal(changeRoom(change('18:09', '18:17', 5)), 'ok');
  assert.equal(changeRoom(change('18:14', '18:17', 5)), 'short');
  assert.equal(changeRoom(change('18:18', '18:17', 5)), 'gone');
});

const problems = (...legs: Parameters<typeof evening>[0]) => {
  const it = evening(legs);
  return journeyProblems(it, journeyView(it).interchanges);
};

test('a broken change is reported only on live evidence', () => {
  const broken = (realTime: boolean) =>
    problems(
      leg('A', '17:00', 'B', ['19:02', '19:22'], { realTime }),
      leg('B', '19:20', 'C', '20:00'),
    );
  assert.deepEqual(
    broken(true).map((p) => [p.kind, p.legIndex]),
    [['gone', 1]],
  );
  assert.deepEqual(broken(false), []);
});

test('too little time for the walk is news only if a delay caused it', () => {
  const short = (planned: string) =>
    problems(
      leg('A', '17:00', 'B', [planned, '19:17'], { realTime: true }),
      walk('B', 'B', '19:17', 5),
      leg('B', '19:20', 'C', '20:00'),
    ).map((p) => p.kind);
  assert.deepEqual(short('19:02'), ['short']);
  assert.deepEqual(short('19:17'), []);
});

test('a cancelled service is one problem, not one per change around it', () => {
  const found = problems(
    leg('A', '17:00', 'B', '18:00', { cancelled: true, realTime: true }),
    leg('B', '17:50', 'C', '20:00', { realTime: true }),
  );
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].kind, found[0].legIndex, found[0].change], ['cancelled', 0, null]);
  const second = problems(
    leg('A', '17:00', 'B', '18:00'),
    leg('B', '18:10', 'C', '20:00', { cancelled: true }),
  );
  assert.equal(second[0].change?.number, 1);
});

test('only trains are missing a platform', () => {
  assert.ok(platformExpected(leg('A', '17:00', 'B', '18:00')));
  assert.ok(!platformExpected(leg('A', '17:00', 'B', '18:00', { mode: 'BUS' })));
  assert.ok(!platformExpected(leg('A', '17:00', 'B', '18:00', { mode: 'TRAM' })));
});

test('the row speaks for the worst change, a short one named with its walk', () => {
  const ok = change('18:00', '18:17', 5);
  const short = change('18:14', '18:17', 5);
  const shorter = change('18:16', '18:17', 5);
  assert.deepEqual(changesState([ok, ok]), { kind: 'ok', minutes: [17, 17] });
  assert.deepEqual(changesState([ok, short]), {
    kind: 'short',
    change: short,
    minutes: 3,
    walk: 5,
    others: 0,
  });
  const both = changesState([short, shorter]);
  assert.equal(both.kind === 'short' && both.change, shorter);
  assert.equal(both.kind === 'short' && both.others, 1);
  assert.equal(changesState([short, change('18:18', '18:17', 5)]).kind, 'gone');
});

test('a journey is late by what its first and last services are', () => {
  const late = leg('A', ['18:05', '18:35'], 'B', ['19:00', '19:30'], { realTime: true });
  const onward = leg('B', '19:40', 'C', ['20:00', '20:16'], { realTime: true });
  const direct = journeyTiming(evening([late, onward]));
  assert.deepEqual([direct.from.state, direct.from.minutes, direct.after], ['late', 30, null]);
  // The walk from the last stop has moved with the train.
  const walked = journeyTiming(evening([late, onward, walk('C', 'Home', '20:16', 5)]));
  assert.deepEqual([walked.to.state, walked.to.minutes], ['late', 16]);
  assert.equal(walked.to.planned?.getTime(), at('20:05').getTime());
});

test('where the journey starts on foot the delay is the first service’s', () => {
  const bus = leg('A', ['18:05', '18:35'], 'B', '19:00', { realTime: true });
  const { from, after } = journeyTiming(evening([walk('Home', 'A', '18:00', 5), bus]));
  assert.deepEqual([from.minutes, after], [30, bus]);
});

test('without a live report a journey claims no delay', () => {
  for (const extra of [{}, { realTime: true, cancelled: true }]) {
    const { from, to } = journeyTiming(
      evening([leg('A', ['18:05', '18:35'], 'B', ['19:00', '19:30'], extra)]),
    );
    assert.deepEqual([from.state, to.state], ['planned', 'planned']);
  }
});

test('past punctuality gives way only to a cancellation or a real delay', () => {
  const late = (arrives: string, extra = { realTime: true }) =>
    leg('A', '18:00', 'B', ['19:00', arrives], extra);
  assert.ok(!offToday(late('19:05'), 6));
  assert.ok(offToday(late('19:06'), 6));
  assert.ok(!offToday(late('19:30', { realTime: false }), 6));
  assert.ok(offToday(leg('A', '18:00', 'B', '19:00', { cancelled: true }), 6));
});

test('a journey walked all the way has nothing to be late', () => {
  const { from, to, after } = journeyTiming(evening([walk('A', 'B', '18:00', 20)]));
  assert.deepEqual([from.time, to.time, after], [null, null, null]);
});

test('a journey that cannot be made as planned claims no late arrival', () => {
  const late = (from: string, to: string, times: [string, string], extra = {}) =>
    leg(from, times, to, ['20:00', '20:16'], { realTime: true, ...extra });
  const cancelled = leg('A', '17:00', 'B', '18:00', { cancelled: true });
  const afterCancel = journeyTiming(evening([cancelled, late('B', 'C', ['19:00', '19:00'])]));
  assert.equal(afterCancel.to.state, 'planned');
  assert.equal(afterCancel.to.time?.getTime(), at('20:00').getTime());
  // In thirty minutes late, after the onward train has left.
  const first = leg('A', '17:00', 'B', ['18:00', '18:30'], { realTime: true });
  const missed = journeyTiming(evening([first, late('B', 'C', ['18:10', '18:10'])]));
  assert.equal(missed.to.state, 'planned');
});

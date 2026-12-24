import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  axisFor,
  changeMinutes,
  dayLabel,
  daysAfter,
  earliestAfterMissed,
  retimed,
  nextAfterMissed,
  position,
  rowVerdict,
  shorterThanWalk,
} from './journey-compare.ts';
import type { Interchange } from './itinerary.ts';
import type { JourneyReliability } from './journey-reliability.ts';
import type { Itinerary, Leg } from './routing.ts';

const at = (clock: string, day = '12') => new Date(`2027-01-${day}T${clock}:00+01:00`);
const tz = 'Europe/Berlin';
const clock = (date: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: tz,
  }).format(date);

const leg = (from: string, to: string, extra: Partial<Leg> = {}) =>
  ({
    transit: true,
    cancelled: false,
    from: { actual: at(from), scheduled: at(from), tz },
    to: { actual: at(to), scheduled: at(to), tz },
    ...extra,
  }) as Leg;

const journey = (from: string, to: string, extra: Partial<Itinerary> = {}) =>
  ({
    start: at(from),
    end: at(to),
    direct: false,
    legs: [leg(from, to)],
    ...extra,
  }) as Itinerary;

test('one axis spans the timed journeys, with at most a handful of hour ticks', () => {
  const axis = axisFor(
    [
      journey('09:27', '14:03'),
      journey('12:27', '16:30'),
      journey('08:00', '23:00', { direct: true }),
    ],
    clock,
  );
  assert.equal(axis.start, at('09:27').getTime());
  assert.equal(axis.end, at('16:30').getTime());
  assert.deepEqual(
    axis.ticks.map((t) => t.label),
    ['10', '12', '14', '16'],
  );
  const half = position(axis, at('09:27'), new Date((axis.start + axis.end) / 2));
  assert.equal(half.left, 0);
  assert.equal(half.width, 50);
  // What starts before the axis is kept inside it.
  assert.equal(position(axis, at('08:00'), at('09:27')).width, 0);
});

test('the time to change is between the trains, not the walk', () => {
  const change = {
    arrival: { scheduled: at('11:57'), actual: at('11:57') },
    departure: { scheduled: at('12:37'), actual: at('12:37') },
    walkingSeconds: 240,
  } as Interchange;
  assert.equal(changeMinutes(change), 40);
  change.arrival.actual = at('12:40');
  assert.equal(changeMinutes(change), -3);
});

test('a row claims a catch chance only when every change has one', () => {
  const rel = (probabilities: (number | null)[], onTime: number | null) =>
    ({
      legs: [{ onTime }],
      transfers: probabilities.map((p) => ({
        catchProbability: p,
        risk: p === null ? 'unknown' : p >= 0.85 ? 'comfortable' : 'risky',
      })),
    }) as unknown as JourneyReliability;
  assert.deepEqual(rowVerdict(rel([0.48, 0.9], null)), {
    kind: 'catch',
    percents: [48, 90],
    tone: 'poor',
  });
  assert.equal(rowVerdict(rel([0.9, null], 0.6)), null);
  assert.deepEqual(rowVerdict(rel([], 0.57)), { kind: 'onTime', percents: [57], tone: 'fair' });
  assert.equal(rowVerdict(rel([], null)), null);
});

test('a change that live times have moved claims no catch chance', () => {
  const change = {
    arrival: { scheduled: at('10:00'), actual: at('10:00') },
    departure: { scheduled: at('10:40'), actual: at('10:40') },
    walkingSeconds: 180,
  } as Interchange;
  const scored = {
    legs: [],
    transfers: [{ catchProbability: 0.89, risk: 'comfortable' }],
  } as unknown as JourneyReliability;
  assert.equal(retimed(change), false);
  assert.equal(rowVerdict(scored, [change])?.percents[0], 89);
  assert.deepEqual(earliestAfterMissed(change), at('10:41'));

  change.arrival.actual = at('10:45');
  assert.equal(retimed(change), true);
  assert.equal(rowVerdict(scored, [change]), null);
  // The rider is not there to take a 10:43: arrival and the walk come first.
  assert.deepEqual(earliestAfterMissed(change), at('10:48'));
});

test('a change shorter than its walk claims no catch chance', () => {
  const change = {
    arrival: { scheduled: at('10:00'), actual: at('10:00') },
    departure: { scheduled: at('10:03'), actual: at('10:03') },
    walkingSeconds: 300,
  } as Interchange;
  const scored = {
    legs: [],
    transfers: [{ catchProbability: 0.6, risk: 'risky' }],
  } as unknown as JourneyReliability;
  assert.equal(shorterThanWalk(change), true);
  assert.equal(retimed(change), false);
  assert.equal(rowVerdict(scored, [change]), null);
  change.walkingSeconds = 180;
  assert.equal(shorterThanWalk(change), false);
  assert.equal(rowVerdict(scored, [change])?.percents[0], 60);
});

test('only journeys on another day than the search are dated', () => {
  assert.equal(dayLabel(at('22:55'), at('22:53'), tz), '');
  assert.equal(dayLabel(at('00:33', '13'), at('22:53'), tz), 'Wed 13 Jan');
  assert.equal(daysAfter(at('22:55'), at('00:33', '13'), tz), 1);
  assert.equal(daysAfter(at('09:00'), at('14:00'), tz), 0);
});

test('the next connection leaves after the missed one and arrives soonest', () => {
  const after = at('12:38');
  const early = journey('12:20', '14:00');
  const same = journey('12:45', '14:05', { legs: [leg('12:45', '14:05', { tripId: 'gone' })] });
  const slow = journey('12:40', '15:30');
  const best = journey('13:00', '14:30');
  const cancelled = journey('12:50', '14:10', {
    legs: [leg('12:50', '14:10', { cancelled: true })],
  });
  const gone = leg('12:37', '14:03', { tripId: 'gone' });
  assert.equal(nextAfterMissed([early, same, slow, best, cancelled], gone, after), best);
  assert.equal(nextAfterMissed([early], gone, after), null);
  const broken = journey('12:50', '14:10', {
    legs: [leg('12:50', '13:30'), leg('13:25', '14:10')],
  });
  assert.equal(nextAfterMissed([broken, best], gone, after), best);
});

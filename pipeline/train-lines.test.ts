/**
 * data/train-lines.json decides which line a long-distance train's delays are
 * published under, so what is tested here is that a trip is only taken for a
 * train the delay record bears out, and a train only for one line.
 *
 * Run with `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decideLines, departureKey, tallyTrips, type TimetableTrip } from './train-lines.ts';

const DATE = '2026-01-05';
const departures = {
  byMinute: new Map([
    [departureKey('berlin', `${DATE}T08:00`), new Set(['ICE 645'])],
    [departureKey('hannover', `${DATE}T09:40`), new Set(['ICE 645'])],
    // Somebody else leaving in the same minute as the trip's third stop.
    [departureKey('bielefeld', `${DATE}T10:30`), new Set(['ICE 1'])],
    // A night train, after midnight.
    [departureKey('berlin', '2026-01-06T00:10'), new Set(['NJ 401'])],
    [departureKey('hannover', '2026-01-06T02:00'), new Set(['NJ 401'])],
  ]),
  stations: new Set(['berlin', 'hannover', 'bielefeld']),
};

const trip = (line: string, stops: [string, number][]): TimetableTrip => ({
  line,
  stops: stops.map(([station, minute]) => ({ station, minute })),
  dates: [DATE],
});

const tallied = (...trips: TimetableTrip[]) => {
  const tally = new Map<string, Map<string, number>>();
  tallyTrips(trips, departures, tally, new Set([DATE]));
  return tally;
};

test('takes a trip for the train leaving its stations at its times', () => {
  const tally = tallied(
    trip('ICE 10', [
      ['berlin', 8 * 60],
      ['hannover', 9 * 60 + 40],
      ['bielefeld', 10 * 60 + 30],
      // Not in the delay record, so not held against the trip.
      ['amsterdam', 12 * 60],
    ]),
  );
  assert.deepEqual([...tally.keys()], ['ICE 645']);
  assert.deepEqual(decideLines(tally), new Map([['ICE 10', ['ICE 645']]]));
});

test('one shared departure is a coincidence, not the train', () => {
  const tally = tallied(
    trip('ICE 10', [
      ['berlin', 8 * 60],
      ['hannover', 11 * 60],
    ]),
  );
  assert.equal(tally.size, 0);
});

test('follows a trip past midnight', () => {
  const tally = tallied(
    trip('NJ 40', [
      ['berlin', 24 * 60 + 10],
      ['hannover', 26 * 60],
    ]),
  );
  assert.deepEqual([...tally.keys()], ['NJ 401']);
});

test('a train the timetable puts on two lines, or on none, gets no line', () => {
  const tally = new Map([
    [
      'ICE 1',
      new Map([
        ['ICE 10', 3],
        ['ICE 11', 2],
      ]),
    ],
    ['ICE 2', new Map([['ICE', 9]])],
    [
      'ICE 3',
      new Map([
        ['ICE 10', 19],
        ['ICE 11', 1],
      ]),
    ],
  ]);
  assert.deepEqual(decideLines(tally), new Map([['ICE 10', ['ICE 3']]]));
});

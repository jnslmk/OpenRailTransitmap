import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  expiryProblems,
  liveProblems,
  splitTripId,
  stopIdProblems,
  type Vehicle,
} from './data-health.ts';

const vehicles = (n: number, over: Partial<Vehicle> = {}): Vehicle[] =>
  Array.from({ length: n }, (_, i) => ({
    town: 'Bremen',
    mode: 'TRAM',
    feed: 'de-VBN',
    trip: `${i}`,
    realTime: false,
    ...over,
  }));
const source = (n: number) =>
  new Map([['de-VBN', new Set(Array.from({ length: n }, (_, i) => `${i}`))]]);

test('a trip id names its feed', () => {
  assert.deepEqual(splitTripId('20261224_10:00_de-VBN_12_3'), { feed: 'de-VBN', trip: '12_3' });
  assert.equal(splitTripId('other'), null);
});

test('live data the source has and Transitous drops is reported', () => {
  assert.deepEqual(liveProblems(vehicles(10), source(10)), [
    'Bremen, TRAM (de-VBN): the source has 10 of these trips, Transitous shows 0 live.',
  ]);
  assert.deepEqual(liveProblems(vehicles(10, { realTime: true }), source(10)), []);
});

test('too few vehicles, trips the source does not have, and repeats say nothing', () => {
  assert.deepEqual(liveProblems(vehicles(7), source(7)), []);
  assert.deepEqual(liveProblems(vehicles(10), source(4)), []);
  assert.deepEqual(liveProblems([...vehicles(7), ...vehicles(7)], source(7)), []);
});

test("a feed whose ids miss the source's is a timetable version apart", () => {
  const [problem, ...rest] = liveProblems(vehicles(40), source(6));
  assert.match(problem, /only 6 of 40 trips/);
  assert.deepEqual(rest, []);
});

test('dead stop ids count once they are more than a few', () => {
  const audit = (dead: number) => ({
    checked: 1000,
    dead: new Map(Array.from({ length: dead }, (_, i) => [`${i}`, 'x'])),
    repaired: new Map<string, string>(),
    gone: [],
    unchecked: [],
  });
  assert.deepEqual(stopIdProblems(audit(20)), []);
  assert.match(stopIdProblems(audit(21))[0], /^21 of 1000/);
});

test('a data file is expired the day after it was valid to', () => {
  assert.deepEqual(expiryProblems({ a: '2026-12-12' }, '2026-12-12'), []);
  assert.deepEqual(expiryProblems({ a: '2026-12-12' }, '2026-12-13'), ['a expired on 2026-12-12.']);
});

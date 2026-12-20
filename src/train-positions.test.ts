import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOP_TIER_BY_RANK, type Mode } from '../shared/lnvg.ts';
import { trainBadgeLookup } from './train-line-style.ts';
import {
  readTrainRuns,
  trainPositions,
  type FeedTrainSegment,
  type TrainBounds,
} from './train-positions.ts';

const minute = 60_000;
const base = Date.parse('2026-12-18T10:00:00Z');
const time = (minutes: number) => new Date(base + minutes * minute).toISOString();
const view: TrainBounds = [-1, -1, 1, 1];
const rail: ReadonlySet<Mode> = new Set(['regional', 'suburban', 'longdistance']);
const a = { name: 'A', stopId: 'a', tz: 'Europe/Berlin' };
const b = { name: 'B', stopId: 'b', tz: 'Europe/Berlin' };
const c = { name: 'C', stopId: 'c', tz: 'Europe/Berlin' };
const segment = (overrides: Partial<FeedTrainSegment> = {}): FeedTrainSegment => ({
  trips: [{ tripId: 'test', displayName: 'RE50' }],
  mode: 'REGIONAL_RAIL',
  from: a,
  to: b,
  departure: time(0),
  arrival: time(10),
  realTime: true,
  // Unequal edge lengths catch interpolation by vertex index.
  polyline: '???gE?oK',
  ...overrides,
});

test('short segments follow cumulative distance and render only within their time and viewport', () => {
  const runs = readTrainRuns([segment()]);
  assert.deepEqual(trainPositions(runs, base - 1, rail, view), []);
  assert.deepEqual(trainPositions(runs, base + 10 * minute, rail, view), []);
  assert.deepEqual(trainPositions(runs, base, rail, [1, 1, 2, 2]), []);
  const [train] = trainPositions(runs, base + 5 * minute, rail, view);
  assert.ok(train?.kind === 'point');
  assert.deepEqual(train.at, [0.0015, 0]);
  assert.equal(train.to, 'B');
  assert.equal(train.nextTime, base + 10 * minute);
});

test('long-distance trains get a position only on legs of at most 20 minutes', () => {
  const runs = readTrainRuns([segment({ mode: 'HIGHSPEED_RAIL', arrival: time(61) })]);
  assert.deepEqual(trainPositions(runs, base + minute, rail, view), []);
  const short = readTrainRuns([segment({ mode: 'HIGHSPEED_RAIL', arrival: time(20) })]);
  const [train] = trainPositions(short, base + minute, rail, view);
  assert.equal(train?.kind, 'point');
  assert.equal(train?.nextTime, base + 20 * minute);
  assert.deepEqual(trainPositions(short, base + minute, new Set(['regional']), view), []);
});

test('a dwell needs adjacent real-time legs serving the same stop', () => {
  const onward = segment({
    from: b,
    to: c,
    departure: time(12),
    arrival: time(17),
  });
  const runs = readTrainRuns([segment(), onward]);
  const [train] = trainPositions(runs, base + 11 * minute, rail, view);
  assert.ok(train?.kind === 'dwell');
  assert.equal(train.to, 'B');
  assert.equal(train.nextTime, base + 12 * minute);
  const unmatched = readTrainRuns([segment(), { ...onward, from: c }]);
  assert.deepEqual(trainPositions(unmatched, base + 11 * minute, rail, view), []);
});

test('scheduled and unsupported modes stay out of the overlay and feed trip IDs deduplicate', () => {
  const scheduled = segment({ realTime: false });
  const bus = segment({ mode: 'BUS', trips: [{ tripId: 'bus' }] });
  assert.deepEqual(trainPositions(readTrainRuns([scheduled, bus]), base, rail, view), []);
  const runs = readTrainRuns([scheduled, segment(), segment(), bus]);
  assert.equal(trainPositions(runs, base, rail, view).length, 1);
});

test('tram estimates use the timetable without live coverage and follow the tram filter', () => {
  const scheduled = segment({
    mode: 'TRAM',
    realTime: false,
    trips: [{ tripId: 'scheduled', displayName: '1' }],
  });
  const onward = { ...scheduled, from: b, to: c, departure: time(11), arrival: time(13) };
  const runs = readTrainRuns([scheduled, onward, segment()]);
  const trams: ReadonlySet<Mode> = new Set(['tram']);
  const [moving] = trainPositions(runs, base + minute, trams, view);
  assert.equal(moving?.mode, 'tram');
  assert.equal(moving?.realTime, false);
  assert.equal(moving?.kind, 'point');
  const [dwelling] = trainPositions(runs, base + 10.5 * minute, trams, view);
  assert.equal(dwelling?.kind, 'dwell');
  assert.equal(dwelling?.realTime, false);
  assert.deepEqual(
    trainPositions(runs, base + minute, rail, view).map(({ id }) => id),
    ['test'],
  );

  const live = {
    ...scheduled,
    realTime: true,
    trips: [{ tripId: 'live', displayName: '1' }],
  };
  const mixed = readTrainRuns([scheduled, live, segment()]);
  assert.deepEqual(
    trainPositions(mixed, base + minute, new Set(['tram', 'regional']), view).map(({ id }) => id),
    ['scheduled', 'live', 'test'],
  );
  assert.deepEqual(
    trainPositions(
      readTrainRuns([scheduled, { ...onward, realTime: true }]),
      base + 10.5 * minute,
      trams,
      view,
    ),
    [],
  );
});

test('badge colors require a unique local line serving both feed stops', () => {
  const lines = [
    { id: 'one', mode: 'suburban' as const, ref: 'S1', colour: '#fed060' },
    { id: 'two', mode: 'suburban' as const, ref: 'S1', colour: '#014895' },
  ];
  const stations = [
    { stopId: 'a_G', at: [0, 0] as [number, number], lines: ['one', 'two'], rank: 0 },
    { stopId: 'other-b', at: [0.003, 0] as [number, number], lines: ['one'], rank: 1 },
  ];
  const runs = readTrainRuns([
    segment({
      trips: [{ tripId: 'test', displayName: 'S1 (1234)' }],
      mode: 'SUBURBAN',
      to: { ...b, lat: 0, lon: 0.003 },
    }),
  ]);
  const [train] = trainPositions(runs, base, rail, view);
  assert.deepEqual(trainBadgeLookup(lines, stations)(train), {
    ref: 'S1',
    colour: '#fed060',
    lineId: 'one',
    minZoom: STOP_TIER_BY_RANK[1].mark,
  });
  stations[1].lines.push('two');
  assert.deepEqual(trainBadgeLookup(lines, stations)(train), {
    ref: 'S1',
    colour: '#334155',
    minZoom: STOP_TIER_BY_RANK[2].mark,
  });
  stations.push({ stopId: 'b', at: [0.003, 0], lines: ['one'], rank: 2 });
  assert.deepEqual(trainBadgeLookup(lines, stations)(train), {
    ref: 'S1',
    colour: '#fed060',
    lineId: 'one',
    minZoom: STOP_TIER_BY_RANK[2].mark,
  });
});

test('an ICE train number cannot opt into the color of a coincident line reference', () => {
  const badge = trainBadgeLookup(
    [{ id: 'ice', mode: 'longdistance', ref: 'ICE 42', colour: '#e30513' }],
    [
      { stopId: 'a', at: [0, 0], lines: ['ice'] },
      { stopId: 'b', at: [0.003, 0], lines: ['ice'] },
    ],
  );
  const runs = readTrainRuns([
    segment({ mode: 'HIGHSPEED_RAIL', trips: [{ tripId: 'ice', displayName: 'ICE 42' }] }),
  ]);
  const [train] = trainPositions(runs, base, rail, view);
  assert.deepEqual(badge(train), {
    ref: 'ICE 42',
    colour: '#334155',
    minZoom: STOP_TIER_BY_RANK[0].mark,
  });
});

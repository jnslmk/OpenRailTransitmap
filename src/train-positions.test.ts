import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOP_TIER_BY_RANK, type Mode } from '../shared/lnvg.ts';
import { estimateNote, trainBadgeLookup } from './train-line-style.ts';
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

test('long-distance trains can use longer legs than regional rail', () => {
  const runs = readTrainRuns([segment({ mode: 'HIGHSPEED_RAIL', arrival: time(61) })]);
  assert.deepEqual(trainPositions(runs, base + minute, rail, view), []);
  const short = readTrainRuns([segment({ mode: 'HIGHSPEED_RAIL', arrival: time(60) })]);
  const [train] = trainPositions(short, base + minute, rail, view);
  assert.equal(train?.kind, 'point');
  assert.equal(train?.nextTime, base + 60 * minute);
  const regional = readTrainRuns([segment({ mode: 'REGIONAL_FAST_RAIL', arrival: time(21) })]);
  assert.deepEqual(trainPositions(regional, base + minute, rail, view), []);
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

test('timetable estimates fill gaps and live copies replace the same scheduled service', () => {
  const scheduled = segment({
    realTime: false,
    trips: [{ tripId: 'schedule', displayName: 'RE50' }],
  });
  const unrelated = segment({
    realTime: false,
    mode: 'REGIONAL_FAST_RAIL',
    trips: [{ tripId: 'other', displayName: 'RE51' }],
  });
  const live = segment({ departure: time(1), scheduledDeparture: time(0) });
  const bus = segment({ mode: 'BUS', trips: [{ tripId: 'bus' }] });
  const runs = readTrainRuns([scheduled, unrelated, live, live, bus]);
  assert.deepEqual(
    trainPositions(runs, base, rail, view).map(({ id, realTime }) => [id, realTime]),
    [
      ['schedule', false],
      ['other', false],
    ],
  );
  assert.deepEqual(
    trainPositions(runs, base + minute, rail, view).map(({ id, realTime }) => [id, realTime]),
    [
      ['test', true],
      ['other', false],
    ],
  );
});

test('provider copies with different platforms and labels share a train marker', () => {
  const schedule = segment({
    realTime: false,
    from: { name: 'Hangelsberg, Bahnhof', stopId: 'de-DELFI_de:12067:900310002' },
    to: { name: 'Fürstenwalde, Bahnhof', stopId: 'de-DELFI_de:12067:900310001' },
    trips: [{ tripId: 'schedule', displayName: 'RE1 (76005)' }],
  });
  const live = {
    ...schedule,
    realTime: true,
    from: { name: 'Hangelsberg', stopId: 'de-VBB_de:12067:900310002:1:50' },
    to: { name: 'Fürstenwalde', stopId: 'de-VBB_de:12067:900310001:2:51' },
    trips: [{ tripId: 'live', displayName: 'RE 1' }],
  };
  const duplicate = { ...live, trips: [{ tripId: 'second-feed', displayName: 'RE1' }] };
  const separate = {
    ...schedule,
    to: { name: 'Another destination', stopId: 'de-DELFI_de:12067:900310003' },
    trips: [{ tripId: 'another-service', displayName: 'RE1' }],
  };
  const trains = trainPositions(
    readTrainRuns([schedule, live, duplicate, separate]),
    base,
    rail,
    view,
  );
  assert.deepEqual(
    trains.map(({ id }) => id),
    ['live', 'another-service'],
  );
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
    ['live', 'test'],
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

test('an intercity train can match an explicit route or a unique stop pair', () => {
  const lines = [
    { id: 'ice42', mode: 'longdistance' as const, ref: 'ICE 42', colour: '#e30513' },
    { id: 'ice10', mode: 'longdistance' as const, ref: 'ICE 10', colour: '#dc2626' },
    { id: 'ic10', mode: 'longdistance' as const, ref: 'IC 10', colour: '#e30513' },
  ];
  const stops = [
    { stopId: 'a', at: [0, 0] as [number, number], lines: ['ice42', 'ice10', 'ic10'] },
    { stopId: 'b', at: [0.003, 0] as [number, number], lines: ['ice10', 'ic10'] },
    { stopId: 'c', at: [0.005, 0] as [number, number], lines: ['ice42', 'ice10'] },
  ];
  const badge = trainBadgeLookup(lines, stops);
  const position = (to: typeof b, routeShortName?: string) => {
    const runs = readTrainRuns([
      segment({
        mode: 'HIGHSPEED_RAIL',
        to,
        trips: [{ tripId: 'ice', displayName: 'ICE 42', routeShortName }],
      }),
    ]);
    return trainPositions(runs, base, rail, view)[0];
  };
  assert.equal(badge(position(b)).lineId, 'ice10');
  assert.equal(badge(position(c)).lineId, undefined);
  assert.equal(badge(position(c, 'ICE 10')).lineId, 'ice10');
  assert.equal(badge(position(b, 'ICE 42')).lineId, undefined);
});

test('a subway vehicle is a tram that says it came as a subway', () => {
  const trams: ReadonlySet<Mode> = new Set(['tram']);
  const runs = readTrainRuns([segment({ mode: 'SUBWAY' })]);
  const [train] = trainPositions(runs, base + minute, trams, view);
  assert.equal(train.mode, 'tram');
  assert.equal(train.subway, true);
  const [tram] = trainPositions(
    readTrainRuns([segment({ mode: 'TRAM' })]),
    base + minute,
    trams,
    view,
  );
  assert.equal(tram.subway, undefined);
});

test('the estimate note names operators that have no live vehicle at all', () => {
  const of = (operator: string, realTime: boolean, n = 3) =>
    Array.from({ length: n }, () => ({ operator, realTime }));
  assert.match(estimateNote(of('A', false)), /^No live data here/);
  assert.equal(
    estimateNote([...of('A', true), ...of('B', false, 2)]),
    'Hollow dots use timetable estimates.',
  );
  assert.match(
    estimateNote([...of('A', true), ...of('B', false), ...of('C', false), ...of('D', false)]),
    /^No live data for B, C and others here/,
  );
});

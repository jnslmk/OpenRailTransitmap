import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DepartureSample } from '../src/punctuality.ts';
import {
  activeServicesForDay,
  aggregateFlixbus,
  dateRange,
  flixLineId,
  matchTripUpdate,
  MAX_DELAY_S,
  mergeDepartureSamples,
  pickTimetableDir,
  PREDICTION_HORIZON_S,
  quantile,
  scheduledDeparturesForDay,
  selectWindow,
  type DayMatchContext,
  type FlixTimetable,
  type PredictionHit,
} from './punctuality-flixbus.ts';

test('selectWindow picks complete Monday-Sunday weeks with next-day RT coverage', () => {
  // 2026-12-20 is Sunday; 2026-12-21 is Monday (needed for overnight trips on Sunday)
  const days = dateRange('2026-12-01', '2026-12-22');
  assert.deepEqual(selectWindow(days, 2), { from: '2026-12-07', to: '2026-12-20' });
  // If Monday 2026-12-21 is not archived yet, step back to the previous Sunday (2026-12-13)
  const withoutMon = dateRange('2026-11-25', '2026-12-20');
  assert.deepEqual(selectWindow(withoutMon, 2), { from: '2026-11-30', to: '2026-12-13' });
});

test('flixLineId normalises FlixBus route_short_name to registry id', () => {
  assert.equal(flixLineId('FlixBus 144'), 'coach|flixbus|144');
  assert.equal(flixLineId('FlixBus N367'), 'coach|flixbus|n367');
  assert.equal(flixLineId(' 001 '), 'coach|flixbus|001');
});

test('pickTimetableDir picks the latest snapshot on or before the service day', () => {
  const dirs = ['2026-11-30', '2026-12-07', '2026-12-14'];
  assert.equal(pickTimetableDir(dirs, '2026-12-13'), '2026-12-07');
  assert.equal(pickTimetableDir(dirs, '2026-12-14'), '2026-12-14');
  assert.equal(pickTimetableDir(dirs, '2026-11-20'), '2026-11-30');
});

test('activeServicesForDay and scheduledDeparturesForDay apply calendar, exceptions, pickup and terminus', () => {
  const table: FlixTimetable = {
    dir: '2026-12-14',
    calendars: new Map([
      // 2026-12-15 is Tuesday (index 1 in Mon..Sun)
      [
        'svc-tue',
        {
          start: '20261201',
          end: '20261231',
          days: [false, true, false, false, false, false, false],
        },
      ],
      [
        'svc-removed',
        {
          start: '20261201',
          end: '20261231',
          days: [false, true, false, false, false, false, false],
        },
      ],
      [
        'svc-added',
        {
          start: '20261201',
          end: '20261231',
          days: [false, false, false, false, false, false, false],
        },
      ],
    ]),
    exceptions: new Map([
      ['20261215', { added: new Set(['svc-added']), removed: new Set(['svc-removed']) }],
    ]),
    trips: new Map([
      [
        't1',
        {
          lineId: 'coach|flixbus|144',
          serviceId: 'svc-tue',
          maxSeq: 4,
          stops: new Map([
            [1, { stopId: 's1', depSec: 3600, pickup: true }],
            [2, { stopId: 's2', depSec: 7200, pickup: false }], // drop-off only
            [3, { stopId: 's3', depSec: 10800, pickup: true }],
            [4, { stopId: 's4', depSec: 14400, pickup: true }], // terminus
          ]),
        },
      ],
      [
        't2',
        {
          lineId: 'coach|flixbus|144',
          serviceId: 'svc-removed',
          maxSeq: 2,
          stops: new Map([
            [1, { stopId: 's1', depSec: 3600, pickup: true }],
            [2, { stopId: 's2', depSec: 7200, pickup: true }],
          ]),
        },
      ],
      [
        't3',
        {
          lineId: 'coach|flixbus|167',
          serviceId: 'svc-added',
          maxSeq: 2,
          stops: new Map([
            [1, { stopId: 's1', depSec: 3600, pickup: true }],
            [2, { stopId: 's2', depSec: 7200, pickup: true }],
          ]),
        },
      ],
    ]),
  };

  const active = activeServicesForDay(table, '2026-12-15');
  assert.deepEqual([...active].sort(), ['svc-added', 'svc-tue']);

  const counts = scheduledDeparturesForDay(table, '2026-12-15');
  assert.equal(counts.get('coach|flixbus|144'), 2);
  assert.equal(counts.get('coach|flixbus|167'), 1);
});

test('quantile computes linear-interpolated percentiles', () => {
  assert.equal(quantile([], 0.5), 0);
  assert.equal(quantile([4], 0.9), 4);
  assert.equal(quantile([0, 2, 4, 6, 8], 0.5), 4);
  assert.equal(quantile([0, 10], 0.9), 9);
});

test('aggregateFlixbus keeps latest snapshot per stop, clamps early delays, and enforces floors', () => {
  const hits: PredictionHit[] = [
    // Duplicate stop out of chronological order: later snapTs (2000) must win over earlier (1000)
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 1,
      snapTs: 2000,
      delaySec: 120,
    },
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 1,
      snapTs: 1000,
      delaySec: 900,
    },
    // Early departure (-180s): on time and clamped to 0 for median/p90
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 2,
      snapTs: 2000,
      delaySec: -180,
    },
    // Late departures (including exact 360s threshold boundary, which is not on time)
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 3,
      snapTs: 2000,
      delaySec: 360,
    },
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 4,
      snapTs: 2000,
      delaySec: 1200,
    },
    // Out-of-window hit and >=12h positive/negative glitches must be ignored
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-01',
      tripId: 't1',
      stopSeq: 5,
      snapTs: 2000,
      delaySec: 0,
    },
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 6,
      snapTs: 2000,
      delaySec: MAX_DELAY_S,
    },
    {
      lineId: 'coach|flixbus|144',
      serviceDay: '2026-12-15',
      tripId: 't1',
      stopSeq: 7,
      snapTs: 2000,
      delaySec: -MAX_DELAY_S,
    },
    // Thin line below minPredicted
    {
      lineId: 'coach|flixbus|thin',
      serviceDay: '2026-12-15',
      tripId: 't2',
      stopSeq: 1,
      snapTs: 2000,
      delaySec: 60,
    },
    // Low-coverage line below minCoverage
    {
      lineId: 'coach|flixbus|lowcov',
      serviceDay: '2026-12-15',
      tripId: 't3',
      stopSeq: 1,
      snapTs: 2000,
      delaySec: 60,
    },
    {
      lineId: 'coach|flixbus|lowcov',
      serviceDay: '2026-12-15',
      tripId: 't3',
      stopSeq: 2,
      snapTs: 2000,
      delaySec: 60,
    },
    {
      lineId: 'coach|flixbus|lowcov',
      serviceDay: '2026-12-15',
      tripId: 't3',
      stopSeq: 3,
      snapTs: 2000,
      delaySec: 60,
    },
    {
      lineId: 'coach|flixbus|lowcov',
      serviceDay: '2026-12-15',
      tripId: 't3',
      stopSeq: 4,
      snapTs: 2000,
      delaySec: 60,
    },
  ];

  const scheduled = new Map([
    ['coach|flixbus|144', 10],
    ['coach|flixbus|thin', 2],
    ['coach|flixbus|lowcov', 1000],
  ]);

  const result = aggregateFlixbus(
    hits,
    scheduled,
    { from: '2026-12-07', to: '2026-12-20' },
    { minPredicted: 4, minCoverage: 0.05 },
  );

  assert.deepEqual(Object.keys(result), ['coach|flixbus|144']);
  assert.deepEqual(result['coach|flixbus|144'], {
    source: 'flixbus',
    from: '2026-12-07',
    to: '2026-12-20',
    thresholdMin: 6,
    predicted: 4,
    onTime: 2,
    scheduled: 10,
    median: 4,
    p90: 15.8,
  });
});

test('matchTripUpdate enforces horizon, overnight depSec, pickup, stopId, terminus and glitch guards', () => {
  const midnightUtc = Date.parse('2026-12-15T00:00:00Z') / 1000;
  const table: FlixTimetable = {
    dir: '2026-12-14',
    calendars: new Map(),
    exceptions: new Map(),
    trips: new Map([
      [
        't1',
        {
          lineId: 'coach|flixbus|144',
          serviceId: 'svc1',
          maxSeq: 5,
          stops: new Map([
            [1, { stopId: 's1', depSec: 3600, pickup: true }],
            [2, { stopId: 's2', depSec: 7200, pickup: false }],
            [3, { stopId: 's3', depSec: 90000, pickup: true }],
            [4, { stopId: 's4', depSec: Number.NaN, pickup: true }],
            [5, { stopId: 's5', depSec: 93600, pickup: true }],
          ]),
        },
      ],
    ]),
  };
  const byCompact = new Map<string, DayMatchContext>([
    ['20261215', { isoDay: '2026-12-15', midnightUtc, table, active: new Set(['svc1']) }],
  ]);
  const best = new Map<string, PredictionHit>();

  matchTripUpdate(
    {
      tripId: 't1',
      startDate: '20261215',
      cancelled: false,
      stops: [
        { stopSequence: 1, departureDelay: 120, stopId: 's1', skipped: false },
        { stopSequence: 2, departureDelay: 60, stopId: 's2', skipped: false },
        { stopSequence: 4, departureDelay: 60, stopId: 's4', skipped: false },
        { stopSequence: 5, departureDelay: 60, stopId: 's5', skipped: false },
      ],
    },
    midnightUtc + 3600 - PREDICTION_HORIZON_S,
    byCompact,
    best,
  );
  matchTripUpdate(
    {
      tripId: 't1',
      startDate: '20261215',
      cancelled: false,
      stops: [{ stopSequence: 1, departureDelay: MAX_DELAY_S, stopId: 's1', skipped: false }],
    },
    midnightUtc + 3500,
    byCompact,
    best,
  );
  matchTripUpdate(
    {
      tripId: 't1',
      startDate: '20261215',
      cancelled: false,
      stops: [
        { stopSequence: 1, departureDelay: 300, stopId: 'wrong', skipped: false },
        { stopSequence: 1, departureDelay: 300, stopId: 's1', skipped: true },
      ],
    },
    midnightUtc + 3550,
    byCompact,
    best,
  );
  matchTripUpdate(
    {
      tripId: 't1',
      startDate: '20261215',
      cancelled: false,
      stops: [{ stopSequence: 3, departureDelay: 240, stopId: 's3', skipped: false }],
    },
    midnightUtc + 90000 - 300,
    byCompact,
    best,
  );

  assert.equal(best.size, 2);
  assert.equal(best.get('2026-12-15|t1|1')?.delaySec, 120);
  assert.equal(best.get('2026-12-15|t1|3')?.delaySec, 240);
});

test('mergeDepartureSamples preserves non-FlixBus samples and replaces FlixBus entries', () => {
  const tram: DepartureSample = {
    source: 'gtfs.de',
    from: '2026-12-12',
    to: '2026-12-12',
    thresholdMin: 6,
    predicted: 99,
    onTime: 99,
    median: 0.82,
    p90: 1.7,
  };
  const oldFlix: DepartureSample = {
    source: 'flixbus',
    from: '2026-12-11',
    to: '2026-12-15',
    thresholdMin: 6,
    predicted: 4,
    onTime: 1,
    scheduled: 56,
    median: 14,
    p90: 29,
  };
  const newFlix: DepartureSample = {
    source: 'flixbus',
    from: '2026-12-07',
    to: '2026-12-20',
    thresholdMin: 6,
    predicted: 120,
    onTime: 40,
    scheduled: 400,
    median: 9.5,
    p90: 42,
  };

  const merged = mergeDepartureSamples(
    { 'tram|gvh|12': tram, 'coach|flixbus|old': oldFlix },
    { 'coach|flixbus|001': newFlix },
  );
  assert.deepEqual(Object.keys(merged), ['tram|gvh|12', 'coach|flixbus|001']);
  assert.deepEqual(merged['tram|gvh|12'], tram);
  assert.deepEqual(merged['coach|flixbus|001'], newFlix);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VbnTripUpdates } from '../shared/vbn.ts';
import { readTrainRuns, trainPositions, type FeedTrainSegment } from './train-positions.ts';
import { applyVbn, readTrip, type TripDetails } from './vbn-live.ts';

// Braunschweig line 2 on 2026-12-23: its first stops and VBN's stop numbers.
const ID = '20261223_21:41_de-VBN_542966667';
const at = (minute: number) => `2026-12-23T20:${String(minute).padStart(2, '0')}:00Z`;
const stop = (stopId: string, minute: number, lon: number) => ({
  name: stopId,
  stopId,
  lat: 52.25,
  lon,
  scheduledArrival: at(minute),
  scheduledDeparture: at(minute),
});
const stops = [
  stop('de-VBN_000120455002', 41, 10.47),
  stop('de-VBN_000120359004', 43, 10.48),
  stop('de-VBN_000120580003', 45, 10.49),
  stop('de-VBN_000120121002', 47, 10.5),
];

function polyline(points: [lat: number, lon: number][]): string {
  let out = '';
  const last = [0, 0];
  for (const point of points) {
    point.forEach((value, i) => {
      const scaled = Math.round(value * 1e5);
      let n = scaled - last[i];
      last[i] = scaled;
      n = n < 0 ? ~(n << 1) : n << 1;
      for (; n >= 32; n >>= 5) out += String.fromCharCode((32 | (n & 31)) + 63);
      out += String.fromCharCode(n + 63);
    });
  }
  return out;
}

const details: TripDetails = {
  legs: [
    {
      from: stops[0],
      intermediateStops: stops.slice(1, -1),
      to: stops.at(-1)!,
      displayName: '2',
      legGeometry: { points: polyline(stops.map((s) => [s.lat, s.lon])), precision: 5 },
    },
  ],
};
const trips = new Map([[ID, readTrip(details)]]);

const planned = (over: Partial<FeedTrainSegment> = {}) =>
  readTrainRuns([
    {
      trips: [{ tripId: ID, displayName: '2' }],
      mode: 'TRAM',
      from: stops[1],
      to: stops[2],
      departure: at(43),
      arrival: at(45),
      realTime: false,
      polyline: polyline([
        [52.25, 10.48],
        [52.25, 10.49],
      ]),
      ...over,
    },
  ]);

const NOW = Date.parse(at(44));
const updates = (over = {}, timestamp = at(44)): VbnTripUpdates => ({
  timestamp,
  trips: {
    '542966667': [
      {
        startDate: '20261223',
        startTime: '21:41:00',
        cancelled: false,
        stops: [
          { sequence: 0, stopId: '000001200455', departureDelay: 0 },
          { sequence: 1, stopId: '000001200359', arrivalDelay: 120, departureDelay: 120 },
        ],
        ...over,
      },
    ],
  },
});

const show = (runs: ReturnType<typeof planned>) =>
  trainPositions(runs, NOW, new Set(['tram']), [10, 52, 11, 53]);

test('a delay moves the tram back along the path and holds until the next update', () => {
  const [before] = show(planned());
  assert.deepEqual([before.realTime, before.to], [false, stops[2].stopId]);
  const [after] = show(applyVbn(planned(), updates(), trips, NOW));
  assert.deepEqual([after.realTime, after.source, after.to], [true, 'vbn', stops[1].stopId]);
  // Due at 43:00 + 2 min, so halfway from the first stop's 41:00 at 43:00.
  assert.equal(after.nextTime, Date.parse(at(45)));
  assert.ok(after.at[0] > 10.47 && after.at[0] < 10.48);
});

test('a late tram is found after Transitous has dropped its planned leg', () => {
  assert.equal(show(applyVbn(new Map(), updates(), trips, NOW)).length, 1);
});

test('a cancelled trip is not drawn', () => {
  assert.equal(show(applyVbn(planned(), updates({ cancelled: true }), trips, NOW)).length, 0);
});

test('the timetable estimate stays where the match is missing, stale or doubtful', () => {
  const unchanged = (feed: VbnTripUpdates | null, known = trips) => {
    const runs = planned();
    assert.deepEqual(show(applyVbn(runs, feed, known, NOW)), show(runs));
  };
  unchanged(null);
  unchanged({ ...updates(), trips: {} });
  unchanged(updates({}, at(40)));
  unchanged(updates({ startDate: '20261222' }));
  unchanged(updates({ startTime: '21:26:00' }));
  unchanged(updates({ stops: [] }));
  // One stop out of step with the timetable.
  unchanged(updates({ stops: [{ sequence: 1, stopId: '000001200350', departureDelay: 60 }] }));
  unchanged(updates({ stops: [{ sequence: 9, stopId: '000001200359', departureDelay: 60 }] }));
  unchanged(updates(), new Map());
});

test("Transitous's own live times are left alone", () => {
  const runs = planned({ realTime: true });
  assert.deepEqual(show(applyVbn(runs, updates(), trips, NOW)), show(runs));
});

test('a path that misses a stop is not used', () => {
  const [leg] = details.legs;
  const off = { ...stops[1], lat: 52.4 };
  assert.equal(readTrip({ legs: [{ ...leg, intermediateStops: [off] }] }), null);
});

test("tomorrow's listing of the same trip does not hide today's", () => {
  const feed = updates();
  const [today] = feed.trips['542966667'];
  feed.trips['542966667'].push({ ...today, startDate: '20261224', cancelled: true });
  assert.equal(show(applyVbn(planned(), feed, trips, NOW))[0].source, 'vbn');
});

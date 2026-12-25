import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { readTripUpdates, tarEntries, type TripUpdate } from './lib/gtfs-rt.ts';
import {
  agrees,
  isBlend,
  matchRoute,
  plausible,
  sampleDays,
  stationResolver,
  targetLines,
} from './punctuality-local.ts';

/* Minimal protobuf writers. */
function varint(value: number | bigint): number[] {
  let v = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  do {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    out.push(v ? byte | 0x80 : byte);
  } while (v);
  return out;
}
const num = (field: number, value: number) => [...varint(field << 3), ...varint(value)];
const sub = (field: number, body: number[]) => [
  ...varint((field << 3) | 2),
  ...varint(body.length),
  ...body,
];
const text = (field: number, value: string) => sub(field, [...Buffer.from(value)]);

test('readTripUpdates reads delays, early departures, skips and cancellations', () => {
  const stop = (seq: number, delay: number, skipped = false) =>
    sub(2, [
      ...num(1, seq),
      ...sub(3, [...num(1, delay), ...num(2, 1789379239)]),
      ...text(4, `s${seq}`),
      ...(skipped ? num(5, 1) : []),
    ]);
  const running = sub(3, [
    ...sub(1, [...text(1, 't1'), ...text(3, '20260914')]),
    ...stop(0, -30),
    ...stop(4, 420, true),
    ...num(4, 123456),
  ]);
  const cancelled = sub(3, sub(1, [...text(1, 't2'), ...num(4, 3)]));
  const feed = Buffer.from([
    ...sub(1, text(1, '2.0')),
    ...sub(2, [...text(1, 'e1'), ...running]),
    ...sub(2, [...text(1, 'e2'), ...cancelled]),
  ]);
  const got: TripUpdate[] = [];
  readTripUpdates(feed, (u) => got.push(u));
  assert.deepEqual(got, [
    {
      tripId: 't1',
      startDate: '20260914',
      cancelled: false,
      stops: [
        {
          stopSequence: 0,
          departureDelay: -30,
          departureTime: 1789379239,
          stopId: 's0',
          skipped: false,
        },
        {
          stopSequence: 4,
          departureDelay: 420,
          departureTime: 1789379239,
          stopId: 's4',
          skipped: true,
        },
      ],
    },
    { tripId: 't2', startDate: '', cancelled: true, stops: [] },
  ]);
});

test('tarEntries yields wanted files across chunk boundaries', async () => {
  const entry = (name: string, body: string) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(body.length.toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
    padded.write(body);
    return Buffer.concat([header, padded]);
  };
  const tar = Buffer.concat([
    entry('day/skip.txt', 'x'.repeat(700)),
    entry('day/a.pbf', 'first'),
    entry('day/b.pbf', 'y'.repeat(1300)),
    Buffer.alloc(1024),
  ]);
  const chunks = Array.from({ length: Math.ceil(tar.length / 100) }, (_, i) =>
    tar.subarray(i * 100, i * 100 + 100),
  );
  const got: [string, number][] = [];
  for await (const e of tarEntries(Readable.from(chunks), (n) => n.endsWith('.pbf'))) {
    got.push([e.name, e.body.length]);
  }
  assert.deepEqual(got, [
    ['day/a.pbf', 5],
    ['day/b.pbf', 1300],
  ]);
});

test('stationResolver reads town prefixes, platforms and abbreviations', () => {
  const resolve = stationResolver([
    'Berliner Allee',
    'Bessunger Straße',
    'Curtiusstraße',
    'Alter Markt',
  ]);
  assert.equal(resolve('Darmstadt Berliner Allee'), 'Berliner Allee');
  assert.equal(resolve('Darmstadt, Bessunger Str.'), 'Bessunger Straße');
  assert.equal(resolve('Augsburg Curtiusstraße (Steig A)'), 'Curtiusstraße');
  assert.equal(resolve('Alter Markt, Einstieg'), 'Alter Markt');
  assert.equal(resolve('Neckarstadt West'), null);
});

test('matchRoute needs the same ref, mode and most of the stations', () => {
  const lines = targetLines(
    [
      { id: 'tram|a|4', ref: '4', mode: 'tram' },
      { id: 'tram|b|4', ref: '4', mode: 'tram' },
      { id: 'regional||4', ref: '4', mode: 'regional' },
    ],
    {
      'tram|a|4': ['Markt', 'Theater', 'Zoo', 'Schloss'],
      'tram|b|4': ['Markt', 'Hafen', 'Werft', 'Deich'],
      'regional||4': ['Markt', 'Theater', 'Zoo', 'Schloss'],
    },
  );
  const stops = ['Stadt Markt', 'Stadt Theater', 'Stadt Zoo'];
  assert.deepEqual(
    matchRoute({ ref: '4', type: 0 }, stops, lines).map((l) => l.id),
    ['tram|a|4'],
  );
  assert.deepEqual(matchRoute({ ref: '5', type: 0 }, stops, lines), []);
  assert.deepEqual(matchRoute({ ref: '4', type: 0 }, stops.slice(0, 2), lines), []);
});

test('sampleDays spreads over every weekday and stays in the window', () => {
  const days = sampleDays('2025-12', '2026-11');
  assert.equal(days.length, 73);
  assert.equal(days[0], '2025-12-01');
  assert.ok(days.at(-1)! <= '2026-11-30');
  assert.equal(new Set(days.map((d) => new Date(d).getUTCDay())).size, 7);
});

test('agrees rejects an update that belongs to another trip with the same id', () => {
  const trip = { seq: [0, 1], stopId: ['a', 'b'], dep: [3600, 3720] };
  const update = (stopId: string, time: number | null) => [
    { stopSequence: 1, departureDelay: 120, departureTime: time, stopId, skipped: false },
  ];
  const midnight = 1_000_000;
  assert.equal(agrees(update('b', midnight + 3840), trip, midnight), true);
  assert.equal(agrees(update('x', midnight + 3840), trip, midnight), false);
  assert.equal(agrees(update('b', midnight + 7440), trip, midnight), false);
  assert.equal(agrees(update('', null), trip, midnight), false);
});

test('plausible rejects mass cancellations and an echoed timetable', () => {
  const score = (hist: number[], cancelRate: number) => ({
    aggregate: { onTime: 1, median: 0, p90: 0, n: 100, cancelRate },
    hist,
  });
  assert.equal(plausible(score([60, 40], 0.05)), true);
  assert.equal(plausible(score([60, 40], 0.5)), false);
  assert.equal(plausible(score([99, 1], 0.05)), false);
});

test('matchRoute lets a light rail route run a suburban U line', () => {
  const lines = targetLines([{ id: 'suburban|vvs|u1', ref: 'U1', mode: 'suburban' }], {
    'suburban|vvs|u1': ['Markt', 'Theater', 'Zoo'],
  });
  assert.equal(matchRoute({ ref: 'U1', type: 1 }, ['Markt', 'Theater', 'Zoo'], lines).length, 1);
});

test('isBlend spots a second town behind one map entry', () => {
  const own = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  const elsewhere = new Set(['t', 'u', 'v', 'w', 'x', 'y', 'a']);
  assert.equal(isBlend(own, [{ stations: elsewhere, stops: 10 }]), true);
  // A short working of the same line adds nothing new.
  assert.equal(
    isBlend(own, [{ stations: new Set(['a', 'b', 'c', 'd', 'e', 'f']), stops: 6 }]),
    false,
  );
  // A few shared names in another city's long route are coincidence.
  assert.equal(isBlend(own, [{ stations: elsewhere, stops: 40 }]), false);
});

test('matchRoute matches GTFS bus routes (3 and 700..717) to bustrunk and bus lines only', () => {
  const lines = targetLines(
    [
      { id: 'bustrunk|uestra|100', ref: '100', mode: 'bustrunk' },
      { id: 'bus|regiobus|500', ref: '500', mode: 'bus' },
      { id: 'tram|uestra|100', ref: '100', mode: 'tram' },
    ],
    {
      'bustrunk|uestra|100': ['Kröpcke', 'Steintor', 'Goetheplatz', 'Schwarzer Bär'],
      'bus|regiobus|500': ['Gehrden', 'Empelde', 'Bornum', 'ZOB'],
      'tram|uestra|100': ['Kröpcke', 'Steintor', 'Goetheplatz', 'Schwarzer Bär'],
    },
  );
  const stops = ['Hannover Kröpcke', 'Hannover Steintor', 'Hannover Goetheplatz'];
  assert.deepEqual(
    matchRoute({ ref: '100', type: 3 }, stops, lines).map((l) => l.id),
    ['bustrunk|uestra|100'],
  );
  assert.deepEqual(
    matchRoute({ ref: '500', type: 702 }, ['Gehrden', 'Empelde', 'Bornum'], lines).map((l) => l.id),
    ['bus|regiobus|500'],
  );
  // A rail or tram route type must not match bus lines.
  assert.deepEqual(
    matchRoute({ ref: '100', type: 0 }, stops, lines).map((l) => l.id),
    ['tram|uestra|100'],
  );
});

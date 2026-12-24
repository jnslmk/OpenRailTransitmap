import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setNearbyStations } from './iris.ts';
import {
  fetchBoardDb,
  isNearNow,
  lateBy,
  matchBoard,
  matchTrip,
  overlayDb,
  type RawTrip,
} from './timetable-live.ts';
import type { Run } from './timetable.ts';

const T0 = Date.parse('2026-12-15T07:00:00Z');
const min = (n: number) => T0 + n * 60000;
const iso = (n: number | null) => (n === null ? undefined : new Date(min(n)).toISOString());
/** `A0 B4 C9`: a run calling at A at minute 0, B at 4 and C at 9. */
function run(id: string, spec: string): Run {
  const calls = spec.split(' ').map((c) => ({ stop: c[0], at: min(Number(c.slice(1))) }));
  return {
    id,
    train: null,
    calls: calls.map(({ stop, at }, i) => ({
      stop,
      arrive: i ? at : null,
      depart: i < calls.length - 1 ? at : null,
    })),
  };
}
const line = { id: 're50', ref: 'RE 50', mode: 'regional' as const };

test('a run is live from three hours ahead until ninety minutes after it ends', () => {
  const r = run('x', 'A0 B10 C20');
  assert.ok(isNearNow(r, min(-179)));
  assert.ok(!isNearNow(r, min(-181)));
  assert.ok(isNearNow(r, min(109)));
  assert.ok(!isNearNow(r, min(111)));
  assert.equal(lateBy(min(22), min(0)), 22);
  assert.equal(lateBy(null, min(0)), 0);
});

test('the board is matched on planned time, preferring the copy with live data', () => {
  const board = [
    { run: run('vbn-1', 'A0 B10'), at: min(0) },
    { run: run('vbn-2', 'A60 B70'), at: min(60) },
    { run: run('vbn-3', 'A120 B130'), at: min(120) },
  ];
  const event = (tripId: string, at: number, extra: object) => ({
    tripId,
    routeShortName: 'RE50 (75559)',
    mode: 'REGIONAL_RAIL',
    place: { scheduledDeparture: iso(at), departure: iso(at) },
    ...extra,
  });
  const found = matchBoard(line, board, [
    // The plan's own copy, without live data, and the other feed's with it.
    event('vbn-1', 0, { realTime: false }),
    event('delfi-1', 0, {
      realTime: true,
      place: { scheduledDeparture: iso(0), departure: iso(22) },
    }),
    event('delfi-2', 60, { realTime: true, tripCancelled: true }),
    // Another line leaving at the same time is not this one.
    event('rb47', 120, { routeShortName: 'RB47', realTime: true }),
  ]);
  assert.deepEqual(found.get('vbn-1'), {
    tripId: 'delfi-1',
    realTime: true,
    cancelled: false,
    delay: 22,
  });
  assert.equal(found.get('vbn-2')?.cancelled, true);
  assert.equal(found.has('vbn-3'), false);
});

test('a trip lines up with the run by planned time, across feeds and joined legs', () => {
  const r = run('x', 'A0 B10 C20 D30');
  const stop = (id: string, at: number | null, dep: number | null, late: number, extra = {}) => ({
    stopId: id,
    scheduledArrival: iso(at),
    arrival: at === null ? undefined : iso(at + late),
    scheduledDeparture: iso(dep),
    departure: dep === null ? undefined : iso(dep + late),
    ...extra,
  });
  const trip: RawTrip = {
    legs: [
      {
        realTime: true,
        // The trip starts a stop earlier than the run does.
        from: stop('Z', null, -10, 0),
        intermediateStops: [stop('a', -1, 0, 0), stop('b', 10, 10, 5)],
        to: stop('c', 20, null, 8),
      },
      {
        realTime: true,
        from: stop('c', null, 20, 8),
        intermediateStops: [],
        to: stop('d', 30, null, 6, { cancelled: true }),
      },
    ],
  };
  const live = matchTrip(r, trip)!;
  assert.equal(live.realTime, true);
  assert.equal(live.cancelled, false);
  assert.deepEqual(
    live.calls.map((c) => c && [c.arrive, c.depart, c.cancelled]),
    [
      [min(-1), min(0), false],
      [min(15), min(15), false],
      [min(28), min(28), false],
      [min(36), null, true],
    ],
  );
  assert.equal(matchTrip(r, { legs: [] }), null);
  assert.equal(matchTrip(r, { legs: [{ from: stop('q', null, 500, 0) }] }), null);
});

test("DB's word on the chosen stop goes over the other feed's, and only there", async (context) => {
  setNearbyStations(() => Promise.resolve([{ eva: '8000801', name: 'Astadt' }]));
  const s = (n: number, time: string) =>
    `<s id="r${n}-1"><tl c="RE" n="${n}"/><dp pt="26121508${time}" pp="5" l="RE50" ppth="Bdorf"/></s>`;
  context.mock.method(globalThis, 'fetch', (url: string) =>
    Promise.resolve(
      new Response(
        url.includes('/station/')
          ? '<stations><station name="Astadt" eva="8000801"/></stations>'
          : url.includes('/plan/8000801/261215/08')
            ? `<timetable>${s(101, '00')}${s(102, '20')}${s(103, '40')}</timetable>`
            : url.includes('/fchg/')
              ? '<timetable><s id="r101-1" eva="1"><dp ct="2612150807" cp="6"><m id="1" t="d" c="34" ts="1"/></dp></s><s id="r102-1" eva="1"><dp cs="c"/></s></timetable>'
              : '<timetable/>',
      ),
    ),
  );
  const numbered = (n: number, from: number) => ({
    run: { ...run(`t${n}`, `A${from} B${from + 10}`), number: String(n) },
    at: min(from),
  });
  const board = [numbered(101, 0), numbered(102, 20), numbered(103, 40), numbered(999, 45)];
  const stops = new Map([
    ['A', { name: 'Astadt' }],
    ['B', { name: 'Bdorf' }],
  ]);
  const stop = { name: 'Astadt', at: [10, 52] as [number, number] };
  const db = await fetchBoardDb(line, stop, board, stops, min(-5));
  setNearbyStations(() => Promise.resolve([]));
  assert.deepEqual(
    [...db!],
    [
      [
        't101',
        { cancelled: false, expected: min(7), platform: '6', platformWas: '5', notes: ['34'] },
      ],
      ['t102', { cancelled: true, expected: null, platform: '5', platformWas: null, notes: [] }],
      // Planned, and nothing said since: its platform is news, that it is on time is not.
      ['t103', { cancelled: false, expected: null, platform: '5', platformWas: null, notes: [] }],
    ],
  );
  const theirs = { tripId: 'delfi', realTime: true, cancelled: false, delay: 2 };
  const both = overlayDb(
    new Map([
      ['t102', theirs],
      ['t103', theirs],
    ]),
    db!,
    board,
  );
  assert.deepEqual(
    [...both].map(([id, d]) => [id, d.tripId, d.cancelled, d.delay]),
    [
      ['t102', 'delfi', true, 0],
      ['t103', 'delfi', false, 2],
      ['t101', 't101', false, 7],
    ],
  );
  assert.equal(await fetchBoardDb({ ...line, mode: 'tram' }, stop, board, stops, min(-5)), null);
});

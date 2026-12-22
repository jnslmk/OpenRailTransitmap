import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeServices, matchFeed, withinWindow, type Work } from './diversions.ts';
import { readNotices } from '../shared/construction.ts';
import type { Coord } from './lib/railpath.ts';

const day = '2026-12-20';
const way = {
  id: 'w',
  coords: [
    [9, 52],
    [9.1, 52],
    [9.2, 52],
  ] as Coord[],
};
const line = { id: 'regional|example|re1', ref: 'RE 1', mode: 'regional', wayIds: ['w'] };
const work: Work = {
  lines: [line.id],
  path: { coords: way.coords, metres: 14000, wayIds: ['w'] },
  closure: {
    id: 'test',
    routes: [123],
    effect: 'closed',
    works: 'Bridge',
    direction: 'both',
    begin: day,
    end: day,
    from: { name: 'A', ril100: 'A', lon: 9, lat: 52 },
    to: { name: 'C', ril100: 'C', lon: 9.2, lat: 52 },
    windows: [{ from: day, to: day, days: 64, fromTime: '07:30:00', toTime: '09:00:00' }],
  },
};
function fixture() {
  const entries = {
    calendar:
      'service_id,sunday,start_date,end_date\nremoved,1,20261201,20261231\nexpired,1,20261101,20261130',
    calendar_dates: 'date,service_id,exception_type\n20261220,added,1\n20261220,removed,2',
    routes: 'route_id,route_type,route_short_name\nr,2,RE1',
    trips: 'route_id,service_id,trip_id,shape_id\nr,added,t,s',
    stops: 'stop_id,stop_name,stop_lat,stop_lon\na,A,52,9\nb,"B, Bahnhof",52.06,9.1\nc,C,52,9.2',
    stop_times:
      'trip_id,stop_id,stop_sequence,arrival_time,departure_time,shape_dist_traveled\nt,a,0,8:00:00,8:01:00,0\nt,c,2,8:30:00,8:31:00,6\nt,b,1,8:15:00,8:16:00,3',
    shapes:
      'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled\ns,52,9,0,0\ns,52.02,9.03,1,1\ns,52.04,9.06,2,2\ns,52.06,9.1,3,3\ns,52.04,9.14,4,4\ns,52.02,9.17,5,5\ns,52,9.2,6,6',
  };
  return new Map(Object.entries(entries).map(([k, v]) => [k + '.txt', Buffer.from(v)]));
}
function match(tables = fixture(), w = work) {
  return matchFeed(tables, day, [line], [w], new Map([['w', way]]));
}
test('calendar exceptions override weekdays and a trip must fit a work window', () => {
  assert.deepEqual([...activeServices(fixture(), day)], ['added']);
  assert.ok(!withinWindow(work.closure, day, '08:00:00', '09:01:00'));
  const night = {
    ...work.closure,
    windows: [{ ...work.closure.windows[0], fromTime: '21:00:00', toTime: '05:00:00' }],
  };
  assert.ok(withinWindow(night, day, '01:00:00', '02:00:00'));
  assert.ok(!withinWindow(night, day, '10:00:00', '10:15:00'));
});
test('a scheduled off-line call and bypass produce a dated, explicitly inferred route', () => {
  const notices = readNotices(JSON.stringify(match().get('test')));
  assert.equal(notices.length, 1);
  const [n] = notices;
  assert.equal(n.departure, '08:01');
  assert.deepEqual(n.endpoints, ['A', 'C']);
  assert.equal(n.inferred, true);
  assert.ok(n.change.kind === 'rerouted');
  assert.equal(n.change.via, 'B, Bahnhof');
  assert.deepEqual(n.change.path?.[3], [9.1, 52.06]);
});
test('no geometry, wrong track, missing call, invalid date or train still on the closed route yields no inference', () => {
  assert.equal(
    match(fixture(), { ...work, path: { ...work.path, wayIds: ['unrelated'] } }).size,
    0,
  );
  for (const [file, from, to] of [
    ['shapes', 's,52.06,9.1,3,3', 's,52,9.1,3,3'],
    ['trips', 'added', 'removed'],
    ['trips', 't,s', 't,unknown'],
    ['routes', 'RE1', 'RE2'],
    ['stops', '52.06', '52.001'],
    ['stop_times', '8:01:00', '7:01:00'],
  ]) {
    const t = fixture(),
      key = file + '.txt';
    t.set(key, Buffer.from(t.get(key)!.toString().replace(from, to)));
    assert.equal(match(t).size, 0, file);
  }
});

test('first and last nights respect the exact possession limits in the clock and the matcher', async () => {
  const { hoursOn } = await import('./closures.ts');
  const { workIntervals } = await import('../src/closures.ts');
  const from = '2026-12-18',
    to = '2026-12-21';
  const c = {
    ...work.closure,
    begin: from + 'T19:50:00',
    end: to + 'T03:50:00',
    windows: [{ from, to, days: 127, fromTime: '19:50:00', toTime: '03:50:00' }],
  };
  assert.deepEqual(workIntervals(hoursOn(c, from)), [[1190, 1440]]);
  assert.deepEqual(workIntervals(hoursOn(c, day)), [
    [0, 230],
    [1190, 1440],
  ]);
  assert.deepEqual(workIntervals(hoursOn(c, to)), [[0, 230]]);
  assert.equal(withinWindow(c, from, '01:00:00', '02:00:00'), false);
  assert.equal(withinWindow(c, to, '21:00:00', '22:00:00'), false);
  assert.equal(withinWindow(c, to, '02:00:00', '03:50:00'), true);
  const allDay = {
    ...c,
    windows: [{ from, to, days: 127, fromTime: '00:00:00', toTime: '00:00:00' }],
  };
  assert.equal(hoursOn(allDay, day), '');
  assert.equal(hoursOn(allDay, to), '00:00–03:50');
  assert.equal(withinWindow(allDay, to, '03:40:00', '04:00:00'), false);
});

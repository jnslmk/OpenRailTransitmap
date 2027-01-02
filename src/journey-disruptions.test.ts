import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Disruption } from '../shared/disruptions.ts';
import { disruptionsOnLeg, effectsOn } from './journey-disruptions.ts';
import type { Leg, LegPlace } from './routing.ts';

/** East along the 52nd parallel, a point every 0.05 degrees (3.4 km). */
const path = Array.from({ length: 21 }, (_, i): [number, number] => [9 + i * 0.05, 52]);
const at = (iso: string): LegPlace => ({
  name: '',
  stopId: null,
  lon: 0,
  lat: 0,
  scheduled: new Date(iso),
  actual: new Date(iso),
  track: null,
  tz: null,
});
/** 18:00 to 19:00 in Germany. */
const leg = (more: Partial<Leg> = {}): Leg => ({
  mode: 'REGIONAL_RAIL',
  transit: true,
  line: 'RE1',
  headsign: '',
  operator: '',
  colour: null,
  from: at('2026-12-23T17:00:00Z'),
  to: at('2026-12-23T18:00:00Z'),
  seconds: 3600,
  metres: null,
  realTime: true,
  cancelled: false,
  bikesAllowed: null,
  wheelchairAccessible: null,
  reservation: null,
  intermediateStops: [],
  url: '',
  path,
  ...more,
});
const line = (...coordinates: [number, number][]) => ({
  type: 'LineString' as const,
  coordinates,
});
const disruption = (more: Partial<Disruption> = {}): Disruption => ({
  id: 'x',
  cause: '',
  subcause: '',
  text: '',
  effects: [{ effect: 'delayed', modes: ['regional', 'freight'] }],
  severe: false,
  begin: '2026-12-23T10:00:00',
  end: '2026-12-23T23:59:59',
  section: '',
  lines: [],
  geometry: [line([9.2, 52.0003], [9.4, 52.0003])],
  ...more,
});
const found = (d: Partial<Disruption>, l: Partial<Leg> = {}) =>
  disruptionsOnLeg(leg(l), [disruption(d)]).length === 1;

test('a section the train runs along counts, one it crosses or stays clear of does not', () => {
  assert.ok(found({}));
  // Half a kilometre beside it is another line.
  assert.ok(!found({ geometry: [line([9.2, 52.005], [9.4, 52.005])] }));
  assert.ok(!found({ geometry: [line([9.33, 51.95], [9.33, 52.05])] }));
  // Only the end of a long section is on the way.
  assert.ok(found({ geometry: [line([8.5, 52], [9.02, 52])] }));
  assert.ok(!found({ geometry: [] }));
  assert.ok(!found({}, { path: [] }));
});

test('a station the train passes counts, though its tracks spread out', () => {
  const station = (lat: number) => [
    { type: 'Point' as const, coordinates: [9.31, lat] as [number, number] },
  ];
  assert.ok(found({ geometry: station(52.002) }));
  assert.ok(!found({ geometry: station(52.004) }));
});

test('only what lasts while the train runs counts, by the clock in Germany', () => {
  assert.ok(found({ end: '2026-12-23T18:00:00' }));
  assert.ok(!found({ end: '2026-12-23T17:59:59' }));
  assert.ok(found({ begin: '2026-12-23T19:00:00' }));
  assert.ok(!found({ begin: '2026-12-23T19:01:00' }));
  assert.ok(found({ begin: '', end: '' }));
});

test('only what touches trains of its kind counts, and none for one that does not run', () => {
  assert.ok(!found({}, { mode: 'HIGHSPEED_RAIL' }));
  assert.ok(!found({}, { mode: 'BUS' }));
  assert.ok(!found({}, { cancelled: true }));
  const d = disruption({
    effects: [
      { effect: 'diverted', modes: ['long-distance'] },
      { effect: 'partly-cancelled', modes: ['regional'] },
    ],
  });
  assert.deepEqual(effectsOn(d, 'METRO'), ['partly-cancelled']);
});

test('the worst come first, then the newest', () => {
  const all = [
    disruption({ id: 'old', begin: '2026-10-01T00:00:00' }),
    disruption({ id: 'new' }),
    disruption({ id: 'severe', severe: true, begin: '2026-10-01T00:00:00' }),
  ];
  assert.deepEqual(
    disruptionsOnLeg(leg(), all).map((d) => d.id),
    ['severe', 'new', 'old'],
  );
});

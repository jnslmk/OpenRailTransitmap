import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stopNameOf, isStationHit, resolveStationOrClosure, type HoverHit } from './hover.ts';

const STATION_LAYERS = ['stop-marks-r0', 'stop-labels-r0', 'station-positions'];
const CLOSURE_LAYERS = ['closures'];

function hit(
  layerId: string,
  properties: Record<string, unknown> = {},
  geometry: HoverHit['geometry'] = { type: 'Point', coordinates: [10, 52] },
): HoverHit {
  return { layer: { id: layerId }, properties, geometry };
}

const baseOptions = {
  stationLayers: STATION_LAYERS,
  closureLayers: CLOSURE_LAYERS,
  point: { x: 100, y: 100 },
  zoom: 14,
  hasRoute: false,
  project: () => ({ x: 100, y: 100 }),
};

test('stopNameOf returns a trimmed station name and ignores missing or non-string values', () => {
  assert.equal(stopNameOf({ name: '  Braunschweig Hauptbahnhof  ' }), 'Braunschweig Hauptbahnhof');
  assert.equal(stopNameOf({ name: 'Hannover Hbf' }), 'Hannover Hbf');
  assert.equal(stopNameOf({ name: '' }), '');
  assert.equal(stopNameOf({ name: '   ' }), '');
  assert.equal(stopNameOf({ name: 42 }), '');
  assert.equal(stopNameOf({}), '');
  assert.equal(stopNameOf(null), '');
  assert.equal(stopNameOf(undefined), '');
});

test('a stop label under a route only counts when the pointer is near its mark', () => {
  const label = hit('stop-labels-r0', { name: 'Hannover Hbf', span: 1 });
  const far = { ...baseOptions, hasRoute: true, project: () => ({ x: 130, y: 130 }) };
  const near = { ...baseOptions, hasRoute: true, project: () => ({ x: 108, y: 108 }) };

  assert.equal(isStationHit(label, far), false);
  assert.equal(isStationHit(label, near), true);
  // Without a route underneath, the whole label area stays clickable/hoverable.
  assert.equal(isStationHit(label, { ...far, hasRoute: false }), true);
});

test('station layers other than labels stay hits regardless of distance', () => {
  const mark = hit(
    'stop-marks-r0',
    { name: 'Hannover Hbf' },
    { type: 'Point', coordinates: [0, 0] },
  );
  const position = hit(
    'station-positions',
    { name: 'Hannover Hbf' },
    { type: 'Point', coordinates: [0, 0] },
  );

  const options = { ...baseOptions, hasRoute: true, project: () => ({ x: 500, y: 500 }) };
  assert.equal(isStationHit(mark, options), true);
  assert.equal(isStationHit(position, options), true);
});

test('hover resolution shows a station name, lets closures hide the tip, and prefers stations over closures', () => {
  const station = hit('stop-marks-r0', { name: '  Braunschweig Hauptbahnhof  ' });
  const closure = hit('closures');

  assert.deepEqual(resolveStationOrClosure([station], baseOptions), {
    kind: 'station',
    name: 'Braunschweig Hauptbahnhof',
  });
  assert.deepEqual(resolveStationOrClosure([closure], baseOptions), { kind: 'closure' });
  // Stations render above closures, and resolution keeps that priority even if
  // the hit list arrives closure-first.
  assert.deepEqual(resolveStationOrClosure([closure, station], baseOptions), {
    kind: 'station',
    name: 'Braunschweig Hauptbahnhof',
  });
  assert.equal(resolveStationOrClosure([hit('route-re')], baseOptions), null);
});

test('a station without a name still resolves as a station so the caller hides the tip', () => {
  assert.deepEqual(resolveStationOrClosure([hit('stop-marks-r0')], baseOptions), {
    kind: 'station',
    name: '',
  });
});

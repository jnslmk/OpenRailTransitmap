import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLE_PITCH_PX, paintedSpreadAt, spreadAt } from '../shared/lnvg.ts';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { trainLaneOffsetPx, trainLanePoint } from './train-lane.ts';

test('paintedSpreadAt interpolates between integer zooms across fractional stop 7.2', () => {
  const expected72 = spreadAt(7) * 0.8 + spreadAt(8) * 0.2;
  assert.ok(Math.abs(paintedSpreadAt(7.2) - expected72) < 1e-12);
  assert.ok(paintedSpreadAt(7.2) > spreadAt(7.2));
  assert.equal(paintedSpreadAt(14), spreadAt(14));
});

test('trainLaneOffsetPx matches MapLibre integer-zoom composite interpolation and z16 frame switch', () => {
  const at72 = trainLaneOffsetPx(2, 2, 7.2);
  assert.ok(Math.abs(at72 - 2 * paintedSpreadAt(7.2) * BUNDLE_PITCH_PX) < 1e-10);

  // All route layers stay in compact below LD_COLLAPSE_END (16) and switch at 16.
  assert.ok(Math.abs(trainLaneOffsetPx(1, 5, 15.5) - 1 * spreadAt(15.5) * BUNDLE_PITCH_PX) < 1e-10);
  assert.ok(Math.abs(trainLaneOffsetPx(1, 5, 16) - 5 * spreadAt(16) * BUNDLE_PITCH_PX) < 1e-10);
});

type Point = { x: number; y: number };
function project([lon, lat]: [number, number]) {
  const x = lon * 100;
  const y = lat * 100;
  return {
    x,
    y,
    equals: (p: Point) => x === p.x && y === p.y,
    dist: (p: Point) => Math.hypot(x - p.x, y - p.y),
  };
}

/** A map drawing horizontal bands, at 100 px per degree, that counts its queries. */
function fakeMap(bands: { lat: number; line: string }[]) {
  const listeners = new Map<string, ((event: { sourceId?: string }) => void)[]>();
  const fake = {
    queries: 0,
    bands,
    emit(type: string, event: { sourceId?: string } = {}) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    on(type: string, listener: (event: { sourceId?: string }) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    getZoom: () => 7,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    getLayer: (id: string) => id === 'route-regional',
    project,
    unproject: ([x, y]: [number, number]) => ({ toArray: () => [x / 100, y / 100] }),
    queryRenderedFeatures: (_box: unknown, options: { filter?: unknown; validate?: boolean }) => {
      // A filter makes MapLibre serialise the whole style to validate it.
      assert.equal(options.filter, undefined);
      assert.equal(options.validate, false);
      fake.queries++;
      return fake.bands.map(({ lat, line }) => ({
        geometry: {
          type: 'LineString',
          coordinates: [
            [-1, lat],
            [1, lat],
          ],
        },
        layer: { id: 'route-regional' },
        properties: { line },
      }));
    },
  };
  return fake;
}
const asMap = (fake: ReturnType<typeof fakeMap>) => fake as unknown as MapLibreMap;

test('unmatched vehicles require a nearby drawn route of their mode', () => {
  const fake = fakeMap([{ lat: 0.01, line: 'a' }]);
  const map = asMap(fake);
  assert.deepEqual(trainLanePoint(map, [0, 0], 'regional'), { at: [0, 0.01], matched: false });
  assert.equal(trainLanePoint(map, [0, 0], 'suburban'), undefined);
  fake.bands = [{ lat: 0.1, line: 'a' }]; // Within 24 pixels, but over 10 km away at this scale.
  fake.emit('move');
  assert.equal(trainLanePoint(map, [0, 0], 'regional'), undefined);
});

test('a band of the line wins over a nearer one, which alone identifies nothing', () => {
  const map = asMap(
    fakeMap([
      { lat: 0.002, line: 'other' },
      { lat: -0.008, line: 'mine' },
    ]),
  );
  const at: [number, number] = [0, 0];
  assert.deepEqual(trainLanePoint(map, at, 'regional', 'mine'), { at: [0, -0.008], matched: true });
  assert.deepEqual(trainLanePoint(map, at, 'regional', 'gone'), { at: [0, 0.002], matched: false });
  assert.deepEqual(trainLanePoint(map, at, 'regional'), { at: [0, 0.002], matched: false });
});

test('bands are queried once per view, until the view, the style or a band source changes', () => {
  const fake = fakeMap([{ lat: 0.01, line: 'a' }]);
  const map = asMap(fake);
  const query = () => trainLanePoint(map, [0, 0], 'regional', 'a');
  query();
  query();
  assert.equal(fake.queries, 1);
  fake.emit('sourcedata', { sourceId: 'openmaptiles' });
  fake.emit('sourcedata', { sourceId: 'live-train-points' });
  query();
  assert.equal(fake.queries, 1, 'other sources do not move a band');
  let seen = fake.queries;
  for (const [type, event] of [
    ['move', {}],
    ['resize', {}],
    ['styledata', {}],
    ['sourcedata', { sourceId: 'rail' }],
    ['sourcedata', { sourceId: 'smooth-tapers' }],
  ] as const) {
    fake.emit(type, event);
    query();
    query();
    assert.equal(fake.queries, ++seen, `${type} ${'sourceId' in event ? event.sourceId : ''}`);
  }
});

test('the first render after moveend drops the grid once, and idle never does', () => {
  const fake = fakeMap([{ lat: 0.01, line: 'a' }]);
  const map = asMap(fake);
  const query = () => trainLanePoint(map, [0, 0], 'regional', 'a');

  query();
  assert.equal(fake.queries, 1);

  fake.emit('moveend');
  query();
  assert.equal(fake.queries, 1, 'moveend alone waits for the first render');

  fake.emit('render');
  query();
  assert.equal(fake.queries, 2, 'first render after moveend drops any pre-update grid');

  fake.emit('render');
  fake.emit('render');
  fake.emit('idle');
  query();
  assert.equal(fake.queries, 2, 'subsequent renders and idle keep the cache');

  fake.emit('moveend');
  fake.emit('moveend');
  fake.emit('render');
  query();
  assert.equal(fake.queries, 3, 'back-to-back moveends collapse into one drop');
  fake.emit('render');
  query();
  assert.equal(fake.queries, 3, 'no extra drop remains after the first render');
});

test('the initial grid is dropped on the first render even without a prior moveend event', () => {
  const fake = fakeMap([{ lat: 0.01, line: 'a' }]);
  const map = asMap(fake);
  const query = () => trainLanePoint(map, [0, 0], 'regional', 'a');

  query();
  assert.equal(fake.queries, 1);
  fake.emit('render');
  query();
  assert.equal(fake.queries, 2, 'handles a first query triggered inside moveend');
  fake.emit('render');
  query();
  assert.equal(fake.queries, 2, 'drops only once until the next moveend');
});

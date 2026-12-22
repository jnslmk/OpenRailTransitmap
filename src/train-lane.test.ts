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

test('unmatched vehicles require a nearby drawn route of their mode', () => {
  function project([lon, lat]: [number, number]) {
    const x = lon * 100;
    const y = lat * 100;
    return {
      x,
      y,
      equals: (p: { x: number; y: number }) => x === p.x && y === p.y,
      dist: (p: { x: number; y: number }) => Math.hypot(x - p.x, y - p.y),
    };
  }
  let latitude = 0.01;
  const map = {
    getZoom: () => 7,
    getLayer: (id: string) => id === 'route-regional',
    project,
    unproject: ([x, y]: [number, number]) => ({ toArray: () => [x / 100, y / 100] }),
    queryRenderedFeatures: () => [
      {
        geometry: {
          type: 'LineString',
          coordinates: [
            [-1, latitude],
            [1, latitude],
          ],
        },
        layer: { id: 'route-regional' },
        properties: {},
      },
    ],
  } as unknown as MapLibreMap;

  assert.deepEqual(trainLanePoint(map, [0, 0], 'regional'), [0, 0.01]);
  assert.equal(trainLanePoint(map, [0, 0], 'suburban'), undefined);
  latitude = 0.1; // Within 24 pixels, but over 10 km away at this scale.
  assert.equal(trainLanePoint(map, [0, 0], 'regional'), undefined);
});

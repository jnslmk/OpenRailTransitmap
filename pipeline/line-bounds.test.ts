import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineBounds, type RouteFeature } from './lib/line-bounds.ts';

test('line locations include disconnected parts and keep separate services apart', () => {
  const part = (line: string, geometry: RouteFeature['geometry']): RouteFeature => ({
    type: 'Feature',
    properties: { line },
    geometry,
  });
  const locations = lineBounds([
    part('A', {
      type: 'LineString',
      coordinates: [
        [10, 51],
        [11, 53],
      ],
    }),
    part('B', {
      type: 'LineString',
      coordinates: [
        [9, 51],
        [12, 52],
      ],
    }),
    part('A', {
      type: 'MultiLineString',
      coordinates: [
        [
          [9, 54],
          [10, 52],
        ],
        [
          [12, 51],
          [13, 50],
        ],
      ],
    }),
  ]);
  assert.deepEqual(locations, { A: [9, 50, 13, 54], B: [9, 51, 12, 52] });
});

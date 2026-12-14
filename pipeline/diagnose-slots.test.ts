import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from './diagnose-slots.ts';

const route = (line: string, coordinates: [number, number][], offset: number) => ({
  geometry: { type: 'LineString', coordinates },
  properties: { line, offset },
});

test('coorients reversed route pieces before comparing slots', () => {
  const result = diagnose([
    route(
      'a',
      [
        [0, 0],
        [1, 0],
      ],
      1,
    ),
    route(
      'a',
      [
        [2, 0],
        [1, 0],
      ],
      -1,
    ),
  ]);
  assert.equal(result.jumps.count, 0);
  assert.equal(result.fragmentation.components, 1);
});

test('measures slot jumps, ordering flips, large tapers and connected components', () => {
  const result = diagnose([
    route(
      'a',
      [
        [0, 0],
        [1, 0],
      ],
      -1,
    ),
    route(
      'b',
      [
        [0, 0],
        [1, 0],
      ],
      1,
    ),
    route(
      'a',
      [
        [1, 0],
        [2, 0],
      ],
      1,
    ),
    route(
      'b',
      [
        [1, 0],
        [2, 0],
      ],
      -1,
    ),
    route(
      'a',
      [
        [4, 0],
        [5, 0],
      ],
      0,
    ),
    {
      ...route(
        'c',
        [
          [10, 0],
          [11, 0],
        ],
        0,
      ),
      properties: { line: 'c', offset: 0, taper: 1, offsetUp: -2, offsetDown: 2 },
    },
    {
      ...route(
        'a',
        [
          [6, 0],
          [7, 0],
        ],
        0,
      ),
      properties: { line: 'a', offset: 0, taperFallback: 1 },
    },
  ]);
  assert.equal(result.jumps.count, 2);
  assert.equal(result.jumps.top[0].degree, 2);
  assert.equal(result.flips.count, 1);
  assert.equal(result.largeTapers.count, 1);
  assert.equal(result.fragmentation.top.find((f) => f.line === 'a')?.components, 2);
});

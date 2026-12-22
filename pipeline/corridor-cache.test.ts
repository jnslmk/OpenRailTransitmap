import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedCorridors } from './lib/corridor-cache.ts';
import { conflateCorridors } from './lib/corridor.ts';
import type { Coord } from './lib/track.ts';

test('corridors are reused for the same tracks only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corridors-'));
  let computed = 0;
  const run = (geom: Map<string, Coord[]>, cls: 'rail' | 'street' = 'rail') =>
    cachedCorridors(
      dir,
      new Map([
        ['a', ['1', '2']],
        ['b', ['2']],
      ]),
      geom,
      () => cls,
      (...args) => {
        computed++;
        return conflateCorridors(...args);
      },
    );
  const tracks = (lat: number) =>
    new Map<string, Coord[]>([
      [
        '1',
        [
          [10.1234567, lat],
          [10.0123, 52.01],
        ],
      ],
      [
        '2',
        [
          [10.0123, 52.01],
          [10.03, 52.02],
        ],
      ],
    ]);
  try {
    const first = run(tracks(52));
    assert.deepEqual(run(tracks(52)), first);
    assert.equal(computed, 1);
    run(tracks(52.0000001));
    assert.equal(computed, 2, 'a moved vertex is a different track');
    run(tracks(52), 'street');
    assert.equal(computed, 3, 'so is another class');

    for (const name of readdirSync(dir)) writeFileSync(join(dir, name), '{"geom":[');
    assert.deepEqual(run(tracks(52)), first, 'a damaged file is computed again');
    assert.equal(computed, 4);

    for (const lat of [51, 50, 49, 48]) run(tracks(lat));
    assert.equal(readdirSync(dir).length, 3, 'old results are dropped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { geometrySnapshot } from './geometry-snapshot.ts';

test('snapshot preserves untrimmed chains, signed slots and trim metadata in JSON', () => {
  const snapshot = geometrySnapshot(
    [
      {
        lineIds: ['a'],
        chains: [
          [
            [1, 2],
            [3, 4],
          ],
        ],
        slots: new Map([['a', -0.5]]),
      },
    ],
    {
      curves: [],
      trims: new Map([[0, new Map([[0, new Map([['a', { startM: 2, endM: 0 }]])]])]]),
      diagnostics: {
        tapered: 1,
        skippedAmbiguous: 0,
        skippedShort: 0,
        skippedSharp: 0,
        skippedCollision: 0,
        shortened: 0,
        occupiedLanding: 0,
      },
    },
  );
  const parsed = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  assert.deepEqual(parsed.segments[0].chains[0], [
    [1, 2],
    [3, 4],
  ]);
  assert.equal(parsed.segments[0].slots.a, -0.5);
  assert.equal(parsed.trims[0].chains[0].lines.a.startM, 2);
});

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

test('junction trace distinguishes a selected taper from rejected branch pairs', async () => {
  const { resolveTapers } = await import('./lib/taper.ts');
  const segments = [
    {
      lineIds: ['a'],
      chains: [
        [
          [0, 0],
          [0.002, 0],
        ],
      ] as [number, number][][],
      slots: new Map([['a', 0]]),
    },
    {
      lineIds: ['a'],
      chains: [
        [
          [0.002, 0],
          [0.004, 0],
        ],
      ] as [number, number][][],
      slots: new Map([['a', 1]]),
    },
    {
      lineIds: ['a'],
      chains: [
        [
          [0.002, 0],
          [0.002, 0.002],
        ],
      ] as [number, number][][],
      slots: new Map([['a', -1]]),
    },
  ];
  const decisions: import('./lib/taper.ts').JunctionDecision[] = [];
  const resolution = resolveTapers(segments, new Map([['a', 'regional']]), decisions);
  assert.equal(decisions.filter((d) => d.outcome === 'taper').length, 1);
  assert.equal(decisions.filter((d) => d.outcome === 'unselected').length, 2);
  const snapshot = geometrySnapshot(segments, resolution, decisions);
  const parsed = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
  assert.deepEqual(parsed.decisions, decisions);
});

test('snapshot diagnostic counts slot changes and reports their nearest location', async () => {
  const { diagnoseSnapshot } = await import('./diagnose-snapshot.ts');
  const point: [number, number] = [6.9133, 50.8828];
  const segments = [
    {
      lineIds: ['a'],
      chains: [[[6.91, 50.8828], point]] as [number, number][][],
      slots: new Map([['a', 0]]),
    },
    {
      lineIds: ['a'],
      chains: [[point, [6.92, 50.8828]]] as [number, number][][],
      slots: new Map([['a', 5]]),
    },
  ];
  const { resolveTapers } = await import('./lib/taper.ts');
  const decisions: import('./lib/taper.ts').JunctionDecision[] = [];
  const resolution = resolveTapers(segments, new Map([['a', 'regional']]), decisions);
  const report = diagnoseSnapshot(geometrySnapshot(segments, resolution, decisions));
  assert.equal(report.largeTapers, 1);
  assert.equal(report.places[0].largeTaper?.distanceM, 0);
});

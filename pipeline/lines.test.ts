import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseColour } from '../shared/lnvg.ts';
import {
  mergeOverlappingLines,
  normalizeRefKey,
  splitDistantRelations,
  type MergeableLine,
} from './lib/lines.ts';

test('distant unrelated relations split, while nearby and shared services remain connected', () => {
  const geom = new Map<string, [number, number][]>([
    [
      'a',
      [
        [10, 52],
        [10.1, 52],
      ],
    ],
    [
      'b',
      [
        [10.11, 52],
        [10.2, 52],
      ],
    ],
    [
      'c',
      [
        [13, 48],
        [13.1, 48],
      ],
    ],
  ]);
  const groups = splitDistantRelations(
    [
      { id: '1', wayIds: ['a'], stopIds: [] },
      { id: '2', wayIds: ['b'], stopIds: [] },
      { id: '3', wayIds: ['c'], stopIds: [] },
    ],
    geom,
  );
  assert.deepEqual(
    groups.map((g) => g.map((r) => r.id)),
    [['1', '2'], ['3']],
  );
});

test('tram threshold splits separate towns while branches in one town stay together', () => {
  const geom = new Map<string, [number, number][]>([
    [
      'lea',
      [
        [12.3, 51.3],
        [12.4, 51.3],
      ],
    ],
    [
      'lea-branch',
      [
        [12.31, 51.29],
        [12.39, 51.29],
      ],
    ],
    [
      'hal',
      [
        [11.95, 51.47],
        [12.05, 51.47],
      ],
    ],
  ]);
  const groups = splitDistantRelations(
    [
      { id: '10', wayIds: ['lea'], stopIds: [] },
      { id: '11', wayIds: ['lea-branch'], stopIds: [] },
      { id: '20', wayIds: ['hal'], stopIds: [] },
    ],
    geom,
    10_000,
  );
  assert.deepEqual(
    groups.map((g) => g.map((r) => r.id)),
    [['10', '11'], ['20']],
  );
});

function makeLine(overrides: Partial<MergeableLine> & { id: string; ref: string }): MergeableLine {
  return {
    name: overrides.ref,
    mode: 'regional',
    colour: '#014895',
    colourSource: 'fallback',
    operator: 'DB Regio',
    network: '',
    wayIds: [],
    stopIds: new Set(),
    relations: ['1'],
    ...overrides,
  };
}

test('normaliseColour rejects pure white and near-white invisible colours while keeping yellows', () => {
  assert.equal(normaliseColour('#ffffff'), null);
  assert.equal(normaliseColour('#FFF'), null);
  assert.equal(normaliseColour('white'), null);
  assert.equal(normaliseColour('#f2f2f2'), null);
  assert.equal(normaliseColour('#eeeeee'), null);

  assert.equal(normaliseColour('#fed060'), '#fed060');
  assert.equal(normaliseColour('#ffe496'), '#ffe496');
  assert.equal(normaliseColour('#ffff00'), '#ffff00');
  assert.equal(normaliseColour('#e30513'), '#e30513');
  assert.equal(normaliseColour('red'), '#e30513');
});

test('normalizeRefKey collapses whitespace and case', () => {
  assert.equal(normalizeRefKey('RE  7'), 're7');
  assert.equal(normalizeRefKey('RE7'), 're7');
  assert.equal(normalizeRefKey(' IC 62 '), 'ic62');
});

test('mergeOverlappingLines merges network-split variants sharing canonical ways and keeps disjoint regions separate', () => {
  const lines = new Map<string, MergeableLine>([
    [
      'regional|rvf|re 7',
      makeLine({
        id: 'regional|rvf|re 7',
        ref: 'RE 7',
        network: 'RVF',
        wayIds: ['w1', 'w2', 'w3', 'w4', 'w5'],
        stopIds: new Set(['s1', 's2']),
        relations: ['10'],
      }),
    ],
    [
      'regional|bwegt|re7',
      makeLine({
        id: 'regional|bwegt|re7',
        ref: 'RE7',
        network: 'bwegt',
        colour: '#e8720c',
        colourSource: 'osm',
        wayIds: ['w2', 'w3', 'w4', 'w6'],
        stopIds: new Set(['s2', 's3']),
        relations: ['11'],
      }),
    ],
    [
      'regional|vbb|re 7',
      makeLine({
        id: 'regional|vbb|re 7',
        ref: 'RE 7',
        network: 'VBB',
        wayIds: ['w90', 'w91', 'w92', 'w93'],
        stopIds: new Set(['s90', 's91']),
        relations: ['20'],
      }),
    ],
  ]);

  const merged = mergeOverlappingLines(lines);
  assert.equal(merged, 1);
  assert.equal(lines.size, 2);
  const rheintal = lines.get('regional|rvf|re 7')!;
  assert.ok(rheintal);
  assert.deepEqual(rheintal.wayIds.sort(), ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']);
  assert.deepEqual([...rheintal.stopIds].sort(), ['s1', 's2', 's3']);
  assert.equal(rheintal.colour, '#e8720c');
  assert.equal(rheintal.colourSource, 'osm');
  assert.ok(lines.has('regional|vbb|re 7'), 'disjoint VBB RE 7 must stay separate');
});

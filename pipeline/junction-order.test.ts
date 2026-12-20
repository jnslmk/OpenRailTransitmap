import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderJunctionLanes } from './lib/junction-order.ts';
import {
  resolveTapers,
  type EndRef,
  type JunctionDecision,
  type TaperSegment,
} from './lib/taper.ts';
import type { Mode } from '../shared/lnvg.ts';
import type { Coord } from './lib/track.ts';

const junction: Coord = [10, 52];
const a: Coord[] = [junction, [9.99, 52.01]];
const b: Coord[] = [junction, [9.99, 51.99]];
const c: Coord[] = [[10.01, 52], junction];
const parallel: Coord[] = [
  [10.1, 52],
  [10.2, 52],
];

const bundle = (lines: string[], ...chains: Coord[][]): TaperSegment => ({
  lineIds: lines,
  chains,
  slots: new Map(lines.map((line, i) => [line, i - (lines.length - 1) / 2])),
});
const end = (segIdx: number, atStart: boolean): EndRef => ({ segIdx, chainIdx: 0, atStart });
const join = (a: EndRef, b: EndRef, ...lines: string[]): JunctionDecision[] =>
  lines.map((lineId) => ({ a, b, lineId, kind: 'exact', degree: 2, outcome: 'taper' }));

test('uncrosses services through the fork without reordering either through group', () => {
  const segments = [
    bundle(['a', 'b', 'c', 'd'], a, parallel),
    bundle(['a', 'b', 'e', 'f'], b),
    bundle(['c', 'd', 'e', 'f'], c),
  ];
  const decisions = [
    ...join(end(0, true), end(1, true), 'a', 'b'),
    ...join(end(0, true), end(2, false), 'c', 'd'),
    ...join(end(1, true), end(2, false), 'e', 'f'),
  ];
  const ordered = orderJunctionLanes(segments, new Map(), decisions);
  const slots = (chain: Coord[]) => ordered.find((seg) => seg.chains.includes(chain))!.slots;
  const order = (chain: Coord[], first: string, last: string) =>
    Math.sign(slots(chain).get(last)! - slots(chain).get(first)!);
  assert.notEqual(order(a, 'a', 'b'), order(b, 'a', 'b'));
  assert.equal(order(a, 'c', 'd'), order(c, 'c', 'd'));
  assert.equal(order(b, 'e', 'f'), order(c, 'e', 'f'));
  assert.equal(slots(parallel), segments[0].slots);
  assert.deepEqual([...slots(a).values()].sort(), [...segments[0].slots.values()].sort());
});

test('keeps long-distance members together for the compact stripe', () => {
  const segments = [bundle(['a', 'ice', 'ic', 'ec', 'b'], a), bundle(['a', 'ice', 'b'], b)];
  const modes = new Map<string, Mode>(['ice', 'ic', 'ec'].map((id) => [id, 'longdistance']));
  const decisions = join(end(0, true), end(1, true), 'a', 'ice', 'b');
  const ordered = orderJunctionLanes(segments, modes, decisions);
  const slots = ordered.find((segment) => segment.chains.includes(a))!.slots;
  assert.equal(
    Math.max(...['ice', 'ic', 'ec'].map((id) => slots.get(id)!)) -
      Math.min(...['ice', 'ic', 'ec'].map((id) => slots.get(id)!)),
    2,
  );
});

test('keeps a direct single-lane join at a bend that cannot fit a taper', () => {
  const corner: Coord = [10.01, 52];
  const east: Coord[] = [junction, corner];
  const west: Coord[] = [junction, [9.99, 52]];
  const returnLeg: Coord[] = [corner, [10.005, 52.001]];
  const segments = [
    {
      ...bundle(['x', 'y'], east),
      slots: new Map([
        ['x', 0],
        ['y', 1],
      ]),
    },
    {
      ...bundle(['x', 'z', 'y'], west),
      slots: new Map([
        ['x', 0],
        ['z', 0.5],
        ['y', 1],
      ]),
    },
    bundle(['x'], returnLeg),
  ];
  const modes = new Map<string, Mode>(['x', 'y', 'z'].map((id) => [id, 'regional']));
  const baseline: JunctionDecision[] = [];
  resolveTapers(segments, modes, baseline);
  assert.ok(baseline.some((d) => d.lineId === 'x' && d.outcome === 'same-slot'));
  const refined = orderJunctionLanes(segments, modes, baseline);
  const updated: JunctionDecision[] = [];
  resolveTapers(refined, modes, updated);
  assert.ok(updated.some((d) => d.lineId === 'x' && d.outcome === 'same-slot'));
  assert.ok(!updated.some((d) => d.outcome === 'sharp'));
  assert.deepEqual(
    [...refined.find((segment) => segment.chains.includes(west))!.slots.values()],
    [1, 0.5, 0],
  );
});

/**
 * The taper approximates a slot change as a staircase of short constant-offset
 * sub-features rather than baking a diagonal into the coordinates, because
 * `line-offset` is constant along a feature and its rendered displacement is
 * zoom-dependent - see pipeline/lib/taper.ts.
 *
 * Run with `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Mode } from '../shared/lnvg.ts';
import { buildStopMarks } from './lib/stopmarks.ts';
import { metres } from './lib/track.ts';
import {
  slotOffset,
  taperLengthM,
  fitTaperLength,
  taperSteps,
  taperMinzoom,
  chainLengthM,
  trimEnd,
  splitByLength,
  buildTaper,
  dampTransientBumps,
  dampedSegmentFlags,
  resolveTapers,
  TAPER_STEPS,
  type Coord,
  type TaperSegment,
} from './lib/taper.ts';

test('damped flags match split and reordered output to the original bundle', () => {
  const trunk: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const branch: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const split: TaperSegment = {
    lineIds: ['b', 'a', 'x'],
    chains: [],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
      ['x', 1.5],
    ]),
  };
  assert.deepEqual(dampedSegmentFlags([trunk, branch], [split, trunk, branch]), [
    true,
    false,
    false,
  ]);
});

/** Metres, at Braunschweig's latitude, as a longitude/latitude delta. */
const M_LAT = 1 / 111320;
const M_LON = M_LAT / Math.cos((52.26 * Math.PI) / 180);

/** A straight chain running east from (x, y) for `len` metres. */
function eastward(x: number, y: number, len: number): Coord[] {
  return [
    [x, y],
    [x + len * M_LON, y],
  ];
}

test('rejects a taper containing a reversal', () => {
  const up: Coord[] = [
    [10, 52.26],
    [10 + 100 * M_LON, 52.26],
    [10 + 80 * M_LON, 52.26],
  ];
  const down: Coord[] = [
    [10 + 80 * M_LON, 52.26],
    [10 - 100 * M_LON, 52.26],
  ];
  assert.equal(buildTaper(up, down, 0, 1, 100), null);
});

function segment(lineIds: string[], chain: Coord[], slots: [string, number][]): TaperSegment {
  return { lineIds, chains: [chain], slots: new Map(slots) };
}

test('reports sharp taper paths separately from short chains', () => {
  const junction: Coord = [10.52, 52.26];
  const before: Coord[] = [[junction[0] - 200 * M_LON, junction[1]], junction];
  const after: Coord[] = [junction, [junction[0] - 200 * M_LON, junction[1]]];
  const result = resolveTapers(
    [segment(['a'], before, [['a', 0]]), segment(['a'], after, [['a', 1]])],
    new Map([['a', 'regional']]),
  );
  assert.ok(result.diagnostics.skippedSharp > 0);
  assert.equal(result.diagnostics.skippedShort, 0);
});

test('balances a large slot shift across a very short intermediate chain', () => {
  const left = eastward(10.52, 52.26, 400);
  const middle = eastward(left[1][0], left[1][1], 6);
  const right = eastward(middle[1][0], middle[1][1], 400);
  const result = dampTransientBumps(
    [
      segment(['a', 'left'], left, [
        ['a', 0],
        ['left', 1],
      ]),
      segment(['a'], middle, [['a', 0]]),
      segment(['a', 'right'], right, [
        ['a', 9],
        ['right', 10],
      ]),
    ],
    new Map([['a', 'regional']]),
  );
  assert.equal(result.segments.find((s) => s.chains[0] === middle)?.slots.get('a'), 4.5);
});

test('slotOffset spaces a bundle one pitch apart, whatever its size', () => {
  for (let n = 1; n <= 12; n++) {
    const offsets = Array.from({ length: n }, (_, i) => slotOffset(i, n));
    for (let i = 1; i < n; i++) {
      assert.equal(offsets[i] - offsets[i - 1], 1, `n=${n} i=${i}`);
    }
  }
});

test('slotOffset is closed under negation, so a flipped stretch lands on itself', () => {
  // The invariant the whole lattice exists for. `line-offset` is signed
  // relative to a feature's direction of travel and chainWays orients each
  // segment independently, so the same physical band is +s in one stretch and
  // -s in the next. Negating the set has to give the set back, or a corridor
  // stitched both ways steps sideways at the seam and a station mark laid
  // across it spans the wrong number of bands.
  for (let n = 1; n <= 12; n++) {
    const offsets = Array.from({ length: n }, (_, i) => slotOffset(i, n));
    // `o === 0 ? 0 : -o` because negating zero gives -0, which deepEqual
    // treats as a different value from 0.
    const mirrored = offsets.map((o) => (o === 0 ? 0 : -o)).sort((a, b) => a - b);
    assert.deepEqual(
      mirrored,
      [...offsets].sort((a, b) => a - b),
      `n=${n}`,
    );
  }
});

test('slotOffset centres every bundle on the true alignment', () => {
  for (let n = 1; n <= 12; n++) {
    const offsets = Array.from({ length: n }, (_, i) => slotOffset(i, n));
    const mean = offsets.reduce((a, b) => a + b, 0) / n;
    assert.equal(mean, 0, `n=${n}`);
  }
});

test('slotOffset puts an even-sized bundle on half pitches, an odd one on whole', () => {
  // Not a defect to be flattened onto whole numbers: an even bundle has no
  // whole-pitch slot at its centre, and rounding it onto one is what breaks
  // the negation invariant above.
  for (const n of [2, 4, 6]) {
    for (let i = 0; i < n; i++) {
      assert.ok(!Number.isInteger(slotOffset(i, n)), `n=${n} i=${i}`);
    }
  }
  for (const n of [1, 3, 5]) {
    for (let i = 0; i < n; i++) {
      assert.ok(Number.isInteger(slotOffset(i, n)), `n=${n} i=${i}`);
    }
  }
});

test('taperLengthM is 80m for tram and 220m for everything else', () => {
  assert.equal(taperLengthM('tram'), 80);
  for (const mode of ['subway', 'suburban', 'regional', 'longdistance'] as const) {
    assert.equal(taperLengthM(mode), 220);
  }
});

test('taperLengthM lengthens the ramp in proportion to the move', () => {
  // Slots are compacted per segment, so a line whose inboard neighbours leave
  // together moves several bands at one junction. Ramping that over the same
  // ground as a one-band move is what makes a staircase read as a step.
  assert.equal(taperLengthM('regional', 2), 440);
  assert.equal(taperLengthM('tram', 2), 160);
});

test('taperLengthM never asks for less than a one-pitch ramp', () => {
  // A parity slide is half a pitch - the smallest move there is, and the one
  // that most wants a gentle ramp rather than a proportionally tiny one.
  assert.equal(taperLengthM('regional', 0.5), 220);
  assert.equal(taperLengthM('regional', 0), 220);
});

test('taperLengthM caps the ramp so a wide move cannot reach the next junction', () => {
  assert.equal(taperLengthM('regional', 3), 660);
  assert.equal(taperLengthM('regional', 9), 660);
  assert.equal(taperLengthM('tram', 9), 240);
});

test('taperLengthM reads the size of the move, not its direction', () => {
  assert.equal(taperLengthM('regional', -2), taperLengthM('regional', 2));
});

test('fitTaperLength gives the full ramp when both chains can afford it', () => {
  assert.equal(fitTaperLength(500, 500, 80), 80);
});

test('fitTaperLength shortens the ramp to what the shorter chain can spare', () => {
  // 0.4 of the shorter chain per end, so 0.8 of it in total.
  assert.equal(fitTaperLength(50, 500, 80), 40);
  assert.equal(fitTaperLength(500, 50, 80), 40);
});

test('fitTaperLength leaves the majority of the shortest chain untapered', () => {
  // The invariant that makes a trim collision impossible: a chain tapered at
  // both ends still keeps a fifth of itself drawn at its own slot.
  for (const len of [20, 50, 137, 400]) {
    const fitted = fitTaperLength(len, len, 80);
    assert.ok(fitted <= 0.8 * len, `len=${len} fitted=${fitted}`);
  }
});

test('fitTaperLength refuses a ramp too short to see', () => {
  // Under MIN_TAPER_M (4 m), there is nothing left to trim on the parent chain.
  assert.equal(fitTaperLength(3, 500, 80), 0);
  assert.equal(fitTaperLength(4, 500, 80), 0);
  assert.ok(fitTaperLength(6, 500, 80) > 0);
});

test('fitTaperLength never returns more than was asked for', () => {
  assert.equal(fitTaperLength(5000, 5000, 40), 40);
});

test('taperSteps holds the step size rather than the step count', () => {
  // The count grows so no riser exceeds 0.25 of a pitch until the cap of 16.
  for (const delta of [0.5, 1, 2, 3, 4, 6, 12]) {
    const n = taperSteps(delta);
    assert.ok(n >= TAPER_STEPS, `delta=${delta} steps=${n}`);
    assert.ok(n <= 16, `delta=${delta} steps=${n}`);
    if (n < 16) assert.ok(Math.abs(delta) / n <= 0.25 + 1e-9, `delta=${delta} steps=${n}`);
  }
});

test('taperSteps keeps every riser wider than the occupied-slot nudge', () => {
  // buildTaper nudges a step 0.08 of a pitch along the ramp to clear an
  // occupied slot, and relies on that being smaller than one riser to keep
  // the staircase monotonic. Only a move wider than a pitch is ever nudged.
  for (let delta = 1; delta <= 20; delta += 0.5) {
    assert.ok(delta / taperSteps(delta) > 0.08, `delta=${delta}`);
  }
});

test('taperMinzoom brings tapers in as bundles fan out from z8+', () => {
  // 80 m rail tapers ship from z8 (when bundles visibly spread); 40 m tram
  // tapers ship one zoom later at z9.
  assert.equal(taperMinzoom(40), 9);
  assert.equal(taperMinzoom(80), 8);
});

test('taperMinzoom is monotonically stricter for a shorter taper', () => {
  // A shorter taper is sub-pixel for longer (down to a lower zoom), so it
  // needs a higher minzoom before it is worth drawing.
  assert.ok(taperMinzoom(40) > taperMinzoom(80));
});

test('chainLengthM sums a straight chain', () => {
  assert.ok(Math.abs(chainLengthM(eastward(10.52, 52.26, 500)) - 500) < 0.5);
});

test('trimEnd cuts the requested length off the start', () => {
  const chain = eastward(10.52, 52.26, 500);
  const trim = trimEnd(chain, 120, true)!;
  assert.ok(Math.abs(chainLengthM(trim.cut) - 120) < 0.5);
  assert.ok(Math.abs(chainLengthM(trim.kept) - 380) < 0.5);
  // cut runs from the original start...
  assert.deepEqual(trim.cut[0], chain[0]);
  // ...to where kept picks up.
  assert.deepEqual(trim.cut[trim.cut.length - 1], trim.kept[0]);
});

test('trimEnd cuts the requested length off the end', () => {
  const chain = eastward(10.52, 52.26, 500);
  const trim = trimEnd(chain, 120, false)!;
  assert.ok(Math.abs(chainLengthM(trim.cut) - 120) < 0.5);
  assert.ok(Math.abs(chainLengthM(trim.kept) - 380) < 0.5);
  // cut runs up to the original end...
  assert.deepEqual(trim.cut[trim.cut.length - 1], chain[chain.length - 1]);
  // ...starting where kept leaves off.
  assert.deepEqual(trim.cut[0], trim.kept[trim.kept.length - 1]);
});

test('trimEnd refuses a chain shorter than the cut', () => {
  const chain = eastward(10.52, 52.26, 50);
  assert.equal(trimEnd(chain, 120, true), null);
  assert.equal(trimEnd(chain, 120, false), null);
});

test('trimEnd refuses a degenerate chain', () => {
  assert.equal(trimEnd([[10.52, 52.26]], 10, true), null);
  assert.equal(trimEnd([], 10, true), null);
});

test('splitByLength returns the requested number of roughly equal pieces', () => {
  const path = eastward(10.52, 52.26, 200);
  const pieces = splitByLength(path, 5);
  assert.equal(pieces.length, 5);
  for (const piece of pieces) {
    assert.ok(Math.abs(chainLengthM(piece) - 40) < 0.5);
  }
});

test('splitByLength keeps consecutive pieces touching', () => {
  const path = eastward(10.52, 52.26, 200);
  const pieces = splitByLength(path, 5);
  for (let k = 1; k < pieces.length; k++) {
    assert.deepEqual(pieces[k - 1][pieces[k - 1].length - 1], pieces[k][0]);
  }
});

test('splitByLength subdivides a path with far fewer vertices than parts', () => {
  // Two-point straight chains are the common case at a junction: the whole
  // taper length is one segment on each side.
  const pieces = splitByLength(eastward(10.52, 52.26, 80), 5);
  assert.equal(pieces.length, 5);
});

test('buildTaper steps the offset from upstream to downstream', () => {
  // upChain ends at the junction, downChain starts there - as chainWays would
  // hand back a segment on each side of a bundle-membership change.
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, -1, 2, 80)!;
  assert.equal(steps.length, TAPER_STEPS);
  // Monotonic from just above -1 towards just below 2.
  for (let k = 1; k < steps.length; k++) assert.ok(steps[k].offset > steps[k - 1].offset);
  assert.ok(steps[0].offset > -1 && steps[0].offset < 2);
  assert.ok(steps[steps.length - 1].offset > -1 && steps[steps.length - 1].offset < 2);
});

test('buildTaper geometry is continuous through the junction', () => {
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, 0, 1, 80)!;
  for (let k = 1; k < steps.length; k++) {
    assert.deepEqual(steps[k - 1].coords[steps[k - 1].coords.length - 1], steps[k].coords[0]);
  }
  // The staircase starts near the up chain and ends near the down chain,
  // spanning the trimmed L metres either side of the junction.
  const junction = upChain[upChain.length - 1];
  const firstPoint = steps[0].coords[0];
  const lastPoint = steps[steps.length - 1].coords[steps[steps.length - 1].coords.length - 1];
  assert.ok(Math.abs(chainLengthM([firstPoint, junction]) - 40) < 0.5);
  assert.ok(Math.abs(chainLengthM([junction, lastPoint]) - 40) < 0.5);
});

test('buildTaper skips when a chain is shorter than L', () => {
  const short = eastward(10.52, 52.26, 30);
  const long = eastward(10.52 + 30 * M_LON, 52.26, 200);
  assert.equal(buildTaper(short, long, 0, 1, 80), null);
  assert.equal(buildTaper(long, short, 0, 1, 80), null);
});

test('buildTaper ramps a short chain at a fitted length instead of skipping it', () => {
  // The pair above, put through fitTaperLength first: a chain too short for
  // the full 80 m still gets a ramp, which is the point - a skipped ramp is
  // the sideways jump this module exists to remove.
  const short = eastward(10.52, 52.26, 30);
  const long = eastward(10.52 + 30 * M_LON, 52.26, 200);
  const fitted = fitTaperLength(chainLengthM(short), chainLengthM(long), 80);
  assert.ok(fitted > 0 && fitted < 80);
  const steps = buildTaper(short, long, 0, 1, fitted)!;
  assert.ok(steps);
  // ...and it spends only its fitted half of the short chain.
  const junction = short[short.length - 1];
  const firstPoint = steps[0].coords[0];
  assert.ok(chainLengthM([firstPoint, junction]) < 0.4 * chainLengthM(short) + 0.5);
});

test('buildTaper is a no-op in effect when slots already match', () => {
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, 1, 1, 80)!;
  for (const step of steps) assert.equal(step.offset, 1);
});

test('buildTaper nudges a step off an integer slot on an even delta', () => {
  // The case that was broken: TAPER_STEPS=3, delta=2 (even) puts the middle
  // step (k=1) exactly at slotUp + delta/2 = an integer strictly between
  // slotUp and slotDown - the same lattice an unrelated line could rest on.
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, 0, 2, 80, 3)!;
  assert.equal(steps.length, 3);
  for (const step of steps)
    assert.ok(!Number.isInteger(step.offset), `offset ${step.offset} is an integer`);
  // Still monotonic and still bounded by the endpoints.
  for (let k = 1; k < steps.length; k++) assert.ok(steps[k].offset > steps[k - 1].offset);
  assert.ok(steps[0].offset > 0 && steps[steps.length - 1].offset < 2);
});

test('buildTaper nudge does not touch an odd-delta ramp', () => {
  // Odd delta never lands a step exactly on an integer with an odd step
  // count in the first place, so nothing here should be nudged away from
  // the plain midpoint formula.
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, 0, 3, 80, 3)!;
  const expected = [0 + 3 * (0.5 / 3), 0 + 3 * (1.5 / 3), 0 + 3 * (2.5 / 3)];
  steps.forEach((step, k) => assert.equal(step.offset, expected[k]));
});

test('buildTaper nudge keeps the ramp monotonic across a run of even deltas', () => {
  // A wider bundle jump with more steps, so several steps could in principle
  // land on an integer at once - the nudge must still keep every step in
  // strictly increasing order.
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, -4, 6, 80, 5)!;
  for (const step of steps)
    assert.ok(!Number.isInteger(step.offset), `offset ${step.offset} is an integer`);
  for (let k = 1; k < steps.length; k++) assert.ok(steps[k].offset > steps[k - 1].offset);
  assert.ok(steps[0].offset > -4 && steps[steps.length - 1].offset < 6);
});

test('buildTaper never nudges onto slotUp or slotDown themselves', () => {
  // The endpoints are owned by the trimmed parent features, not by any step,
  // and must stay exact - the nudge must never manufacture a step sitting
  // exactly on slotUp or slotDown either.
  const upChain = eastward(10.52, 52.26, 200);
  const downChain = eastward(10.52 + 200 * M_LON, 52.26, 200);
  const steps = buildTaper(upChain, downChain, 0, 2, 80, 3)!;
  for (const step of steps) {
    assert.notEqual(step.offset, 0);
    assert.notEqual(step.offset, 2);
  }
});

test('resolveTapers pairs a line through a busy junction despite an unrelated branch', () => {
  const before = eastward(10.52, 52.26, 200);
  const junction = before[before.length - 1];
  const after = eastward(junction[0], junction[1], 200);
  const branch: Coord[] = [junction, [junction[0], junction[1] + 200 * M_LAT]];
  const result = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main', 'other'], after, [
        ['main', 0.5],
        ['other', -0.5],
      ]),
      segment(['branch'], branch, [['branch', 0]]),
    ],
    new Map([
      ['main', 'regional'],
      ['other', 'regional'],
      ['branch', 'tram'],
    ]),
  );

  assert.equal(result.staircases.length, TAPER_STEPS);
  assert.ok(result.staircases.every(({ lineId }) => lineId === 'main'));
  const trim0 = result.trims.get(0)?.get(0)?.get('main');
  const trim1 = result.trims.get(1)?.get(0)?.get('main');
  assert.ok(trim0 && trim0.startM === 0 && Math.abs(trim0.endM - 80) < 0.01);
  assert.ok(trim1 && Math.abs(trim1.startM - 80) < 0.01 && trim1.endM === 0);
  assert.equal(trim0.endMinzoom, result.curves[0].minzoom);
  assert.equal(trim1.startMinzoom, result.curves[0].minzoom);
  assert.deepEqual(result.diagnostics, {
    tapered: 1,
    skippedAmbiguous: 0,
    skippedShort: 0,
    skippedSharp: 0,
    skippedCollision: 0,
    shortened: 1,
    occupiedLanding: 0,
  });
});

test('resolveTapers pairs the straight-through trunk at a 3-way T-junction and skips symmetric forks', () => {
  const before = eastward(10.52, 52.26, 200);
  const junction = before[before.length - 1];
  const east = eastward(junction[0], junction[1], 200);
  const north: Coord[] = [junction, [junction[0], junction[1] + 200 * M_LAT]];

  // Straight-through eastbound trunk + orthogonal north branch -> the trunk
  // tapers and the third leg joins it instead of ending in a cap.
  const through = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main'], east, [['main', 1]]),
      segment(['main'], north, [['main', -1]]),
    ],
    new Map([['main', 'regional']]),
  );
  assert.equal(through.diagnostics.tapered, 2);
  assert.equal(through.diagnostics.skippedAmbiguous, 0);
  assert.equal(through.staircases.length, 2 * TAPER_STEPS);
  assert.equal(through.curves.length, 2);
  assert.deepEqual(
    through.curves.map(({ up, down }) => [up, down]),
    [
      [0, 1],
      [0, -1],
    ],
  );

  // Symmetric 120-degree Y-fork has no dominant straight-through pair -> ambiguous.
  const ne: Coord[] = [junction, [junction[0] + 100 * M_LON, junction[1] + 173 * M_LAT]];
  const se: Coord[] = [junction, [junction[0] + 100 * M_LON, junction[1] - 173 * M_LAT]];
  const symmetric = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main'], ne, [['main', 1]]),
      segment(['main'], se, [['main', -1]]),
    ],
    new Map([['main', 'regional']]),
  );
  assert.equal(symmetric.staircases.length, 0);
  assert.equal(symmetric.diagnostics.skippedAmbiguous, 1);

  const oneSided = resolveTapers(
    [segment(['ending'], before, [['ending', 0]]), segment(['starting'], east, [['starting', 0]])],
    new Map([
      ['ending', 'regional'],
      ['starting', 'regional'],
    ]),
  );
  assert.equal(oneSided.staircases.length, 0);
  assert.deepEqual(oneSided.diagnostics, {
    tapered: 0,
    skippedAmbiguous: 0,
    skippedShort: 0,
    skippedSharp: 0,
    skippedCollision: 0,
    shortened: 0,
    occupiedLanding: 0,
  });
});

test('resolveTapers curves a third leg of one line off the trunk, from where the trunk ends', () => {
  const before = eastward(10.52, 52.26, 600);
  const junction = before[before.length - 1];
  const east = eastward(junction[0], junction[1], 600);
  // Leaves 30 degrees off the straight way on.
  const branch: Coord[] = [junction, [junction[0] + 520 * M_LON, junction[1] + 300 * M_LAT]];
  const result = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main'], east, [['main', 0]]),
      segment(['main'], branch, [['main', 4]]),
    ],
    new Map([['main', 'regional']]),
  );

  assert.equal(
    result.curves.length,
    1,
    'the through pair keeps its slot, so only the branch moves',
  );
  const [curve] = result.curves;
  assert.deepEqual([curve.up, curve.down], [0, 4]);
  assert.deepEqual(curve.path[curve.path.length - 1][1] > junction[1], true);
  assert.equal(result.trims.get(0), undefined, 'nothing to join on a trunk that was not trimmed');
  assert.ok((result.trims.get(2)?.get(0)?.get('main')?.startM ?? 0) > 100);
});

test('resolveTapers attaches a third leg even when it turns sharper than 60 degrees', () => {
  const junction: Coord = [10.52, 52.26];
  const before: Coord[] = [[junction[0], junction[1] - 400 * M_LAT], junction];
  const after: Coord[] = [junction, [junction[0], junction[1] + 400 * M_LAT]];
  // Nearly a right-angle branch off the northbound trunk (~74 degree turn).
  const branch: Coord[] = [junction, [junction[0] - 300 * M_LON, junction[1] + 86 * M_LAT]];
  const result = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main'], after, [['main', 1]]),
      segment(['main'], branch, [['main', 3]]),
    ],
    new Map([['main', 'regional']]),
  );
  assert.equal(result.curves.length, 2);
  const [through, leg] = result.curves;
  assert.deepEqual([through.up, through.down], [0, 1]);
  assert.deepEqual([leg.up, leg.down], [0, 3]);
  assert.deepEqual(leg.path[0], through.path[0]);
});

test('resolveTapers starts a branch where the through curve left the trunk', () => {
  const before = eastward(10.52, 52.26, 600);
  const junction = before[before.length - 1];
  const east = eastward(junction[0], junction[1], 600);
  const branch: Coord[] = [junction, [junction[0] + 520 * M_LON, junction[1] + 300 * M_LAT]];
  const result = resolveTapers(
    [
      segment(['main'], before, [['main', 0]]),
      segment(['main'], east, [['main', 1]]),
      segment(['main'], branch, [['main', 4]]),
    ],
    new Map([['main', 'regional']]),
  );

  assert.equal(result.curves.length, 2);
  const [through, leg] = result.curves;
  assert.deepEqual(leg.path[0], through.path[0]);
  // The trunk is trimmed once, however many curves start at the cut.
  const trunk = result.trims.get(0)?.get(0)?.get('main');
  assert.ok(Math.abs((trunk?.endM ?? 0) - metres(through.path[0], junction)) < 0.1);
});

test('resolveTapers reverses chains and slot signs, but skips a canonical no-op', () => {
  const junction: Coord = [10.52, 52.26];
  const east = eastward(junction[0], junction[1], 200);
  const west: Coord[] = [junction, [junction[0] - 200 * M_LON, junction[1]]];
  const reversed = resolveTapers(
    [segment(['main'], east, [['main', 1]]), segment(['main'], west, [['main', 0]])],
    new Map([['main', 'regional']]),
  );

  assert.equal(reversed.diagnostics.tapered, 1);
  assert.ok(reversed.staircases[0].step.offset > -1);
  assert.ok(reversed.staircases.at(-1)!.step.offset < 0);
  const rev0 = reversed.trims.get(0)?.get(0)?.get('main');
  const rev1 = reversed.trims.get(1)?.get(0)?.get('main');
  assert.ok(rev0 && Math.abs(rev0.startM - 80) < 0.01 && rev0.endM === 0);
  assert.ok(rev1 && Math.abs(rev1.startM - 80) < 0.01 && rev1.endM === 0);

  const noOp = resolveTapers(
    [segment(['main'], east, [['main', 1]]), segment(['main'], west, [['main', -1]])],
    new Map([['main', 'regional']]),
  );
  assert.equal(noOp.staircases.length, 0);
  assert.equal(noOp.trims.size, 0);
  assert.equal(noOp.diagnostics.tapered, 0);
});

test('resolveTapers fits a short ramp and reports the shortened geometry', () => {
  const before = eastward(10.52, 52.26, 30);
  const junction = before[before.length - 1];
  const after = eastward(junction[0], junction[1], 30);
  const result = resolveTapers(
    [segment(['main'], before, [['main', 0]]), segment(['main'], after, [['main', 1]])],
    new Map([['main', 'regional']]),
  );

  assert.equal(result.staircases.length, TAPER_STEPS);
  assert.equal(result.diagnostics.shortened, 1);
  assert.equal(result.diagnostics.skippedShort, 0);
  const beforeTrim = result.trims.get(0)?.get(0)?.get('main');
  const afterTrim = result.trims.get(1)?.get(0)?.get('main');
  assert.ok(Math.abs(beforeTrim!.endM - 12) < 0.01);
  assert.ok(Math.abs(afterTrim!.startM - 12) < 0.01);
  const first = result.staircases[0].step.coords[0];
  const lastStep = result.staircases.at(-1)!.step.coords;
  const last = lastStep[lastStep.length - 1];
  assert.ok(Math.abs(chainLengthM([first, junction]) - 12) < 0.1);
  assert.ok(Math.abs(chainLengthM([junction, last]) - 12) < 0.1);
});

test('resolveTapers keeps two end tapers within one chain and leaves another pair unaffected', () => {
  const left = eastward(10.52, 52.26, 200);
  const central = eastward(left.at(-1)![0], left.at(-1)![1], 100);
  const right = eastward(central.at(-1)![0], central.at(-1)![1], 200);
  const otherBefore = eastward(10.52, 53.26, 200);
  const otherAfter = eastward(otherBefore.at(-1)![0], otherBefore.at(-1)![1], 200);
  const result = resolveTapers(
    [
      segment(['main'], left, [['main', 0]]),
      segment(['main'], central, [['main', 1]]),
      segment(['main'], right, [['main', 0]]),
      segment(['other'], otherBefore, [['other', 0]]),
      segment(['other'], otherAfter, [['other', 1]]),
    ],
    new Map([
      ['main', 'regional'],
      ['other', 'regional'],
    ]),
  );

  const centralTrim = result.trims.get(1)?.get(0)?.get('main');
  assert.ok(centralTrim);
  assert.ok(Math.abs(centralTrim.startM - 40) < 0.01);
  assert.ok(Math.abs(centralTrim.endM - 40) < 0.01);
  assert.ok(centralTrim.startM + centralTrim.endM <= 0.8 * chainLengthM(central) + 1e-9);
  assert.equal(result.diagnostics.tapered, 3);
  assert.equal(result.diagnostics.skippedCollision, 0);
  assert.equal(result.staircases.filter(({ lineId }) => lineId === 'other').length, TAPER_STEPS);
  const other0 = result.trims.get(3)?.get(0)?.get('other');
  const other1 = result.trims.get(4)?.get(0)?.get('other');
  assert.ok(
    other0 && other0.startM === 0 && Math.abs(other0.endM - 0.4 * chainLengthM(otherBefore)) < 0.01,
  );
  assert.ok(
    other1 && Math.abs(other1.startM - 0.4 * chainLengthM(otherBefore)) < 0.01 && other1.endM === 0,
  );
});

test('resolveTapers bridges a collapsed-track split where the same line continues ~16m away', () => {
  const north = eastward(10.52, 52.26, 300);
  const gapStart = north[north.length - 1];
  // 16m lateral/longitudinal offset between collapsed parallel tracks:
  const south = eastward(gapStart[0] + 10 * M_LON, gapStart[1] + 12 * M_LAT, 300);
  const result = resolveTapers(
    [segment(['re2'], north, [['re2', 4.5]]), segment(['re2'], south, [['re2', -0.5]])],
    new Map([['re2', 'regional']]),
  );
  assert.equal(result.diagnostics.tapered, 1);
  assert.equal(result.curves.length, 1);
  assert.equal(result.curves[0].up, 4.5);
  assert.equal(result.curves[0].down, -0.5);
});

test('resolveTapers bridges wide heavy-rail station throats (~85m) but does not false-bridge distant tram tracks', () => {
  const approach = eastward(10.52, 52.26, 300);
  const end = approach[approach.length - 1];
  const throat = eastward(end[0] + 60 * M_LON, end[1] + 60 * M_LAT, 300); // ~85m

  const rail = resolveTapers(
    [segment(['ice1'], approach, [['ice1', 2]]), segment(['ice1'], throat, [['ice1', -1]])],
    new Map([['ice1', 'longdistance']]),
  );
  assert.equal(rail.diagnostics.tapered, 1);
  assert.equal(rail.curves.length, 1);

  const tram = resolveTapers(
    [segment(['t1'], approach, [['t1', 1]]), segment(['t1'], throat, [['t1', 0]])],
    new Map([['t1', 'tram']]),
  );
  assert.equal(tram.diagnostics.tapered, 0);
});

test('resolveTapers emits a zero-trim direct bridge when a collapsed-track split hits a very short stub', () => {
  const stub = eastward(10.52, 52.26, 3); // < MIN_TAPER_M, cannot be trimmed
  const stubEnd = stub[stub.length - 1];
  const next = eastward(stubEnd[0] + 15 * M_LON, stubEnd[1] + 8 * M_LAT, 300);
  const result = resolveTapers(
    [segment(['s4'], stub, [['s4', 1]]), segment(['s4'], next, [['s4', -1]])],
    new Map([['s4', 'suburban']]),
  );
  assert.equal(result.diagnostics.tapered, 1);
  assert.equal(result.diagnostics.skippedShort, 0);
  assert.equal(result.curves.length, 1);
  assert.deepEqual(result.trims.get(0)?.get(0)?.get('s4'), { startM: 0, endM: 0 });
});

test('resolveTapers does not bridge opposing U-turn parallel tracks', () => {
  const a = eastward(10.52, 52.26, 300);
  const aEnd = a[a.length - 1];
  // Parallel track 20m north running in the same eastbound direction -> their
  // ends at the east side both point west (throughScore = -1, not a continuation).
  const b = eastward(10.52, 52.26 + 20 * M_LAT, 300);
  assert.ok(Math.abs(b[b.length - 1][0] - aEnd[0]) < 1e-6);
  const result = resolveTapers(
    [segment(['re1'], a, [['re1', 0]]), segment(['re1'], b, [['re1', 1]])],
    new Map([['re1', 'regional']]),
  );
  assert.equal(result.diagnostics.tapered, 0);
});

test('resolveTapers bridges a collapsed-track split between two chains in the same bundle segment', () => {
  const c1 = eastward(10.52, 52.26, 300);
  const end = c1[c1.length - 1];
  const c2 = eastward(end[0] + 15 * M_LON, end[1] + 10 * M_LAT, 300);
  const sameSeg: TaperSegment = {
    lineIds: ['re2'],
    chains: [c1, c2],
    slots: new Map([['re2', 0]]),
  };
  const result = resolveTapers([sameSeg], new Map([['re2', 'regional']]));
  assert.equal(result.diagnostics.tapered, 1);
  assert.equal(result.curves.length, 1);
});

test('dampTransientBumps keeps trunk slots steady across a short A -> A+x -> A bump', () => {
  const north = eastward(10.52, 52.26, 400);
  const bump = eastward(north.at(-1)![0], north.at(-1)![1], 60);
  const south = eastward(bump.at(-1)![0], bump.at(-1)![1], 400);
  const trunk: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [north, south],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const mid: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [bump],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const modes = new Map<string, Mode>([
    ['a', 'longdistance'],
    ['b', 'longdistance'],
    ['x', 'suburban'],
  ]);
  const { segments, damped } = dampTransientBumps([trunk, mid], modes);
  assert.equal(damped, 1);
  const dampedMid = segments.find((s) => s.lineIds.length === 3)!;
  assert.equal(dampedMid.slots.get('a'), -0.5);
  assert.equal(dampedMid.slots.get('b'), 0.5);
  assert.equal(dampedMid.slots.get('x'), 1.5);
  const tapers = resolveTapers(segments, modes);
  assert.equal(tapers.diagnostics.tapered, 0);
});

test('split output retains the right damped status for each chain', () => {
  const north = eastward(10.52, 52.26, 400);
  const bump = eastward(north.at(-1)![0], north.at(-1)![1], 60);
  const south = eastward(bump.at(-1)![0], bump.at(-1)![1], 400);
  const trunk: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [north, south],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const branch: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [bump, eastward(10.54, 52.26, 400)],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const modes = new Map<string, Mode>([
    ['a', 'longdistance'],
    ['b', 'longdistance'],
    ['x', 'suburban'],
  ]);
  const result = dampTransientBumps([trunk, branch], modes);
  assert.equal(result.damped, 1);
  assert.equal(result.segments.length, 3);
  assert.deepEqual(dampedSegmentFlags([trunk, branch], result.segments), [false, true, false]);
});

test('dampTransientBumps keeps continuing slots steady across a short A -> A-x -> A dip', () => {
  const north = eastward(10.52, 52.26, 400);
  const dip = eastward(north.at(-1)![0], north.at(-1)![1], 80);
  const south = eastward(dip.at(-1)![0], dip.at(-1)![1], 400);
  const trunk: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [north, south],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const mid: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [dip],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const modes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['x', 'regional'],
  ]);
  const { segments, damped } = dampTransientBumps([trunk, mid], modes);
  assert.equal(damped, 1);
  const dampedMid = segments.find((s) => s.lineIds.length === 2)!;
  assert.equal(dampedMid.slots.get('a'), -1);
  assert.equal(dampedMid.slots.get('b'), 0);
  const tapers = resolveTapers(segments, modes);
  assert.equal(tapers.curves.filter((c) => c.lineId !== 'x').length, 0);
});

test('dampTransientBumps leaves stretches longer than the cap untouched', () => {
  const north = eastward(10.52, 52.26, 400);
  const longRail = eastward(north.at(-1)![0], north.at(-1)![1], 200);
  const south = eastward(longRail.at(-1)![0], longRail.at(-1)![1], 400);
  const trunk: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [north, south],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const mid: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [longRail],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const railModes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['x', 'regional'],
  ]);
  assert.equal(dampTransientBumps([trunk, mid], railModes).damped, 0);

  const tramMid: TaperSegment = {
    ...mid,
    chains: [eastward(north.at(-1)![0], north.at(-1)![1], 80)],
  };
  const tramSouth = eastward(tramMid.chains[0].at(-1)![0], tramMid.chains[0].at(-1)![1], 400);
  const tramTrunk: TaperSegment = { ...trunk, chains: [north, tramSouth] };
  const tramModes = new Map<string, Mode>([
    ['a', 'tram'],
    ['b', 'tram'],
    ['x', 'tram'],
  ]);
  assert.equal(dampTransientBumps([tramTrunk, tramMid], tramModes).damped, 0);
});

test('dampTransientBumps handles an oppositely oriented bump chain without mirroring', () => {
  const north = eastward(10.52, 52.26, 400);
  const bumpFwd = eastward(north.at(-1)![0], north.at(-1)![1], 60);
  const south = eastward(bumpFwd.at(-1)![0], bumpFwd.at(-1)![1], 400);
  const trunk: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [north, south],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const midReversed: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [[...bumpFwd].reverse()],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const modes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['x', 'regional'],
  ]);
  const { segments, damped } = dampTransientBumps([trunk, midReversed], modes);
  assert.equal(damped, 1);
  const dampedMid = segments.find((s) => s.lineIds.length === 3)!;
  assert.equal(dampedMid.slots.get('a'), 0.5);
  assert.equal(dampedMid.slots.get('b'), -0.5);
  assert.equal(dampedMid.slots.get('x'), -1.5);
  assert.deepEqual(dampedMid.lineIds, ['x', 'b', 'a']);
  const tapers = resolveTapers(segments, modes);
  assert.equal(tapers.curves.filter((c) => c.lineId !== 'x').length, 0);
});

test('dampTransientBumps keeps MarkBundle ascending-slot order for reversed bumps and interior extras', () => {
  const north = eastward(10.52, 52.26, 400);
  const bumpFwd = eastward(north.at(-1)![0], north.at(-1)![1], 60);
  const south = eastward(bumpFwd.at(-1)![0], bumpFwd.at(-1)![1], 400);
  const midPt: Coord = [(bumpFwd[0][0] + bumpFwd[1][0]) / 2, bumpFwd[0][1]];
  const modes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['c', 'regional'],
  ]);

  // Case 1: interior extra line 'b' placed outboard of ['a', 'c'].
  const flankAC: TaperSegment = {
    lineIds: ['a', 'c'],
    chains: [north, south],
    slots: new Map([
      ['a', -0.5],
      ['c', 0.5],
    ]),
  };
  const midABC: TaperSegment = {
    lineIds: ['a', 'b', 'c'],
    chains: [bumpFwd],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['c', 1],
    ]),
  };
  const res1 = dampTransientBumps([flankAC, midABC], modes);
  const seg1 = res1.segments.find((s) => s.lineIds.length === 3)!;
  const slots1 = seg1.lineIds.map((id) => seg1.slots.get(id)!);
  assert.deepEqual(
    slots1,
    [...slots1].sort((a, b) => a - b),
  );
  const marks1 = buildStopMarks(
    res1.segments.map((s) => ({
      lineIds: [...s.lineIds],
      chains: [...s.chains],
      slots: s.lineIds.map((id) => s.slots.get(id)!),
    })),
    [{ id: 'st1', coord: midPt, served: new Set(['a', 'b', 'c']) }],
  );
  const st1Marks = marks1.get('st1') ?? [];
  assert.equal(st1Marks.length, 1);
  assert.equal(st1Marks[0].span, 3);

  // Case 2: reversed bump chain flanked by odd-sized bundle (also checks -0 normalization).
  const flankOdd: TaperSegment = {
    lineIds: ['a', 'b', 'c'],
    chains: [north, south],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['c', 1],
    ]),
  };
  const midRev: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [[...bumpFwd].reverse()],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const res2 = dampTransientBumps([flankOdd, midRev], modes);
  const seg2 = res2.segments.find((s) => s.lineIds.length === 2)!;
  assert.ok(Object.is(seg2.slots.get('b'), 0), 'zero slot must not be -0');
  assert.deepEqual(seg2.lineIds, ['b', 'a']);
  const marks2 = buildStopMarks(
    res2.segments.map((s) => ({
      lineIds: [...s.lineIds],
      chains: [...s.chains],
      slots: s.lineIds.map((id) => s.slots.get(id)!),
    })),
    [{ id: 'st2', coord: midPt, served: new Set(['a', 'b']) }],
  );
  const st2Marks = marks2.get('st2') ?? [];
  assert.equal(st2Marks.length, 1);
  assert.equal(st2Marks[0].span, 2);
});

test('dampTransientBumps does not cross-damp alternating short stubs A -> B -> A -> B -> A', () => {
  const a1 = eastward(10.52, 52.26, 400);
  const b1 = eastward(a1.at(-1)![0], a1.at(-1)![1], 50);
  const a2 = eastward(b1.at(-1)![0], b1.at(-1)![1], 50);
  const b2 = eastward(a2.at(-1)![0], a2.at(-1)![1], 50);
  const a3 = eastward(b2.at(-1)![0], b2.at(-1)![1], 400);
  const segA: TaperSegment = {
    lineIds: ['a', 'b'],
    chains: [a1, a2, a3],
    slots: new Map([
      ['a', -0.5],
      ['b', 0.5],
    ]),
  };
  const segB: TaperSegment = {
    lineIds: ['a', 'b', 'x'],
    chains: [b1, b2],
    slots: new Map([
      ['a', -1],
      ['b', 0],
      ['x', 1],
    ]),
  };
  const modes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['x', 'regional'],
  ]);
  const { segments, damped } = dampTransientBumps([segA, segB], modes);
  assert.equal(damped, 2, 'only B1 and B2 should damp onto A, never A2 onto B');
  assert.equal(resolveTapers(segments, modes).curves.filter((c) => c.lineId !== 'x').length, 0);
});

test('resolveTapers uses asymmetric trimming for a 3 m stub meeting a long chain on an exact junction', () => {
  const stub = eastward(10.52, 52.26, 3);
  const junction = stub[stub.length - 1];
  const longChain = eastward(junction[0], junction[1], 300);
  const result = resolveTapers(
    [segment(['ec98'], stub, [['ec98', -2]]), segment(['ec98'], longChain, [['ec98', 1]])],
    new Map([['ec98', 'longdistance']]),
  );
  assert.equal(result.diagnostics.skippedShort, 0);
  assert.equal(result.diagnostics.tapered, 1);
  assert.equal(result.curves.length, 1);
  assert.deepEqual(result.trims.get(0)?.get(0)?.get('ec98'), { startM: 0, endM: 0 });
  assert.ok((result.trims.get(1)?.get(0)?.get('ec98')?.startM ?? 0) > 20);
});

test('resolveTapers pairs straight-through continuations at a 4-way crossover junction', () => {
  const west = eastward(10.52, 52.26, 200);
  const j = west[west.length - 1];
  const east = eastward(j[0], j[1], 200);
  const south: Coord[] = [[j[0], j[1] - 200 * M_LAT], j];
  const north: Coord[] = [j, [j[0], j[1] + 200 * M_LAT]];
  const result = resolveTapers(
    [
      segment(['re12'], west, [['re12', 0]]),
      segment(['re12'], east, [['re12', 1]]),
      segment(['re12'], south, [['re12', 0]]),
      segment(['re12'], north, [['re12', -1]]),
    ],
    new Map([['re12', 'regional']]),
  );
  assert.equal(result.diagnostics.skippedAmbiguous, 0);
  assert.equal(result.diagnostics.tapered, 2);
});

test('resolveTapers guards against braiding a pure bundle-wide mirror flip through zero', () => {
  const left = eastward(10.52, 52.26, 300);
  const j = left[left.length - 1];
  const right = eastward(j[0], j[1], 300);
  const lineIds = ['a', 'b', 'c', 'd'];
  const segA = segment(lineIds, left, [
    ['a', -1.5],
    ['b', -0.5],
    ['c', 0.5],
    ['d', 1.5],
  ]);
  // Reversed chain orientation -> every line flips +s -> -s at the seam.
  const segB = segment(lineIds, [...right].reverse(), [
    ['a', -1.5],
    ['b', -0.5],
    ['c', 0.5],
    ['d', 1.5],
  ]);
  const modes = new Map<string, Mode>(lineIds.map((id) => [id, 'regional']));
  const result = resolveTapers([segA, segB], modes);
  assert.equal(result.diagnostics.tapered, 0);
});

test('dampTransientBumps damps multi-hop A -> B1 -> B2 -> A bumps and asymmetric A -> B -> C spikes', () => {
  // Multi-hop: 400m A -> 40m B1 -> 40m B2 -> 400m A
  const a1 = eastward(10.52, 52.26, 400);
  const b1 = eastward(a1.at(-1)![0], a1.at(-1)![1], 40);
  const b2 = eastward(b1.at(-1)![0], b1.at(-1)![1], 40);
  const a2 = eastward(b2.at(-1)![0], b2.at(-1)![1], 400);
  const modes = new Map<string, Mode>([
    ['a', 'regional'],
    ['b', 'regional'],
    ['x', 'regional'],
    ['y', 'regional'],
  ]);
  const multi = dampTransientBumps(
    [
      {
        lineIds: ['a', 'b'],
        chains: [a1, a2],
        slots: new Map([
          ['a', -0.5],
          ['b', 0.5],
        ]),
      },
      {
        lineIds: ['a', 'b', 'x'],
        chains: [b1],
        slots: new Map([
          ['a', -1],
          ['b', 0],
          ['x', 1],
        ]),
      },
      {
        lineIds: ['a', 'b', 'y'],
        chains: [b2],
        slots: new Map([
          ['a', -1],
          ['b', 0],
          ['y', 1],
        ]),
      },
    ],
    modes,
  );
  assert.equal(multi.damped, 2);
  assert.equal(
    resolveTapers(multi.segments, modes).curves.filter((c) => c.lineId === 'a' || c.lineId === 'b')
      .length,
    0,
  );

  // Asymmetric spike: A (-2.5) -> B (-6 over 70m) -> C (0)
  const left = eastward(10.52, 52.3, 400);
  const mid = eastward(left.at(-1)![0], left.at(-1)![1], 70);
  const right = eastward(mid.at(-1)![0], mid.at(-1)![1], 400);
  const asym = dampTransientBumps(
    [
      segment(['ic30'], left, [['ic30', -2.5]]),
      segment(['ic30', 'other'], mid, [
        ['ic30', -6],
        ['other', -5],
      ]),
      segment(['ic30'], right, [['ic30', 0]]),
    ],
    new Map([
      ['ic30', 'longdistance'],
      ['other', 'regional'],
    ]),
  );
  assert.equal(asym.damped, 1);
  const dampedMid = asym.segments.find((s) => s.lineIds.length === 2)!;
  const icSlot = dampedMid.slots.get('ic30')!;
  assert.ok(icSlot >= -2.5 && icSlot <= 0, `expected damped slot in [-2.5, 0], got ${icSlot}`);
  assert.equal(dampedMid.slots.get('other')! - icSlot, 1, 'bundle spacing preserved');
});

test('dampTransientBumps bridges a short parallel way that shares no node with its trunk', () => {
  // Clausewitzstraße: S3/S6 cross tram 11 on their own bridge 6 m north of the
  // trunk, so neither end of that stretch touches a trunk node.
  const west = eastward(10.52, 52.26, 400);
  const bridge = eastward(west.at(-1)![0] + 5 * M_LON, 52.26 + 6 * M_LAT, 30);
  const east = eastward(bridge.at(-1)![0] + 5 * M_LON, 52.26, 400);
  const trunk: TaperSegment = {
    lineIds: ['ice', 'ic', 's3', 's6'],
    chains: [west, east],
    slots: new Map([
      ['ice', -1.5],
      ['ic', -0.5],
      ['s3', 0.5],
      ['s6', 1.5],
    ]),
  };
  const own = segment(['s3', 's6'], bridge, [
    ['s3', -0.5],
    ['s6', 0.5],
  ]);
  const modes = new Map<string, Mode>([
    ['ice', 'longdistance'],
    ['ic', 'longdistance'],
    ['s3', 'suburban'],
    ['s6', 'suburban'],
  ]);
  const { segments, damped } = dampTransientBumps([trunk, own], modes);
  assert.equal(damped, 1);
  const dampedOwn = segments.find((s) => s.lineIds.length === 2)!;
  assert.equal(dampedOwn.slots.get('s3'), 0.5);
  assert.equal(dampedOwn.slots.get('s6'), 1.5);
});

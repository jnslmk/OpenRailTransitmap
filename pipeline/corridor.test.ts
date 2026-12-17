/**
 * Corridor conflation fails visibly in both directions: too timid and a station
 * throat is bundled once per track, too eager and it swallows a branch or a
 * one-way street pair a rider actually rides.
 *
 * Run with `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflateCorridors, type CorridorClass, type Corridors } from './lib/corridor.ts';
import { chainWays, metres, type Coord } from './lib/track.ts';

const LAT = 51;
const M_LAT = 1 / 111320;
const M_LON = M_LAT / Math.cos((LAT * Math.PI) / 180);

/** A point `east` and `north` metres from the fixtures' origin. */
const at = (east: number, north = 0): Coord => [7 + east * M_LON, LAT + north * M_LAT];

/** A straight way between two points, given as [east, north] metres. */
const way = (...points: [number, number][]): Coord[] => points.map(([e, n]) => at(e, n));

function conflate(
  ways: Record<string, Coord[]>,
  lines: Record<string, string[]>,
  cls: CorridorClass = 'rail',
): Corridors {
  return conflateCorridors(
    new Map(Object.entries(lines)),
    new Map(Object.entries(ways)),
    () => cls,
  );
}

/** The lines on the piece of corridor nearest a point. */
function linesAt(c: Corridors, east: number, north = 0): string[] {
  const p = at(east, north);
  let best = Infinity;
  let found = '';
  for (const [id, coords] of c.geom) {
    for (let i = 1; i < coords.length; i++) {
      for (let t = 0; t <= 1; t += 0.05) {
        const q: Coord = [
          coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t,
          coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t,
        ];
        const d = metres(p, q);
        if (d < best) [best, found] = [d, id];
      }
    }
  }
  return [...c.lineWays].filter(([, ids]) => ids.includes(found)).map(([id]) => id);
}

/** How many separate strokes a line is drawn as. */
const strokes = (c: Corridors, line: string) => chainWays(c.lineWays.get(line)!, c.geom).length;

const lengthOf = (c: Corridors, line: string) =>
  c.lineWays.get(line)!.reduce(
    (sum, id) =>
      sum +
      c.geom
        .get(id)!
        .slice(1)
        .reduce((s, p, i) => s + metres(c.geom.get(id)![i], p), 0),
    0,
  );

test('lines on parallel tracks of one corridor share one alignment', () => {
  const c = conflate(
    {
      a: way([0, 0], [1000, 0]),
      b: way([0, 12], [1000, 12]),
      c: way([0, 60], [1000, 60]),
    },
    { one: ['a'], two: ['b'], three: ['c'] },
  );
  assert.deepEqual(linesAt(c, 500).sort(), ['one', 'three', 'two']);
  assert.equal(c.geom.size, 1);
});

test('the two directions of a line are drawn once', () => {
  const c = conflate(
    { up: way([0, 0], [1000, 0]), down: way([1000, 6], [0, 6]) },
    { one: ['up', 'down'] },
  );
  assert.equal(strokes(c, 'one'), 1);
  assert.ok(Math.abs(lengthOf(c, 'one') - 1000) < 40);
});

test('a second direction on a track beyond the tolerance does not draw a loop twice', () => {
  // Both directions leave a common track, run 130 m apart past a station and
  // come back together.
  const c = conflate(
    {
      west: way([0, 0], [500, 0]),
      north: way([500, 0], [800, 65], [1200, 65], [1500, 0]),
      south: way([500, 0], [800, -65], [1200, -65], [1500, 0]),
      east: way([1500, 0], [2000, 0]),
    },
    { one: ['west', 'north', 'south', 'east'] },
  );
  assert.equal(strokes(c, 'one'), 1);
  assert.ok(lengthOf(c, 'one') < 2100);
});

test('a branch stays, and leaves the trunk from a shared point', () => {
  const c = conflate(
    {
      trunk: way([0, 0], [1000, 0]),
      on: way([1000, 0], [2000, 0]),
      branch: way([1000, 0], [1300, 60], [1600, 200], [2000, 500]),
    },
    { through: ['trunk', 'on'], turning: ['trunk', 'branch'] },
  );
  assert.deepEqual(linesAt(c, 400).sort(), ['through', 'turning']);
  assert.deepEqual(linesAt(c, 1800), ['through']);
  assert.deepEqual(linesAt(c, 1800, 350), ['turning']);
  assert.equal(strokes(c, 'turning'), 1);
});

test('a line stays in one piece where it crosses to another track', () => {
  // The crossover runs between two tracks that are both part of the corridor.
  const c = conflate(
    {
      long: way([0, 0], [2000, 0]),
      first: way([0, 8], [900, 8]),
      crossover: way([900, 8], [960, 0]),
      second: way([960, 0], [2000, 0]),
    },
    { through: ['long'], crossing: ['first', 'crossover', 'second'] },
  );
  assert.equal(strokes(c, 'crossing'), 1);
});

test('streets a block apart stay two streets', () => {
  const c = conflate(
    { up: way([0, 0], [800, 0]), down: way([800, 40], [0, 40]) },
    { one: ['up'], two: ['down'] },
    'street',
  );
  assert.deepEqual(linesAt(c, 400), ['one']);
  assert.deepEqual(linesAt(c, 400, 40), ['two']);
});

test('a short platform loop is not drawn as a stub', () => {
  const c = conflate(
    {
      main: way([0, 0], [2000, 0]),
      loop: way([1000, 0], [1040, 120], [1100, 130]),
    },
    { one: ['main', 'loop'] },
  );
  assert.ok(lengthOf(c, 'one') < 2050);
});

test('the result does not depend on the order ways arrive in', () => {
  const ways = {
    a: way([0, 0], [1000, 0]),
    b: way([0, 30], [1000, 30]),
    c: way([1000, 0], [1500, 200]),
  };
  const forward = conflate(ways, { one: ['a', 'c'], two: ['b'] });
  const backward = conflate(ways, { two: ['b'], one: ['c', 'a'] });
  const shape = (c: Corridors) => [...c.geom.values()].map((g) => JSON.stringify(g)).sort();
  assert.deepEqual(shape(forward), shape(backward));
});

test('lines joining a few metres apart join at one point', () => {
  // Two branches leave the trunk through switches 90 m apart.
  const c = conflate(
    {
      trunk: way([0, 0], [1000, 0]),
      between: way([1000, 0], [1090, 0]),
      on: way([1090, 0], [2000, 0]),
      north: way([1000, 0], [1300, 80], [2000, 400]),
      south: way([1090, 0], [1400, -80], [2000, -400]),
    },
    {
      one: ['trunk', 'between', 'on'],
      two: ['trunk', 'north'],
      three: ['trunk', 'between', 'south'],
    },
  );
  const short = [...c.geom.values()].filter(
    (g) => g.slice(1).reduce((sum, p, i) => sum + metres(g[i], p), 0) < 150,
  );
  assert.equal(short.length, 0);
  for (const line of ['one', 'two', 'three']) assert.equal(strokes(c, line), 1);
});

test('a stray heavy-rail loop in a line coverage is pruned instead of drawn as a hook', () => {
  // Parallel tracks and crossovers at a throat join into a short cycle that
  // the line's coverage closes on itself. Heavy rail cannot turn round such a
  // loop, so it is a conflation ring; the line must keep only its through run.
  const c = conflate(
    {
      t: way([0, 0], [405, 0]),
      w0: way([0, 0], [90, -141], [180, 0]),
      w1: way([40, 0], [100, 22]),
      w2: way([0, 0], [30, -145], [60, 0]),
      w3: way([80, 0], [110, -115], [140, 0]),
      w4: way([40, 0], [220, 119]),
    },
    { one: ['t', 'w0', 'w1', 'w2', 'w3', 'w4'] },
  );
  const closed = [...c.geom.values()].filter(
    (g) => g.length >= 3 && metres(g[0], g[g.length - 1]) < 2,
  );
  assert.deepEqual(closed, []);
});

test('lines ending at one terminus are drawn to the same point', () => {
  // One platform track stops 80 m short of the other.
  const c = conflate(
    { long: way([0, 0], [2000, 0]), short: way([0, 8], [1920, 8]) },
    { one: ['long'], two: ['short'] },
  );
  assert.ok(Math.abs(lengthOf(c, 'two') - lengthOf(c, 'one')) < 1);
});

test('a line that ends well short of another keeps its own terminus', () => {
  const c = conflate(
    { long: way([0, 0], [2000, 0]), short: way([0, 8], [1200, 8]) },
    { one: ['long'], two: ['short'] },
  );
  assert.ok(lengthOf(c, 'two') < 1300);
});

test('collapsing a junction leaves no line a stub in mid-air', () => {
  // Two branches meet in the east and start at switches 310 m apart. Collapsing
  // those switches to one point makes a loop of the two.
  const c = conflate(
    {
      west: way([-1500, 0], [0, 40]),
      lower: way([0, 40], [500, 60], [1220, 80]),
      link: way([0, 40], [290, 140]),
      north: way([290, 140], [190, 960]),
      upper: way([290, 140], [610, 240], [1220, 80]),
    },
    { through: ['west', 'lower'], turning: ['north', 'upper'] },
  );
  // Every end of a line is one of the ends of the track it runs on.
  const stubs = (line: string, ends: Coord[]) => {
    const tips = new Map<string, Coord[]>();
    for (const id of c.lineWays.get(line)!) {
      const g = c.geom.get(id)!;
      for (const p of [g[0], g.at(-1)!]) tips.set(p.join(), [...(tips.get(p.join()) ?? []), p]);
    }
    return [...tips.values()].filter(
      (t) => t.length === 1 && !ends.some((end) => metres(end, t[0]) < 250),
    );
  };
  assert.deepEqual(stubs('through', [at(-1500, 0), at(1220, 80)]), []);
  assert.deepEqual(stubs('turning', [at(190, 960), at(1220, 80)]), []);
});

test('a leg between two junctions that move apart is bent without a step', () => {
  // Two pairs of switches 300 m apart, each collapsed to its middle: one junction
  // moves 150 m north, the other 150 m south, with 500 m of track between them.
  const c = conflate(
    {
      westLow: way([-1500, 0], [0, 0]),
      westHigh: way([-600, 1500], [0, 300]),
      westMid: way([-1500, 300], [0, 300]),
      linkWest: way([0, 0], [0, 300]),
      between: way([0, 0], [500, 0]),
      linkEast: way([500, 0], [500, -300]),
      eastHigh: way([500, 0], [2000, 0]),
      eastMid: way([500, -300], [2000, -300]),
      eastLow: way([500, -300], [1100, -1500]),
    },
    {
      through: ['westLow', 'between', 'eastHigh'],
      joining: ['westHigh', 'linkWest', 'between', 'eastHigh'],
      leaving: ['westLow', 'between', 'linkEast', 'eastLow'],
      second: ['westMid', 'linkWest', 'between', 'eastHigh'],
      third: ['westLow', 'between', 'linkEast', 'eastMid'],
    },
  );
  // Nowhere does a line head across the way it is going, or back on itself.
  for (const id of c.lineWays.get('through')!) {
    const g = c.geom.get(id)!;
    for (let i = 1; i < g.length; i++) {
      const east = (g[i][0] - g[i - 1][0]) / M_LON,
        north = (g[i][1] - g[i - 1][1]) / M_LAT;
      assert.ok(Math.abs(north) < 2 * Math.abs(east), `a step of ${north.toFixed(0)} m north`);
    }
  }
});

test('a line ending just beyond a collapsed junction is not folded back', () => {
  // A branch leaves at each of two switches 200 m apart, and one line ends a few
  // metres past the western one. The switches collapse to a point between them.
  const c = conflate(
    {
      west: way([-1500, 0], [0, 0]),
      mid: way([0, 0], [200, 0]),
      east: way([200, 0], [2000, 0]),
      south: way([200, 0], [500, -460], [1100, -900]),
      tail: way([0, 0], [-10, -10]),
    },
    { through: ['west', 'mid', 'east'], south: ['west', 'mid', 'south'], ends: ['west', 'tail'] },
  );
  // Eastwards all the way: it never turns back towards where it came from.
  for (const g of chainWays(c.lineWays.get('ends')!, c.geom)) {
    const east = g.map(([lon]) => (lon - 7) / M_LON);
    if (east[0] > east.at(-1)!) east.reverse();
    for (let i = 1; i < east.length; i++)
      assert.ok(east[i] >= east[i - 1], `turns back at ${east[i].toFixed(0)} m east`);
  }
});

test('where a branch leaves just short of a terminus, lines end at the junction', () => {
  // Carried on past it, the terminating lines would jog sideways as the bundle
  // re-centres without the branch.
  const c = conflate(
    {
      west: way([-2000, 0], [0, 0]),
      end: way([0, 0], [80, 0]),
      branch: way([0, 0], [400, 300], [1500, 700]),
    },
    { one: ['west', 'end'], two: ['west'], onward: ['west', 'branch'] },
  );
  assert.ok(Math.abs(lengthOf(c, 'one') - lengthOf(c, 'two')) < 1);
  assert.ok(lengthOf(c, 'one') < 2030);
});

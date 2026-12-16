/**
 * Stitching ways into continuous strokes. Which tracks make up a corridor is
 * corridor.ts's business; see corridor.test.ts.
 *
 * Run with `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainWays, type Coord } from './lib/track.ts';

/** Metres, at Braunschweig's latitude, as a longitude/latitude delta. */
const M_LAT = 1 / 111320;
const M_LON = M_LAT / Math.cos((52.26 * Math.PI) / 180);

/** A way running east from (x, y) for `len` metres, offset `off` metres north. */
function eastward(x: number, y: number, len: number, off = 0): Coord[] {
  const lat = y + off * M_LAT;
  return [
    [x, lat],
    [x + len * M_LON, lat],
  ];
}

const geomOf = (ways: Record<string, Coord[]>) => new Map(Object.entries(ways));

test('chains ways into one line however they are oriented', () => {
  const geom = geomOf({
    first: eastward(10.52, 52.26, 300),
    second: [...eastward(10.52 + 300 * M_LON, 52.26, 300)].reverse(),
  });
  const chains = chainWays(['first', 'second'], geom);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].length, 3);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLE_PITCH_PX, paintedSpreadAt, spreadAt } from '../shared/lnvg.ts';
import { indexTaperBandEnds, joinTaperToBands } from './taper-joins.ts';
import {
  buildSmoothTaperCurve,
  cosineEase,
  drawTaper,
  type LngLat,
  type TaperPath,
  fromMercatorPx,
  mergeTaperPieces,
  taperOffsetAtZoom,
  toMercatorPx,
} from './tapers.ts';

test('Mercator pixel round-trip preserves coordinates', () => {
  const pt: [number, number] = [9.8013, 52.3109];
  const px = toMercatorPx(pt, 14);
  const back = fromMercatorPx(px, 14);
  assert.ok(Math.abs(back[0] - pt[0]) < 1e-9);
  assert.ok(Math.abs(back[1] - pt[1]) < 1e-9);
});

test('cosineEase is C1-smooth and bounded on [0, 1]', () => {
  assert.equal(cosineEase(0), 0);
  assert.ok(Math.abs(cosineEase(0.5) - 0.5) < 1e-12);
  assert.equal(cosineEase(1), 1);
  // Zero slope near ends: tiny change in first 1% vs middle 1%
  assert.ok(cosineEase(0.01) < 0.001);
  assert.ok(cosineEase(0.51) - cosineEase(0.5) > 0.015);
});

test('clipped curved taper uses visible arc length and distances to anchors', () => {
  const zoom = 14;
  const base = toMercatorPx([10, 52], zoom);
  const point = (x: number, y: number) => fromMercatorPx([base[0] + x, base[1] + y], zoom);
  const coords = [point(10, 0), point(30, 0), point(30, 20)];
  const curve = buildSmoothTaperCurve(coords, 0, 1, zoom, point(0, 0), point(30, 30));
  const pitch = BUNDLE_PITCH_PX * spreadAt(zoom);
  const start = toMercatorPx(curve[0], zoom);
  const end = toMercatorPx(curve.at(-1)!, zoom);
  assert.ok(Math.abs((start[1] - base[1]) / pitch - cosineEase(1 / 6)) < 1e-6);
  assert.ok(Math.abs((base[0] + 30 - end[0]) / pitch - cosineEase(5 / 6)) < 1e-6);
});

test('a reversed taper retains a consistent normal instead of flipping offsets', () => {
  const zoom = 14;
  const a: [number, number] = [9.8, 52.31];
  const b: [number, number] = [9.804, 52.31];
  const curve = buildSmoothTaperCurve([a, b, a], 1, 1, zoom);
  const originalY = toMercatorPx(a, zoom)[1];
  for (const point of curve) assert.ok(toMercatorPx(point, zoom)[1] > originalY);
});

test('buildSmoothTaperCurve matches exact right-hand bandOffset at both ends', () => {
  const a: [number, number] = [9.8, 52.31];
  const b: [number, number] = [9.804, 52.31]; // due east
  const zoom = 14;
  const curve = buildSmoothTaperCurve([a, b], -1, 2, zoom, a, b);
  assert.equal(curve.length, 15);

  const startPx = toMercatorPx(curve[0], zoom);
  const endPx = toMercatorPx(curve[curve.length - 1], zoom);
  const aPx = toMercatorPx(a, zoom);
  const bPx = toMercatorPx(b, zoom);
  const pitch = BUNDLE_PITCH_PX * spreadAt(zoom);

  // Travelling east: +offset shifts south (+y in Mercator pixel space).
  assert.ok(Math.abs(startPx[1] - aPx[1] - -1 * pitch) < 1e-6);
  assert.ok(Math.abs(endPx[1] - bPx[1] - 2 * pitch) < 1e-6);

  // Strictly monotonic along y from -1 pitch to +2 pitch.
  for (let i = 1; i < curve.length; i++) {
    const prevY = toMercatorPx(curve[i - 1], zoom)[1];
    const curY = toMercatorPx(curve[i], zoom)[1];
    assert.ok(curY > prevY, `step ${i} not monotonic`);
  }
});

test('taper piece stitching preserves curved vertices with reversing projection', () => {
  const anchorA: [number, number] = [0, 0];
  const anchorB: [number, number] = [10, 0];
  // Projection along the chord runs 0, 6, 4, 10: the middle vertex projects
  // backwards but must stay verbatim in the rendered geometry.
  const curved: [number, number][] = [
    [0, 0],
    [6, 1],
    [4, 2],
    [10, 0],
  ];
  assert.deepEqual(mergeTaperPieces([curved], anchorA, anchorB), curved);
});

test('taper piece stitching skips only the overlapping prefix and keeps curve tails', () => {
  const anchorA: [number, number] = [0, 0];
  const anchorB: [number, number] = [10, 0];
  const first: [number, number][] = [
    [0, 0],
    [3, 1],
    [5, 0],
  ];
  const second: [number, number][] = [
    [4, -1],
    [6, 2],
    [8, 1],
    [10, 0],
  ];
  const reversed: [number, number][] = [...second].reverse();
  const merged = mergeTaperPieces([first, reversed], anchorA, anchorB);
  assert.deepEqual(merged, [
    [0, 0],
    [3, 1],
    [5, 0],
    [6, 2],
    [8, 1],
    [10, 0],
  ]);
});

test('Braunschweig taper keeps its approach direction across quantised tile copies', () => {
  const anchorA: [number, number] = [10.537207137, 52.249878877];
  const anchorB: [number, number] = [10.543842869, 52.25419719];
  const west: [number, number][] = [
    [10.537219, 52.249875],
    [10.543849, 52.254197],
  ];
  const east: [number, number][] = [
    [10.537198, 52.249875],
    [10.543828, 52.254197],
  ];
  assert.deepEqual(mergeTaperPieces([west, east], anchorA, anchorB), east);
});

test('Frankfurt and Karlsruhe tapers ignore a duplicate endpoint one tile cell away', () => {
  const cases = [
    {
      tileZoom: 11,
      anchorA: [8.63603609906405, 50.0967890166748],
      anchorB: [8.642625940844214, 50.099346493273046],
      start: [8.636026382446289, 50.09679819285972],
      end: [8.642635345458984, 50.09935840250492],
      duplicateEnd: [8.642635345458984, 50.09933087409658],
    },
    {
      tileZoom: 10,
      anchorA: [8.418667464768099, 49.00875995087575],
      anchorB: [8.415708841277336, 49.00908136714261],
      start: [8.418703079223633, 49.00876930976227],
      end: [8.415699005126953, 49.00910710911501],
      duplicateEnd: [8.415699005126953, 49.009050809382046],
    },
  ] satisfies Array<{
    tileZoom: number;
    anchorA: [number, number];
    anchorB: [number, number];
    start: [number, number];
    end: [number, number];
    duplicateEnd: [number, number];
  }>;
  for (const { tileZoom, anchorA, anchorB, start, end, duplicateEnd } of cases) {
    const tileGrid = 1 / (4096 * 2 ** tileZoom);
    assert.deepEqual(
      mergeTaperPieces(
        [
          [start, end],
          [start, duplicateEnd],
        ],
        anchorA,
        anchorB,
        tileGrid,
      ),
      [start, end],
      `unexpected terminal segment in z${tileZoom} geometry`,
    );
  }
});

test('a diagonally shifted endpoint is deduplicated without a shared vertex', () => {
  const tileGrid = 1 / (4096 * 2 ** 12);
  const cellPx = 512 * tileGrid;
  const point = (x: number, y: number) => fromMercatorPx([270 + x * cellPx, 170 + y * cellPx], 0);
  const a = point(0, 0);
  const b = point(20, 0);
  assert.deepEqual(
    mergeTaperPieces(
      [
        [a, b],
        [point(1, 1), point(21, 1)],
      ],
      a,
      b,
      tileGrid,
    ),
    [a, b],
  );
});

test('a tile-sized bend at a clipped boundary is preserved', () => {
  const tileGrid = 1 / (4096 * 2 ** 10);
  const cellPx = 512 * tileGrid;
  const point = (x: number, y: number) => fromMercatorPx([270 + x * cellPx, 170 + y * cellPx], 0);
  const a = point(0, 0);
  const beforeBend = point(3, 0);
  const afterBend = point(3, 1);
  const endNearClip = point(4, 1);
  const b = point(6, 1);
  const first: [number, number][] = [a, beforeBend];
  assert.deepEqual(mergeTaperPieces([first, [beforeBend, endNearClip]], a, endNearClip, tileGrid), [
    a,
    beforeBend,
    endNearClip,
  ]);
  assert.deepEqual(
    mergeTaperPieces([first, [point(3.25, 0), endNearClip]], a, endNearClip, tileGrid),
    [a, beforeBend, endNearClip],
  );
  assert.deepEqual(mergeTaperPieces([first, [beforeBend, afterBend, b]], a, b, tileGrid), [
    a,
    beforeBend,
    afterBend,
    b,
  ]);
});

test('unclipped curved taper is reusable without anchors as its longest piece', () => {
  const a: [number, number][] = [
    [0, 0],
    [1, 1],
    [2, 0],
  ];
  const longer: [number, number][] = [
    [0, 0],
    [5, 3],
    [4, 4],
    [10, 0],
  ];
  assert.deepEqual(mergeTaperPieces([a, longer]), longer);
});

test('identical duplicate curved pieces with a trailing vertex below the interior maximum are not retraced', () => {
  const anchorA: [number, number] = [0, 0];
  const anchorB: [number, number] = [10, 0];
  // Projections: 0, 8, 6 — the final vertex lies behind the interior maximum.
  const curved: [number, number][] = [
    [0, 0],
    [8, 1],
    [6, 2],
  ];
  assert.deepEqual(mergeTaperPieces([curved, curved], anchorA, anchorB), curved);
  const extended: [number, number][] = [
    [0, 0],
    [8, 1],
    [6, 2],
    [9, 0],
    [12, 0],
  ];
  assert.deepEqual(mergeTaperPieces([curved, extended], anchorA, anchorB), extended);
});

test('clip-boundary fragment sharing only the start vertex does not append a backwards retrace', () => {
  const anchorA: [number, number] = [0, 0];
  const anchorB: [number, number] = [10, 0];
  const full: [number, number][] = [
    [0, 0],
    [5, 0],
    [10, 0],
  ];
  const fragment: [number, number][] = [
    [0, 0],
    [2, 0],
  ];
  assert.deepEqual(mergeTaperPieces([full, fragment], anchorA, anchorB), full);
  // Quantised tile-clip endpoint near the interior of the merged path.
  const clipped: [number, number][] = [
    [0, 0],
    [2, 1e-5],
  ];
  assert.deepEqual(mergeTaperPieces([full, clipped], anchorA, anchorB), full);
  // A fragment that genuinely advances past the merged endpoint is appended.
  const extension: [number, number][] = [
    [0, 0],
    [7, 1],
  ];
  assert.deepEqual(
    mergeTaperPieces(
      [
        [
          [0, 0],
          [5, 0],
        ],
        extension,
      ],
      anchorA,
      anchorB,
    ),
    [
      [0, 0],
      [5, 0],
      [7, 1],
    ],
  );
});

test('quantised overlapping prefix before a genuine taper extension is trimmed', () => {
  const anchorA: [number, number] = [0, 0];
  const anchorB: [number, number] = [10, 0];
  // Shorter clipped piece is seen first; the longer piece shares only its
  // start vertex exactly and repeats the prefix slightly off-path due to tile
  // quantisation before extending to [8, 0].
  const short: [number, number][] = [
    [0, 0],
    [2, 1e-5],
    [4, 1e-5],
  ];
  const longer: [number, number][] = [
    [0, 0],
    [2, 2e-5],
    [4, 2e-5],
    [8, 0],
  ];
  assert.deepEqual(mergeTaperPieces([short, longer], anchorA, anchorB), [
    [0, 0],
    [2, 1e-5],
    [4, 1e-5],
    [8, 0],
  ]);
});

test('buildSmoothTaperCurve stays monotonic and loop-free across a 90-degree Z-jog track bridge', () => {
  // Real-world parallel-track bridge from Hannover: heading west with a 10m
  // northward lateral jog in the middle and a large 6 -> 1 slot offset.
  const coords: [number, number][] = [
    [9.78295, 52.37313],
    [9.78274, 52.37312],
    [9.78271, 52.37321],
    [9.78251, 52.3732],
  ];
  const zoom = 14.61;
  const curve = buildSmoothTaperCurve(coords, 6, 1, zoom, coords[0], coords[coords.length - 1]);
  assert.equal(curve.length, 15);

  // Every step must progress monotonically westward (decreasing x) with no
  // sideways loop or backtracking flung out by the rotated jog normal.
  const px = curve.map((c) => toMercatorPx(c, zoom));
  for (let i = 1; i < px.length; i++) {
    assert.ok(
      px[i][0] <= px[i - 1][0] + 1e-6,
      `step ${i} looped east: ${px[i - 1][0]} -> ${px[i][0]}`,
    );
  }
  const spanX = Math.abs(px[px.length - 1][0] - px[0][0]);
  for (const [x] of px) {
    assert.ok(
      x >= Math.min(px[0][0], px[px.length - 1][0]) - 1e-6 &&
        x <= Math.max(px[0][0], px[px.length - 1][0]) + 1e-6,
      `point x=${x} overshot endpoint span (${spanX}px)`,
    );
  }
});

test('buildSmoothTaperCurve avoids folding on a short curved span with large offset', () => {
  const coords: [number, number][] = [
    [9.77, 52.37],
    [9.77015, 52.37001],
    [9.7703, 52.37005],
    [9.77045, 52.37012],
  ];
  const zoom = 14.61;
  const curve = buildSmoothTaperCurve(coords, -6, -6, zoom, coords[0], coords[coords.length - 1]);
  const px = curve.map((c) => toMercatorPx(c, zoom));
  const cdx = px[px.length - 1][0] - px[0][0];
  const cdy = px[px.length - 1][1] - px[0][1];
  for (let i = 1; i < px.length; i++) {
    const sdx = px[i][0] - px[i - 1][0];
    const sdy = px[i][1] - px[i - 1][1];
    assert.ok(sdx * cdx + sdy * cdy >= -1e-6, `step ${i} looped backwards against endpoint chord`);
  }
});

/** Number of proper crossings between non-adjacent segments of a polyline. */
function crossings(pts: readonly [number, number][]): number {
  let n = 0;
  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    for (let j = i + 2; j < pts.length - 1; j++) {
      const [cx, cy] = pts[j];
      const [dx, dy] = pts[j + 1];
      const d1 = cross(bx - ax, by - ay, cx - ax, cy - ay);
      const d2 = cross(bx - ax, by - ay, dx - ax, dy - ay);
      const d3 = cross(dx - cx, dy - cy, ax - cx, ay - cy);
      const d4 = cross(dx - cx, dy - cy, bx - cx, by - cy);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
        n++;
    }
  }
  return n;
}

test('buildSmoothTaperCurve cuts the loop folded into a curved bend by a wide offset', () => {
  // Frankfurt S-Bahn throat: the centreline bends ~95 degrees at a short
  // kink while the band moves -6.5 -> -12 slots at zoom 14. The plain normal
  // offset crosses itself there and drew a large hook.
  const zoom = 14;
  const base = toMercatorPx([8.6475, 50.1025], zoom);
  const rel: [number, number][] = [
    [0, 0],
    [10.9, 13.6],
    [26.7, 28.3],
    [47.1, 42.2],
    [73, 50.6],
    [85.9, 52.9],
    [86.7, 44.5],
    [89.8, 36.8],
    [97.2, 26.8],
    [104.4, 20.1],
    [117.7, 11.5],
    [138.6, 1.4],
    [161.4, -11.2],
  ];
  const coords = rel.map(([x, y]) => fromMercatorPx([base[0] + x, base[1] + y], zoom));
  const curve = buildSmoothTaperCurve(
    coords,
    -6.5,
    -12,
    zoom,
    coords[0],
    coords[coords.length - 1],
  );
  const px = curve.map((c) => toMercatorPx(c, zoom));
  assert.equal(crossings(px), 0);
});

test('buildSmoothTaperCurve does not fold a small offset around an L-shaped corner', () => {
  // Munich tram curve: a sharp corner with a 1-pitch offset still curled a
  // small back-folding loop off the inside of the corner.
  const zoom = 14;
  const base = toMercatorPx([11.5615, 48.1395], zoom);
  const rel: [number, number][] = [
    [0, 0],
    [0, 4],
    [0, 8],
    [0, 12],
    [5, 12],
    [9, 13],
    [13, 13],
  ];
  const coords = rel.map(([x, y]) => fromMercatorPx([base[0] + x, base[1] + y], zoom));
  const curve = buildSmoothTaperCurve(
    coords,
    -1.5,
    -0.5,
    zoom,
    coords[0],
    coords[coords.length - 1],
  );
  const px = curve.map((c) => toMercatorPx(c, zoom));
  assert.equal(crossings(px), 0);
});

test('buildSmoothTaperCurve removes a collinear retrace left on a short tram corner', () => {
  // A short tram curve turning ~90 degrees while moving 0 -> -2 slots: cutting
  // proper crossings alone still left a 179-degree reverse spike (a tiny hook).
  const zoom = 14;
  const base = toMercatorPx([13.572, 52.4512], zoom);
  const rel: [number, number][] = [
    [0, 0],
    [4.9, 4.9],
    [9.8, 9.7],
    [11, 10.8],
    [15.1, 14],
    [20.5, 18.3],
    [20.5, 18.3],
    [24.8, 12.9],
    [29.1, 7.6],
    [32.4, 3.4],
    [33.4, 2.2],
    [37.7, -3.1],
  ];
  const coords = rel.map(([x, y]) => fromMercatorPx([base[0] + x, base[1] + y], zoom));
  const curve = buildSmoothTaperCurve(coords, 0, -2, zoom, coords[0], coords[coords.length - 1]);
  const px = curve.map((c) => toMercatorPx(c, zoom));
  let prev: [number, number] | undefined;
  for (let i = 1; i < px.length; i++) {
    const dx = px[i][0] - px[i - 1][0];
    const dy = px[i][1] - px[i - 1][1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const dir: [number, number] = [dx / len, dy / len];
    if (prev) {
      assert.ok(
        dir[0] * prev[0] + dir[1] * prev[1] > -0.5,
        `curve doubles back at step ${i} (dot ${(dir[0] * prev[0] + dir[1] * prev[1]).toFixed(2)})`,
      );
    }
    prev = dir;
  }
});

test('buildSmoothTaperCurve keeps following a long bend that has a sharp vertex', () => {
  const zoom = 14.6;
  const base = toMercatorPx([10, 53.5], zoom);
  const point = (x: number, y: number) => fromMercatorPx([base[0] + x, base[1] + y], zoom);
  // Well over 8 m off its chord: a curve between the two ends would cut the corner.
  const coords = [point(0, 0), point(100, 0), point(200, 60)];
  const curve = buildSmoothTaperCurve(coords, 0, 1, zoom);
  const corner = toMercatorPx(coords[1], zoom);
  const nearest = Math.min(
    ...curve.map((c) => {
      const p = toMercatorPx(c, zoom);
      return Math.hypot(p[0] - corner[0], p[1] - corner[1]);
    }),
  );
  assert.ok(nearest < 12, `curve passes ${nearest}px from the corner`);
});

test('taper offsets follow the same whole-zoom interpolation as route bands', () => {
  assert.ok(Math.abs(taperOffsetAtZoom(-3, 5, 15.25, 'blend') + 1) < 1e-10);
  assert.ok(Math.abs(taperOffsetAtZoom(-3, 5, 15.75, 'blend') - 3) < 1e-10);
  assert.equal(taperOffsetAtZoom(-3, 5, 15.75, 'compact'), -3);
  assert.equal(taperOffsetAtZoom(-3, 5, 15.75, 'expanded'), 5);
  const pitch = taperOffsetAtZoom(1, 1, 7.2, 'compact') * spreadAt(7.2);
  assert.ok(Math.abs(pitch - (0.8 * spreadAt(7) + 0.2 * spreadAt(8))) < 1e-10);
});

test('a simplified Hannover taper lands on its offset route bands at regional zoom', async () => {
  const zoom = 8.6;
  const start: LngLat = [9.739723, 52.377695];
  const end: LngLat = [9.741783, 52.376647];
  const routeA: LngLat = [9.73938, 52.378114];
  const routeB: LngLat = [9.746933, 52.37497];
  const path: TaperPath = {
    coords: [start, end],
    anchorA: [9.739890299724966, 52.37775034541786],
    anchorB: [9.74178529274013, 52.37665399779517],
    properties: { line: 'suburban|gvh|s51', mode: 'suburban', taperId: 3034 },
    offsets: [-7.5, -14.5, -4, -7.5],
  };
  const bands = [
    { coordinates: [start, routeA], offset: 7.5, compact: 4 },
    { coordinates: [routeB, end], offset: 14.5, compact: 7.5 },
  ];
  const index = await indexTaperBandEnds(
    bands.map(({ coordinates, offset, compact }) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates },
      properties: { line: path.properties.line, offset, offsetC: compact },
    })),
    new Set([path.properties.line]),
    () => true,
  );
  assert.ok(index);
  const joined = joinTaperToBands(path, index, 1 / (4096 * 2 ** 8));
  const curve = drawTaper(joined, zoom)[0].geometry.coordinates;
  for (const [i, band] of bands.entries()) {
    const [a, b] = band.coordinates.map((point) => toMercatorPx(point, zoom));
    const [x, y] = i === 0 ? a : b;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const shift = (band.compact * BUNDLE_PITCH_PX * paintedSpreadAt(zoom)) / Math.hypot(dx, dy);
    const [cx, cy] = toMercatorPx((i === 0 ? curve[0] : curve.at(-1)) as LngLat, zoom);
    assert.ok(Math.hypot(cx - (x - dy * shift), cy - (y + dx * shift)) < 1e-6);
  }
});

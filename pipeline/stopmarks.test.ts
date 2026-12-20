/**
 * The station-mark join: a bar laid across the bundle, covering the lines that
 * stop and only those.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStopMarks,
  dedupePrimaryLabels,
  trimTerminalOverruns,
  type LabelMark,
  type MarkBundle,
  type MarkStation,
} from './lib/stopmarks.ts';
import type { RouteFeature } from './lib/line-bounds.ts';
import type { Coord } from './lib/track.ts';
import { slotOffset } from './lib/taper.ts';
import { STOP_TIERS, markTileFile, markTileZoom } from '../shared/lnvg.ts';

/**
 * A bundle with the slots `build.ts` would give it. Real bundles can have gaps
 * in their ordinals, because slots are assigned per corridor rather than per
 * bundle; these test bundles stand alone, so theirs are the plain lattice.
 */
const mb = (lineIds: string[], chains: Coord[][]): MarkBundle => ({
  lineIds,
  chains,
  slots: lineIds.map((_, i) => slotOffset(i, lineIds.length)),
});

/** A due-east corridor at latitude 52, one vertex every ~70 m. */
function eastward(lon0: number, lon1: number, lat = 52): Coord[] {
  const out: Coord[] = [];
  for (let lon = lon0; lon <= lon1 + 1e-9; lon += 0.001) out.push([+lon.toFixed(6), lat]);
  return out;
}

const station = (id: string, coord: Coord, served: string[]): MarkStation => ({
  id,
  coord,
  served: new Set(served),
});

test('duplicate station nodes share a compatible pill and retain their covered lines', () => {
  const bundle = mb(['a', 'b'], [eastward(10, 10.01)]);
  const stations = [
    { ...station('1', [10.004, 52], ['a']), name: 'Berlin Ostbahnhof', rank: 0 },
    { ...station('2', [10.0041, 52], ['b']), name: 'Ostbahnhof', rank: 1 },
  ];
  const marks = buildStopMarks([bundle], stations);
  assert.equal(marks.get('1')?.length, 1);
  assert.deepEqual(new Set(marks.get('1')![0].lines), new Set(['a', 'b']));
  assert.equal(marks.get('1')![0].span, 2);
  assert.equal(marks.get('2')?.length, 0);
});

test('parallel tram tracks with distinct lines retain their own marks', () => {
  const bundles = [
    mb(['tram|city|1'], [eastward(10, 10.01)]),
    mb(['tram|city|2'], [eastward(10, 10.01, 52.00018)]),
    mb(
      ['tram|city|3'],
      [
        [
          [10.005, 51.999],
          [10.005, 52.001],
        ],
      ],
    ),
  ];
  const stations = [
    { ...station('a', [10.005, 52], ['tram|city|1']), name: 'Central', rank: 0 },
    { ...station('b', [10.005, 52.00018], ['tram|city|2']), name: 'Central', rank: 1 },
    { ...station('c', [10.005, 52], ['tram|city|3']), name: 'Central', rank: 2 },
  ];
  const marks = buildStopMarks(bundles, stations);
  assert.deepEqual(marks.get('a')![0].lines, ['tram|city|1']);
  assert.deepEqual(marks.get('b')![0].lines, ['tram|city|2']);
  assert.equal(marks.get('c')?.length, 1);
});

test('parallel hub marks retain separate bands when one has an additional line', () => {
  const bundles = [
    mb(['s1'], [eastward(10, 10.01)]),
    mb(['s1', 's2'], [eastward(10, 10.01, 52.0003)]),
  ];
  const stations = [
    { ...station('a', [10.005, 52], ['s1']), name: 'Berlin Ostbahnhof', rank: 0 },
    { ...station('b', [10.005, 52.0003], ['s1', 's2']), name: 'Ostbahnhof', rank: 1 },
  ];
  const marks = buildStopMarks(bundles, stations);
  assert.equal(marks.get('a')?.length, 1);
  assert.equal(marks.get('b')?.length, 1);
  assert.deepEqual(new Set(marks.get('a')![0].lines), new Set(['s1']));
  assert.deepEqual(new Set(marks.get('b')![0].lines), new Set(['s1', 's2']));
});

test('marks visible before a taper use the fallback stub slot', () => {
  const path = eastward(10, 10.01);
  const marks = buildStopMarks(
    [mb(['a'], [path])],
    [{ ...station('1', [10.005, 52], ['a']), rank: 1 }],
    {
      tapers: [{ lineId: 'a', bundle: 1, minzoom: 12, path, up: 0, down: 2, upC: 0, downC: 2 }],
    },
  );
  assert.equal(marks.get('1')![0].mid, 0);
});

test('a mark in a taper uses the interpolated band slot', () => {
  const path = eastward(10, 10.01);
  const bundle = mb(['a'], [path]);
  const marks = buildStopMarks([bundle], [station('1', [10.005, 52], ['a'])], {
    tapers: [{ lineId: 'a', bundle: 1, minzoom: 8, path, up: 0, down: 2, upC: 0, downC: 2 }],
  });
  assert.ok(Math.abs(marks.get('1')![0].mid - 1) < 0.01);
});

test('rank zero uses the eased slot when its bar reaches full visibility at z8', () => {
  const path = eastward(10, 10.01);
  const marks = buildStopMarks(
    [mb(['a'], [path])],
    [{ ...station('1', [10.005, 52], ['a']), rank: 0 }],
    { tapers: [{ lineId: 'a', bundle: 1, minzoom: 8, path, up: 0, down: 2, upC: 0, downC: 2 }] },
  );
  assert.ok(Math.abs(marks.get('1')![0].mid - 1) < 0.01);
});

test('tram stops use the eased slot for tapers drawn by their z12 bar tier', () => {
  const path = eastward(10, 10.01);
  const tapers = [{ lineId: 'a', bundle: 1, minzoom: 12, path, up: 0, down: 2, upC: 0, downC: 2 }];
  const mark = (rank: number) =>
    buildStopMarks([mb(['a'], [path])], [{ ...station('1', [10.005, 52], ['a']), rank }], {
      tapers,
    }).get('1')![0].mid;
  assert.ok(Math.abs(mark(3) - 1) < 0.01);
  // Rank 2 bars are full from z11, before this taper draws: they keep the static slot.
  assert.equal(mark(2), 0);
});

test('a bar spans only the lines that call, centred on their bands', () => {
  // Four lines abreast; the middle two stop here.
  const bundle: MarkBundle = mb(['a', 'b', 'c', 'd'], [eastward(13.0, 13.02)]);
  const marks = buildStopMarks([bundle], [station('n1', [13.01, 52.0005], ['b', 'c'])]);

  const list = marks.get('n1')!;
  assert.equal(list.length, 1);
  const [m] = list;
  assert.equal(m.span, 2);
  assert.deepEqual(m.lines, ['b', 'c']);
  // Ordinals of a four-band bundle are -1.5 -0.5 0.5 1.5, so b..c centres on 0.
  assert.equal(m.mid, 0);
  // Laid across a due-east corridor, the bar runs north-south: 90 degrees.
  assert.equal(Math.round(m.bearing), 90);
});

test('the anchor lands on the corridor, not on the station node', () => {
  const bundle: MarkBundle = mb(['a'], [eastward(13.0, 13.02)]);
  // 0.0009 deg of latitude is ~100 m north of the track.
  const marks = buildStopMarks([bundle], [station('n1', [13.0105, 52.0009], ['a'])]);

  const [m] = marks.get('n1')!;
  assert.ok(Math.abs(m.coord[1] - 52) < 1e-9, `anchor pulled onto the track: ${m.coord[1]}`);
  assert.ok(Math.abs(m.coord[0] - 13.0105) < 1e-6, `anchor kept its position along it`);
});

test('lines that skip the station leave a gap, and the gap splits the bar', () => {
  const bundle: MarkBundle = mb(['a', 'b', 'c'], [eastward(13.0, 13.02)]);
  // The outer two stop, the middle one runs through: two bars, not one.
  const marks = buildStopMarks([bundle], [station('n1', [13.01, 52], ['a', 'c'])]);

  const list = marks.get('n1')!.sort((x, y) => x.mid - y.mid);
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((m) => m.lines),
    [['a'], ['c']],
  );
  assert.deepEqual(
    list.map((m) => m.span),
    [1, 1],
  );
  assert.deepEqual(
    list.map((m) => m.mid),
    [-1, 1],
  );
});

test('a corridor whose bundle changes at the station gets one bar, not two', () => {
  // `x` terminates here: west of the station it runs with `a`, east it does not.
  // Two bundles, same alignment, same heading - one stop.
  const bundles: MarkBundle[] = [
    mb(['a', 'x'], [eastward(13.0, 13.01)]),
    mb(['a'], [eastward(13.01, 13.02)]),
  ];
  const marks = buildStopMarks(bundles, [station('n1', [13.01, 52], ['a', 'x'])]);

  const list = marks.get('n1')!;
  assert.equal(list.length, 1, 'the seam is merged');
  assert.deepEqual(list[0].lines.sort(), ['a', 'x']);
});

// The seam flip only merges cleanly because the slot lattice is symmetric:
// `offset` is signed right-of-drawing-direction, so flipping a stretch negates
// its ordinals, and only a lattice closed under negation lands the band back
// on itself. See slotOffset in lib/taper.ts - this test is what fails first if
// that ever stops being centred.
test('a bundle stitched the other way round is flipped before it is merged', () => {
  const forward = eastward(13.0, 13.01);
  const bundles: MarkBundle[] = [
    mb(['a', 'x'], [forward]),
    // Same lines, same corridor, drawn east-to-west: its ordinals are mirrored.
    mb(['a', 'x'], [[...eastward(13.01, 13.02)].reverse()]),
  ];
  const marks = buildStopMarks(bundles, [station('n1', [13.01, 52], ['a', 'x'])]);

  const list = marks.get('n1')!;
  assert.equal(list.length, 1);
  // Both bundles cover ordinals -0.5..0.5; a flip that was missed would union
  // them into -0.5..0.5 anyway, so check the span rather than trusting equality.
  assert.equal(list[0].span, 2);
  assert.equal(list[0].mid, 0);
});

test('a real junction keeps one bar per corridor', () => {
  const northward: Coord[] = [];
  for (let lat = 51.99; lat <= 52.01 + 1e-9; lat += 0.001) northward.push([13.01, +lat.toFixed(6)]);
  const bundles: MarkBundle[] = [mb(['a'], [eastward(13.0, 13.02)]), mb(['b'], [northward])];
  const marks = buildStopMarks(bundles, [station('n1', [13.01, 52], ['a', 'b'])]);

  const list = marks.get('n1')!;
  assert.equal(list.length, 2);
  const bearings = list.map((m) => Math.round(m.bearing)).sort((x, y) => x - y);
  assert.deepEqual(bearings, [0, 90]);
});

test('a station further off than the snap radius gets no mark at all', () => {
  const bundle: MarkBundle = mb(['a'], [eastward(13.0, 13.02)]);
  // ~1.1 km north of the corridor.
  const marks = buildStopMarks([bundle], [station('n1', [13.01, 52.01], ['a'])]);
  assert.equal(marks.get('n1'), undefined);
});

test('a corridor a station is not served from does not claim it', () => {
  const bundles: MarkBundle[] = [
    mb(['fast'], [eastward(13.0, 13.02)]),
    mb(['slow'], [eastward(13.0, 13.02, 52.0005)]),
  ];
  // Only the slow line calls; the fast track runs past 55 m away.
  const marks = buildStopMarks(bundles, [station('n1', [13.01, 52.0005], ['slow'])]);

  const list = marks.get('n1')!;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].lines, ['slow']);
});

test('two alignments side by side stay two bars, however alike their heading', () => {
  // An S-Bahn on its own pair of tracks 55 m from the mainline, both due east,
  // both calling. They are drawn 55 m apart, so one bar spanning both would be
  // a bar lying on neither.
  const bundles: MarkBundle[] = [
    mb(['re'], [eastward(13.0, 13.02)]),
    mb(['s1'], [eastward(13.0, 13.02, 52.0005)]),
  ];
  const marks = buildStopMarks(
    [bundles[0], bundles[1]],
    [station('n1', [13.01, 52.00025], ['re', 's1'])],
  );

  const list = marks.get('n1')!;
  assert.equal(list.length, 2);
  assert.deepEqual(
    list
      .map((m) => m.lines)
      .flat()
      .sort(),
    ['re', 's1'],
  );
});

test('every tier tiles at a whole zoom, in a file tiles.sh will find', () => {
  // The marks are tiled a pass per tier, and each pass reads its own
  // `--minimum-zoom` back out of the file name build.ts wrote (pipeline
  // /tiles.sh). A fractional `mark` would put a fractional zoom in the name and
  // fail the pass; a renamed file would be collected by no glob at all, which
  // is quieter and worse - the marks would simply not be in the map.
  const glob = /^stopmarks-z\d+\.geojsonl$/;
  for (const tier of STOP_TIERS) {
    const z = markTileZoom(tier.rank);
    assert.equal(z, Math.trunc(z), `rank ${tier.rank} tiles at a fractional zoom`);
    assert.ok(z <= tier.mark, `rank ${tier.rank} would be tiled later than it is drawn`);
    assert.match(markTileFile(z), glob);
  }
});

test('seam merging never overspans non-stopping lines across incompatible slot layouts', () => {
  // Two adjacent 10-line bundles where only `s7` stops, sitting at opposite
  // slot ordinals (+4.5 vs -4.5) in the two segments. Merging the seam must
  // keep span=1 on the anchored host instead of unioning [-4.5, +4.5] into span=10.
  const b1: MarkBundle = {
    lineIds: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 's7'],
    slots: [-4.5, -3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5, 4.5],
    chains: [eastward(13.0, 13.01)],
  };
  const b2: MarkBundle = {
    lineIds: ['s7', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9'],
    slots: [-4.5, -3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5, 4.5],
    chains: [eastward(13.01, 13.02)],
  };
  const marks = buildStopMarks([b1, b2], [station('stadion', [13.01, 52], ['s7'])]);
  const list = marks.get('stadion')!;
  assert.equal(list.length, 1);
  assert.equal(list[0].span, 1);
  assert.deepEqual(list[0].lines, ['s7']);
});

test('each (station, line) anchors to its nearest corridor instead of exploding across throat segments', () => {
  // Main platform bundle sits right at the station; two approach throat bundles
  // carrying the same lines sit 120 m and 220 m away at different headings.
  const platform = mb(['re1', 's1'], [eastward(13.0, 13.02, 52.0)]);
  const throat1 = mb(
    ['re1', 's1', 'ice1'],
    [
      [
        [13.008, 52.0012],
        [13.012, 52.0018],
      ],
    ],
  );
  const throat2 = mb(
    ['re1'],
    [
      [
        [13.008, 51.998],
        [13.012, 51.9975],
      ],
    ],
  );
  const marks = buildStopMarks(
    [platform, throat1, throat2],
    [station('hbf', [13.01, 52.0], ['re1', 's1'])],
  );
  const list = marks.get('hbf')!;
  assert.equal(list.length, 1, 'distant throat segments must not spawn extra pills');
  assert.equal(list[0].span, 2);
});

test('dedupePrimaryLabels suppresses duplicate same-name station labels within 200 m', () => {
  const marks: LabelMark[] = [
    {
      coord: [6.7868, 51.2915],
      name: 'Düsseldorf Flughafen',
      rank: 0,
      lineCount: 12,
      span: 5,
      station: 'n1',
      primary: 1,
    },
    {
      coord: [6.7875, 51.292], // ~75 m away, same name
      name: 'Düsseldorf  Flughafen ',
      rank: 2,
      lineCount: 2,
      span: 2,
      station: 'n2',
      primary: 1,
    },
    {
      coord: [6.82, 51.2915], // > 2 km away, same name stays primary
      name: 'Düsseldorf Flughafen',
      rank: 2,
      lineCount: 1,
      span: 1,
      station: 'n3',
      primary: 1,
    },
  ];
  const suppressed = dedupePrimaryLabels(marks, 200);
  assert.equal(suppressed, 1);
  assert.equal(marks[0].primary, 1);
  assert.equal(marks[1].primary, 0);
  assert.equal(marks[2].primary, 1);
});

test('collapsed stop mark covers only stopping bands in its bundle', () => {
  const bundle = mb(['ld1', 'r1', 'ld2', 'ld3', 'r2', 'ld4'], [eastward(10, 10.01)]);
  bundle.slotsC = [-1, 0, -1, -1, 1, -1];
  const mark = buildStopMarks(
    [bundle],
    [station('s', [10.005, 52], ['ld1', 'r1', 'ld2', 'ld3', 'r2', 'ld4'])],
    { frame: 'compact' },
  ).get('s')![0];
  assert.equal(mark.mid, 0);
  assert.equal(mark.span, 3);
  assert.equal(mark.midC, 0);
  assert.equal(mark.spanC, 3);
  assert.equal(mark.frame, 0);
});

test('1-2 long-distance bundles take stop runs from each frame slot order', () => {
  // Physical/expanded order is LD(-1), RE(0), S(1); the compact frame puts
  // the single LD band in the middle: RE(-1), LD(0), S(1).
  const bundle: MarkBundle = {
    lineIds: ['ld', 're', 's'],
    slots: [-1, 0, 1],
    slotsC: [0, -1, 1],
    chains: [eastward(10, 10.01)],
  };
  const reS = station('re-s', [10.005, 52], ['re', 's']);
  const expanded = buildStopMarks([bundle], [reS], { frame: 'expanded' }).get('re-s')!;
  assert.equal(expanded.length, 1);
  assert.equal(expanded[0].mid, 0.5);
  assert.equal(expanded[0].span, 2);

  // In the compact frame the non-stopping LD band sits between RE and S, so
  // the bar splits instead of overspanning it.
  const compact = buildStopMarks([bundle], [reS], { frame: 'compact' }).get('re-s')!;
  assert.equal(compact.length, 2);
  assert.deepEqual(
    compact.sort((a, b) => a.mid - b.mid).map((m) => [m.mid, m.span, m.lines]),
    [
      [-1, 1, ['re']],
      [1, 1, ['s']],
    ],
  );

  // LD + S split in physical order, but are adjacent in the compact frame.
  const lds = station('ld-s', [10.005, 52], ['ld', 's']);
  assert.equal(buildStopMarks([bundle], [lds], { frame: 'expanded' }).get('ld-s')!.length, 2);
  const compactLdS = buildStopMarks([bundle], [lds], { frame: 'compact' }).get('ld-s')!;
  assert.equal(compactLdS.length, 1);
  assert.equal(compactLdS[0].mid, 0.5);
  assert.equal(compactLdS[0].span, 2);
});

test('clips a terminal overrun while preserving a through lane and a taper join', () => {
  const mark: Coord = [10.0014, 52];
  const end: Coord = [10.003, 52];
  const route = (line: string, coordinates: Coord[], taper = 0): RouteFeature => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: { line, mode: 'regional', taper },
  });
  const a = route('terminating', [[9.998, 52], [10.0015, 52], end]);
  const b = route('through', [[9.998, 52], end, [10.006, 52]]);
  const c = route('joined', [[9.998, 52], end]);
  const taper = route('joined', [end, [10.004, 52]], 1);
  const routes = [a, b, c, taper];
  const lines = ['terminating', 'through', 'joined'];
  const stops = buildStopMarks(
    [mb(lines, [[[9.998, 52], end]])],
    [{ id: 'terminal', coord: mark, served: new Set(lines) }],
  );
  assert.equal(trimTerminalOverruns(routes, stops), 1);
  const [x, y] = (a.geometry.coordinates as Coord[]).at(-1)!;
  assert.ok(Math.abs(x - mark[0]) < 1e-8 && Math.abs(y - mark[1]) < 1e-8);
  assert.deepEqual(b.geometry.coordinates, [[9.998, 52], end, [10.006, 52]]);
  assert.deepEqual(c.geometry.coordinates, [[9.998, 52], end]);
});

test('drops a terminal-only fragment where its junction is the stop bar', () => {
  const approach: Coord = [9.99, 52];
  const mark: Coord = [10, 52];
  const end: Coord = [10.001, 52];
  const main: RouteFeature = {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: [approach, mark] },
    properties: { line: 'local', mode: 'regional' },
  };
  const tail: RouteFeature = {
    ...main,
    geometry: { type: 'LineString', coordinates: [mark, end] },
  };
  const routes = [main, tail];
  const marks = buildStopMarks(
    [mb(['local'], [[approach, mark, end]])],
    [{ id: 'terminal', coord: mark, served: new Set(['local']) }],
  );
  assert.equal(trimTerminalOverruns(routes, marks), 1);
  assert.deepEqual(routes, [main]);
  assert.deepEqual(main.geometry.coordinates, [approach, mark]);
});

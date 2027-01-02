import { parseClosure } from '../src/closures.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MODE_SPECS, markTileZoom } from '../shared/lnvg.ts';
import {
  STATION_DETAILS_FILE,
  STATION_SEARCH_FILE,
  compareStations,
  decodeStationSearch,
  joinStationDetails,
  type StationDetailsFile,
  type StationSearchFile,
} from '../shared/station-index.ts';
import { lineFile } from '../shared/line-file.ts';

type Point = [number, number];
type Feature = {
  geometry: { type: string; coordinates: Point[] };
  properties: {
    line: string;
    taper?: number;
    taperFallback?: number;
    rank: number;
    id: string;
    offset: number;
    offsetC: number;
    offsetUp: number;
    offsetDown: number;
    offsetUpC: number;
    offsetDownC: number;
    ldCount?: number;
    ldRep?: number;
    station?: string;
    mid: number;
    span: number;
    midC: number;
    spanC: number;
    frame: 0 | 1;
  };
  tippecanoe?: { minzoom: number; maxzoom: number };
};
const root = process.cwd();
const way = (id: number, coords: Point[]) => ({
  type: 'Feature',
  id: `w${id}`,
  geometry: { type: 'LineString', coordinates: coords },
  properties: { railway: 'rail' },
});
const station = (id: number, name: string, coord: Point) => ({
  type: 'Feature',
  id: `n${id}`,
  geometry: { type: 'Point', coordinates: coord },
  properties: { name, uic_ref: `u${id}` },
});
const relation = (id: number, ref: string, ways: number[], stops: number[] = [], extra = '') =>
  `r${id} Ttype=route,route=train,ref=${ref.replaceAll(' ', '%20%')}${extra} M${[...ways.map((w) => `w${w}@`), ...stops.map((s) => `n${s}@stop`)].join(',')}`;
const tramRelation = (id: number, ref: string, ways: number[], stops: number[] = [], extra = '') =>
  `r${id} Ttype=route,route=tram,ref=${ref}${extra} M${[...ways.map((w) => `w${w}@`), ...stops.map((s) => `n${s}@stop`)].join(',')}`;
/** The station index as the app reads it once both files are in. */
function readStations(read: (file: string) => string) {
  const search = JSON.parse(read(`public/${STATION_SEARCH_FILE}`)) as StationSearchFile;
  const details = JSON.parse(read(`public/${STATION_DETAILS_FILE}`)) as StationDetailsFile;
  return joinStationDetails(search, decodeStationSearch(search), details)!.sort(compareStations);
}

function build(
  routes: string[],
  ways: ReturnType<typeof way>[],
  stations: ReturnType<typeof station>[] = [],
  { snapshot, externalStopIds = [] }: { snapshot?: unknown; externalStopIds?: string[] } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'build-test-'));
  try {
    mkdirSync(`${dir}/config`, { recursive: true });
    mkdirSync(`${dir}/.work/extract`, { recursive: true });
    writeFileSync(
      `${dir}/config/regions.yaml`,
      `active: test\nregions:\n  test:\n    name: Test\n    externalStopIds: ${JSON.stringify(externalStopIds)}\n`,
    );
    writeFileSync(`${dir}/.work/extract/routes.opl`, routes.join('\n'));
    for (const [name, rows] of Object.entries({
      'rail-ways': ways,
      stations,
      places: [],
      stops: [],
    })) {
      writeFileSync(
        `${dir}/.work/extract/${name}.geojsonseq`,
        rows.map((row) => JSON.stringify(row)).join('\n'),
      );
    }
    if (snapshot) {
      mkdirSync(join(dir, '.work/build'), { recursive: true });
      writeFileSync(join(dir, '.work/build/closures.json'), JSON.stringify(snapshot));
    }
    execFileSync(
      process.execPath,
      [
        '--import',
        resolve(root, 'node_modules/tsx/dist/loader.mjs'),
        resolve(root, 'pipeline/build.ts'),
      ],
      {
        cwd: dir,
        env: { ...process.env, WORK_DIR: '.work', STOP_ID_BUDGET: '0', REGION: 'test' },
        stdio: 'pipe',
      },
    );
    const read = (file: string) => readFileSync(`${dir}/${file}`, 'utf8');
    const features = (file: string): Feature[] =>
      read(file)
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Feature);
    const lineStations = new Map(
      readdirSync(`${dir}/public/line-stations`).map((f) => [
        f,
        JSON.parse(read(`public/line-stations/${f}`)) as unknown,
      ]),
    );
    return {
      routes: features('.work/build/routes.geojsonl'),
      restrictions: features('.work/build/closures.geojsonl').map((f) =>
        parseClosure(f.properties, f.geometry.type === 'Point'),
      ),
      marks: readdirSync(`${dir}/.work/build`)
        .filter((f) => /^stopmarks-z\d+\.geojsonl$/.test(f))
        .flatMap((f) => features(`.work/build/${f}`)),
      stations: readStations(read),
      lines: (
        JSON.parse(read('data/lines.json')) as {
          lines: { id: string; name: string; operator: string; colour: string }[];
        }
      ).lines,
      stopsOf: (line: string) =>
        lineStations.get(lineFile(line)) as {
          line: string;
          stations: { id: string; name: string; at: number[]; stopId: string; lineCount: number }[];
        },
      buckets: Object.fromEntries(
        readdirSync(`${dir}/.work/build`)
          .filter((f) => /^stations-z\d+\.geojsonl$/.test(f))
          .map((f) => [f, features(`.work/build/${f}`)]),
      ),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('omits a lone border way without local stops and keeps services serving the extract', () => {
  const foreignWays = Array.from({ length: 10 }, (_, i) => i + 10);
  const result = build(
    [
      relation(1, 'KDPN', [1, ...foreignWays], [999], ',service=long_distance'),
      relation(2, 'EC 57', [1, ...foreignWays], [2, 999]),
      relation(3, 'ICE 50', [1, ...foreignWays]),
      relation(4, 'IC 55', [1], [999]),
      relation(5, 'D25', [1, ...foreignWays], [2, 999], ',service=regional'),
      relation(6, '8358', [1, ...foreignWays], [999], ',service=long_distance'),
    ],
    [
      way(1, [
        [14.64, 52.5],
        [14.66, 52.57],
      ]),
    ],
    [station(2, 'Border station', [14.64, 52.5])],
  );
  const expected = [
    'longdistance||ec 57',
    'longdistance||ic 55',
    'longdistance||ice 50',
    'regional||d25',
  ];
  assert.deepEqual(result.lines.map((line) => line.id).sort(), expected);
  assert.deepEqual(
    [...new Set(result.routes.map((route) => route.properties.line))].sort(),
    expected,
  );
});

test('omits short clipped services and retains through routes and local terminals', () => {
  const outsideWays = Array.from({ length: 160 }, (_, i) => i + 100);
  const borderWays = Array.from({ length: 29 }, (_, i) =>
    way(i + 1, [
      [8 + i * 0.002, 47.6],
      [8 + (i + 1) * 0.002, 47.6],
    ]),
  );
  const clipped = (count: number) => [
    ...borderWays.slice(0, count).map((_, i) => i + 1),
    ...outsideWays,
  ];
  const result = build(
    [
      relation(1, 'RE20', clipped(3), [999], ',service=long_distance'),
      relation(2, 'IR36', clipped(5), [999], ',service=long_distance'),
      relation(3, '1632', clipped(7), [2, 3, 999], ',service=long_distance'),
      relation(4, 'IC 4', clipped(29), [999]),
      relation(5, 'IR75', clipped(4), [4, 999], ',service=long_distance'),
      relation(6, 'EN 414', [50, ...outsideWays], [999]),
    ],
    [
      ...borderWays,
      way(50, [
        [8, 47.61],
        [8.2, 47.61],
      ]),
    ],
    [
      station(2, 'Zgorzelec', [8, 47.6]),
      station(3, 'Pieńsk', [8.01, 47.6]),
      station(4, 'Konstanz', [8.004, 47.6]),
    ],
    { externalStopIds: ['2', '3'] },
  );
  const expected = ['longdistance||en 414', 'longdistance||ic 4', 'longdistance||ir75'];
  assert.deepEqual(result.lines.map((line) => line.id).sort(), expected);
  assert.deepEqual(
    [...new Set(result.routes.map((route) => route.properties.line))].sort(),
    expected,
  );
});

test('emits fallback stubs across the gap cut for a higher-zoom taper', () => {
  const result = build(
    [relation(1, 'RE1', [1, 2]), relation(2, 'RE2', [2])],
    [
      way(1, [
        [10, 52],
        [10.003, 52],
      ]),
      way(2, [
        [10.003, 52],
        [10.006, 52],
      ]),
    ],
  );
  const taper = result.routes.find((f) => f.properties.taper === 1);
  const stubs = result.routes.filter((f) => f.properties.taperFallback === 1);
  assert.ok(taper);
  assert.equal(stubs.length, 2);
  for (const stub of stubs) {
    assert.equal(stub.properties.line, taper.properties.line);
    assert.equal(stub.properties.offsetC, stub.properties.offset);
    assert.equal(taper.properties.offsetUpC, taper.properties.offsetUp);
    assert.equal(taper.properties.offsetDownC, taper.properties.offsetDown);
    assert.equal(stub.tippecanoe?.minzoom, MODE_SPECS.regional.minzoom);
    assert.equal(stub.tippecanoe?.maxzoom, taper.tippecanoe!.minzoom - 1);
    const main = result.routes.find(
      (f) =>
        f.properties.line === stub.properties.line &&
        f.geometry.type === 'LineString' &&
        !f.properties.taper &&
        !f.properties.taperFallback &&
        f.geometry.coordinates.some((p) =>
          stub.geometry.coordinates.some((q) => p[0] === q[0] && p[1] === q[1]),
        ),
    );
    assert.ok(main, 'stub meets trimmed route');
    assert.ok(
      stub.geometry.coordinates.some((p) =>
        taper.geometry.coordinates.some((q) => p[0] === q[0] && p[1] === q[1]),
      ),
      'stub covers taper gap',
    );
  }
});

test('writes served stations in ranked order and their zoom buckets', () => {
  const result = build(
    [relation(1, 'RE1', [1], [1, 2, 3, 5]), relation(2, 'RE2', [1], [1, 5])],
    [
      way(1, [
        [10, 52],
        [10.02, 52],
      ]),
    ],
    [
      station(3, 'C', [10.01234567, 52.000006]),
      station(2, 'B', [10.01, 52]),
      station(1, 'A Hbf', [10, 52]),
      station(4, 'Unserved', [10.03, 52]),
      station(5, 'D', [10.015, 52]),
    ],
  );
  assert.deepEqual(
    result.stations.map((s) => s.id),
    ['n1', 'n5', 'n2', 'n3'],
  );
  for (const { id } of result.lines) {
    assert.deepEqual(result.stopsOf(id), {
      line: id,
      stations: result.stations
        .filter((s) => s.lines.includes(id))
        .map(({ id, name, at, stopId, lines }) => ({
          id,
          name,
          at,
          stopId,
          lineCount: lines.length,
        })),
    });
  }
  assert.deepEqual(result.stations[3], {
    id: 'n3',
    name: 'C',
    at: [10.01235, 52.00001],
    lines: ['regional||re1'],
    uicRef: 'u3',
    stopId: '',
    rank: 2,
  });
  assert.deepEqual(result.stations[0].lines, ['regional||re1', 'regional||re2']);
  const bucketed = Object.entries(result.buckets).flatMap(([file, entries]) =>
    entries.map((f) => {
      assert.equal(file, `stations-z${markTileZoom(f.properties.rank)}.geojsonl`);
      return f.properties.id;
    }),
  );
  assert.deepEqual(bucketed.sort(), ['n1', 'n2', 'n3', 'n5']);
});

test('splits empty-network lines by distant components with stable numeric IDs', () => {
  const routes = [
    relation(20, 'RE7', [1]),
    relation(3, 'RE7', [2]),
    relation(11, 'RE7', [3]),
    relation(4, 'RE7', [4]),
  ];
  const ways = [
    way(1, [
      [10, 52],
      [10.01, 52],
    ]),
    way(2, [
      [10.01, 52],
      [10.02, 52],
    ]),
    way(3, [
      [11, 52],
      [11.01, 52],
    ]),
    way(4, [
      [11.01, 52],
      [11.02, 52],
    ]),
  ];
  const ids = (input: string[]) =>
    [...new Set(build(input, ways).routes.map((f) => f.properties.line))].sort();
  assert.deepEqual(ids(routes), ['regional||re7', 'regional||re7|relation-4']);
  assert.deepEqual(ids([...routes].reverse()), ids(routes));
});

test('keeps Hannover Stadtbahn IDs stable across tram and light rail tags', () => {
  const result = build(
    [
      'r20 Ttype=route,route=light_rail,ref=12,network:short=GVH,operator=ÜSTRA Mw1@',
      'r21 Ttype=route,route=tram,ref=12,network=GVH,operator=ÜSTRA Mw1@',
      'r22 Ttype=route,route=light_rail,ref=S4,network=GVH,operator=Transdev Mw2@',
      'r23 Ttype=route,route=light_rail,ref=S1,network=VBB,operator=S-Bahn Mw2@',
    ],
    [
      way(1, [
        [9.68, 52.37],
        [9.74, 52.38],
      ]),
      way(2, [
        [9.74, 52.38],
        [9.86, 52.4],
      ]),
    ],
  );

  assert.deepEqual(result.lines.map((line) => line.id).sort(), [
    'suburban|gvh|s4',
    'suburban|vbb|s1',
    'tram|gvh|12',
  ]);
  assert.ok(result.routes.some((route) => route.properties.line === 'tram|gvh|12'));
});

test('splits same-number tram entries from separate towns with their own line metadata', () => {
  const result = build(
    [
      tramRelation(
        20,
        '4',
        [1, 2],
        [1, 2],
        ',network:short=MDV,operator=LVB,colour=%23%0e4094,name=LeipzigA',
      ),
      tramRelation(
        21,
        '4',
        [2, 3],
        [2, 3],
        ',network:short=MDV,operator=LVB,colour=%23%0e4094,name=LeipzigBranch',
      ),
      tramRelation(
        30,
        '4',
        [4, 5],
        [4, 5],
        ',network:short=MDV,operator=HAVAG,colour=%23%ff0000,name=HalleA',
      ),
    ],
    [
      way(1, [
        [12.3, 51.3],
        [12.4, 51.3],
      ]),
      way(2, [
        [12.4, 51.3],
        [12.4, 51.31],
      ]),
      way(3, [
        [12.4, 51.31],
        [12.35, 51.31],
      ]),
      way(4, [
        [11.95, 51.47],
        [12.05, 51.47],
      ]),
      way(5, [
        [12.05, 51.47],
        [12.05, 51.48],
      ]),
    ],
    [
      station(1, 'Leipzig West', [12.3, 51.3]),
      station(2, 'Leipzig Mitte', [12.4, 51.3]),
      station(4, 'Halle West', [11.95, 51.47]),
      station(5, 'Halle Mitte', [12.05, 51.47]),
    ],
  );
  const ids = [...new Set(result.routes.map((f) => f.properties.line))].sort();
  assert.deepEqual(ids, ['tram|mdv|4', 'tram|mdv|4|relation-30']);
  const leipzig = result.lines.find((l) => l.id === 'tram|mdv|4')!;
  const halle = result.lines.find((l) => l.id === 'tram|mdv|4|relation-30')!;
  assert.equal(leipzig.name, 'LeipzigA');
  assert.equal(leipzig.operator, 'LVB');
  assert.equal(leipzig.colour, '#0e4094');
  assert.equal(halle.name, 'HalleA');
  assert.equal(halle.operator, 'HAVAG');
  assert.equal(halle.colour, '#ff0000');
});

test('emits collapsed route offsets and stop mark frame for shared long-distance lines', () => {
  const result = build(
    [
      relation(1, 'ICE1', [1], [1]),
      relation(2, 'ICE2', [1], [1]),
      relation(3, 'ICE3', [1], [1]),
      relation(4, 'ICE4', [1], [1]),
      relation(5, 'RE1', [1], [1]),
      relation(6, 'RE2', [1], [1]),
    ],
    [
      way(1, [
        [10, 52],
        [10.01, 52],
      ]),
    ],
    [station(1, 'Test', [10.001, 52])],
  );
  const routes = result.routes.filter((f) => !f.properties.taper && !f.properties.taperFallback);
  const ld = routes.filter((f) => f.properties.line.startsWith('longdistance|'));
  assert.equal(ld.length, 4);
  assert.equal(new Set(ld.map((f) => f.properties.offsetC)).size, 1);
  assert.ok(ld.every((f) => f.properties.ldCount === 4));
  assert.equal(ld.filter((f) => f.properties.ldRep === 1).length, 1);
  assert.equal(ld.filter((f) => f.properties.ldRep === 0).length, 3);
  assert.deepEqual(
    [...new Set(routes.map((f) => f.properties.offsetC))].sort((a, b) => a - b),
    [-1, 0, 1],
  );
  const marks = result.marks.filter((f) => f.properties.station === 'n1');
  const compact = marks.find((f) => f.properties.frame === 0);
  const expanded = marks.find((f) => f.properties.frame === 1);
  assert.ok(compact && expanded);
  assert.equal(compact.properties.mid, 0);
  assert.equal(compact.properties.span, 3);
  assert.equal(expanded.properties.mid, 0);
  assert.equal(expanded.properties.span, 6);
});

test('keeps stopping lanes separate from a non-stopping ICE in both frames', () => {
  const result = build(
    [relation(1, 'ICE1', [1]), relation(2, 'RE1', [1], [1]), relation(3, 'S1', [1], [1])],
    [
      way(1, [
        [10, 52],
        [10.01, 52],
      ]),
    ],
    [station(1, 'Test', [10.001, 52])],
  );
  const marks = result.marks.filter((f) => f.properties.station === 'n1');
  // The regional and suburban services keep opposite sides of the ICE
  // in both frames. Each gets its own bar without marking the ICE as a stop.
  for (const frame of [0, 1]) {
    const visible = marks.filter((f) => f.properties.frame === frame);
    assert.deepEqual(
      visible.map((f) => [f.properties.mid, f.properties.span]).sort((a, b) => a[0] - b[0]),
      [
        [-1, 1],
        [1, 1],
      ],
    );
  }
});

test('tapers and fallback stubs carry their segment collapsed frames', () => {
  const result = build(
    [
      relation(1, 'ICE1', [1, 2]),
      relation(2, 'ICE2', [2]),
      relation(3, 'ICE3', [2]),
      relation(4, 'RE1', [1, 2]),
    ],
    [
      way(1, [
        [10, 52],
        [10.006, 52],
      ]),
      way(2, [
        [10.006, 52],
        [10.012, 52],
      ]),
    ],
  );
  const taper = result.routes.find(
    (f) => f.properties.taper && f.properties.line.startsWith('longdistance|'),
  );
  assert.ok(taper);
  assert.equal(
    taper.properties.offsetC,
    (taper.properties.offsetUpC + taper.properties.offsetDownC) / 2,
  );
  assert.notDeepEqual(
    [taper.properties.offsetUpC, taper.properties.offsetDownC],
    [taper.properties.offsetUp, taper.properties.offsetDown],
  );
  assert.equal(taper.properties.ldCount, 3);
  const stubs = result.routes.filter(
    (f) => f.properties.taperFallback && f.properties.line === taper.properties.line,
  );
  assert.ok(stubs.some((f) => f.properties.ldCount === 3));
  assert.ok(
    stubs.some(
      (f) => f.properties.ldCount === undefined && f.properties.offsetC === f.properties.offset,
    ),
  );
});

test('the build preserves train evidence separately from shared OSM ways', () => {
  const day = '2026-12-17';
  const usual: Point[] = [
    [10, 52],
    [10.01, 52],
  ];
  const result = build(
    [relation(1, 'RE1', [1]), relation(2, 'RE2', [2])],
    [
      way(1, usual),
      way(2, [
        [10, 52.001],
        [10.01, 52.001],
      ]),
    ],
    [],
    {
      snapshot: {
        day,
        closures: [
          {
            id: 'work',
            effect: 'single-track',
            begin: day,
            end: day,
            routes: [],
            from: { name: 'A', lat: 52, lon: 10 },
            to: { name: 'B', lat: 52, lon: 10.01 },
            windows: [],
          },
        ],
        notices: {
          work: [
            {
              line: 'regional||re1',
              departure: '08:30',
              usual,
              source: 'Fixture',
              change: { kind: 'slower', minutes: 5 },
            },
          ],
        },
      },
    },
  );
  assert.deepEqual(result.restrictions[0].serviceIds, ['regional||re1']);
  assert.deepEqual(result.restrictions[0].notices[0].change, { kind: 'slower', minutes: 5 });
});

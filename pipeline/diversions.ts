/** Compare a day's German rail timetables with mapped line alignments.
 * A different path is evidence of a timetable difference, not its cause. */
import { splitCsvLine } from './lib/gtfs-csv.ts';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readZipMembers } from './coach.ts';
import { clockSpans, type Closure } from './closures.ts';
import {
  buildRailGraph,
  metres,
  nearestNode,
  routeBetween,
  type Coord,
  type RailWay,
  type RoutedPath,
} from './lib/railpath.ts';
import type { TrainNotice } from '../shared/construction.ts';

export const feeds = ['fv', 'rv'] as const;
type Feed = (typeof feeds)[number];
export const archive = (feed: Feed, day: string) =>
  `${process.env.WORK_DIR ?? '.work'}/build/${feed}-${day}.zip`;

export async function fetchRailTimetables(day: string) {
  for (const feed of feeds) {
    const file = archive(feed, day);
    try {
      const response = await fetch(
        `https://download.gtfs.de/germany/${feed}_free/latest-shapes.zip`,
        { signal: AbortSignal.timeout(600000) },
      );
      if (!response.ok) throw Error('HTTP ' + response.status);
      const zip = Buffer.from(await response.arrayBuffer());
      readZipMembers(zip, ['feed_info.txt']);
      writeFileSync(file + '.part', zip);
      renameSync(file + '.part', file);
      console.log(`==> ${feed}: ${zip.length} bytes of rail timetable`);
    } catch (error) {
      console.warn(`==> ${feed} timetable unavailable`, error);
    }
  }
}

type Tables = Map<string, Buffer>;
function* rows(tables: Tables, table: string) {
  const buf = tables.get(table + '.txt')!;
  const first = buf.indexOf(10);
  if (first < 0) throw Error('Missing header: ' + table);
  const cols = splitCsvLine(buf.toString('utf8', 0, first).trim());
  for (let a = first + 1, b: number; a < buf.length; a = b + 1) {
    b = buf.indexOf(10, a);
    if (b < 0) b = buf.length;
    if (a === b) continue;
    const data = splitCsvLine(buf.toString('utf8', a, b).trimEnd());
    yield (key: string) => data[cols.indexOf(key)] ?? '';
  }
}

export function activeServices(tables: Tables, day: string) {
  const date = day.replaceAll('-', '');
  const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][
    new Date(day).getUTCDay()
  ];
  const active = new Set<string>();
  for (const v of rows(tables, 'calendar'))
    if (v('start_date') <= date && date <= v('end_date') && v(weekday) === '1')
      active.add(v('service_id'));
  for (const v of rows(tables, 'calendar_dates'))
    if (v('date') === date) {
      if (v('exception_type') === '1') active.add(v('service_id'));
      if (v('exception_type') === '2') active.delete(v('service_id'));
    }
  return active;
}
const refKey = (s: string) => s.toUpperCase().replace(/\s/g, '');
interface Call {
  name: string;
  at: Coord;
  dep: string;
  arr: string;
  dist: number;
  seq: number;
}
interface Trip {
  ref: string;
  shape: string;
  calls: Call[];
}
export function scheduledTrips(tables: Tables, day: string, refs: Set<string>) {
  const active = activeServices(tables, day);
  const routes = new Map<string, string>();
  for (const v of rows(tables, 'routes')) {
    const ref = refKey(v('route_short_name'));
    if (v('route_type') === '2' && refs.has(ref)) routes.set(v('route_id'), ref);
  }
  const trips = new Map<string, Trip>();
  for (const v of rows(tables, 'trips')) {
    const ref = routes.get(v('route_id'));
    if (ref && active.has(v('service_id')) && v('shape_id'))
      trips.set(v('trip_id'), { ref, shape: v('shape_id'), calls: [] });
  }
  const stops = new Map<string, Pick<Call, 'name' | 'at'>>();
  for (const v of rows(tables, 'stops')) {
    const at: Coord = [Number(v('stop_lon')), Number(v('stop_lat'))];
    if (at.every(Number.isFinite) && v('stop_name'))
      stops.set(v('stop_id'), { name: v('stop_name').replace(/ Gl\. \d+$/, ''), at });
  }
  for (const v of rows(tables, 'stop_times')) {
    const trip = trips.get(v('trip_id'));
    if (!trip) continue;
    const stop = stops.get(v('stop_id'));
    if (!stop || !v('shape_dist_traveled')) {
      trips.delete(v('trip_id'));
      continue;
    }
    trip.calls.push({
      ...stop,
      dep: v('departure_time').padStart(8, '0'),
      arr: v('arrival_time').padStart(8, '0'),
      seq: Number(v('stop_sequence')),
      dist: Number(v('shape_dist_traveled')),
    });
  }
  for (const t of trips.values()) t.calls.sort((a, b) => a.seq - b.seq);
  return trips;
}

export function withinWindow(c: Closure, day: string, dep: string, arr: string) {
  if (![dep, arr].every((t) => /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(t)) || dep >= arr)
    return false;
  return clockSpans(c, day).some(([a, b]) => dep >= a && arr <= b);
}

interface Line {
  ref: string;
  id: string;
  wayIds: string[];
  mode: string;
}
export interface Work {
  closure: Closure;
  path: RoutedPath;
  lines: string[];
}
interface Candidate {
  work: Work;
  line: string;
  trip: Trip;
  calls: Call[];
  usual: Coord[];
}

// Retain geometry only for calls that leave and rejoin the same mapped line.
// The mapped interval itself must traverse ways in a full closure.
function candidates(
  day: string,
  line: Line,
  trips: Trip[],
  works: Work[],
  ways: Map<string, RailWay>,
) {
  const rail = line.wayIds.flatMap((id) => ways.get(id) ?? []);
  const graph = buildRailGraph(rail);
  const cache = new Map<Coord, number>();
  const classify = (at: Coord) => {
    if (!cache.has(at)) {
      const close = nearestNode(graph, at, 900) !== null;
      cache.set(
        at,
        close ? 1 : rail.some((w) => w.coords.some((p) => metres(at, p) < 3000)) ? 0 : -1,
      );
    }
    return cache.get(at)!;
  };
  const result: Candidate[] = [];
  const paths = new Map<string, RoutedPath | null>();
  for (const trip of trips) {
    let last = -1;
    for (const [i, call] of trip.calls.entries()) {
      if (classify(call.at) !== 1) continue;
      const start = last;
      last = i;
      if (start < 0 || i - start < 2) continue;
      const calls = trip.calls.slice(start, i + 1);
      if (!calls.some((s) => classify(s.at) === -1)) continue;
      const first = calls[0];
      const key = first.at.join() + ':' + call.at.join();
      if (!paths.has(key)) paths.set(key, routeBetween(graph, first.at, call.at, { snapM: 900 }));
      const usual = paths.get(key);
      if (
        !usual ||
        metres(usual.coords[0], first.at) > 1000 ||
        metres(usual.coords.at(-1)!, call.at) > 1000
      )
        continue;
      for (const work of works) {
        if (!withinWindow(work.closure, day, first.dep, call.arr)) continue;
        if (!work.path.wayIds.some((w) => usual.wayIds.includes(w))) continue;
        result.push({ work, line: line.id, trip, calls, usual: usual.coords });
      }
    }
  }
  return result;
}

interface ShapePoint {
  at: Coord;
  dist: number;
  seq: number;
}
// shapes.txt can exceed 300 MB. Skip irrelevant rows before decoding them.
function selectedShapes(buf: Buffer, wanted: Set<string>) {
  const shapes = new Map<string, ShapePoint[]>();
  const first = buf.indexOf(10);
  const fields = splitCsvLine(buf.toString('utf8', 0, first).trim());
  const [id, lat, lon, seq, dist] = [
    'shape_id',
    'shape_pt_lat',
    'shape_pt_lon',
    'shape_pt_sequence',
    'shape_dist_traveled',
  ].map((k) => fields.indexOf(k));
  if (first < 0 || Math.min(id, lat, lon, seq, dist) < 0) throw Error('Missing GTFS shape columns');
  for (let a = first + 1, b: number; a < buf.length; a = b + 1) {
    b = buf.indexOf(10, a);
    if (b < 0) b = buf.length;
    if (id === 0 && buf[a] !== 34 && !wanted.has(buf.toString('utf8', a, buf.indexOf(44, a))))
      continue;
    const p = splitCsvLine(buf.toString('utf8', a, b));
    if (!wanted.has(p[id])) continue;
    const shape = shapes.get(p[id]) ?? [];
    shape.push({
      at: [Number(p[lon]), Number(p[lat])],
      dist: Number(p[dist]),
      seq: Number(p[seq]),
    });
    shapes.set(p[id], shape);
  }
  for (const s of shapes.values()) s.sort((a, b) => a.seq - b.seq);
  return shapes;
}

// Reject even a sparsely sampled shape that cuts through the closed section.
function nearPath(point: Coord, path: Coord[], radius: number) {
  const scale = Math.cos((point[1] * Math.PI) / 180);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i];
    const x = (a[0] - point[0]) * scale,
      y = a[1] - point[1];
    const dx = (b[0] - a[0]) * scale,
      dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x + t * dx, y + t * dy) * 111320 < radius) return true;
  }
  return false;
}

function compact(points: Coord[]) {
  const out: Coord[] = [];
  for (const point of points) {
    if (!out.length || metres(point, out.at(-1)!) >= 400 || point === points.at(-1))
      out.push(point);
  }
  return out.map(([x, y]): Coord => [+x.toFixed(5), +y.toFixed(5)]);
}

export function inferredNotice(candidate: Candidate, shape: ShapePoint[]): TrainNotice | null {
  const { line, work, calls, usual } = candidate;
  const first = calls[0],
    last = calls.at(-1)!;
  const path = shape
    .filter((p) => p.dist >= first.dist - 1 && p.dist <= last.dist + 1)
    .map((p) => p.at);
  if (
    path.length < 3 ||
    path.some((p, i) => !p.every(Number.isFinite) || (i > 0 && metres(path[i - 1], p) > 10000))
  )
    return null;
  if (metres(path[0], first.at) > 900 || metres(path.at(-1)!, last.at) > 900) return null;
  const via = calls.slice(1, -1).filter((s) => !nearPath(s.at, usual, 3000));
  if (!via.length || via.some((s) => !nearPath(s.at, path, 900))) return null;
  const closed = work.path.coords;
  const middle = closed[Math.floor((closed.length - 1) / 2)];
  if (!nearPath(middle, usual, 500) || nearPath(middle, path, 1500)) return null;
  // Trains may call at either end of the works but must avoid the interior.
  for (const p of compact(closed)) {
    if (metres(p, closed[0]) > 1000 && metres(p, closed.at(-1)!) > 1000 && nearPath(p, path, 200))
      return null;
  }
  return {
    line,
    departure: first.dep.slice(0, 5),
    endpoints: [first.name, last.name],
    source: 'GTFS.de · DELFI e.V. · OpenStreetMap contributors',
    inferred: true,
    usual: compact(usual),
    change: { kind: 'rerouted', via: via.map((s) => s.name).join(', '), path: compact(path) },
  };
}

export function matchFeed(
  tables: Tables,
  day: string,
  lines: Line[],
  works: Work[],
  ways: Map<string, RailWay>,
) {
  const trips = scheduledTrips(tables, day, new Set(lines.map((l) => refKey(l.ref))));
  const matches = lines.flatMap((line) =>
    candidates(
      day,
      line,
      [...trips.values()].filter((t) => t.ref === refKey(line.ref)),
      works.filter((w) => w.lines.includes(line.id)),
      ways,
    ),
  );
  if (!matches.length) return new Map<string, TrainNotice[]>();
  const shapes = selectedShapes(
    tables.get('shapes.txt')!,
    new Set(matches.map((m) => m.trip.shape)),
  );
  const notices = new Map<string, TrainNotice[]>();
  for (const m of matches.sort((a, b) => a.calls[0].dep.localeCompare(b.calls[0].dep))) {
    const id = m.work.closure.id;
    const list = notices.get(id) ?? [];
    if (
      list.some(
        (n) =>
          n.line === m.line &&
          n.endpoints?.[0] === m.calls[0].name &&
          n.endpoints[1] === m.calls.at(-1)!.name,
      )
    )
      continue;
    const notice = inferredNotice(m, shapes.get(m.trip.shape) ?? []);
    if (notice) {
      list.push(notice);
      notices.set(id, list);
    }
  }
  console.log(
    `==> ${trips.size} active trips, ${matches.length} candidates, ${notices.size} matched closures`,
  );
  return notices;
}

export function importDiversions(
  day: string,
  lines: Map<string, Line>,
  works: Work[],
  rail: RailWay[],
) {
  const ids = new Set(works.flatMap((w) => w.lines));
  const ways = new Map(rail.map((w) => [w.id, w]));
  const out = new Map<string, TrainNotice[]>();
  for (const feed of feeds) {
    const file = archive(feed, day);
    if (!existsSync(file)) continue;
    try {
      const tables = readZipMembers(
        readFileSync(file),
        ['calendar', 'calendar_dates', 'trips', 'stop_times', 'routes', 'stops', 'shapes'].map(
          (t) => t + '.txt',
        ),
      );
      const relevant = [...lines.values()].filter(
        (l) => ids.has(l.id) && (l.mode === 'longdistance') === (feed === 'fv'),
      );
      for (const [id, notices] of matchFeed(tables, day, relevant, works, ways))
        out.set(id, [...(out.get(id) ?? []), ...notices]);
    } catch (error) {
      console.warn('Skipping ' + feed + ' timetable', error);
    }
  }
  return out;
}

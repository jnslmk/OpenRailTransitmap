/**
 * Punctuality for the lines DB's station record cannot cover: trams, U-Bahn
 * and the operators outside it.
 *
 * Source: gtfs.de's Germany-wide GTFS-Realtime feed (CC BY-SA 4.0) as archived
 * by mirror.traines.eu, with gtfs.de's weekly timetables (CC BY 4.0) from the
 * same archive. These are not recorded departure times: a value is the delay
 * the feed last predicted for a stop, sampled every 20 minutes, and only every
 * `SAMPLE_EVERY_DAYS`th day of the window is read.
 *
 * Two stages, so that matching can be changed without downloading again:
 *   1. per day: keep the last prediction per trip and stop, in
 *      `.work/local/days/`;
 *   2. join those to the line registry and aggregate into
 *      `data/punctuality-local.json`.
 *
 * Run: npm run build:punctuality-local   (~60 GB of downloads the first time)
 */

import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import type { ReadableStream } from 'node:stream/web';
import { createBrotliDecompress } from 'node:zlib';

import { splitCsvLine } from './coach.ts';
import { readTripUpdates, tarEntries } from './lib/gtfs-rt.ts';
import {
  Aggregator,
  BUCKET_EDGES,
  ON_TIME_THRESHOLD_MIN,
  punctualityName,
  type LineScore,
  type PunctualityFile,
} from './punctuality.ts';
import { namesMatch } from './stop-ids.ts';

const ARCHIVE = 'http://mirror.traines.eu';
const WORK = '.work/local';
const OUT_PATH = 'data/punctuality-local.json';
export const ATTRIBUTION =
  'Live predictions: gtfs.de GTFS-Realtime (CC BY-SA 4.0), archived by mirror.traines.eu';

/** 5 and 7 share no factor, so the sample walks through every weekday evenly. */
const SAMPLE_EVERY_DAYS = 5;
const SNAPSHOT_EVERY_MIN = 20;
/** A prediction made longer than this before departure says nothing yet. */
const PREDICTION_HORIZON_S = 20 * 60;
/** Below this share of known trip ids, the timetable is the wrong one. */
const MIN_TRIP_MATCH = 0.7;

/** A line needs this much spread before a sample of days can speak for it. */
export const MIN_SAMPLE_DAYS = 20;
export const MIN_SAMPLE_MONTHS = 6;

const MIN_STATIONS_SHARED = 3;
const MIN_LINE_SHARE = 0.5;
const MIN_ROUTE_SHARE = 0.4;

export const FLAG_CARRIED = 1;
export const FLAG_TRIP_ALL_ZERO = 2;
export const FLAG_CANCELLED = 4;
/** route, stop, delay in minutes, planned seconds after midnight, flags. */
export const EVENT_FIELDS = 5;

export interface DayRoute {
  ref: string;
  agency: string;
  type: number;
  stops: number[];
}

export interface DayMeta {
  day: string;
  offset: string;
  timetable: string;
  tripMatch: number;
  snapshots: number;
  routes: DayRoute[];
  stops: string[];
}

const isTramType = (t: number) => t === 0 || t === 1 || t === 900 || (t >= 400 && t <= 405);
const isRailType = (t: number) => t === 2 || (t >= 100 && t <= 117);

/* ---------------------------------------------------------------- matching */

const normaliseRef = (ref: string) =>
  ref
    .toLowerCase()
    .replace(/^rnv\s+/, '')
    .replace(/\s+/g, '');

/** Drop what names a platform or a direction rather than the stop. */
function cleanStop(name: string): string {
  return name
    .replace(/\s*(->|>).*$/, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/,\s*(einstieg|ausstieg|gleis\b.*|bahnsteig\b.*|steig\b.*|m?\d+\b.*)$/i, '')
    .replace(/\s+(gl\.?\s*\d|gleis\s*\d|steig\s+\w+|bstg\.?\s*\d|ri\.\s).*$/i, '')
    .replace(/\s+(einstieg|ausstieg|u)$/i, '')
    .replace(/^D-(?=\p{Lu})/u, 'Düsseldorf ')
    .replace(/str\b\.?/gi, 'straße')
    .replace(/\bpl\./gi, 'platz')
    .trim();
}

export const stopKey = (name: string) => punctualityName(cleanStop(name));

/**
 * The line station a feed stop names. Feed names lead with the town, with or
 * without a comma ("Nordhausen, Bahnhofsplatz", "Augsburg Curtiusstraße"),
 * which the map's station names usually leave out. Abbreviated names are
 * accepted only when they can mean one station of the line.
 */
export function stationResolver(stations: readonly string[]): (feed: string) => string | null {
  const exact = new Map<string, string>();
  for (const s of stations) exact.set(stopKey(s), s);
  const cache = new Map<string, string | null>();
  return (feed) => {
    let hit = cache.get(feed);
    if (hit !== undefined) return hit;
    const cleaned = cleanStop(feed);
    const full = punctualityName(cleaned);
    const comma = feed.indexOf(', ');
    const words = full.split(' ');
    hit =
      exact.get(full) ??
      (comma > 0 ? exact.get(stopKey(feed.slice(comma + 2))) : undefined) ??
      (words.length > 1 ? exact.get(words.slice(1).join(' ')) : undefined) ??
      (words.length > 2 ? exact.get(words.slice(2).join(' ')) : undefined) ??
      null;
    if (hit === null) {
      const loose = [...exact.values()].filter((s) => namesMatch(cleanStop(s), cleaned));
      if (loose.length === 1) hit = loose[0];
    }
    cache.set(feed, hit);
    return hit;
  };
}

export interface TargetLine {
  id: string;
  ref: string;
  mode: string;
  stations: string[];
  resolve: (feed: string) => string | null;
}

export function targetLines(
  registry: readonly { id: string; ref: string; mode: string }[],
  lineStations: Record<string, string[]>,
): Map<string, TargetLine[]> {
  const byRef = new Map<string, TargetLine[]>();
  for (const line of registry) {
    if (!['tram', 'subway', 'regional', 'suburban'].includes(line.mode)) continue;
    const stations = lineStations[line.id];
    if (!stations?.length || !line.ref) continue;
    const key = normaliseRef(line.ref);
    const list = byRef.get(key) ?? [];
    list.push({ ...line, stations, resolve: stationResolver(stations) });
    byRef.set(key, list);
  }
  return byRef;
}

/** The registry lines one timetable route runs as. */
export function matchRoute(
  route: { ref: string; type: number },
  stopNames: readonly string[],
  lines: Map<string, TargetLine[]>,
): TargetLine[] {
  const candidates = lines.get(normaliseRef(route.ref));
  if (!candidates) return [];
  return candidates.filter((line) => {
    const tramLine = line.mode === 'tram' || line.mode === 'subway';
    // Tram-trains are filed as rail in the timetable and as trams on the map.
    if (isTramType(route.type) ? !tramLine : !isRailType(route.type) || line.mode === 'subway') {
      return false;
    }
    const hits = new Set<string>();
    let resolved = 0;
    for (const name of stopNames) {
      const station = line.resolve(name);
      if (!station) continue;
      resolved++;
      hits.add(station);
    }
    return (
      hits.size >= MIN_STATIONS_SHARED &&
      hits.size >= line.stations.length * MIN_LINE_SHARE &&
      resolved >= stopNames.length * MIN_ROUTE_SHARE
    );
  });
}

/* ----------------------------------------------------------- stage 1: days */

interface Timetable {
  dir: string;
  routes: { ref: string; agency: string; type: number }[];
  stops: string[];
  trips: Map<string, { route: number; seq: number[]; stop: number[]; dep: number[] }>;
  allTrips: Set<string>;
}

async function zipRows(zip: string, member: string, row: (line: string) => void): Promise<void> {
  const unzip = spawn('unzip', ['-p', zip, member], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise<number | null>((resolve) => unzip.on('close', resolve));
  for await (const line of createInterface({ input: unzip.stdout, crlfDelay: Infinity })) row(line);
  const code = await done;
  if (code !== 0) throw new Error(`unzip ${member} from ${zip} exited ${code}`);
}

async function zipTable(
  zip: string,
  member: string,
  row: (get: (column: string) => string) => void,
): Promise<void> {
  let head: string[] | null = null;
  await zipRows(zip, member, (line) => {
    const fields = splitCsvLine(line);
    if (!head) head = fields.map((h) => h.replace(/^\uFEFF/, ''));
    else row((column) => fields[head!.indexOf(column)] ?? '');
  });
}

async function download(url: string, path: string): Promise<void> {
  if (existsSync(path)) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'openrailtransitmap-pipeline' } });
      if (!res.ok || !res.body) throw new Error(`${res.status} ${url}`);
      await pipeline(
        Readable.fromWeb(res.body as ReadableStream),
        createWriteStream(`${path}.part`),
      );
      await rename(`${path}.part`, path);
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      console.warn(`  retrying ${url}: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, attempt * 15_000));
    }
  }
}

const seconds = (clock: string) => {
  const [h, m, s] = clock.split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

async function loadTimetable(dir: string): Promise<Timetable> {
  const zip = `${WORK}/timetable-${dir}.zip`;
  await download(`${ARCHIVE}/german-gtfs/${dir}/latest.zip`, zip);
  const agencies = new Map<string, string>();
  await zipTable(zip, 'agency.txt', (get) => agencies.set(get('agency_id'), get('agency_name')));
  const table: Timetable = { dir, routes: [], stops: [], trips: new Map(), allTrips: new Set() };
  const routeIndex = new Map<string, number>();
  await zipTable(zip, 'routes.txt', (get) => {
    const type = Number(get('route_type'));
    if (!isTramType(type) && !isRailType(type)) return;
    routeIndex.set(get('route_id'), table.routes.length);
    table.routes.push({
      ref: get('route_short_name'),
      agency: agencies.get(get('agency_id')) ?? '',
      type,
    });
  });
  await zipTable(zip, 'trips.txt', (get) => {
    const id = get('trip_id');
    table.allTrips.add(id);
    const route = routeIndex.get(get('route_id'));
    if (route !== undefined) table.trips.set(id, { route, seq: [], stop: [], dep: [] });
  });
  const stopIndex = new Map<string, number>();
  const nameIndex = new Map<string, number>();
  await zipTable(zip, 'stops.txt', (get) => {
    const name = get('stop_name');
    let index = nameIndex.get(name);
    if (index === undefined) {
      index = table.stops.length;
      table.stops.push(name);
      nameIndex.set(name, index);
    }
    stopIndex.set(get('stop_id'), index);
  });
  let columns: number[] | null = null;
  await zipRows(zip, 'stop_times.txt', (line) => {
    if (!columns) {
      const head = splitCsvLine(line).map((h) => h.replace(/^\uFEFF/, ''));
      columns = ['trip_id', 'departure_time', 'stop_id', 'stop_sequence'].map((c) =>
        head.indexOf(c),
      );
      if (columns[0] !== 0 || columns.includes(-1)) throw new Error('unexpected stop_times.txt');
      return;
    }
    const trip = table.trips.get(line.slice(0, line.indexOf(',')));
    if (!trip) return;
    const fields = splitCsvLine(line);
    trip.seq.push(Number(fields[columns[3]]));
    trip.stop.push(stopIndex.get(fields[columns[2]]) ?? -1);
    trip.dep.push(seconds(fields[columns[1]]));
  });
  return table;
}

interface TripState {
  delay: Int32Array;
  flags: Uint8Array;
  seen: Uint8Array;
}

async function extractDay(day: string, table: Timetable): Promise<DayMeta | null> {
  const archive = `${WORK}/rt-${day}.tar.br`;
  await download(`${ARCHIVE}/german-gtfs-rt/${day}.tar.br`, archive);
  const compact = day.replaceAll('-', '');
  const states = new Map<string, TripState>();
  let offset = '';
  let snapshots = 0;
  let updates = 0;
  let known = 0;
  const wanted = (name: string) =>
    name.endsWith('.pbf') && Number(name.split('T')[1]?.slice(3, 5)) % SNAPSHOT_EVERY_MIN === 0;
  const stream = createReadStream(archive).pipe(createBrotliDecompress());
  for await (const { name, body } of tarEntries(stream, wanted)) {
    const stamp = name.split('/').pop()!;
    if (!stamp.startsWith(day)) continue;
    const now = seconds(stamp.slice(11, 19));
    offset ||= stamp.slice(19, 25);
    snapshots++;
    readTripUpdates(body, (u) => {
      updates++;
      if (table.allTrips.has(u.tripId)) known++;
      const trip = table.trips.get(u.tripId);
      if (!trip || (u.startDate && u.startDate !== compact)) return;
      const n = trip.seq.length;
      let state = states.get(u.tripId);
      if (!state) {
        state = { delay: new Int32Array(n), flags: new Uint8Array(n), seen: new Uint8Array(n) };
        states.set(u.tripId, state);
      }
      const bySeq = new Map(u.stops.map((s) => [s.stopSequence, s]));
      // A delay holds for every following stop until the feed says otherwise.
      let delay: number | null = null;
      for (let i = 0; i < n - 1; i++) {
        const own = bySeq.get(trip.seq[i]);
        if (own && own.departureDelay !== null) delay = own.departureDelay;
        const cancelled = u.cancelled || !!own?.skipped;
        if (!cancelled && delay === null) continue;
        if (!u.cancelled && now < trip.dep[i] - PREDICTION_HORIZON_S) continue;
        state.seen[i] = 1;
        state.delay[i] = cancelled ? 0 : Math.floor(delay! / 60);
        state.flags[i] = cancelled
          ? FLAG_CANCELLED
          : own && own.departureDelay !== null
            ? 0
            : FLAG_CARRIED;
      }
    });
  }
  await rm(archive);

  const tripMatch = updates ? known / updates : 0;
  const events: number[] = [];
  const routes: DayRoute[] = table.routes.map((r) => ({ ...r, stops: [] }));
  const routeStops = table.routes.map(() => new Set<number>());
  for (const [id, state] of states) {
    const trip = table.trips.get(id)!;
    const allZero = state.seen.every(
      (s, i) => !s || (state.delay[i] === 0 && !(state.flags[i] & FLAG_CANCELLED)),
    );
    for (let i = 0; i < state.seen.length; i++) {
      routeStops[trip.route].add(trip.stop[i]);
      if (!state.seen[i]) continue;
      events.push(
        trip.route,
        trip.stop[i],
        state.delay[i],
        trip.dep[i],
        state.flags[i] | (allZero ? FLAG_TRIP_ALL_ZERO : 0),
      );
    }
  }
  routeStops.forEach((set, i) => (routes[i].stops = [...set]));
  const meta: DayMeta = {
    day,
    offset,
    timetable: table.dir,
    tripMatch: Math.round(tripMatch * 1000) / 1000,
    snapshots,
    routes,
    stops: table.stops,
  };
  if (tripMatch < MIN_TRIP_MATCH) {
    console.warn(`  ${day}: only ${(tripMatch * 100).toFixed(0)}% of trips in ${table.dir}`);
    return null;
  }
  await writeFile(`${WORK}/days/${day}.bin`, new Uint8Array(Int32Array.from(events).buffer));
  await writeFile(`${WORK}/days/${day}.json`, JSON.stringify(meta));
  return meta;
}

/** Every `step`th day of the months `from`..`to`, both inclusive. */
export function sampleDays(from: string, to: string, step = SAMPLE_EVERY_DAYS): string[] {
  const [y, m] = to.split('-').map(Number);
  const end = Date.UTC(y, m, 0);
  const days: string[] = [];
  for (let t = Date.parse(`${from}-01T00:00:00Z`); t <= end; t += step * 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

export async function extract(days: readonly string[]): Promise<void> {
  await mkdir(`${WORK}/days`, { recursive: true });
  const index = await (await fetch(`${ARCHIVE}/german-gtfs/`)).text();
  const dirs = [...index.matchAll(/href="(\d{4}-\d\d-\d\d)\/"/g)].map((x) => x[1]).sort();
  let table: Timetable | null = null;
  const use = async (dir: string) => {
    if (table?.dir === dir) return table;
    if (table) await rm(`${WORK}/timetable-${table.dir}.zip`, { force: true });
    table = null;
    table = await loadTimetable(dir);
    return table;
  };
  for (const [i, day] of days.entries()) {
    if (existsSync(`${WORK}/days/${day}.json`)) continue;
    const at = dirs.filter((d) => d <= day).length - 1;
    let meta: DayMeta | null = null;
    // The week's timetable first; the one before it if the feed lagged behind.
    for (const dir of [dirs[at], dirs[at - 1]].filter(Boolean)) {
      try {
        meta = await extractDay(day, await use(dir));
      } catch (err) {
        console.warn(`  ${day}: ${(err as Error).message}`);
      }
      if (meta) break;
    }
    console.log(
      `${i + 1}/${days.length} ${day}: ` +
        (meta ? `${meta.snapshots} snapshots, ${meta.tripMatch} trips matched` : 'skipped'),
    );
  }
}

/* ------------------------------------------------------- stage 2: aggregate */

export async function aggregate(
  days: readonly string[],
  lines: Map<string, TargetLine[]>,
  skipFlags = 0,
): Promise<{ scores: Record<string, LineScore>; used: string[] }> {
  const agg = new Aggregator();
  const spread = new Map<string, Set<string>>();
  const used: string[] = [];
  for (const day of days) {
    if (!existsSync(`${WORK}/days/${day}.json`)) continue;
    used.push(day);
    const meta = JSON.parse(await readFile(`${WORK}/days/${day}.json`, 'utf8')) as DayMeta;
    const bytes = await readFile(`${WORK}/days/${day}.bin`);
    const events = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    const matched = meta.routes.map((r) =>
      matchRoute(
        r,
        r.stops.map((s) => meta.stops[s] ?? ''),
        lines,
      ),
    );
    const midnight = Date.parse(`${day}T00:00:00${meta.offset}`);
    for (let i = 0; i < events.length; i += EVENT_FIELDS) {
      const flags = events[i + 4];
      if (flags & skipFlags) continue;
      for (const line of matched[events[i]]) {
        const station = line.resolve(meta.stops[events[i + 1]] ?? '');
        if (!station) continue;
        agg.add(
          line.id,
          station,
          events[i + 2],
          !!(flags & FLAG_CANCELLED),
          new Date(midnight + events[i + 3] * 1000),
        );
        let seen = spread.get(line.id);
        if (!seen) spread.set(line.id, (seen = new Set()));
        seen.add(day);
      }
    }
  }
  const scores = Object.fromEntries(
    Object.entries(agg.result()).filter(([id]) => {
      const seen = [...(spread.get(id) ?? [])];
      return (
        seen.length >= MIN_SAMPLE_DAYS &&
        new Set(seen.map((d) => d.slice(0, 7))).size >= MIN_SAMPLE_MONTHS
      );
    }),
  );
  return { scores, used };
}

async function main(): Promise<void> {
  const db = JSON.parse(await readFile('data/punctuality.json', 'utf8')) as PunctualityFile;
  const { from, to } = db.window;
  const days = sampleDays(from, to);
  console.log(`window ${from}..${to}: ${days.length} sample days`);
  await extract(days);
  const registry = (
    JSON.parse(await readFile('data/lines.json', 'utf8')) as {
      lines: { id: string; ref: string; mode: string }[];
    }
  ).lines;
  const lineStations = JSON.parse(await readFile('data/line-stations.json', 'utf8')) as Record<
    string,
    string[]
  >;
  const { scores, used } = await aggregate(days, targetLines(registry, lineStations));
  const out = {
    generated: new Date().toISOString().slice(0, 10),
    source: `${ARCHIVE}/german-gtfs-rt/`,
    attribution: ATTRIBUTION,
    window: db.window,
    sample: { everyDays: SAMPLE_EVERY_DAYS, daysRead: used.length },
    onTimeThresholdMin: ON_TIME_THRESHOLD_MIN,
    bucketEdges: BUCKET_EDGES,
    lines: scores,
  };
  await writeFile(OUT_PATH, `${JSON.stringify(out)}\n`);
  console.log(`${Object.keys(scores).length} lines -> ${OUT_PATH} (${used.length} days)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

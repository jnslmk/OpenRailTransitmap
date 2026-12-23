/**
 * Short departure-prediction samples for FlixBus long-distance coach lines.
 *
 * Source: FlixBus EU GTFS-Realtime trip updates archived daily by
 * mirror.traines.eu (`flixbus-gtfs-rt/`), joined to FlixBus EU static GTFS
 * timetables archived weekly by mirror.traines.eu (`transitous-gtfs/`).
 *
 * Unlike `punctuality.ts` (DB recorded departures) and `punctuality-local.ts`
 * (rolling 12-month local transit estimates), FlixBus GTFS-RT carries only
 * relative delay predictions on roughly a fifth to a quarter of scheduled
 * departures. Results stay in `data/punctuality-samples.json` as honest
 * `DepartureSample` records (inspector-only; no cancellation bands, station
 * breakdowns, or journey-reliability probabilities).
 *
 * Two stages, so aggregation thresholds can be adjusted without re-downloading:
 *   1. per RT archive day: join snapshots to active scheduled pickup departures
 *      and cache best pre-departure predictions in `.work/flixbus/rt/`;
 *   2. merge across the target window, apply coverage/sample floors, and update
 *      FlixBus entries in `data/punctuality-samples.json` while preserving
 *      non-FlixBus entries (such as `tram|gvh|12`).
 *
 * Run: npm run build:punctuality-flixbus
 * Env overrides:
 *   FLIXBUS_FROM=YYYY-MM-DD   start of UTC service-day window (inclusive)
 *   FLIXBUS_TO=YYYY-MM-DD     end of UTC service-day window (inclusive)
 *   FLIXBUS_WEEKS=2           number of complete Mon-Sun weeks when dates omitted
 *   FLIXBUS_SNAPSHOT_MIN=2    snapshot sampling interval in minutes (default 2)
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

import type { DepartureSample } from '../src/punctuality.ts';
import { COACH_SOURCES, splitCsvLine } from './coach.ts';
import { readTripUpdates, tarEntries } from './lib/gtfs-rt.ts';
import { ON_TIME_THRESHOLD_MIN } from './punctuality.ts';

const ARCHIVE = 'http://mirror.traines.eu';
const WORK = '.work/flixbus';
const OUT_PATH = 'data/punctuality-samples.json';

const FLIXBUS_SOURCE = COACH_SOURCES.find((s) => s.name === 'flixbus')!;

/** Keep the last explicit prediction within 20 minutes before scheduled departure. */
export const PREDICTION_HORIZON_S = 20 * 60;
/** Drop implausible >=12h delay glitches, matching punctuality-local.ts. */
export const MAX_DELAY_S = 12 * 3600;
/** Reporting floors for a line to appear in `data/punctuality-samples.json`. */
export const MIN_PREDICTED = 10;
export const MIN_COVERAGE = 0.05;

export interface FlixStop {
  stopId: string;
  /** Scheduled departure in seconds after 00:00:00 UTC of the trip's service date. */
  depSec: number;
  pickup: boolean;
}

export interface FlixTrip {
  lineId: string;
  serviceId: string;
  stops: Map<number, FlixStop>;
  maxSeq: number;
}

export interface FlixTimetable {
  dir: string;
  /** service_id -> calendar rule */
  calendars: Map<string, { start: string; end: string; days: boolean[] }>;
  /** compact YYYYMMDD -> { added, removed } service_ids */
  exceptions: Map<string, { added: Set<string>; removed: Set<string> }>;
  /** trip_id -> trip metadata & stops (only for registry-matched FlixBus routes) */
  trips: Map<string, FlixTrip>;
}

/** One best pre-departure prediction observed for (serviceDay, tripId, stopSeq). */
export interface PredictionHit {
  lineId: string;
  serviceDay: string;
  tripId: string;
  stopSeq: number;
  snapTs: number;
  delaySec: number;
}

/* ----------------------------------------------------------- date helpers */

export function addDays(isoDay: string, delta: number): string {
  const t = Date.parse(`${isoDay}T00:00:00Z`) + delta * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function dateRange(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

/**
 * Pick the latest `weeks` complete Monday-Sunday weeks whose RT archives exist,
 * including `to + 1` so overnight departures on the last day are captured.
 */
export function selectWindow(rtDays: readonly string[], weeks = 2): { from: string; to: string } {
  const sorted = [...rtDays].sort();
  if (sorted.length < 2) throw new Error('Not enough RT archive days available');
  const available = new Set(sorted);
  // Find the latest Sunday where `sunday + 1` is also archived.
  let endSunday: string | null = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const day = sorted[i];
    if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0 && available.has(addDays(day, 1))) {
      endSunday = day;
      break;
    }
  }
  if (!endSunday) {
    const to = sorted[sorted.length - 2];
    const from = addDays(to, -(weeks * 7 - 1));
    return { from: from < sorted[0] ? sorted[0] : from, to };
  }
  const from = addDays(endSunday, -(weeks * 7 - 1));
  return { from: from < sorted[0] ? sorted[0] : from, to: endSunday };
}

/** Normalize a FlixBus `route_short_name` to its registry line id. */
export function flixLineId(routeShortName: string): string {
  const ref = routeShortName.startsWith(FLIXBUS_SOURCE.refPrefix)
    ? routeShortName.slice(FLIXBUS_SOURCE.refPrefix.length)
    : routeShortName;
  return `coach|${FLIXBUS_SOURCE.name}|${ref.trim().toLowerCase()}`;
}

/** Pick the latest weekly timetable snapshot on or before `day`. */
export function pickTimetableDir(dirs: readonly string[], day: string): string {
  const sorted = [...dirs].sort();
  if (!sorted.length) throw new Error('No transitous-gtfs timetable snapshots available');
  let best = sorted[0];
  for (const d of sorted) {
    if (d <= day) best = d;
    else break;
  }
  return best;
}

export function activeServicesForDay(table: FlixTimetable, isoDay: string): Set<string> {
  const compact = isoDay.replaceAll('-', '');
  // Date.getUTCDay(): 0=Sun..6=Sat -> map to 0=Mon..6=Sun
  const dow = (new Date(`${isoDay}T00:00:00Z`).getUTCDay() + 6) % 7;
  const active = new Set<string>();
  for (const [serviceId, cal] of table.calendars) {
    if (cal.start <= compact && compact <= cal.end && cal.days[dow]) {
      active.add(serviceId);
    }
  }
  const exc = table.exceptions.get(compact);
  if (exc) {
    for (const id of exc.added) active.add(id);
    for (const id of exc.removed) active.delete(id);
  }
  return active;
}

/** Count scheduled pickup departures per line for one UTC service day. */
export function scheduledDeparturesForDay(
  table: FlixTimetable,
  isoDay: string,
): Map<string, number> {
  const active = activeServicesForDay(table, isoDay);
  const counts = new Map<string, number>();
  for (const trip of table.trips.values()) {
    if (!active.has(trip.serviceId)) continue;
    let n = 0;
    for (const [seq, st] of trip.stops) {
      if (seq < trip.maxSeq && st.pickup) n++;
    }
    if (n > 0) counts.set(trip.lineId, (counts.get(trip.lineId) ?? 0) + n);
  }
  return counts;
}

/* ----------------------------------------------------------- percentile math */

/** Linear-interpolated percentile over a sorted array (matches numpy/R type 7). */
export function quantile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Aggregate per-departure predictions into `DepartureSample` records.
 * Deduplicates by `(serviceDay, tripId, stopSeq)`, keeping the latest snapshot
 * timestamp (`snapTs`) before scheduled departure.
 */
export function aggregateFlixbus(
  hits: Iterable<PredictionHit>,
  scheduledByLine: ReadonlyMap<string, number>,
  window: { from: string; to: string },
  {
    thresholdMin = ON_TIME_THRESHOLD_MIN,
    minPredicted = MIN_PREDICTED,
    minCoverage = MIN_COVERAGE,
  } = {},
): Record<string, DepartureSample> {
  const best = new Map<string, PredictionHit>();
  for (const hit of hits) {
    if (hit.serviceDay < window.from || hit.serviceDay > window.to) continue;
    if (Math.abs(hit.delaySec) >= MAX_DELAY_S) continue;
    const key = `${hit.serviceDay}|${hit.tripId}|${hit.stopSeq}`;
    const prev = best.get(key);
    if (!prev || hit.snapTs > prev.snapTs) best.set(key, hit);
  }

  const delaysByLine = new Map<string, number[]>();
  for (const hit of best.values()) {
    let list = delaysByLine.get(hit.lineId);
    if (!list) delaysByLine.set(hit.lineId, (list = []));
    list.push(hit.delaySec);
  }

  const thresholdSec = thresholdMin * 60;
  const out: Record<string, DepartureSample> = {};
  for (const lineId of [...delaysByLine.keys()].sort()) {
    const delays = delaysByLine.get(lineId)!;
    const scheduled = scheduledByLine.get(lineId) ?? 0;
    if (delays.length < minPredicted) continue;
    if (scheduled > 0 && delays.length / scheduled < minCoverage) continue;
    const onTime = delays.filter((d) => d < thresholdSec).length;
    const clampedMin = delays.map((d) => Math.max(0, d) / 60).sort((a, b) => a - b);
    out[lineId] = {
      source: 'flixbus',
      from: window.from,
      to: window.to,
      thresholdMin,
      predicted: delays.length,
      onTime,
      ...(scheduled > 0 ? { scheduled } : {}),
      median: round2(quantile(clampedMin, 0.5)),
      p90: round2(quantile(clampedMin, 0.9)),
    };
  }
  return out;
}

/** Merge new FlixBus samples into an existing samples map, preserving other sources. */
export function mergeDepartureSamples(
  existing: Readonly<Record<string, DepartureSample>>,
  flixbus: Readonly<Record<string, DepartureSample>>,
): Record<string, DepartureSample> {
  const merged: Record<string, DepartureSample> = {};
  for (const [id, sample] of Object.entries(existing)) {
    if (sample.source !== 'flixbus') merged[id] = sample;
  }
  for (const id of Object.keys(flixbus).sort()) {
    merged[id] = flixbus[id];
  }
  return merged;
}

/* ----------------------------------------------------------- I/O & stage 1 */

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
      await new Promise((r) => setTimeout(r, attempt * 10_000));
    }
  }
}

async function zipTable(
  zip: string,
  member: string,
  row: (get: (column: string) => string) => void,
): Promise<void> {
  const unzip = spawn('unzip', ['-p', zip, member], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise<number | null>((resolve) => unzip.on('close', resolve));
  let head: string[] | null = null;
  for await (const raw of createInterface({ input: unzip.stdout, crlfDelay: Infinity })) {
    const line = raw.replace(/\r$/, '');
    if (!line) continue;
    const fields = splitCsvLine(line);
    if (!head) head = fields.map((h) => h.replace(/^\uFEFF/, ''));
    else row((column) => fields[head!.indexOf(column)] ?? '');
  }
  const code = await done;
  if (code !== 0) throw new Error(`unzip ${member} from ${zip} exited ${code}`);
}

const clockToSec = (clock: string): number => {
  const parts = clock.split(':');
  if (parts.length !== 3) return Number.NaN;
  const [h, m, s] = parts.map(Number);
  return h * 3600 + m * 60 + s;
};

async function loadTimetable(dir: string, coachIds: ReadonlySet<string>): Promise<FlixTimetable> {
  const zip = `${WORK}/eu_flixbus-${dir}.zip`;
  await download(`${ARCHIVE}/transitous-gtfs/${dir}/eu_flixbus.gtfs.zip`, zip);

  const keepAgency = new Set(FLIXBUS_SOURCE.agencies);
  const routeToLine = new Map<string, string>();
  await zipTable(zip, 'routes.txt', (get) => {
    if (!keepAgency.has(get('agency_id'))) return;
    const lineId = flixLineId(get('route_short_name'));
    if (coachIds.has(lineId)) routeToLine.set(get('route_id'), lineId);
  });

  const calendars: FlixTimetable['calendars'] = new Map();
  await zipTable(zip, 'calendar.txt', (get) => {
    calendars.set(get('service_id'), {
      start: get('start_date'),
      end: get('end_date'),
      days: [
        get('monday') === '1',
        get('tuesday') === '1',
        get('wednesday') === '1',
        get('thursday') === '1',
        get('friday') === '1',
        get('saturday') === '1',
        get('sunday') === '1',
      ],
    });
  });

  const exceptions: FlixTimetable['exceptions'] = new Map();
  await zipTable(zip, 'calendar_dates.txt', (get) => {
    const date = get('date');
    const type = get('exception_type');
    if (type !== '1' && type !== '2') return;
    let entry = exceptions.get(date);
    if (!entry) {
      entry = { added: new Set(), removed: new Set() };
      exceptions.set(date, entry);
    }
    if (type === '1') entry.added.add(get('service_id'));
    else entry.removed.add(get('service_id'));
  });

  const trips = new Map<string, FlixTrip>();
  await zipTable(zip, 'trips.txt', (get) => {
    const lineId = routeToLine.get(get('route_id'));
    if (!lineId) return;
    trips.set(get('trip_id'), {
      lineId,
      serviceId: get('service_id'),
      stops: new Map(),
      maxSeq: 0,
    });
  });

  await zipTable(zip, 'stop_times.txt', (get) => {
    const trip = trips.get(get('trip_id'));
    if (!trip) return;
    const seq = Number(get('stop_sequence'));
    const depSec = clockToSec(get('departure_time'));
    if (!Number.isFinite(seq) || !Number.isFinite(depSec)) return;
    if (seq > trip.maxSeq) trip.maxSeq = seq;
    trip.stops.set(seq, {
      stopId: get('stop_id'),
      depSec,
      pickup: get('pickup_type') !== '1',
    });
  });

  return { dir, calendars, exceptions, trips };
}

export interface DayMatchContext {
  isoDay: string;
  midnightUtc: number;
  table: FlixTimetable;
  active: ReadonlySet<string>;
}

/**
 * Match one GTFS-RT `TripUpdate` at `snapTs` against candidate service days and
 * record the latest valid pre-departure prediction per `(serviceDay, tripId, stopSeq)`.
 */
export function matchTripUpdate(
  u: {
    tripId: string;
    startDate: string;
    cancelled: boolean;
    stops: readonly {
      stopSequence: number;
      departureDelay: number | null;
      stopId: string;
      skipped: boolean;
    }[];
  },
  snapTs: number,
  byCompact: ReadonlyMap<string, DayMatchContext>,
  best: Map<string, PredictionHit>,
): void {
  if (u.cancelled || !u.startDate) return;
  const ctx = byCompact.get(u.startDate);
  if (!ctx) return;
  const trip = ctx.table.trips.get(u.tripId);
  if (!trip || !ctx.active.has(trip.serviceId)) return;
  for (const s of u.stops) {
    if (s.departureDelay === null || s.skipped) continue;
    if (Math.abs(s.departureDelay) >= MAX_DELAY_S) continue;
    if (s.stopSequence >= trip.maxSeq) continue;
    const st = trip.stops.get(s.stopSequence);
    if (!st || !st.pickup) continue;
    if (s.stopId && s.stopId !== st.stopId) continue;
    const depTs = ctx.midnightUtc + st.depSec;
    if (!(snapTs >= depTs - PREDICTION_HORIZON_S && snapTs <= depTs)) continue;
    const key = `${ctx.isoDay}|${u.tripId}|${s.stopSequence}`;
    const prev = best.get(key);
    if (!prev || snapTs > prev.snapTs) {
      best.set(key, {
        lineId: trip.lineId,
        serviceDay: ctx.isoDay,
        tripId: u.tripId,
        stopSeq: s.stopSequence,
        snapTs,
        delaySec: s.departureDelay,
      });
    }
  }
}

const CACHE_VERSION = 2;

interface DayCache {
  version: number;
  rtDay: string;
  snapshotEveryMin: number;
  snapshots: number;
  /** Compact tuples: [lineId, serviceDay, tripId, stopSeq, snapTs, delaySec] */
  hits: [string, string, string, number, number, number][];
}

async function extractRtDay(
  rtDay: string,
  timetableForDay: (serviceDay: string) => Promise<{
    table: FlixTimetable;
    active: Set<string>;
  }>,
  snapshotEveryMin: number,
): Promise<DayCache> {
  const cachePath = `${WORK}/rt/${rtDay}.json`;
  if (existsSync(cachePath)) {
    const cached = JSON.parse(await readFile(cachePath, 'utf8')) as Partial<DayCache>;
    if (cached.version === CACHE_VERSION && cached.snapshotEveryMin === snapshotEveryMin) {
      return cached as DayCache;
    }
  }

  // Always extract all three candidate service days (rtDay - 1 for overnight
  // trips, rtDay, and rtDay + 1 for UTC/CET boundary) so the per-day cache is
  // window-independent across overlapping refreshes.
  const candidateDays = [addDays(rtDay, -1), rtDay, addDays(rtDay, 1)];
  const byCompact = new Map<string, DayMatchContext>();
  for (const isoDay of candidateDays) {
    const { table, active } = await timetableForDay(isoDay);
    byCompact.set(isoDay.replaceAll('-', ''), {
      isoDay,
      midnightUtc: Date.parse(`${isoDay}T00:00:00Z`) / 1000,
      table,
      active,
    });
  }

  const archive = `${WORK}/rt-${rtDay}.tar.br`;
  await download(`${ARCHIVE}/flixbus-gtfs-rt/${rtDay}.tar.br`, archive);

  const best = new Map<string, PredictionHit>();
  let snapshots = 0;
  const wanted = (name: string) => {
    if (!name.endsWith('.gtfsrt')) return false;
    if (snapshotEveryMin <= 2) return true;
    const min = Number(name.split('T')[1]?.slice(3, 5));
    return Number.isFinite(min) && min % snapshotEveryMin === 0;
  };

  const stream = createReadStream(archive).pipe(createBrotliDecompress());
  for await (const { name, body } of tarEntries(stream, wanted)) {
    const stamp = name
      .split('/')
      .pop()!
      .replace(/\.gtfsrt$/, '');
    const snapTs = Math.floor(Date.parse(stamp) / 1000);
    if (!Number.isFinite(snapTs)) continue;
    snapshots++;
    readTripUpdates(body, (u) => matchTripUpdate(u, snapTs, byCompact, best));
  }
  await rm(archive, { force: true });

  const cache: DayCache = {
    version: CACHE_VERSION,
    rtDay,
    snapshotEveryMin,
    snapshots,
    hits: [...best.values()].map((h) => [
      h.lineId,
      h.serviceDay,
      h.tripId,
      h.stopSeq,
      h.snapTs,
      h.delaySec,
    ]),
  };
  await writeFile(cachePath, JSON.stringify(cache));
  return cache;
}

async function listArchiveDates(url: string, pattern: RegExp): Promise<string[]> {
  const res = await fetch(url, { headers: { 'user-agent': 'openrailtransitmap-pipeline' } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const html = await res.text();
  return [...new Set([...html.matchAll(pattern)].map((m) => m[1]))].sort();
}

async function main(): Promise<void> {
  await mkdir(`${WORK}/rt`, { recursive: true });

  const registry = (
    JSON.parse(await readFile('data/lines.json', 'utf8')) as {
      lines: { id: string; ref: string; mode: string }[];
    }
  ).lines;
  const coachIds = new Set(registry.filter((l) => l.mode === 'coach').map((l) => l.id));

  const rtDays = await listArchiveDates(
    `${ARCHIVE}/flixbus-gtfs-rt/`,
    /href="(\d{4}-\d\d-\d\d)\.tar\.br"/g,
  );
  const timetableDirs = await listArchiveDates(
    `${ARCHIVE}/transitous-gtfs/`,
    /href="(\d{4}-\d\d-\d\d)\/"/g,
  );

  const weeks = Number(process.env.FLIXBUS_WEEKS) || 2;
  const snapshotEveryMin = Number(process.env.FLIXBUS_SNAPSHOT_MIN) || 2;
  const window =
    process.env.FLIXBUS_FROM && process.env.FLIXBUS_TO
      ? { from: process.env.FLIXBUS_FROM, to: process.env.FLIXBUS_TO }
      : selectWindow(rtDays, weeks);

  const serviceDays = dateRange(window.from, window.to);
  // Read RT archives from `from` through `to + 1` (if available) to catch overnight trips.
  const rtAvailable = new Set(rtDays);
  const rtNeeded = dateRange(window.from, addDays(window.to, 1)).filter((d) => rtAvailable.has(d));

  console.log(
    `FlixBus window ${window.from}..${window.to} (${serviceDays.length} service days, ${rtNeeded.length} RT archives, ${coachIds.size} coach lines)`,
  );

  const loadedTables = new Map<string, FlixTimetable>();
  const activeCache = new Map<string, Set<string>>();
  const timetableForDay = async (serviceDay: string) => {
    const dir = pickTimetableDir(timetableDirs, serviceDay);
    let table = loadedTables.get(dir);
    if (!table) {
      console.log(`  loading timetable ${dir}...`);
      table = await loadTimetable(dir, coachIds);
      loadedTables.set(dir, table);
    }
    let active = activeCache.get(serviceDay);
    if (!active) {
      active = activeServicesForDay(table, serviceDay);
      activeCache.set(serviceDay, active);
    }
    return { table, active };
  };

  // Compute scheduled pickup departures across the window.
  const scheduledByLine = new Map<string, number>();
  for (const day of serviceDays) {
    const { table } = await timetableForDay(day);
    for (const [lineId, count] of scheduledDeparturesForDay(table, day)) {
      scheduledByLine.set(lineId, (scheduledByLine.get(lineId) ?? 0) + count);
    }
  }
  const totalScheduled = [...scheduledByLine.values()].reduce((a, b) => a + b, 0);
  console.log(
    `Scheduled pickup departures: ${totalScheduled.toLocaleString('en')} across ${scheduledByLine.size}/${coachIds.size} coach lines`,
  );

  // Stage 1: extract per-RT-day best predictions.
  const allHits: PredictionHit[] = [];
  for (const [i, rtDay] of rtNeeded.entries()) {
    const cache = await extractRtDay(rtDay, timetableForDay, snapshotEveryMin);
    console.log(
      `  [${i + 1}/${rtNeeded.length}] ${rtDay}: ${cache.snapshots} snapshots, ${cache.hits.length} hits`,
    );
    for (const [lineId, serviceDay, tripId, stopSeq, snapTs, delaySec] of cache.hits) {
      allHits.push({ lineId, serviceDay, tripId, stopSeq, snapTs, delaySec });
    }
  }

  // Stage 2: aggregate and merge into data/punctuality-samples.json.
  const flixbus = aggregateFlixbus(allHits, scheduledByLine, window);
  const existing = existsSync(OUT_PATH)
    ? (JSON.parse(await readFile(OUT_PATH, 'utf8')) as Record<string, DepartureSample>)
    : {};
  const merged = mergeDepartureSamples(existing, flixbus);
  await writeFile(OUT_PATH, `${JSON.stringify(merged, null, 2)}\n`);

  const flixEntries = Object.values(flixbus);
  const totalPredicted = flixEntries.reduce((s, e) => s + e.predicted, 0);
  const totalOnTime = flixEntries.reduce((s, e) => s + e.onTime, 0);
  const totalLineScheduled = flixEntries.reduce((s, e) => s + (e.scheduled ?? 0), 0);
  console.log(
    `Wrote ${flixEntries.length} FlixBus lines (${Object.keys(merged).length} total entries) -> ${OUT_PATH}`,
  );
  if (totalPredicted > 0) {
    console.log(
      `  predicted: ${totalPredicted.toLocaleString('en')} / ${totalLineScheduled.toLocaleString('en')} (${((totalPredicted / totalLineScheduled) * 100).toFixed(1)}%), on-time (<${ON_TIME_THRESHOLD_MIN}m): ${((totalOnTime / totalPredicted) * 100).toFixed(1)}%`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

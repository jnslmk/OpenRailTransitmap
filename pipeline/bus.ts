/**
 * Two-tier local and regional bus lines from gtfs.de (DELFI aggregate).
 *
 * Unlike rail (OSM) and long-distance coach (FlixBus GTFS, 32 MB), the DELFI
 * local-transit feed with OSM-derived road shapes (`latest-shapes.zip`) is
 * ~1.25 GiB. Every table is streamed out of the archive via `unzip -p` so peak
 * memory stays modest, and only shapes for the kept representative trips are
 * ever parsed.
 *
 * Two tiers based on trips on the busiest Wednesday in the feed's calendar
 * window (avoiding holiday weeks):
 *   - `bustrunk`: >= 48 trips/weekday (frequent/trunk corridors, z10+)
 *   - `bus`:      4–47 trips/weekday (regular local/regional buses, z12+)
 *   - < 4 trips/weekday (school/market runs): dropped
 *
 * Licence: schedule data DELFI e.V. via gtfs.de (CC BY 4.0); `shapes.txt`
 * derived from OpenStreetMap (ODbL 1.0). Never committed; only derived tiles
 * and lean metadata ship.
 */

import { splitCsvLine } from './lib/gtfs-csv.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { pathToFileURL } from 'node:url';

import { fallbackColour, normaliseColour, textOn } from '../shared/lnvg.ts';
import { clipToBbox, splitOnGaps, type Bbox } from './coach.ts';
import type { Coord } from './lib/track.ts';

const WORK = process.env.WORK_DIR ?? '.work';
const OUT = `${WORK}/build`;
const CACHE = `${WORK}/bus`;

export const BUS_FEED_URL = 'https://download.gtfs.de/germany/nv_free/latest-shapes.zip';
export const BUS_ROUTES_PATH = `${OUT}/bus-routes.geojsonl`;
export const BUS_META_PATH = `${OUT}/bus-meta.json`;

/** Trips per busiest weekday separating frequent trunk buses from regular local buses. */
export const BUS_TRUNK_MIN_TRIPS = 48;
/** Minimum trips per busiest weekday to appear on the map (drops school/market runs). */
export const BUS_LOCAL_MIN_TRIPS = 4;
/** Split shape polylines across consecutive-point gaps wider than this (km). */
export const BUS_MAX_SHAPE_GAP_KM = 10;

const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class BusFeedError extends Error {}

export const isBusRouteType = (routeType: number): boolean =>
  routeType === 3 || (routeType >= 700 && routeType <= 717);

export interface BusStop {
  id: string;
  name: string;
  lon: number;
  lat: number;
}

export interface BusLineMeta {
  id: string;
  ref: string;
  name: string;
  mode: 'bustrunk' | 'bus';
  colour: string;
  colourSource: 'feed' | 'fallback';
  operator: string;
  network: string;
  stops: number;
  ways: number;
  tripsPerDay: number;
  stopIds: string[];
  bbox: Bbox;
}

export interface BusMetaSnapshot {
  generated: string;
  weekday: string;
  lines: BusLineMeta[];
  stops: BusStop[];
}

export type TableReader = (
  member: string,
  onLine: (line: string) => void,
  optional?: boolean,
) => Promise<void>;

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

function parseYmd(ymd: string): number | null {
  if (!/^\d{8}$/.test(ymd)) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  const ms = Date.UTC(y, m - 1, d);
  return Number.isNaN(ms) ? null : ms;
}

function formatYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');
}

/** Pick up to 5 Wednesdays in the 35-day window starting from `anchorYmd`. */
export function candidateWednesdays(anchorYmd: string): string[] {
  const start = parseYmd(anchorYmd);
  if (start === null) return [];
  const out: string[] = [];
  for (let d = 0; d < 35; d++) {
    const ms = start + d * 86_400_000;
    if (new Date(ms).getUTCDay() === 3) out.push(formatYmd(ms));
  }
  return out;
}

function shortHash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 4);
}

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

const inside = (b: Bbox, lon: number, lat: number) =>
  lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];

function computeBbox(parts: Coord[][]): Bbox {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const part of parts) {
    for (const [lon, lat] of part) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return [round5(w), round5(s), round5(e), round5(n)];
}

// ---------------------------------------------------------------------------
// Streaming CSV reader over ZIP
// ---------------------------------------------------------------------------

export function makeZipReader(zipPath: string): TableReader {
  return async (member, onLine, optional = false) => {
    const child = spawn('unzip', ['-p', zipPath, member], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    let spawnError: Error | null = null;
    child.on('error', (err) => {
      spawnError = err;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const done = new Promise<number | null>((resolve) => {
      child.on('close', resolve);
      child.on('error', () => resolve(null));
    });
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (line) onLine(line);
    }
    const code = await done;
    if (spawnError) {
      throw new BusFeedError(
        `unzip ${member} from ${zipPath} failed: ${(spawnError as Error).message}`,
      );
    }
    if (code !== 0) {
      if (optional && /not matched|caution: filename not matched/i.test(stderr)) return;
      throw new BusFeedError(`unzip ${member} from ${zipPath} exited ${code}: ${stderr.trim()}`);
    }
  };
}

async function readCsv(
  readMember: TableReader,
  member: string,
  onRow: (get: (col: string) => string) => void,
  optional = false,
): Promise<void> {
  let cols: Map<string, number> | null = null;
  await readMember(
    member,
    (line) => {
      const fields = splitCsvLine(line);
      if (!cols) {
        fields[0] = fields[0].replace(/^\uFEFF/, '');
        cols = new Map(fields.map((h, i) => [h.trim(), i]));
        return;
      }
      onRow((col) => {
        const idx = cols!.get(col);
        return idx === undefined ? '' : (fields[idx] ?? '');
      });
    },
    optional,
  );
}

// ---------------------------------------------------------------------------
// Core GTFS bus extraction
// ---------------------------------------------------------------------------

interface RawRoute {
  id: string;
  ref: string;
  longName: string;
  agency: string;
  rawColour: string;
}

interface RawStop {
  id: string;
  name: string;
  lon: number;
  lat: number;
  parent: string;
}

export interface BuiltBusNetwork {
  weekday: string;
  lines: BusLineMeta[];
  stops: BusStop[];
  /** Called once per kept route feature (already gap-split and clipped to bbox). */
  routeCount: number;
}

/**
 * Extract the two-tier bus network from GTFS tables, streaming route GeoJSON
 * features to `emitRoute` so polylines never have to sit in memory all at once.
 */
export async function buildBusNetwork(
  readMember: TableReader,
  bbox: Bbox,
  emitRoute: (feature: object) => void,
): Promise<BuiltBusNetwork> {
  // 1. Agencies
  const agencies = new Map<string, string>();
  await readCsv(readMember, 'agency.txt', (get) => {
    const id = get('agency_id');
    const name = get('agency_name').trim();
    if (id && name) agencies.set(id, name);
  });

  // 2. Bus routes
  const routes = new Map<string, RawRoute>();
  await readCsv(readMember, 'routes.txt', (get) => {
    const type = Number(get('route_type'));
    if (!isBusRouteType(type)) return;
    const id = get('route_id');
    const ref = get('route_short_name').trim();
    if (!id || !ref) return;
    const agency = agencies.get(get('agency_id')) ?? '';
    routes.set(id, {
      id,
      ref,
      longName: get('route_long_name').trim(),
      agency,
      rawColour: get('route_color').trim(),
    });
  });

  if (!routes.size) {
    return { weekday: '', lines: [], stops: [], routeCount: 0 };
  }

  // 3. Calendar + calendar_dates -> pick candidate Wednesdays and build service bitmask
  interface CalRow {
    serviceId: string;
    wednesday: boolean;
    start: string;
    end: string;
  }
  const calRows: CalRow[] = [];
  const startDateCounts = new Map<string, number>();
  await readCsv(
    readMember,
    'calendar.txt',
    (get) => {
      const start = get('start_date').trim();
      const end = get('end_date').trim();
      const serviceId = get('service_id');
      if (!serviceId || !start || !end) return;
      calRows.push({
        serviceId,
        wednesday: get('wednesday').trim() === '1',
        start,
        end,
      });
      startDateCounts.set(start, (startDateCounts.get(start) ?? 0) + 1);
    },
    true,
  );

  const calDates: { serviceId: string; date: string; type: number }[] = [];
  const addedDateCounts = new Map<string, number>();
  await readCsv(
    readMember,
    'calendar_dates.txt',
    (get) => {
      const serviceId = get('service_id');
      const date = get('date').trim();
      const type = Number(get('exception_type'));
      if (!serviceId || !date || (type !== 1 && type !== 2)) return;
      calDates.push({ serviceId, date, type });
      if (type === 1) addedDateCounts.set(date, (addedDateCounts.get(date) ?? 0) + 1);
    },
    true,
  );

  // Choose anchor date: most frequent start_date in calendar.txt, else earliest added date.
  let anchorYmd = '';
  if (startDateCounts.size) {
    anchorYmd = [...startDateCounts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0][0];
  } else if (addedDateCounts.size) {
    anchorYmd = [...addedDateCounts.keys()].sort()[0];
  }
  const wednesdays = candidateWednesdays(anchorYmd);
  if (!wednesdays.length) {
    return { weekday: '', lines: [], stops: [], routeCount: 0 };
  }

  const serviceMask = new Map<string, number>();
  for (const c of calRows) {
    if (!c.wednesday) continue;
    let mask = serviceMask.get(c.serviceId) ?? 0;
    for (let w = 0; w < wednesdays.length; w++) {
      if (wednesdays[w] >= c.start && wednesdays[w] <= c.end) mask |= 1 << w;
    }
    if (mask) serviceMask.set(c.serviceId, mask);
  }
  const wedIndex = new Map(wednesdays.map((d, i) => [d, i]));
  for (const cd of calDates) {
    const idx = wedIndex.get(cd.date);
    if (idx === undefined) continue;
    const prev = serviceMask.get(cd.serviceId) ?? 0;
    const next = cd.type === 1 ? prev | (1 << idx) : prev & ~(1 << idx);
    if (next) serviceMask.set(cd.serviceId, next);
    else serviceMask.delete(cd.serviceId);
  }

  // 4. Pass 1 over trips.txt: find busiest Wednesday
  const wedTotals = new Uint32Array(wednesdays.length);
  await readCsv(readMember, 'trips.txt', (get) => {
    if (!routes.has(get('route_id'))) return;
    const mask = serviceMask.get(get('service_id')) ?? 0;
    if (!mask) return;
    for (let w = 0; w < wednesdays.length; w++) {
      if (mask & (1 << w)) wedTotals[w]++;
    }
  });

  let bestWedIdx = 0;
  for (let w = 1; w < wednesdays.length; w++) {
    if (wedTotals[w] > wedTotals[bestWedIdx]) bestWedIdx = w;
  }
  const bestBit = 1 << bestWedIdx;
  const weekday = `${wednesdays[bestWedIdx].slice(0, 4)}-${wednesdays[bestWedIdx].slice(4, 6)}-${wednesdays[bestWedIdx].slice(6, 8)}`;

  // 5. Pass 2 over trips.txt: count trips & shapes per route on the busiest Wednesday
  interface RouteAcc {
    trips: number;
    shapes: Map<string, { count: number; repTripId: string }>;
  }
  const routeAcc = new Map<string, RouteAcc>();
  await readCsv(readMember, 'trips.txt', (get) => {
    const routeId = get('route_id');
    if (!routes.has(routeId)) return;
    const mask = serviceMask.get(get('service_id')) ?? 0;
    if (!(mask & bestBit)) return;
    const shapeId = get('shape_id').trim();
    if (!shapeId) return;
    let acc = routeAcc.get(routeId);
    if (!acc) {
      acc = { trips: 0, shapes: new Map() };
      routeAcc.set(routeId, acc);
    }
    acc.trips++;
    const sh = acc.shapes.get(shapeId);
    if (sh) sh.count++;
    else acc.shapes.set(shapeId, { count: 1, repTripId: get('trip_id') });
  });

  // Select kept routes and candidate representative trips (top 1–2 shapes per route)
  interface KeptRoute {
    raw: RawRoute;
    trips: number;
    primaryShapeId: string;
    primaryTripId: string;
    secondaryShapeId: string | null;
    secondaryTripId: string | null;
  }
  const kept: KeptRoute[] = [];
  const wantedTrips = new Set<string>();
  for (const [routeId, acc] of routeAcc) {
    if (acc.trips < BUS_LOCAL_MIN_TRIPS) continue;
    const ranked = [...acc.shapes.entries()].sort((a, b) => b[1].count - a[1].count);
    if (!ranked.length) continue;
    const [primaryShapeId, primary] = ranked[0];
    wantedTrips.add(primary.repTripId);
    let secondaryShapeId: string | null = null;
    let secondaryTripId: string | null = null;
    if (ranked.length > 1 && ranked[1][1].count >= Math.max(2, Math.floor(primary.count * 0.15))) {
      secondaryShapeId = ranked[1][0];
      secondaryTripId = ranked[1][1].repTripId;
      wantedTrips.add(secondaryTripId);
    }
    kept.push({
      raw: routes.get(routeId)!,
      trips: acc.trips,
      primaryShapeId,
      primaryTripId: primary.repTripId,
      secondaryShapeId,
      secondaryTripId,
    });
  }

  if (!kept.length) {
    return { weekday, lines: [], stops: [], routeCount: 0 };
  }

  // 6. stops.txt: resolve raw stop_id -> parent_station
  const rawStops = new Map<string, RawStop>();
  await readCsv(readMember, 'stops.txt', (get) => {
    const id = get('stop_id');
    const lon = Number(get('stop_lon'));
    const lat = Number(get('stop_lat'));
    if (!id || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
    rawStops.set(id, {
      id,
      name: get('stop_name').trim(),
      lon,
      lat,
      parent: get('parent_station').trim(),
    });
  });

  const resolveParent = (stopId: string): RawStop | undefined => {
    const s = rawStops.get(stopId);
    if (!s) return undefined;
    if (s.parent && rawStops.has(s.parent)) return rawStops.get(s.parent);
    return s;
  };

  // 7. stop_times.txt: collect stop sequences ONLY for wantedTrips
  const tripStops = new Map<string, { seq: number; parentId: string }[]>();
  {
    let cols: Map<string, number> | null = null;
    let tripCol = -1;
    let stopCol = -1;
    let seqCol = -1;
    await readMember('stop_times.txt', (line) => {
      if (!cols) {
        const fields = splitCsvLine(line);
        fields[0] = fields[0].replace(/^\uFEFF/, '');
        cols = new Map(fields.map((h, i) => [h.trim(), i]));
        tripCol = cols.get('trip_id') ?? -1;
        stopCol = cols.get('stop_id') ?? -1;
        seqCol = cols.get('stop_sequence') ?? -1;
        return;
      }
      if (tripCol === 0 && line.charCodeAt(0) !== 34) {
        const comma = line.indexOf(',');
        const fastId = comma < 0 ? line : line.slice(0, comma);
        if (!wantedTrips.has(fastId)) return;
      }
      const fields = splitCsvLine(line);
      const tripId = fields[tripCol] ?? '';
      if (!wantedTrips.has(tripId)) return;
      const parent = resolveParent(fields[stopCol] ?? '');
      if (!parent) return;
      const seq = Number(fields[seqCol]);
      let list = tripStops.get(tripId);
      if (!list) {
        list = [];
        tripStops.set(tripId, list);
      }
      list.push({ seq: Number.isFinite(seq) ? seq : list.length, parentId: parent.id });
    });
  }

  const orderedParents = (tripId: string): string[] => {
    const rows = tripStops.get(tripId);
    if (!rows?.length) return [];
    rows.sort((a, b) => a.seq - b.seq);
    const out: string[] = [];
    for (const r of rows) {
      if (out[out.length - 1] !== r.parentId) out.push(r.parentId);
    }
    return out;
  };

  // Determine final shapes to load + derive names & stop sets
  interface PreparedRoute {
    raw: RawRoute;
    mode: 'bustrunk' | 'bus';
    trips: number;
    name: string;
    shapeIds: string[];
    parentStopIds: string[];
    baseId: string;
    endpointKey: string;
  }
  const prepared: PreparedRoute[] = [];
  const wantedShapes = new Set<string>();
  const baseIdCounts = new Map<string, number>();

  for (const k of kept) {
    const primaryStops = orderedParents(k.primaryTripId);
    const shapeIds = [k.primaryShapeId];
    wantedShapes.add(k.primaryShapeId);

    const stopSet = new Set<string>(primaryStops);
    if (k.secondaryShapeId && k.secondaryTripId) {
      const secStops = orderedParents(k.secondaryTripId);
      const endpointsDiffer =
        secStops.length > 0 &&
        (secStops[0] !== primaryStops[0] ||
          secStops[secStops.length - 1] !== primaryStops[primaryStops.length - 1]);
      if (endpointsDiffer) {
        shapeIds.push(k.secondaryShapeId);
        wantedShapes.add(k.secondaryShapeId);
        for (const s of secStops) stopSet.add(s);
      }
    }

    const firstStop = primaryStops.length ? rawStops.get(primaryStops[0]) : undefined;
    const lastStop = primaryStops.length
      ? rawStops.get(primaryStops[primaryStops.length - 1])
      : undefined;
    let name = k.raw.longName;
    if (!name && firstStop && lastStop) {
      name =
        firstStop.id === lastStop.id
          ? `${firstStop.name} (Ring)`
          : `${firstStop.name} – ${lastStop.name}`;
    }
    const mode: 'bustrunk' | 'bus' = k.trips >= BUS_TRUNK_MIN_TRIPS ? 'bustrunk' : 'bus';
    const baseId = `${mode}|${k.raw.agency || 'bus'}|${k.raw.ref}`.toLowerCase();
    baseIdCounts.set(baseId, (baseIdCounts.get(baseId) ?? 0) + 1);

    prepared.push({
      raw: k.raw,
      mode,
      trips: k.trips,
      name: name || k.raw.ref,
      shapeIds,
      parentStopIds: [...stopSet],
      baseId,
      endpointKey: `${primaryStops[0] ?? ''}|${primaryStops[primaryStops.length - 1] ?? ''}|${k.raw.id}`,
    });
  }

  // 8. shapes.txt: stream ONLY wantedShapes
  const shapePoints = new Map<string, { seq: number; lon: number; lat: number }[]>();
  {
    let cols: Map<string, number> | null = null;
    let idCol = -1;
    let latCol = -1;
    let lonCol = -1;
    let seqCol = -1;
    await readMember('shapes.txt', (line) => {
      if (!cols) {
        const fields = splitCsvLine(line);
        fields[0] = fields[0].replace(/^\uFEFF/, '');
        cols = new Map(fields.map((h, i) => [h.trim(), i]));
        idCol = cols.get('shape_id') ?? -1;
        latCol = cols.get('shape_pt_lat') ?? -1;
        lonCol = cols.get('shape_pt_lon') ?? -1;
        seqCol = cols.get('shape_pt_sequence') ?? -1;
        return;
      }
      if (idCol === 0 && line.charCodeAt(0) !== 34) {
        const comma = line.indexOf(',');
        const fastId = comma < 0 ? line : line.slice(0, comma);
        if (!wantedShapes.has(fastId)) return;
      }
      const fields = splitCsvLine(line);
      const id = fields[idCol] ?? '';
      if (!wantedShapes.has(id)) return;
      const lon = Number(fields[lonCol]);
      const lat = Number(fields[latCol]);
      const seq = Number(fields[seqCol]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
      let pts = shapePoints.get(id);
      if (!pts) {
        pts = [];
        shapePoints.set(id, pts);
      }
      pts.push({ seq: Number.isFinite(seq) ? seq : pts.length, lon, lat });
    });
  }

  // Sort shapes once
  const shapeCoords = new Map<string, Coord[]>();
  for (const [id, pts] of shapePoints) {
    pts.sort((a, b) => a.seq - b.seq);
    shapeCoords.set(
      id,
      pts.map((p) => [p.lon, p.lat]),
    );
  }
  shapePoints.clear();

  // 9. Gap-split, clip to bbox, emit route features, collect region stops & metadata
  const lines: BusLineMeta[] = [];
  const usedStops = new Map<string, BusStop>();
  const seenIds = new Set<string>();
  let routeCount = 0;

  for (const p of prepared) {
    const parts: Coord[][] = [];
    for (const shapeId of p.shapeIds) {
      const coords = shapeCoords.get(shapeId);
      if (!coords || coords.length < 2) continue;
      for (const run of splitOnGaps(coords, BUS_MAX_SHAPE_GAP_KM)) {
        for (const clipped of clipToBbox(run, bbox)) {
          if (clipped.length >= 2) {
            parts.push(clipped.map(([lon, lat]) => [round5(lon), round5(lat)]));
          }
        }
      }
    }
    if (!parts.length) continue;

    let id =
      (baseIdCounts.get(p.baseId) ?? 0) > 1 ? `${p.baseId}~${shortHash(p.endpointKey)}` : p.baseId;
    while (seenIds.has(id)) {
      id = `${p.baseId}~${shortHash(`${p.endpointKey}|${seenIds.size}`)}`;
    }
    seenIds.add(id);

    const feedColour = normaliseColour(
      p.raw.rawColour ? `#${p.raw.rawColour.replace(/^#/, '')}` : undefined,
    );
    const colour = feedColour ?? fallbackColour(id, p.mode);
    const colourSource: 'feed' | 'fallback' = feedColour ? 'feed' : 'fallback';

    const regionStopIds: string[] = [];
    for (const sid of p.parentStopIds) {
      const st = rawStops.get(sid);
      if (!st || !inside(bbox, st.lon, st.lat)) continue;
      regionStopIds.push(st.id);
      if (!usedStops.has(st.id)) {
        usedStops.set(st.id, {
          id: st.id,
          name: st.name,
          lon: round5(st.lon),
          lat: round5(st.lat),
        });
      }
    }

    emitRoute({
      type: 'Feature',
      geometry:
        parts.length === 1
          ? { type: 'LineString', coordinates: parts[0] }
          : { type: 'MultiLineString', coordinates: parts },
      properties: {
        line: id,
        ref: p.raw.ref,
        name: p.name,
        mode: p.mode,
        colour,
        textColour: textOn(colour),
        operator: p.raw.agency,
        network: p.raw.agency,
        offset: 0,
        bundle: 1,
      },
    });
    routeCount++;

    lines.push({
      id,
      ref: p.raw.ref,
      name: p.name,
      mode: p.mode,
      colour,
      colourSource,
      operator: p.raw.agency,
      network: p.raw.agency,
      stops: regionStopIds.length,
      ways: parts.length,
      tripsPerDay: p.trips,
      stopIds: regionStopIds,
      bbox: computeBbox(parts),
    });
  }

  lines.sort((a, b) => a.id.localeCompare(b.id));
  const stops = [...usedStops.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { weekday, lines, stops, routeCount };
}

// ---------------------------------------------------------------------------
// Fetching & CLI
// ---------------------------------------------------------------------------

interface CacheMeta {
  etag?: string;
  lastModified?: string;
}

async function fetchBusZip(): Promise<string> {
  if (process.env.BUS_ZIP_PATH && existsSync(process.env.BUS_ZIP_PATH)) {
    return process.env.BUS_ZIP_PATH;
  }
  mkdirSync(CACHE, { recursive: true });
  const zipPath = `${CACHE}/nv-latest-shapes.zip`;
  const metaPath = `${CACHE}/nv-latest-shapes.meta.json`;

  if (existsSync(zipPath) && Date.now() - statSync(zipPath).mtimeMs < CACHE_MAX_AGE_MS) {
    return zipPath;
  }

  const meta: CacheMeta = existsSync(metaPath)
    ? (JSON.parse(readFileSync(metaPath, 'utf8')) as CacheMeta)
    : {};
  const headers: Record<string, string> = {
    'user-agent': 'EverylineMaps/0.1 (+https://github.com/jnslmk/OpenRailTransitmap)',
  };
  if (existsSync(zipPath)) {
    if (meta.etag) headers['if-none-match'] = meta.etag;
    if (meta.lastModified) headers['if-modified-since'] = meta.lastModified;
  }

  try {
    const res = await fetch(BUS_FEED_URL, { headers });
    if (res.status === 304 && existsSync(zipPath)) {
      return zipPath;
    }
    if (!res.ok || !res.body) {
      throw new BusFeedError(`${BUS_FEED_URL}: HTTP ${res.status}`);
    }
    const partPath = `${zipPath}.part`;
    await pipeline(Readable.fromWeb(res.body as ReadableStream), createWriteStream(partPath));
    renameSync(partPath, zipPath);
    writeFileSync(
      metaPath,
      JSON.stringify({
        etag: res.headers.get('etag') ?? undefined,
        lastModified: res.headers.get('last-modified') ?? undefined,
      }),
    );
    return zipPath;
  } catch (err) {
    if (existsSync(zipPath)) {
      console.log(
        `==> bus: upstream unavailable (${(err as Error).message}), reusing cached archive`,
      );
      return zipPath;
    }
    throw err instanceof BusFeedError ? err : new BusFeedError((err as Error).message);
  }
}

export function readBusMeta(path = BUS_META_PATH): BusMetaSnapshot | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as BusMetaSnapshot;
  } catch {
    return null;
  }
}

interface RegionsConfig {
  active: string;
  regions: Record<string, { bbox: Bbox }>;
}

async function main() {
  const { parse: parseYaml } = await import('yaml');
  const cfg = parseYaml(readFileSync('config/regions.yaml', 'utf8')) as RegionsConfig;
  const active: string = process.env.REGION || cfg.active;
  const region = cfg.regions[active];
  if (!region) throw new Error(`unknown region '${active}'`);

  mkdirSync(OUT, { recursive: true });
  let zipPath: string;
  try {
    zipPath = await fetchBusZip();
  } catch (err) {
    console.log(`==> bus: feed unavailable, skipping (${(err as Error).message})`);
    return;
  }

  const partPath = `${BUS_ROUTES_PATH}.part`;
  const outStream = createWriteStream(partPath);
  try {
    const result = await buildBusNetwork(makeZipReader(zipPath), region.bbox, (feature) => {
      outStream.write(`${JSON.stringify(feature)}\n`);
    });
    await new Promise<void>((resolve, reject) => {
      outStream.on('error', reject);
      outStream.end(resolve);
    });
    renameSync(partPath, BUS_ROUTES_PATH);

    const snapshot: BusMetaSnapshot = {
      generated: new Date().toISOString().slice(0, 10),
      weekday: result.weekday,
      lines: result.lines,
      stops: result.stops,
    };
    writeFileSync(BUS_META_PATH, JSON.stringify(snapshot));

    const trunkCount = result.lines.filter((l) => l.mode === 'bustrunk').length;
    const localCount = result.lines.filter((l) => l.mode === 'bus').length;
    console.log(
      `==> bus (${result.weekday}): ${trunkCount} trunk + ${localCount} local lines, ` +
        `${result.stops.length} stops -> ${BUS_ROUTES_PATH}`,
    );
  } catch (err) {
    outStream.destroy();
    try {
      unlinkSync(partPath);
    } catch {
      // ignore if part file was not created
    }
    if (err instanceof BusFeedError) {
      console.log(`==> bus: parse failed, skipping (${err.message})`);
      return;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

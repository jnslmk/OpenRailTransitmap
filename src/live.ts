/**
 * The one seam through which the app talks to a live-data backend. Nothing
 * else in src/ is allowed to call Transitous (or any other live source)
 * directly - see docs/live-data.md §6 for the reasoning: the project ships as
 * static files with no server of its own, but if Transitous ever needs a
 * proper `User-Agent` (a header a browser cannot set) or request volume grows
 * past what an unkeyed public instance should carry, the fix is a small
 * caching edge-function proxy. Routing every call through `request()` below
 * means that day's fix is a one-line change to BASE_URL here, not a hunt
 * through the UI for scattered `fetch()` calls.
 *
 * The same shape is meant to carry a future `trips` fetcher (moving-train
 * positions, see docs/live-data.md §2): another thin function that calls
 * `request()` with its own path/params and response type, sitting next to
 * `fetchDepartures` below.
 *
 * `routing.ts` is the journey planner's half of the same seam. It is a separate
 * module because it is a great deal larger than a departure board and models a
 * different set of shapes, but it calls `request()` from here rather than
 * `fetch()` of its own, so there is still exactly one place where this app
 * talks to Transitous.
 *
 * Deutsche Bahn's station timetables are asked for here too, and read in
 * `iris.ts`. For German trains they overrule Transitous; see `db-live.ts`.
 */

import { normaliseColour, type Mode } from '../shared/lnvg.ts';

const BASE_URL = 'https://api.transitous.org/api';

/** Rail-borne mode filter for the request: heavy rail, light rail, tram, and
 *  subway. Mandatory: an unfiltered query against a Hauptbahnhof returns
 *  mostly buses departing the forecourt ZOB, which is wrong for a rail map. */
const RAIL_REQUEST_MODES = 'HIGHSPEED_RAIL,LONG_DISTANCE,REGIONAL_RAIL,SUBURBAN,TRAM,SUBWAY';

/**
 * Response `mode` values accepted. The request and response mode
 * vocabularies do not line up - asking for SUBURBAN yields entries whose
 * response `mode` reads METRO - so entries are matched against this set,
 * never by equality with the mode that was requested.
 */
const RAIL_RESPONSE_MODES = new Set([
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'REGIONAL_RAIL',
  'SUBURBAN',
  'METRO',
  'TRAM',
  'SUBWAY',
]);

// Feeds file some S-Bahn runs as regional rail.
const LINE_MODES: Record<string, Mode[]> = {
  REGIONAL_RAIL: ['regional', 'suburban'],
  SUBURBAN: ['suburban'],
  METRO: ['suburban'],
  SUBWAY: ['subway'],
  TRAM: ['tram'],
  BUS: ['bustrunk', 'bus'],
};

/**
 * A live-data call that failed in an expected way: a bad HTTP status, a
 * network hiccup, a body that didn't parse. The UI treats every one of these
 * the same - a quiet "unavailable" note, no console noise - because a public
 * API timing out or erroring is normal operation, not a bug in this app. An
 * `AbortError` (our own cancellation) is left unwrapped so callers can still
 * tell "we gave up on this one" apart from "the request failed". Anything
 * that throws something other than `LiveDataError`/`AbortError` is, by
 * construction, not one of the above - it's a real defect and callers should
 * let it be loud.
 */
export class LiveDataError extends Error {
  /** MOTIS has no stop under an id it was given; its message names what it said. */
  unknownStop = false;
  constructor(
    message: string,
    readonly reason: LiveDataReason = 'other',
    /** First and last day with a timetable, for `out-of-range`. */
    readonly window?: [string, string],
  ) {
    super(message);
  }
}

/** Why a request failed, as far as a rider could act on it differently. */
export type LiveDataReason = 'unreachable' | 'rate-limit' | 'out-of-range' | 'server' | 'other';

/** MOTIS refuses a time it has no timetable for, naming the days it has. */
const OUTSIDE_WINDOW =
  /outside of loaded timetable window \[(\d{4}-\d{2}-\d{2}) [\d:]+, (\d{4}-\d{2}-\d{2}) [\d:]+\[/;

/** How `/stoptimes` and `/plan` say that they do not know a stop. */
const UNKNOWN_STOP = /stop_found=false|Could not find timetable location|unknown feed id/;

/**
 * Ids found to be gone during this visit, so they are asked for by position
 * straight away. Stop ids are resolved ahead of time and feeds rename them.
 */
export const deadStops = new Set<string>();

/** How far around a station to look once its id no longer finds it. */
const POSITION_RADIUS_M = 200;

async function responseError(path: string, res: Response): Promise<LiveDataError> {
  const message = `${path} responded ${res.status}`;
  if (res.status === 429) return new LiveDataError(message, 'rate-limit');
  if (res.status >= 500) return new LiveDataError(message, 'server');
  const body = await res.text().catch(() => '');
  if (res.status === 404 && UNKNOWN_STOP.test(body)) {
    const error = new LiveDataError(`${message}: ${body}`);
    error.unknownStop = true;
    return error;
  }
  const window = res.status === 400 && OUTSIDE_WINDOW.exec(body);
  if (!window) return new LiveDataError(message);
  // The window ends at midnight, before the day it names.
  const last = new Date(Date.parse(`${window[2]}T00:00:00Z`) - 86_400_000);
  return new LiveDataError(message, 'out-of-range', [window[1], last.toISOString().slice(0, 10)]);
}

/**
 * Exported for `routing.ts`, which is the journey planner's half of this seam
 * and must go through the same one function for the same reason - see the
 * module note above. Nothing else may use it: a `fetch()` anywhere else in
 * `src/` is the bug this export exists to make unnecessary.
 */
export async function request<T>(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  version: 'v1' | 'v6' = 'v1',
): Promise<T> {
  const url = `${BASE_URL}/${version}${path}?${new URLSearchParams(params)}`;

  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new LiveDataError(
      `${path} request failed: ${err instanceof Error ? err.message : String(err)}`,
      'unreachable',
    );
  }
  if (!res.ok) throw await responseError(path, res);

  try {
    return (await res.json()) as T;
  } catch {
    throw new LiveDataError(`${path} returned a body that did not parse as JSON`);
  }
}

// --- Deutsche Bahn station timetables ---------------------------------------
// The first word on German trains: platforms, delays, cancellations and why.
// `iris.ts` reads the answers. It is no documented API, so any failure is quiet
// and leaves what Transitous said.

const DB_TIMETABLE_URL = 'https://iris.noncd.db.de/iris-tts/timetable';
const DB_TIMEOUT_MS = 8000;
/** A list of journeys wants many stations at once; ask for a few at a time. */
const DB_AT_ONCE = 6;
let dbRunning = 0;
const dbWaiting: (() => void)[] = [];

export const RAIL_API_URL = (
  (import.meta.env?.VITE_RAIL_API_URL as string | undefined) ?? 'https://rail-api.lemke.dev'
).replace(/\/$/, '');

async function fetchXml(
  url: string,
  path: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<string> {
  try {
    const res = await fetchImpl(url, { signal });
    if (!res.ok) throw new LiveDataError(`${path} responded ${res.status}`);
    return await res.text();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (err instanceof LiveDataError) throw err;
    throw new LiveDataError(
      `${path} request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * One document of the station timetables, as XML.
 *
 * Calls DB's IRIS endpoint directly first, falling back to the cached DB
 * Timetables API v1 proxy on `rail-api.lemke.dev` when IRIS fails.
 */
export async function requestDbTimetable(
  path: string,
  options: {
    signal?: AbortSignal;
    irisBase?: string;
    fallbackBase?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<string> {
  if (dbRunning < DB_AT_ONCE) dbRunning++;
  else await new Promise<void>((resolve) => dbWaiting.push(resolve));
  const irisBase = (options.irisBase ?? DB_TIMETABLE_URL).replace(/\/$/, '');
  const fallbackBase = (options.fallbackBase ?? RAIL_API_URL).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const signal = options.signal ?? AbortSignal.timeout(DB_TIMEOUT_MS);
    try {
      return await fetchXml(`${irisBase}${path}`, path, signal, fetchImpl);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (!fallbackBase) throw err;
      const fallbackSignal = options.signal ?? AbortSignal.timeout(DB_TIMEOUT_MS);
      return await fetchXml(`${fallbackBase}/timetables${path}`, path, fallbackSignal, fetchImpl);
    }
  } finally {
    const next = dbWaiting.shift();
    if (next) next();
    else dbRunning--;
  }
}

// --- /stoptimes -------------------------------------------------------------
// Raw shapes are kept private and narrow (only the fields this app reads);
// `trips[]` is deliberately not modelled here - it comes back empty on this
// endpoint, the badge is read from `routeShortName` on the entry itself.

interface RawPlace {
  scheduledDeparture?: string;
  departure?: string;
  departureTimestampReason?: string;
  scheduledTrack?: string;
  track?: string;
  tz?: string;
}

interface RawStopTime {
  routeShortName?: string;
  tripShortName?: string;
  routeColor?: string;
  headsign?: string;
  mode?: string;
  realTime?: boolean;
  cancelled?: boolean;
  tripCancelled?: boolean;
  place?: RawPlace;
}

interface RawStopTimesResponse {
  stopTimes?: RawStopTime[];
}

export interface Departure {
  line: string;
  /** The number of this very train, or null; see `trainNumber`. */
  trainNumber?: string | null;
  /**
   * The feed's own `route_color` as `#rrggbb`, or null - most German feeds
   * only set it for city networks, and regional/long-distance entries come
   * back with none. It is a fallback: a line this map already draws should be
   * badged in the colour it is drawn in, not in whatever the feed carries.
   */
  colour: string | null;
  headsign: string;
  /** Cancelled at either the stop-time or the whole-trip level - both read as cancelled. */
  cancelled: boolean;
  realTime: boolean;
  departureObserved?: boolean;
  scheduled: Date | null;
  /** Real-time estimate, or the scheduled time again when there is no live estimate. */
  actual: Date | null;
  /** `actual - scheduled` in whole minutes, or null when either side is missing. */
  delayMinutes: number | null;
  track: string | null;
  /** Where it was planned to leave from, if `track` is somewhere else. */
  trackWas?: string | null;
  /** `track` is what another day's timetable shows. */
  trackUsual?: boolean;
  /** Why it is late or cancelled, as keys of `trainNotes` in `strings.ts`. */
  notes?: string[];
  /** IANA zone for rendering `scheduled`/`actual` in the station's own local time. */
  tz: string | null;
  /**
   * The map's line modes this service's ref can name. None for long-distance
   * services, which are numbered by train rather than by line.
   */
  lineModes: Mode[];
}

function toDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The number a train runs under, `586` for `ICE 586` and `82831` for `082831`.
 * Older entries only have it behind the line, `RE2 (82831)`.
 */
export function trainNumber(raw: {
  tripShortName?: string;
  routeShortName?: string;
}): string | null {
  const digits =
    /(\d+)\s*$/.exec(raw.tripShortName ?? '') ?? /\((\d+)\)\s*$/.exec(raw.routeShortName ?? '');
  return digits?.[1].replace(/^0+/, '') || null;
}

function toDeparture(raw: RawStopTime): Departure {
  const place = raw.place ?? {};
  const scheduled = toDate(place.scheduledDeparture);
  const reported = toDate(place.departure);
  const actual = reported ?? scheduled;
  const delayMinutes =
    scheduled && actual ? Math.round((actual.getTime() - scheduled.getTime()) / 60000) : null;

  return {
    line: raw.routeShortName ?? '',
    trainNumber: trainNumber(raw),
    // GTFS carries `route_color` as a bare `rrggbb`; everything downstream
    // works in CSS hex, and normalising here also rejects the empty strings
    // and junk values feeds put in the column.
    colour: normaliseColour(raw.routeColor ? `#${raw.routeColor.replace(/^#/, '')}` : undefined),
    headsign: raw.headsign ?? '',
    cancelled: !!(raw.cancelled || raw.tripCancelled),
    realTime: !!raw.realTime,
    ...(reported && place.departureTimestampReason === 'OBSERVED'
      ? { departureObserved: true }
      : {}),
    scheduled,
    actual,
    delayMinutes,
    track: place.track ?? place.scheduledTrack ?? null,
    tz: place.tz ?? null,
    lineModes: LINE_MODES[raw.mode ?? ''] ?? [],
  };
}

export const DEPARTURE_LOOKBACK_MS = 10 * 60_000;

export function departureUnconfirmed(
  departure: { actual: Date | null; scheduled: Date | null; departureObserved?: boolean },
  now: number,
): boolean {
  const time = departure.actual ?? departure.scheduled;
  return !departure.departureObserved && time !== null && +time < now;
}

/**
 * `/stoptimes` around a position, naming the stop while MOTIS knows its id. A
 * position does not make up for an id of a feed that is gone.
 */
export async function requestAround<T>(
  around: Record<string, string>,
  stopId: string | undefined,
  signal: AbortSignal,
  version: 'v1' | 'v6',
): Promise<T> {
  if (stopId && !deadStops.has(stopId)) {
    try {
      return await request<T>('/stoptimes', { ...around, stopId }, signal, version);
    } catch (err) {
      if (!(err instanceof LiveDataError && err.unknownStop)) throw err;
      deadStops.add(stopId);
    }
  }
  return request<T>('/stoptimes', around, signal, version);
}

/** `/stoptimes` by id, or by the station's position where the id is gone. */
async function stopTimes(
  stopId: string,
  at: { lat: number; lon: number } | undefined,
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<RawStopTimesResponse> {
  if (!at || !deadStops.has(stopId)) {
    try {
      return await request<RawStopTimesResponse>('/stoptimes', { stopId, ...params }, signal);
    } catch (err) {
      if (!at || !(err instanceof LiveDataError && err.unknownStop)) throw err;
      deadStops.add(stopId);
    }
  }
  const around = { center: `${at.lat},${at.lon}`, radius: String(POSITION_RADIUS_M) };
  return request<RawStopTimesResponse>('/stoptimes', { ...around, ...params }, signal);
}

interface RawMapStop {
  stopId?: string;
  name?: string;
  lat?: number;
  lon?: number;
  modes?: string[];
}

const busStopCache = new Map<string, string | null>();

/**
 * Resolve a standalone bus stop's Transitous `stopId` lazily on click via a
 * single `/api/v1/map/stops` bbox query, avoiding build-time API sweeps over
 * hundreds of thousands of local bus stops.
 */
export async function resolveBusStopId(
  lon: number,
  lat: number,
  name: string,
  signal: AbortSignal,
): Promise<string | null> {
  const key = `${lat.toFixed(5)},${lon.toFixed(5)}`;
  if (busStopCache.has(key)) return busStopCache.get(key) ?? null;

  const radiusM = 200;
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
  const stops = await request<RawMapStop[]>(
    '/map/stops',
    {
      min: `${(lat - dLat).toFixed(6)},${(lon - dLon).toFixed(6)}`,
      max: `${(lat + dLat).toFixed(6)},${(lon + dLon).toFixed(6)}`,
      grouped: 'true',
    },
    signal,
  );
  if (!Array.isArray(stops) || !stops.length) {
    busStopCache.set(key, null);
    return null;
  }

  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9äöüß]+/g, ' ')
      .trim();
  const want = norm(name);
  const cos = Math.cos((lat * Math.PI) / 180);
  const distM = (s: RawMapStop) =>
    Math.hypot(((s.lon ?? 0) - lon) * cos, (s.lat ?? 0) - lat) * 111_320;

  let best: RawMapStop | null = null;
  let bestScore = Infinity;
  for (const s of stops) {
    if (!s.stopId || s.lat === undefined || s.lon === undefined) continue;
    const d = distM(s);
    const got = norm(s.name ?? '');
    const nameMatch = !!want && !!got && (got === want || got.includes(want) || want.includes(got));
    // Prefer a matching stop name within the box; otherwise take the closest stop.
    const score = d - (nameMatch ? 120 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = s;
    }
  }
  const resolved = best?.stopId ?? null;
  busStopCache.set(key, resolved);
  return resolved;
}

/** Next `n` departures, optionally for bus-only stops or with recent trains for DB reconciliation. */
export async function fetchDepartures(
  stopId: string,
  signal: AbortSignal,
  n = 6,
  lookBack = false,
  at?: { lat: number; lon: number },
  busOnly = false,
): Promise<Departure[]> {
  const now = Date.now();
  const requestMode = busOnly ? 'BUS' : RAIL_REQUEST_MODES;
  const data = await stopTimes(
    stopId,
    at,
    {
      n: String(lookBack ? n + 24 : n),
      mode: requestMode,
      ...(lookBack ? { time: new Date(now - DEPARTURE_LOOKBACK_MS).toISOString() } : {}),
    },
    signal,
  );

  // An entry with no `mode` at all is dropped rather than kept: the whole
  // point of matching against a response-side set instead of the requested
  // value is distrust of this field's shape, so an entry we can't classify
  // does not get the benefit of the doubt on a rail map.
  const rows = (data.stopTimes ?? [])
    .filter(
      (e): e is RawStopTime & { mode: string } =>
        !!e.mode && (busOnly ? e.mode === 'BUS' : RAIL_RESPONSE_MODES.has(e.mode)),
    )
    .map(toDeparture);
  if (!lookBack) return rows;
  const when = (d: Departure) => +(d.actual ?? d.scheduled ?? now);
  const recent = rows.filter(
    (d) => when(d) < now && !d.lineModes.includes('tram') && !d.lineModes.includes('subway'),
  );
  return [...recent, ...rows.filter((d) => when(d) >= now).slice(0, n)];
}

/**
 * One selected train's reported position, read from DB's Vendo mobile API.
 *
 * The browser cannot call DB directly, and DB's website API rejects requests
 * from the proxy host with HTTP 403 `OPS_BLOCKED`. The Navigator backend on
 * app.services-bahn.de accepts the request with the shared TLS profile
 * (see shared/db-vendo.ts). This module resolves a station number to its
 * location, matches one train on its board by number, line, minute and
 * direction, asks for that run's position, and returns a fresh coordinate
 * report. Anything doubtful is no match: the map keeps its own estimate.
 */
import {
  berlinClock,
  isFreshReportedPosition,
  labelLine,
  labelNumber,
  type ReportedPosition,
  type ReportedPositionMode,
} from '../shared/train-position.ts';
import { dbGet, dbPost } from '../shared/db-vendo.ts';

export { labelLine, labelNumber };

const LOCATION_CONTENT_TYPE = 'application/x.db.vendo.mob.location.v3+json';
const BOARD_CONTENT_TYPE = 'application/x.db.vendo.mob.bahnhofstafeln.v2+json';
const TRIP_CONTENT_TYPE = 'application/x.db.vendo.mob.zuglauf.v2+json';

const REQUEST_TIMEOUT_MS = 12_000;
const LOOKUP_TIMEOUT_MS = 20_000;
const BOARD_LEAD_MS = 5 * 60_000;
const RESULT_TTL_MS = 15_000;
const MAX_RESULT_ENTRIES = 256;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_QUEUED = 24;
const QUEUE_WAIT_MS = 10_000;

const BOARD_WINDOW_MS = 5 * 60_000;

const BOARD_PRODUCTS: Record<ReportedPositionMode, readonly string[]> = {
  longdistance: [
    'HOCHGESCHWINDIGKEITSZUEGE',
    'INTERCITYUNDEUROCITYZUEGE',
    'INTERREGIOUNDSCHNELLZUEGE',
  ],
  regional: ['NAHVERKEHRSONSTIGEZUEGE'],
  suburban: ['SBAHNEN'],
};

/** Product values in Vendo board and trip payloads. */
const PRODUCTS: Record<ReportedPositionMode, readonly string[]> = {
  longdistance: ['ICE', 'IC_EC', 'EC_IC', 'IR'],
  regional: ['RB', 'RE', 'REGIONAL'],
  suburban: ['SBAHN'],
};

export interface TrainPositionQuery {
  /** The 7-digit EVA number of the stop where the train is or is heading. */
  eva: string;
  /** The stop's name, used when DB does not resolve its EVA number. */
  stop: string;
  label: string;
  mode: ReportedPositionMode;
  /** The scheduled stop time, as epoch milliseconds. */
  at: number;
  /** `ar`: arriving at the stop; `dp`: departing from it. */
  side: 'ar' | 'dp';
  /** The stop on the other side of `at`, which tells the direction. */
  beyond: string;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function parsePositionQuery(params: URLSearchParams): TrainPositionQuery | null {
  const eva = params.get('eva')?.trim() ?? '';
  if (!/^\d{7}$/.test(eva)) return null;
  const stop = params.get('stop')?.trim() ?? '';
  if (!stop || stop.length > 128 || hasControlCharacters(stop)) return null;
  const label = params.get('label')?.trim() ?? '';
  if (!label || label.length > 64 || hasControlCharacters(label)) return null;
  const mode = params.get('mode');
  if (mode !== 'longdistance' && mode !== 'regional' && mode !== 'suburban') return null;
  const at = Date.parse(params.get('at') ?? '');
  if (!Number.isFinite(at)) return null;
  const side = params.get('side');
  if (side !== 'ar' && side !== 'dp') return null;
  const beyond = params.get('beyond')?.trim() ?? '';
  if (!beyond || beyond.length > 128 || hasControlCharacters(beyond)) return null;
  return { eva, stop, label, mode, at, side, beyond };
}

export interface VendoCall {
  method: 'GET' | 'POST';
  path: string;
  contentType: string;
  payload?: unknown;
}

export interface VendoResponse {
  status: number;
  body: unknown;
}

export type VendoFetch = (call: VendoCall, signal?: AbortSignal) => Promise<VendoResponse>;

export class TrainPositionUpstreamError extends Error {}

const defaultVendoFetch: VendoFetch = async (call, signal) => {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const effective = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const result =
      call.method === 'GET'
        ? await dbGet(call.path, call.contentType, effective)
        : await dbPost(call.path, call.contentType, call.payload, effective);
    let body: unknown = null;
    if (result.body) {
      try {
        body = JSON.parse(result.body);
      } catch {
        body = result.body;
      }
    }
    return { status: result.status, body };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === 'TimeoutError' || err.name === 'AbortError'
          ? 'DB request timed out'
          : err.message
        : String(err);
    throw new TrainPositionUpstreamError(message);
  }
};

export interface StationRef {
  name?: string;
  evaNr?: string;
}

export interface BoardEntry {
  abfrageOrt?: StationRef;
  abgangsDatum?: string;
  ankunftsDatum?: string;
  zuglaufId?: string;
  zugnummer?: string;
  verkehrsmittelNummer?: string;
  mitteltext?: string;
  langtext?: string;
  produktGattung?: string;
}

export interface VendoTrip {
  halte?: { ort?: StationRef }[];
  echtzeitPositionVorhanden?: boolean;
  echtzeitposition?: {
    position?: unknown;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Station spellings reduced the same way as in `src/iris.ts`. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/hauptbahnhof/g, 'hbf')
    .replace(/stra(?:ß|ss)e/g, 'str')
    .replace(/\([^)]*\)| am main(?![\p{L}])/gu, ' ')
    .replace(/(?:\s+(?:s|s-bahn|tief))+\s*$/, '')
    .replace(/(\p{L})bahnhof(?![\p{L}])/gu, '$1bf')
    .replace(/(^|[^\p{L}])(?:bahnhof|bf|zob)(?![\p{L}])/gu, '$1 ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function words(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[\s,/]+/)
    .filter(Boolean)
    .join(' ');
}

function sameStationName(a: string, b: string): boolean {
  if (!a || !b) return false;
  const [x, y] = [nameKey(a), nameKey(b)];
  if (x && x === y) return true;
  const [wa, wb] = [words(a), words(b)];
  return (wa.length > 3 && wb.endsWith(` ${wa}`)) || (wb.length > 3 && wa.endsWith(` ${wb}`));
}

function normalizeNumber(value: string): string | null {
  const trimmed = value.trim();
  const digits =
    /\((\d+)\)/.exec(trimmed)?.[1] ??
    /^(\d+)$/.exec(trimmed)?.[1] ??
    /^[A-Za-z]+ (\d+)$/.exec(trimmed)?.[1];
  return digits?.replace(/^0+/, '') || null;
}

function entryNumbers(entry: BoardEntry): Set<string> {
  const numbers = new Set<string>();
  for (const value of [
    entry.zugnummer,
    entry.verkehrsmittelNummer,
    entry.mitteltext,
    entry.langtext,
  ]) {
    if (typeof value !== 'string') continue;
    const number = normalizeNumber(value);
    if (number) numbers.add(number);
  }
  return numbers;
}

function lineKey(value: string | undefined): string | null {
  if (!value) return null;
  const key = value
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/[\s-]+/g, '')
    .toUpperCase();
  return key || null;
}

function parseWallClock(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) return null;
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] ?? 0),
  );
}

export interface LocatedStation {
  eva?: string;
  id: string;
  name: string;
}

/**
 * Board rows that could be the queried train, before direction is checked
 * against the run's stop path.
 *
 * The board gives number, line, scheduled minute and stop; the stop beyond
 * (or origin side for an arrival) is checked once the trip is fetched.
 */
export function matchBoardEntries(
  entries: readonly BoardEntry[],
  query: TrainPositionQuery,
  station: { eva?: string; name: string },
): BoardEntry[] {
  const products = new Set(PRODUCTS[query.mode]);
  const wantedNumber = labelNumber(query);
  const wantedLine = labelLine(query.label);
  if (query.mode === 'longdistance' && wantedNumber === null) return [];
  if (query.mode !== 'longdistance' && wantedLine === null) return [];
  const plannedWall = berlinClock(query.at).wallMs;
  const wantedEva = station.eva || query.eva;
  const seen = new Set<string>();
  const matches: BoardEntry[] = [];

  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    const entry = raw as BoardEntry;
    const product = typeof entry.produktGattung === 'string' ? entry.produktGattung : '';
    if (!products.has(product)) continue;
    const journeyId = entry.zuglaufId;
    if (!journeyId) continue;

    const rawTime = query.side === 'dp' ? entry.abgangsDatum : entry.ankunftsDatum;
    const time = parseWallClock(rawTime);
    if (time === null || Math.abs(time - plannedWall) > BOARD_WINDOW_MS) continue;

    const stop = entry.abfrageOrt;
    const stationOk =
      !!stop &&
      ((typeof stop.evaNr === 'string' && stop.evaNr === wantedEva) ||
        (typeof stop.name === 'string' &&
          (sameStationName(stop.name, station.name) || sameStationName(stop.name, query.stop))));
    if (!stationOk) continue;

    const numbers = entryNumbers(entry);
    if (wantedNumber !== null && !numbers.has(wantedNumber)) continue;

    if (query.mode !== 'longdistance') {
      const lines = [lineKey(entry.mitteltext), lineKey(entry.langtext)].filter(
        (line): line is string => !!line,
      );
      if (!wantedLine || !lines.includes(wantedLine)) continue;
    }

    if (seen.has(journeyId)) continue;
    seen.add(journeyId);
    matches.push(entry);
  }

  return matches;
}

/**
 * How a candidate run lines up with the direction stop, and whether it
 * contradicts it. `null` rejects the candidate.
 */
export function tripDirection(
  trip: VendoTrip,
  query: TrainPositionQuery,
  station: { eva?: string; name: string },
): 'strong' | 'weak' | null {
  const refs = Array.isArray(trip.halte)
    ? trip.halte.map((halt) => (isRecord(halt) && isRecord(halt.ort) ? halt.ort : null))
    : [];
  const matchesStation = (ref: StationRef | null): boolean => {
    if (!ref) return false;
    if (station.eva && ref.evaNr === station.eva) return true;
    if (typeof ref.name !== 'string') return false;
    return sameStationName(ref.name, station.name) || sameStationName(ref.name, query.stop);
  };
  const stopIndex = refs.findIndex(matchesStation);
  if (stopIndex < 0) return null;

  const beyondIndex = refs.findIndex(
    (ref) => !!ref && typeof ref.name === 'string' && sameStationName(ref.name, query.beyond),
  );
  // Where DB's stop path omits the stop beyond, a lone candidate may still match.
  if (beyondIndex < 0) return 'weak';

  const strong = query.side === 'dp' ? beyondIndex > stopIndex : beyondIndex < stopIndex;
  // A stop on the wrong side of the path is a contradictory direction.
  return strong ? 'strong' : null;
}

interface StationResult {
  locationId: string;
  name: string;
  evaNr?: string;
  locationType?: string;
}

function isStationResult(item: unknown): item is StationResult {
  if (!isRecord(item)) return false;
  if (item.locationType !== undefined && item.locationType !== 'ST') return false;
  return (
    typeof item.locationId === 'string' &&
    typeof item.name === 'string' &&
    (item.evaNr === undefined || typeof item.evaNr === 'string')
  );
}

function toStation(item: StationResult): LocatedStation {
  return {
    id: item.locationId,
    name: item.name,
    ...(typeof item.evaNr === 'string' ? { eva: item.evaNr } : {}),
  };
}

function pickStation(
  items: unknown[],
  predicate: (station: LocatedStation) => boolean,
  stopName: string,
): LocatedStation | null {
  const found = items.filter(isStationResult).map(toStation).filter(predicate);
  return (
    found.find((station) => nameKey(station.name) === nameKey(stopName)) ??
    found.find((station) => sameStationName(station.name, stopName)) ??
    null
  );
}

async function resolveStation(
  get: VendoFetch,
  query: TrainPositionQuery,
  signal: AbortSignal,
): Promise<LocatedStation | null> {
  const byEva = await callVendo(
    get,
    {
      method: 'POST',
      path: '/location/search',
      contentType: LOCATION_CONTENT_TYPE,
      payload: {
        searchTerm: query.eva,
        locationTypes: ['ST', 'ALL'],
        maxResults: 10,
      },
    },
    signal,
  );
  expectResponse(byEva, 'station lookup');
  if (byEva.status === 200 && Array.isArray(byEva.body)) {
    const station = pickStation(byEva.body, (item) => item.eva === query.eva, query.stop);
    if (station) return station;
  }
  const byName = await callVendo(
    get,
    {
      method: 'POST',
      path: '/location/search',
      contentType: LOCATION_CONTENT_TYPE,
      payload: {
        searchTerm: query.stop,
        locationTypes: ['ST', 'ALL'],
        maxResults: 10,
      },
    },
    signal,
  );
  expectResponse(byName, 'station lookup');
  if (byName.status !== 200 || !Array.isArray(byName.body)) return null;
  return pickStation(byName.body, () => true, query.stop);
}

export function parseReportedPosition(raw: unknown): ReportedPosition | null {
  if (!isRecord(raw) || raw.echtzeitPositionVorhanden === false) return null;
  const details = raw.echtzeitposition;
  if (!isRecord(details)) return null;
  const point = details.position;
  if (!isRecord(point)) return null;
  const { latitude: lat, longitude: lon, letzteAktualisierung: timestamp } = point;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) return null;
  return { lat, lon, timestamp };
}

async function callVendo(
  get: VendoFetch,
  call: VendoCall,
  signal: AbortSignal,
): Promise<VendoResponse> {
  try {
    return await get(call, signal);
  } catch (err) {
    if (err instanceof TrainPositionUpstreamError) throw err;
    throw new TrainPositionUpstreamError(err instanceof Error ? err.message : String(err));
  }
}

function expectResponse(response: VendoResponse, name: string): void {
  if (response.status === 200) return;
  if (response.status === 404 || response.status === 410 || response.status === 422) return;
  throw new TrainPositionUpstreamError(`DB ${name} responded ${response.status}`);
}

export interface TrainPositionLookupOptions {
  get?: VendoFetch;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
  maxConcurrent?: number;
  maxQueued?: number;
}

export type TrainPositionLookup = (query: TrainPositionQuery) => Promise<ReportedPosition | null>;

export function createTrainPositionLookup(
  options: TrainPositionLookupOptions = {},
): TrainPositionLookup {
  const get = options.get ?? defaultVendoFetch;
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? RESULT_TTL_MS;
  const maxEntries = options.maxEntries ?? MAX_RESULT_ENTRIES;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const maxQueued = options.maxQueued ?? DEFAULT_MAX_QUEUED;

  const cache = new Map<string, { at: number; promise: Promise<ReportedPosition | null> }>();

  let running = 0;
  const waiting: (() => void)[] = [];

  async function acquire(): Promise<void> {
    if (running < maxConcurrent) {
      running++;
      return;
    }
    if (waiting.length >= maxQueued) {
      throw new TrainPositionUpstreamError('DB position lookups are busy');
    }
    await new Promise<void>((resolve, reject) => {
      const entry = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        reject(new TrainPositionUpstreamError('DB position lookup queue timed out'));
      }, QUEUE_WAIT_MS);
      timer.unref?.();
      waiting.push(entry);
    });
  }

  function release(): void {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }

  async function limited<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }

  async function fetchPosition(query: TrainPositionQuery): Promise<ReportedPosition | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    timer.unref?.();
    const signal = controller.signal;
    try {
      const station = await resolveStation(get, query, signal);
      if (!station) return null;

      const boardClock = berlinClock(query.at - BOARD_LEAD_MS);
      const boardName = query.side === 'dp' ? 'abfahrt' : 'ankunft';
      const board = await callVendo(
        get,
        {
          method: 'POST',
          path: `/bahnhofstafel/${boardName}`,
          contentType: BOARD_CONTENT_TYPE,
          payload: {
            anfragezeit: boardClock.time.slice(0, 5),
            datum: boardClock.date,
            ursprungsBahnhofId: station.id,
            verkehrsmittel: BOARD_PRODUCTS[query.mode],
          },
        },
        signal,
      );
      expectResponse(board, 'board');
      if (board.status !== 200 || !isRecord(board.body)) return null;
      const rows =
        board.body[
          query.side === 'dp' ? 'bahnhofstafelAbfahrtPositionen' : 'bahnhofstafelAnkunftPositionen'
        ];
      if (!Array.isArray(rows)) return null;

      const entries = matchBoardEntries(rows as BoardEntry[], query, station);
      if (!entries.length) return null;

      const candidates: { trip: VendoTrip; strong: boolean }[] = [];
      for (const entry of entries) {
        if (!entry.zuglaufId) continue;
        const response = await callVendo(
          get,
          {
            method: 'GET',
            path: `/zuglauf/${encodeURIComponent(entry.zuglaufId)}`,
            contentType: TRIP_CONTENT_TYPE,
          },
          signal,
        );
        expectResponse(response, 'journey');
        if (response.status !== 200 || !isRecord(response.body)) continue;
        const trip = response.body as VendoTrip;
        const direction = tripDirection(trip, query, station);
        if (direction === null) continue;
        candidates.push({ trip, strong: direction === 'strong' });
      }

      const strong = candidates.filter((candidate) => candidate.strong);
      const chosen =
        strong.length === 1
          ? strong[0]
          : strong.length === 0 && candidates.length === 1
            ? candidates[0]
            : undefined;
      if (!chosen) return null;

      const position = parseReportedPosition(chosen.trip);
      if (!position || !isFreshReportedPosition(position, now())) return null;
      return position;
    } finally {
      clearTimeout(timer);
    }
  }

  function keyFor(query: TrainPositionQuery): string {
    return [
      query.eva,
      query.stop,
      query.label,
      query.mode,
      query.at,
      query.side,
      query.beyond,
    ].join('\u0000');
  }

  return (query) => {
    const key = keyFor(query);
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.promise;
    if (hit) cache.delete(key);
    const promise = limited(() => fetchPosition(query)).catch((err) => {
      if (cache.get(key)?.promise === promise) cache.delete(key);
      throw err;
    });
    cache.set(key, { at: now(), promise });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return promise;
  };
}

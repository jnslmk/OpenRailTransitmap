/**
 * One selected train's reported position, read from bahn.de's web client API.
 *
 * The browser cannot call bahn.de (CORS), and DB's web API rejects requests
 * without a browser-like TLS and header profile. This module resolves a station
 * number to its board, matches one train by number, line, minute and direction,
 * asks for that journey's position id, and returns a fresh coordinate report.
 * Anything doubtful is no match: the map keeps its own estimate.
 */
import { Agent, request as httpsRequest } from 'node:https';
import {
  berlinClock,
  isFreshReportedPosition,
  labelLine,
  labelNumber,
  type ReportedPosition,
  type ReportedPositionMode,
} from '../shared/train-position.ts';

export { labelLine, labelNumber };

const DB_WEB_BASE = 'https://www.bahn.de';
const DB_WEB_HEADERS: Record<string, string> = {
  accept: 'application/json',
  'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
  referer: 'https://www.bahn.de/buchung/abfahrten-ankuenfte',
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
};

const REQUEST_TIMEOUT_MS = 12_000;
const LOOKUP_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const BOARD_LEAD_MS = 5 * 60_000;
const RESULT_TTL_MS = 15_000;
const MAX_RESULT_ENTRIES = 256;
const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_MAX_QUEUED = 24;
const QUEUE_WAIT_MS = 10_000;

const BOARD_WINDOW_MS = 5 * 60_000;

const PRODUCTS: Record<ReportedPositionMode, readonly string[]> = {
  longdistance: ['ICE', 'EC_IC', 'IR'],
  regional: ['REGIONAL'],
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

export interface DbWebResponse {
  status: number;
  body: unknown;
}

export type DbWebGet = (path: string, signal?: AbortSignal) => Promise<DbWebResponse>;

export class TrainPositionUpstreamError extends Error {}

const dbWebAgent = new Agent({
  keepAlive: true,
  ALPNProtocols: ['http/1.1'],
  ecdhCurve: 'X25519:P-256:P-384:P-521',
});

const defaultDbWebGet: DbWebGet = (path, signal) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      `${DB_WEB_BASE}${path}`,
      { method: 'GET', headers: DB_WEB_HEADERS, agent: dbWebAgent, signal },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(new TrainPositionUpstreamError('DB response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const text = Buffer.concat(chunks).toString('utf8');
          let body: unknown = null;
          if (text) {
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
          }
          resolve({ status, body });
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new TrainPositionUpstreamError('DB request timed out'));
    });
    req.on('error', (err) => {
      reject(
        err instanceof TrainPositionUpstreamError
          ? err
          : new TrainPositionUpstreamError(err instanceof Error ? err.message : String(err)),
      );
    });
    req.end();
  });

export interface BoardVehicle {
  name?: string;
  linienNummer?: string;
  kurzText?: string;
  mittelText?: string;
  langText?: string;
  produktGattung?: string;
}

export interface BoardEntry {
  bahnhofsId?: string;
  zeit?: string;
  ezZeit?: string;
  gleis?: string;
  ueber?: string[];
  journeyId?: string;
  terminus?: string;
  verkehrmittel?: BoardVehicle;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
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
  return (
    (wa.length > 3 && wb.endsWith(` ${wa}`)) ||
    (wb.length > 3 && wa.endsWith(` ${wb}`))
  );
}

function normalizeNumber(value: string): string | null {
  const trimmed = value.trim();
  const digits =
    /\((\d+)\)/.exec(trimmed)?.[1] ??
    /^(\d+)$/.exec(trimmed)?.[1] ??
    /^[A-Za-z]+ (\d+)$/.exec(trimmed)?.[1];
  return digits?.replace(/^0+/, '') || null;
}

function entryNumbers(vehicle: BoardVehicle): Set<string> {
  const numbers = new Set<string>();
  for (const value of [vehicle.name, vehicle.langText, vehicle.mittelText]) {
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

/**
 * The one board entry for a query, or null where none fits or more than one does.
 *
 * The board must be queried at the right station and side (`abfahrten` for a
 * departure, `ankuenfte` for an arrival). Number and line narrow it down; the
 * schedule minute must be within five minutes, and the stop beyond the query
 * stop must lie on the right side of the path.
 */
export function selectBoardEntry(
  entries: readonly BoardEntry[],
  query: TrainPositionQuery,
  stationName: string,
): BoardEntry | null {
  const products = new Set(PRODUCTS[query.mode]);
  const wantedNumber = labelNumber(query);
  const wantedLine = labelLine(query.label);
  if (query.mode === 'longdistance' && wantedNumber === null) return null;
  if (query.mode !== 'longdistance' && wantedLine === null) return null;
  const plannedWall = berlinClock(query.at).wallMs;
  const seen = new Set<string>();
  const candidates: { entry: BoardEntry; strong: boolean }[] = [];

  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const vehicle = isRecord(entry.verkehrmittel) ? entry.verkehrmittel : null;
    if (!vehicle) continue;
    const product = typeof vehicle.produktGattung === 'string' ? vehicle.produktGattung : '';
    if (!products.has(product)) continue;
    const journeyId = stringField(entry, 'journeyId');
    if (!journeyId) continue;

    const time = parseWallClock(stringField(entry, 'zeit'));
    if (time === null || Math.abs(time - plannedWall) > BOARD_WINDOW_MS) continue;

    const path = Array.isArray(entry.ueber)
      ? entry.ueber.filter((stop): stop is string => typeof stop === 'string')
      : [];
    if (!path.length) {
      const terminus = stringField(entry, 'terminus');
      if (terminus) path.push(terminus);
    }
    const stationOk =
      stringField(entry, 'bahnhofsId') === query.eva ||
      (!!stationName &&
        path.length > 0 &&
        sameStationName(query.side === 'dp' ? path[0] : path[path.length - 1], stationName));
    if (!stationOk) continue;

    const numbers = entryNumbers(vehicle);
    if (wantedNumber !== null && !numbers.has(wantedNumber)) continue;

    if (query.mode !== 'longdistance') {
      const lines = [
        lineKey(stringField(vehicle, 'linienNummer')),
        lineKey(stringField(vehicle, 'mittelText')),
      ].filter((line): line is string => !!line);
      if (!wantedLine || !lines.includes(wantedLine)) continue;
    }

    const index = path.findIndex((stop) => sameStationName(stop, query.beyond));
    const strong =
      query.side === 'dp'
        ? index > 0
        : index >= 0 && index < path.length - 1;
    // A stop on the wrong side of the path is a contradictory direction.
    if (index >= 0 && !strong) continue;

    if (seen.has(journeyId)) continue;
    seen.add(journeyId);
    candidates.push({ entry, strong });
  }

  if (!candidates.length) return null;
  const strong = candidates.filter((candidate) => candidate.strong);
  if (strong.length === 1) return strong[0].entry;
  if (strong.length > 1) return null;
  // Where DB's truncated path omits the stop beyond, accept a lone candidate.
  return candidates.length === 1 ? candidates[0].entry : null;
}

interface LocatedStation {
  extId: string;
  id: string;
  name: string;
}

function isStationResult(item: unknown): item is LocatedStation {
  return (
    isRecord(item) &&
    typeof item.extId === 'string' &&
    typeof item.id === 'string' &&
    typeof item.name === 'string'
  );
}

function pickStation(
  items: unknown[],
  predicate: (station: LocatedStation) => boolean,
  stopName: string,
): LocatedStation | null {
  const found = items.filter(isStationResult).filter(predicate);
  return (
    found.find((station) => nameKey(station.name) === nameKey(stopName)) ??
    found.find((station) => sameStationName(station.name, stopName)) ??
    null
  );
}

async function resolveStation(
  get: DbWebGet,
  query: TrainPositionQuery,
  signal: AbortSignal,
): Promise<LocatedStation | null> {
  const byEva = await getJson(
    get,
    `/web/api/reiseloesung/orte?suchbegriff=${encodeURIComponent(query.eva)}&typ=ALL&limit=10`,
    signal,
  );
  expectResponse(byEva, 'station lookup');
  if (byEva.status === 200 && Array.isArray(byEva.body)) {
    const station = pickStation(byEva.body, (item) => item.extId === query.eva, query.stop);
    if (station) return station;
  }
  const byName = await getJson(
    get,
    `/web/api/reiseloesung/orte?suchbegriff=${encodeURIComponent(query.stop)}&typ=ALL&limit=10`,
    signal,
  );
  expectResponse(byName, 'station lookup');
  if (byName.status !== 200 || !Array.isArray(byName.body)) return null;
  return pickStation(byName.body, () => true, query.stop);
}

function parseReportedPosition(raw: unknown): ReportedPosition | null {
  if (!isRecord(raw)) return null;
  const { lat, lon, timestamp } = raw;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) return null;
  return { lat, lon, timestamp };
}

async function getJson(
  get: DbWebGet,
  path: string,
  signal: AbortSignal,
): Promise<DbWebResponse> {
  try {
    return await get(path, signal);
  } catch (err) {
    if (err instanceof TrainPositionUpstreamError) throw err;
    throw new TrainPositionUpstreamError(err instanceof Error ? err.message : String(err));
  }
}

function expectResponse(response: DbWebResponse, name: string): void {
  if (response.status === 200) return;
  if (response.status === 404 || response.status === 410 || response.status === 422) return;
  throw new TrainPositionUpstreamError(`DB ${name} responded ${response.status}`);
}

export interface TrainPositionLookupOptions {
  get?: DbWebGet;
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
  const get = options.get ?? defaultDbWebGet;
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
      const params = new URLSearchParams({
        datum: boardClock.date,
        zeit: boardClock.time,
        ortExtId: station.extId,
        ortId: station.id,
        mitVias: 'true',
        maxVias: '8',
      });
      for (const product of PRODUCTS[query.mode]) params.append('verkehrsmittel[]', product);
      const boardName = query.side === 'dp' ? 'abfahrten' : 'ankuenfte';
      const board = await getJson(get, `/web/api/reiseloesung/${boardName}?${params}`, signal);
      expectResponse(board, 'board');
      if (board.status !== 200 || !isRecord(board.body) || !Array.isArray(board.body.entries))
        return null;
      const entry = selectBoardEntry(
        board.body.entries as BoardEntry[],
        { ...query, eva: station.extId },
        station.name,
      );
      if (!entry?.journeyId) return null;

      const fahrt = await getJson(
        get,
        `/web/api/reiseloesung/fahrt?journeyId=${encodeURIComponent(entry.journeyId)}&poly=true`,
        signal,
      );
      expectResponse(fahrt, 'journey');
      if (fahrt.status !== 200) return null;
      if (!isRecord(fahrt.body)) {
        throw new TrainPositionUpstreamError('DB journey response was not JSON');
      }
      const details = isRecord(fahrt.body.echtzeitPositionDetails)
        ? fahrt.body.echtzeitPositionDetails
        : null;
      let position = parseReportedPosition(details?.position);
      if (!position || !isFreshReportedPosition(position, now())) {
        const riFahrtId = typeof details?.riFahrtId === 'string' ? details.riFahrtId : '';
        if (riFahrtId) {
          const located = await getJson(
            get,
            `/web/api/reiseloesung/position/${encodeURIComponent(riFahrtId)}`,
            signal,
          );
          expectResponse(located, 'position');
          if (located.status === 200 && isRecord(located.body)) {
            const fresh = parseReportedPosition(located.body.position);
            if (fresh) position = fresh;
          }
        }
      }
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

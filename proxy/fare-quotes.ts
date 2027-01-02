/**
 * Server-side DB fare quotes for the longer-ticket comparison panel.
 *
 * The browser sends a ride in Transitous identity (trip ids and station ids)
 * plus station metadata. This module asks DB's Vendo mobile API for each
 * candidate, checks that the returned dated train calls contain the requested
 * ride, and maps the result back to the request's Transitous station ids.
 *
 * Prices from the search endpoint are list minima (`coverage: "list"`) or
 * explicitly partial (`"partial"`). The endpoint exposes no named fare product
 * or ticket-coverage confirmation, so it never claims `full` coverage and
 * leaves omission permission unknown. Missing or ambiguous identity yields no
 * quote rather than a guessed match.
 */
import { dbPost as defaultDbPost, type DbPostResult } from '../shared/db-vendo.ts';

export const FARE_QUOTE_PROFILE = 'db/one-way/adult-27-64/second/no-discounts/no-extras/EUR';

const MAX_TRAINS = 8;
const MAX_CALLS_PER_TRAIN = 128;
const MAX_TOTAL_CALLS = 400;
const MAX_CANDIDATES = 64;
const MAX_STATIONS = 1024;
const LOCATION_CACHE_TTL_MS = 24 * 3_600_000;
const RESULT_CACHE_TTL_MS = 60_000;
const MAX_LOCATION_CACHE_ENTRIES = 1024;
const MAX_RESULT_CACHE_ENTRIES = 512;
const DEFAULT_CONCURRENCY = 4;

const LOCATION_CONTENT_TYPE = 'application/x.db.vendo.mob.location.v3+json';
const FAHRPLAN_CONTENT_TYPE = 'application/x.db.vendo.mob.verbindungssuche.v9+json';

export type FareQuoteCall = [stationId: string, scheduledTime: string];

export interface FareQuoteTrain {
  tripId: string;
  calls: FareQuoteCall[];
}

export interface FareQuoteExtra {
  train: string;
  via: string;
  tripId: string;
  viaId: string | null;
  at: string;
  before: boolean;
}

export interface FareQuoteCandidate {
  url: string;
  from: string;
  to: string;
  fromId: string | null;
  toId: string | null;
  departure: string;
  extra?: FareQuoteExtra;
}

export interface FareQuoteStation {
  name: string;
  lat?: number;
  lon?: number;
}

export interface FareQuoteRequest {
  profile: string;
  ride: FareQuoteTrain[];
  candidates: FareQuoteCandidate[];
  stations?: Record<string, FareQuoteStation>;
}

export interface FareQuote {
  candidate: number;
  trains: FareQuoteTrain[];
  cents: number;
  capturedAt: string;
  available: true;
  coverage: 'list' | 'partial';
  omission: 'unknown';
}

export interface FareQuoteResponse {
  profile: string;
  quotes: FareQuote[];
}

export type FareQuotePost = (
  path: string,
  contentType: string,
  payload: unknown,
  signal: AbortSignal,
) => Promise<DbPostResult>;

export interface FareQuoteServiceOptions {
  post?: FareQuotePost;
  now?: () => number;
  concurrency?: number;
  locationCacheTtlMs?: number;
  resultCacheTtlMs?: number;
  onError?: (err: unknown) => void;
}

export interface FareQuoteService {
  quote(request: FareQuoteRequest, signal: AbortSignal): Promise<FareQuoteResponse>;
}

export class FareQuoteUpstreamError extends Error {}

// ---------------------------------------------------------------------------
// Request validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isFiniteCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseCall(value: unknown): FareQuoteCall | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const stationId: unknown = value[0];
  const scheduledTime: unknown = value[1];
  if (!isNonEmptyString(stationId) || !isIsoTime(scheduledTime)) return null;
  return [stationId, scheduledTime];
}

function parseTrain(value: unknown): FareQuoteTrain | null {
  if (!isRecord(value) || !isNonEmptyString(value.tripId)) return null;
  if (
    !Array.isArray(value.calls) ||
    value.calls.length < 2 ||
    value.calls.length > MAX_CALLS_PER_TRAIN
  )
    return null;
  const calls = value.calls.map(parseCall);
  if (calls.some((call): call is null => call === null)) return null;
  const parsed = calls as FareQuoteCall[];
  for (let i = 1; i < parsed.length; i++) {
    if (Date.parse(parsed[i][1]) < Date.parse(parsed[i - 1][1])) return null;
  }
  return { tripId: value.tripId, calls: parsed };
}

function parseCandidate(value: unknown): FareQuoteCandidate | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.url, 2048) ||
    !isNonEmptyString(value.from, 200) ||
    !isNonEmptyString(value.to, 200) ||
    !isIsoTime(value.departure)
  )
    return null;
  if (value.fromId !== null && !isNonEmptyString(value.fromId)) return null;
  if (value.toId !== null && !isNonEmptyString(value.toId)) return null;

  let extra: FareQuoteExtra | undefined;
  if (value.extra !== undefined) {
    if (!isRecord(value.extra)) return null;
    const e = value.extra;
    if (
      !isNonEmptyString(e.train, 200) ||
      !isNonEmptyString(e.via, 200) ||
      !isNonEmptyString(e.tripId) ||
      (e.viaId !== null && !isNonEmptyString(e.viaId)) ||
      !isIsoTime(e.at) ||
      typeof e.before !== 'boolean'
    )
      return null;
    extra = {
      train: e.train,
      via: e.via,
      tripId: e.tripId,
      viaId: e.viaId,
      at: e.at,
      before: e.before,
    };
  }

  return {
    url: value.url,
    from: value.from,
    to: value.to,
    fromId: value.fromId,
    toId: value.toId,
    departure: value.departure,
    ...(extra ? { extra } : {}),
  };
}

function parseStation(value: unknown): FareQuoteStation | null {
  if (!isRecord(value) || !isNonEmptyString(value.name, 200)) return null;
  const lat = value.lat;
  const lon = value.lon;
  if (lat !== undefined && !isFiniteCoordinate(lat)) return null;
  if (lon !== undefined && !isFiniteCoordinate(lon)) return null;
  if (lat !== undefined && (lat < -90 || lat > 90)) return null;
  if (lon !== undefined && (lon < -180 || lon > 180)) return null;
  return {
    name: value.name,
    ...(lat !== undefined ? { lat } : {}),
    ...(lon !== undefined ? { lon } : {}),
  };
}

/** Validate a browser request body, rejecting malformed or unbounded payloads. */
export function parseFareQuoteRequest(value: unknown): FareQuoteRequest | null {
  if (!isRecord(value) || value.profile !== FARE_QUOTE_PROFILE) return null;
  if (!Array.isArray(value.ride) || value.ride.length < 1 || value.ride.length > MAX_TRAINS)
    return null;
  const ride = value.ride.map(parseTrain);
  if (ride.some((train): train is null => train === null)) return null;
  const trains = ride as FareQuoteTrain[];
  if (trains.reduce((sum, train) => sum + train.calls.length, 0) > MAX_TOTAL_CALLS) return null;

  if (!Array.isArray(value.candidates) || value.candidates.length > MAX_CANDIDATES) return null;
  const candidates = value.candidates.map(parseCandidate);
  if (candidates.some((candidate): candidate is null => candidate === null)) return null;

  let stations: Record<string, FareQuoteStation> | undefined;
  if (value.stations !== undefined) {
    if (!isRecord(value.stations)) return null;
    const entries = Object.entries(value.stations);
    if (entries.length > MAX_STATIONS) return null;
    const parsedStations = new Map<string, FareQuoteStation>();
    for (const [id, raw] of entries) {
      if (!isNonEmptyString(id) || id === '__proto__') return null;
      const station = parseStation(raw);
      if (!station) return null;
      parsedStations.set(id, station);
    }
    stations = Object.fromEntries(parsedStations);
  }

  return {
    profile: FARE_QUOTE_PROFILE,
    ride: trains,
    candidates: candidates as FareQuoteCandidate[],
    ...(stations ? { stations } : {}),
  };
}

// ---------------------------------------------------------------------------
// Station and time matching
// ---------------------------------------------------------------------------

interface Coordinate {
  lat: number;
  lon: number;
}

interface DbLocation extends Coordinate {
  locationId: string;
  name: string;
  evaNr?: string;
}

interface DbStation extends Coordinate {
  name: string;
  evaNr?: string;
}

interface DbHalt {
  station: DbStation;
  arrival?: string;
  departure?: string;
}

interface DbTrain {
  identity: string;
  calls: DbHalt[];
  bookedStart?: number;
  bookedEnd?: number;
}

export interface ParsedDbConnection {
  trains: DbTrain[];
  cents: number | null;
  partial: boolean;
  capturedAt: string;
}

interface RawDbLocation {
  locationId?: string;
  locationType?: string;
  name?: string;
  evaNr?: string;
  coordinates?: { latitude?: number; longitude?: number };
}

interface RawDbStation {
  name?: string;
  evaNr?: string;
  locationId?: string;
  position?: { latitude?: number; longitude?: number };
  coordinates?: { latitude?: number; longitude?: number };
}

interface RawDbHalt {
  ort?: RawDbStation;
  ankunftsDatum?: string;
  abgangsDatum?: string;
}

interface RawDbAbschnitt {
  typ?: string;
  kurztext?: string;
  mitteltext?: string;
  produktGattung?: string;
  zuglaufId?: string;
  risZuglaufId?: string;
  zugNummer?: string;
  verkehrsmittelNummer?: string;
  abgangsOrt?: RawDbStation;
  ankunftsOrt?: RawDbStation;
  abgangsDatum?: string;
  ankunftsDatum?: string;
  halte?: RawDbHalt[];
}

interface RawDbVerbindungWrapper {
  verbindung?: {
    verbindungsAbschnitte?: RawDbAbschnitt[];
  };
  angebote?: {
    preise?: {
      istTeilpreis?: boolean;
      gesamt?: {
        ab?: { waehrung?: string; betrag?: number };
      };
    };
  };
}

interface RawDbFahrplanResponse {
  verbindungen?: RawDbVerbindungWrapper[];
}

interface ResolvedStation {
  location: DbLocation | null;
}

function hasCoordinates(value: { lat?: number; lon?: number }): value is Coordinate {
  return (
    typeof value.lat === 'number' &&
    Number.isFinite(value.lat) &&
    typeof value.lon === 'number' &&
    Number.isFinite(value.lon)
  );
}

function haversineKm(a: Coordinate, b: Coordinate): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function normaliseStationName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/hauptbahnhof/g, 'hbf')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function stationQuery(name: string): string {
  return name
    .replace(/\s*,\s*/g, ' ')
    .replace(/\bhauptbahnhof\b/gi, 'Hbf')
    .replace(/\s+/g, ' ')
    .trim();
}

function rawStationCoords(station: RawDbStation | undefined): Coordinate | null {
  const c = station?.position ?? station?.coordinates;
  if (
    typeof c?.latitude === 'number' &&
    Number.isFinite(c.latitude) &&
    typeof c.longitude === 'number' &&
    Number.isFinite(c.longitude)
  ) {
    return { lat: c.latitude, lon: c.longitude };
  }
  return null;
}

function isStationObject(station: RawDbStation | undefined): boolean {
  return !!station && (!!station.name || !!station.evaNr || !!rawStationCoords(station));
}

function toDbStation(raw: RawDbStation): DbStation | null {
  const coords = rawStationCoords(raw);
  if (!raw.name && !raw.evaNr && !coords) return null;
  return {
    name: raw.name ?? '',
    ...(raw.evaNr ? { evaNr: raw.evaNr } : {}),
    ...(coords ?? { lat: Number.NaN, lon: Number.NaN }),
  };
}

function dbStationHasCoords(station: DbStation): station is DbStation & Coordinate {
  return Number.isFinite(station.lat) && Number.isFinite(station.lon);
}

function stationMatches(
  dbStation: DbStation,
  station: FareQuoteStation,
  resolved?: ResolvedStation,
): boolean {
  if (resolved?.location?.evaNr && dbStation.evaNr && resolved.location.evaNr === dbStation.evaNr) {
    return true;
  }
  const dbName = normaliseStationName(dbStation.name);
  const wantName = normaliseStationName(station.name);
  const nameEqual = !!dbName && !!wantName && dbName === wantName;
  const nameSimilar =
    nameEqual ||
    (!!dbName && !!wantName && (dbName.startsWith(wantName) || wantName.startsWith(dbName)));

  if (hasCoordinates(station) && dbStationHasCoords(dbStation)) {
    const distance = haversineKm(station, dbStation);
    if (distance <= 0.15) return true;
    if (distance <= 1 && nameSimilar) return true;
    if (nameEqual && distance <= 3) return true;
    return false;
  }
  if (nameEqual) return true;
  if (resolved?.location) {
    return normaliseStationName(resolved.location.name) === dbName && !!dbName;
  }
  return false;
}

function chooseDbLocation(hits: DbLocation[], station: FareQuoteStation): DbLocation | null {
  if (!hits.length) return null;
  const wantName = normaliseStationName(station.name);
  if (hasCoordinates(station)) {
    const nearby = hits
      .filter((hit) => hasCoordinates(hit))
      .map((hit) => ({ hit, distance: haversineKm(station, hit) }))
      .filter(({ distance }) => distance <= 2)
      .sort((a, b) => {
        const nameA = normaliseStationName(a.hit.name) === wantName ? 0 : 1;
        const nameB = normaliseStationName(b.hit.name) === wantName ? 0 : 1;
        return a.distance - b.distance || nameA - nameB;
      });
    if (nearby.length) return nearby[0].hit;
    // Never silently pick a far-away station with a similar name.
    return null;
  }
  return (
    hits.find((hit) => normaliseStationName(hit.name) === wantName) ??
    hits.find((hit) => hit.name !== hit.name.toUpperCase()) ??
    hits[0]
  );
}

function callTimeForKind(halt: DbHalt, kind: 'departure' | 'arrival'): string | undefined {
  return kind === 'departure' ? (halt.departure ?? halt.arrival) : (halt.arrival ?? halt.departure);
}

function parseHaltTime(value: string | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// ---------------------------------------------------------------------------
// DB response parsing
// ---------------------------------------------------------------------------

function parseHalte(abschnitt: RawDbAbschnitt): DbHalt[] {
  const rawHalte =
    abschnitt.halte && abschnitt.halte.length >= 2
      ? abschnitt.halte
      : [
          {
            ort: abschnitt.abgangsOrt,
            abgangsDatum: abschnitt.abgangsDatum,
          },
          {
            ort: abschnitt.ankunftsOrt,
            ankunftsDatum: abschnitt.ankunftsDatum,
          },
        ];

  const halte: DbHalt[] = [];
  for (const raw of rawHalte) {
    if (!isStationObject(raw.ort)) continue;
    const station = toDbStation(raw.ort!);
    if (!station) continue;
    if (!isIsoTime(raw.abgangsDatum) && !isIsoTime(raw.ankunftsDatum)) continue;
    halte.push({
      station,
      ...(isIsoTime(raw.ankunftsDatum) ? { arrival: raw.ankunftsDatum } : {}),
      ...(isIsoTime(raw.abgangsDatum) ? { departure: raw.abgangsDatum } : {}),
    });
  }
  return halte;
}

function bookedCall(
  calls: DbHalt[],
  raw: RawDbStation | undefined,
  time: string | undefined,
  kind: TimeKind,
) {
  if (!raw) return undefined;
  const station = toDbStation(raw);
  if (!station) return -1;
  const at = parseHaltTime(time);
  const candidates = calls.flatMap((halt, index) => {
    const sameStation =
      station.evaNr && halt.station.evaNr
        ? station.evaNr === halt.station.evaNr
        : normaliseStationName(station.name) === normaliseStationName(halt.station.name);
    if (!sameStation) return [];
    const scheduled = parseHaltTime(halt[kind]);
    return [{ index, scheduled }];
  });
  if (at === null) return candidates.length === 1 ? candidates[0].index : -1;
  const timed = candidates.filter(({ scheduled }) => scheduled === at);
  if (timed.length === 1) return timed[0].index;
  if (candidates.length !== 1 || candidates[0].scheduled !== null) return -1;
  const { index } = candidates[0];
  calls[index][kind] = time;
  return index;
}

function trainIdentity(abschnitt: RawDbAbschnitt): string | null {
  if (abschnitt.zuglaufId) return `zuglauf:${abschnitt.zuglaufId}`;
  if (abschnitt.risZuglaufId) return `ris:${abschnitt.risZuglaufId}`;
  const line = abschnitt.mitteltext ?? abschnitt.kurztext ?? '';
  const number = abschnitt.zugNummer ?? abschnitt.verkehrsmittelNummer;
  return number && abschnitt.abgangsDatum
    ? `line:${line}|${number}|${abschnitt.abgangsDatum}`
    : null;
}

function mergeDbTrain(previous: DbTrain, next: DbTrain): DbTrain {
  const prevLast = previous.calls.at(-1);
  const nextFirst = next.calls[0];
  const sameStation =
    !!prevLast &&
    !!nextFirst &&
    prevLast.station.evaNr &&
    nextFirst.station.evaNr &&
    prevLast.station.evaNr === nextFirst.station.evaNr;
  if (
    sameStation &&
    (previous.bookedEnd === undefined || previous.bookedEnd === previous.calls.length - 1) &&
    (next.bookedStart === undefined || next.bookedStart === 0)
  ) {
    const offset = previous.calls.length - 1;
    previous.calls[previous.calls.length - 1] = {
      station: prevLast.station,
      ...(prevLast.arrival ? { arrival: prevLast.arrival } : {}),
      ...((nextFirst.departure ?? prevLast.departure)
        ? { departure: nextFirst.departure ?? prevLast.departure }
        : {}),
    };
    previous.calls.push(...next.calls.slice(1));
    previous.bookedEnd = next.bookedEnd === undefined ? undefined : offset + next.bookedEnd;
  } else {
    return next;
  }
  return previous;
}

export function parseDbFareResponse(body: string, capturedAt: string): ParsedDbConnection[] {
  const data = JSON.parse(body) as RawDbFahrplanResponse;
  if (!Array.isArray(data.verbindungen)) return [];
  const parsed: ParsedDbConnection[] = [];
  for (const wrapper of data.verbindungen) {
    const trains: DbTrain[] = [];
    let invalidTrain = false;
    let previousWasTrain = false;
    for (const abschnitt of wrapper.verbindung?.verbindungsAbschnitte ?? []) {
      if (abschnitt.typ !== 'FAHRZEUG') {
        previousWasTrain = false;
        continue;
      }
      const calls = parseHalte(abschnitt);
      const identity = trainIdentity(abschnitt);
      const bookedStart = bookedCall(
        calls,
        abschnitt.abgangsOrt,
        abschnitt.abgangsDatum,
        'departure',
      );
      const bookedEnd = bookedCall(
        calls,
        abschnitt.ankunftsOrt,
        abschnitt.ankunftsDatum,
        'arrival',
      );
      if (
        !identity ||
        calls.length < 2 ||
        bookedStart === -1 ||
        bookedEnd === -1 ||
        (bookedStart ?? 0) >= (bookedEnd ?? calls.length - 1)
      ) {
        invalidTrain = true;
        break;
      }
      const train: DbTrain = { identity, calls, bookedStart, bookedEnd };
      const previous = trains.at(-1);
      if (
        !previousWasTrain ||
        previous?.identity !== train.identity ||
        mergeDbTrain(previous, train) === train
      )
        trains.push(train);
      previousWasTrain = true;
    }
    if (invalidTrain || !trains.length) continue;
    const ab = wrapper.angebote?.preise?.gesamt?.ab;
    const cents =
      typeof ab?.betrag === 'number' &&
      Number.isFinite(ab.betrag) &&
      ab.betrag >= 0 &&
      (ab.waehrung ?? 'EUR') === 'EUR'
        ? Math.round(ab.betrag * 100)
        : null;
    parsed.push({
      trains,
      cents,
      partial: !!wrapper.angebote?.preise?.istTeilpreis,
      capturedAt,
    });
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Matching a request candidate to a DB connection
// ---------------------------------------------------------------------------

type TimeKind = 'departure' | 'arrival';

interface CallConstraint {
  stationId: string;
  time?: string;
  timeKind: TimeKind;
  endpoint?: boolean;
}

interface TrainSpec {
  tripId: string;
  start: CallConstraint;
  end: CallConstraint;
  ride: CallConstraint[];
}

interface MatchedSpec {
  spec: TrainSpec;
  dbTrain: DbTrain;
  startIndex: number;
  endIndex: number;
  rideIndices: number[] | null;
}

interface TaskContext {
  stations: Map<string, FareQuoteStation>;
  resolved: Map<string, ResolvedStation>;
}

function rideCallConstraints(train: FareQuoteTrain): CallConstraint[] {
  const last = train.calls.length - 1;
  return train.calls.map(([stationId, time], index) => ({
    stationId,
    time,
    timeKind: index === last ? 'arrival' : 'departure',
    endpoint: index === 0 || index === last,
  }));
}

function buildSpecs(
  request: FareQuoteRequest,
  option: FareQuoteCandidate | undefined,
  stations: Map<string, FareQuoteStation>,
): TrainSpec[] | null {
  if (!option) {
    return request.ride.map((train) => {
      const ride = rideCallConstraints(train);
      return {
        tripId: train.tripId,
        start: ride[0],
        end: ride[ride.length - 1],
        ride,
      };
    });
  }
  if (!option.fromId || !option.toId) return null;
  const fromId = option.fromId;
  const toId = option.toId;
  const firstRide = request.ride[0];
  const lastRide = request.ride[request.ride.length - 1];
  const rideFirst = firstRide.calls[0][0];
  const rideLast = lastRide.calls[lastRide.calls.length - 1][0];
  const extendsStart = fromId !== rideFirst;
  const extendsEnd = toId !== rideLast;
  if (extendsStart === extendsEnd) return null;

  const extra = option.extra;
  if (extra && (!extra.viaId || !stations.has(extra.viaId))) return null;

  const rideSpecs = request.ride.map((train, index) => {
    const ride = rideCallConstraints(train);
    let start = ride[0];
    let end = ride[ride.length - 1];
    if (index === 0 && extendsStart && !extra) {
      start = { stationId: fromId, time: option.departure, timeKind: 'departure' };
    }
    if (index === request.ride.length - 1 && extendsEnd && !extra) {
      end = { stationId: toId, timeKind: 'arrival' };
    }
    if (index === 0 && extra?.before) {
      start = { stationId: extra.viaId!, timeKind: 'departure' };
    }
    if (index === request.ride.length - 1 && extra && !extra.before) {
      end = { stationId: extra.viaId!, timeKind: 'arrival' };
    }
    return { tripId: train.tripId, start, end, ride };
  });

  if (!extra) return rideSpecs;

  if (extra.before) {
    const extraSpec: TrainSpec = {
      tripId: extra.tripId,
      start: { stationId: option.fromId, time: option.departure, timeKind: 'departure' },
      end: { stationId: extra.viaId!, time: extra.at, timeKind: 'arrival' },
      ride: [],
    };
    return [extraSpec, ...rideSpecs];
  }

  const extraSpec: TrainSpec = {
    tripId: extra.tripId,
    start: { stationId: extra.viaId!, time: extra.at, timeKind: 'departure' },
    end: { stationId: option.toId, timeKind: 'arrival' },
    ride: [],
  };
  return [...rideSpecs, extraSpec];
}

function matchTrainSpec(
  dbTrain: DbTrain,
  spec: TrainSpec,
  context: TaskContext,
): MatchedSpec | null {
  const stops = dbTrain.calls;
  const matchesCall = (index: number, constraint: CallConstraint, boundary = false) => {
    const halt = stops[index];
    const station = context.stations.get(constraint.stationId);
    if (
      !halt ||
      !station ||
      !stationMatches(halt.station, station, context.resolved.get(constraint.stationId))
    )
      return false;
    const actual = parseHaltTime(
      boundary || constraint.endpoint
        ? halt[constraint.timeKind]
        : callTimeForKind(halt, constraint.timeKind),
    );
    return actual !== null && (!constraint.time || actual === Date.parse(constraint.time));
  };

  const startIndex = dbTrain.bookedStart ?? 0;
  const endIndex = dbTrain.bookedEnd ?? stops.length - 1;
  if (
    endIndex <= startIndex ||
    !matchesCall(startIndex, spec.start, true) ||
    !matchesCall(endIndex, spec.end, true)
  )
    return null;

  if (!spec.ride.length) return { spec, dbTrain, startIndex, endIndex, rideIndices: null };

  const last = spec.ride.length - 1;
  const extendsBefore = spec.start.stationId !== spec.ride[0].stationId;
  const extendsAfter = spec.end.stationId !== spec.ride[last].stationId;
  const firstPossible = startIndex + Number(extendsBefore);
  const lastPossible = endIndex - Number(extendsAfter) - last;
  let rideIndices: number[] | null = null;
  for (let first = firstPossible; first <= lastPossible; first++) {
    if (!extendsBefore && first !== startIndex) break;
    if (!extendsAfter && first + last !== endIndex) continue;
    if (!spec.ride.every((constraint, offset) => matchesCall(first + offset, constraint))) continue;
    if (rideIndices) return null;
    rideIndices = spec.ride.map((_, offset) => first + offset);
  }
  return rideIndices ? { spec, dbTrain, startIndex, endIndex, rideIndices } : null;
}

function mapDbStationId(
  dbStation: DbStation,
  context: TaskContext,
  preferredIds: readonly string[],
): string | null {
  for (const id of preferredIds) {
    const station = context.stations.get(id);
    if (!station) continue;
    if (stationMatches(dbStation, station, context.resolved.get(id))) return id;
  }
  for (const [id, station] of context.stations) {
    if (stationMatches(dbStation, station, context.resolved.get(id))) return id;
  }
  return null;
}

function buildQuoteTrains(
  matched: MatchedSpec[],
  request: FareQuoteRequest,
  option: FareQuoteCandidate | undefined,
  context: TaskContext,
): FareQuoteTrain[] | null {
  const preferredEndpoints = option
    ? [
        option.fromId,
        option.toId,
        option.extra?.viaId,
        ...request.ride.flatMap((train) => train.calls.map(([id]) => id)),
      ].filter((id): id is string => !!id)
    : request.ride.flatMap((train) => train.calls.map(([id]) => id));

  const trains: FareQuoteTrain[] = [];
  for (const match of matched) {
    const { spec, dbTrain, startIndex, endIndex, rideIndices } = match;
    const calls: FareQuoteCall[] = [];
    const dbTime = (time: string | undefined): string | undefined => {
      if (!time) return undefined;
      const ms = Date.parse(time);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
    };
    const append = (stationId: string, time: string | undefined): boolean => {
      if (!time) return false;
      const previous = calls.at(-1);
      if (previous && previous[0] === stationId && Date.parse(previous[1]) === Date.parse(time))
        return true;
      calls.push([stationId, time]);
      return true;
    };
    const appendDbHalt = (index: number, kind: TimeKind) => {
      const halt = dbTrain.calls[index];
      const stationId = mapDbStationId(halt.station, context, preferredEndpoints);
      if (!stationId) return true;
      return append(stationId, dbTime(callTimeForKind(halt, kind)));
    };

    if (rideIndices) {
      const firstRide = rideIndices[0];
      const lastRide = rideIndices[rideIndices.length - 1];
      for (let i = startIndex; i < firstRide; i++) {
        if (i === startIndex) {
          const time = dbTime(dbTrain.calls[i][spec.start.timeKind]);
          if (!append(spec.start.stationId, time)) return null;
        } else if (!appendDbHalt(i, 'departure')) {
          return null;
        }
      }
      for (const [j, constraint] of spec.ride.entries()) {
        const halt = dbTrain.calls[rideIndices[j]];
        const time = dbTime(
          constraint.endpoint
            ? halt[constraint.timeKind]
            : callTimeForKind(halt, constraint.timeKind),
        );
        if (!time) return null;
        calls.push([constraint.stationId, time]);
      }
      for (let i = lastRide + 1; i <= endIndex; i++) {
        if (i === endIndex) {
          const time = dbTime(dbTrain.calls[i][spec.end.timeKind]);
          if (!append(spec.end.stationId, time)) return null;
        } else if (!appendDbHalt(i, 'departure')) {
          return null;
        }
      }
    } else {
      const startTime = dbTime(dbTrain.calls[startIndex][spec.start.timeKind]);
      if (!append(spec.start.stationId, startTime)) return null;
      for (let i = startIndex + 1; i < endIndex; i++) {
        if (!appendDbHalt(i, 'departure')) return null;
      }
      const endTime = dbTime(dbTrain.calls[endIndex][spec.end.timeKind]);
      if (!append(spec.end.stationId, endTime)) return null;
    }

    if (calls.length < 2) return null;
    trains.push({ tripId: spec.tripId, calls });
  }
  if (option) {
    const first = trains[0]?.calls[0];
    const last = trains.at(-1)?.calls.at(-1);
    if (
      !first ||
      !last ||
      first[0] !== option.fromId ||
      Date.parse(first[1]) !== Date.parse(option.departure) ||
      last[0] !== option.toId
    )
      return null;
  }
  return trains;
}

function matchConnection(
  connection: ParsedDbConnection,
  specs: TrainSpec[],
  request: FareQuoteRequest,
  option: FareQuoteCandidate | undefined,
  context: TaskContext,
): FareQuoteTrain[] | null {
  if (connection.trains.length !== specs.length) return null;
  const matched: MatchedSpec[] = [];
  for (let i = 0; i < specs.length; i++) {
    const match = matchTrainSpec(connection.trains[i], specs[i], context);
    if (!match) return null;
    matched.push(match);
  }
  return buildQuoteTrains(matched, request, option, context);
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

interface QueryTask {
  candidate: number;
  option?: FareQuoteCandidate;
  fromId: string;
  toId: string;
  departure: string;
  specs: TrainSpec[];
}

function cacheKeyStation(station: FareQuoteStation): string {
  const lat = hasCoordinates(station) ? station.lat.toFixed(3) : '';
  const lon = hasCoordinates(station) ? station.lon.toFixed(3) : '';
  return `${normaliseStationName(station.name)}|${lat}|${lon}`;
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

function pruneCache<K, V extends { at: number }>(cache: Map<K, V>, ttl: number, at: number): void {
  for (const [key, entry] of cache) {
    if (at - entry.at >= ttl) cache.delete(key);
  }
}

function storeCache<K, V extends { at: number }>(
  cache: Map<K, V>,
  key: K,
  value: V,
  ttl: number,
  maxEntries: number,
): void {
  pruneCache(cache, ttl, value.at);
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

export function createFareQuoteService(options: FareQuoteServiceOptions = {}): FareQuoteService {
  const post = options.post ?? defaultDbPost;
  const now = options.now ?? Date.now;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const locationTtl = options.locationCacheTtlMs ?? LOCATION_CACHE_TTL_MS;
  const resultTtl = options.resultCacheTtlMs ?? RESULT_CACHE_TTL_MS;
  const reportError = options.onError ?? ((err: unknown) => console.error(err));

  const locationCache = new Map<string, { at: number; value: ResolvedStation }>();
  const resultCache = new Map<
    string,
    { at: number; capturedAt: string; connections: ParsedDbConnection[] }
  >();

  async function locate(
    station: FareQuoteStation,
    signal: AbortSignal,
  ): Promise<DbLocation | null> {
    const normal = stationQuery(station.name);
    const queries = normal && normal !== station.name ? [normal, station.name] : [station.name];
    for (const query of queries) {
      const res = await post(
        '/location/search',
        LOCATION_CONTENT_TYPE,
        { searchTerm: query, locationTypes: ['ST', 'ALL'], maxResults: 8 },
        signal,
      );
      if (res.status < 200 || res.status >= 300) {
        throw new FareQuoteUpstreamError(
          `DB location search failed (${res.status}): ${res.body.slice(0, 160)}`,
        );
      }
      let raw: unknown;
      try {
        raw = JSON.parse(res.body);
      } catch {
        throw new FareQuoteUpstreamError('DB location search returned invalid JSON');
      }
      if (!Array.isArray(raw)) continue;
      const hits: DbLocation[] = [];
      for (const item of raw as RawDbLocation[]) {
        if (!item || typeof item.locationId !== 'string' || typeof item.name !== 'string') continue;
        const lat = item.coordinates?.latitude;
        const lon = item.coordinates?.longitude;
        hits.push({
          locationId: item.locationId,
          name: item.name,
          ...(typeof item.evaNr === 'string' ? { evaNr: item.evaNr } : {}),
          lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : Number.NaN,
          lon: typeof lon === 'number' && Number.isFinite(lon) ? lon : Number.NaN,
        });
      }
      const chosen = chooseDbLocation(hits, station);
      if (chosen) return chosen;
    }
    return null;
  }

  function resolveStation(
    station: FareQuoteStation,
    signal: AbortSignal,
  ): Promise<ResolvedStation> {
    const key = cacheKeyStation(station);
    const cached = locationCache.get(key);
    if (cached && now() - cached.at < locationTtl) return Promise.resolve(cached.value);
    if (cached) locationCache.delete(key);
    return locate(station, signal).then((location) => {
      const value = { location };
      storeCache(locationCache, key, { at: now(), value }, locationTtl, MAX_LOCATION_CACHE_ENTRIES);
      return value;
    });
  }

  async function searchConnections(
    from: DbLocation,
    to: DbLocation,
    departure: string,
    signal: AbortSignal,
  ): Promise<{ capturedAt: string; connections: ParsedDbConnection[] }> {
    const key = `${from.locationId}|${to.locationId}|${departure}`;
    const cached = resultCache.get(key);
    if (cached && now() - cached.at < resultTtl) {
      return { capturedAt: cached.capturedAt, connections: cached.connections };
    }
    if (cached) resultCache.delete(key);
    const res = await post(
      '/angebote/fahrplan',
      FAHRPLAN_CONTENT_TYPE,
      {
        autonomeReservierung: false,
        einstiegsTypList: ['STANDARD'],
        fahrverguenstigungen: {
          deutschlandTicketVorhanden: false,
          nurDeutschlandTicketVerbindungen: false,
        },
        klasse: 'KLASSE_2',
        reisendenProfil: {
          reisende: [
            {
              ermaessigungen: ['KEINE_ERMAESSIGUNG KLASSENLOS'],
              reisendenTyp: 'ERWACHSENER',
            },
          ],
        },
        reservierungsKontingenteVorhanden: false,
        reiseHin: {
          wunsch: {
            abgangsLocationId: from.locationId,
            zielLocationId: to.locationId,
            verkehrsmittel: ['ALL'],
            alternativeHalteBerechnung: true,
            zeitWunsch: {
              reiseDatum: departure,
              zeitPunktArt: 'ABFAHRT',
            },
            fahrradmitnahme: false,
          },
        },
      },
      signal,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new FareQuoteUpstreamError(
        `DB fare search failed (${res.status}): ${res.body.slice(0, 160)}`,
      );
    }
    const at = now();
    const capturedAt = new Date(at).toISOString();
    let connections: ParsedDbConnection[];
    try {
      connections = parseDbFareResponse(res.body, capturedAt);
    } catch {
      throw new FareQuoteUpstreamError('DB fare search returned invalid JSON');
    }
    storeCache(
      resultCache,
      key,
      { at, capturedAt, connections },
      resultTtl,
      MAX_RESULT_CACHE_ENTRIES,
    );
    return { capturedAt, connections };
  }

  return {
    async quote(request, signal) {
      if (request.profile !== FARE_QUOTE_PROFILE) {
        throw new FareQuoteUpstreamError('unsupported fare profile');
      }
      const stations = new Map(Object.entries(request.stations ?? {}));
      const context: TaskContext = { stations, resolved: new Map() };

      const tasks: QueryTask[] = [];
      const baseline: QueryTask = {
        candidate: -1,
        fromId: request.ride[0].calls[0][0],
        toId: request.ride[request.ride.length - 1].calls.at(-1)![0],
        departure: request.ride[0].calls[0][1],
        specs: buildSpecs(request, undefined, stations) ?? [],
      };
      const specStationsAvailable = (specs: TrainSpec[]) =>
        specs.every((spec) => {
          const constraints = [spec.start, spec.end, ...spec.ride];
          return constraints.every((constraint) => stations.has(constraint.stationId));
        });
      if (baseline.specs.length && specStationsAvailable(baseline.specs)) tasks.push(baseline);

      for (const [index, option] of request.candidates.entries()) {
        const specs = buildSpecs(request, option, stations);
        if (!specs || !specStationsAvailable(specs)) continue;
        if (!option.fromId || !option.toId) continue;
        tasks.push({
          candidate: index,
          option,
          fromId: option.fromId,
          toId: option.toId,
          departure: option.departure,
          specs,
        });
      }

      const endpointIds = [...new Set(tasks.flatMap((task) => [task.fromId, task.toId]))];
      const failedEndpoints = new Set<string>();
      const resolved = await mapLimit(endpointIds, concurrency, async (id) => {
        try {
          const station = stations.get(id)!;
          const value = await resolveStation(station, signal);
          return [id, value] as const;
        } catch (err) {
          if (signal.aborted) throw err;
          failedEndpoints.add(id);
          reportError(err);
          return null;
        }
      });
      for (const entry of resolved) {
        if (entry) context.resolved.set(entry[0], entry[1]);
      }

      let succeeded = 0;
      let failed = 0;
      const quotesByKey = new Map<string, FareQuote>();

      const results = await mapLimit(tasks, concurrency, async (task) => {
        if (signal.aborted) throw signal.reason ?? new Error('aborted');
        if (failedEndpoints.has(task.fromId) || failedEndpoints.has(task.toId)) {
          failed++;
          return { ok: false as const, quotes: [] };
        }
        const from = context.resolved.get(task.fromId)?.location;
        const to = context.resolved.get(task.toId)?.location;
        if (!from || !to) return { ok: true as const, quotes: [] };
        try {
          const { capturedAt, connections } = await searchConnections(
            from,
            to,
            task.departure,
            signal,
          );
          const matched = connections.flatMap((connection) => {
            const trains = matchConnection(connection, task.specs, request, task.option, context);
            return trains ? [{ connection, trains }] : [];
          });
          succeeded++;
          const identities = new Set(
            matched.map(({ connection }) =>
              JSON.stringify(connection.trains.map(({ identity }) => identity)),
            ),
          );
          if (identities.size !== 1) return { ok: true as const, quotes: [] };

          const quotes: FareQuote[] = [];
          for (const { connection, trains } of matched) {
            if (connection.cents === null) continue;
            quotes.push({
              candidate: task.candidate,
              trains,
              cents: connection.cents,
              capturedAt,
              available: true,
              coverage: connection.partial ? 'partial' : 'list',
              omission: 'unknown',
            });
          }
          return { ok: true as const, quotes };
        } catch (err) {
          if (signal.aborted) throw err;
          failed++;
          reportError(err);
          return { ok: false as const, quotes: [] };
        }
      });

      for (const result of results) {
        for (const quote of result.quotes) {
          const key = JSON.stringify([quote.candidate, quote.cents, quote.coverage, quote.trains]);
          if (!quotesByKey.has(key)) quotesByKey.set(key, quote);
        }
      }
      if (tasks.length && succeeded === 0 && failed > 0) {
        throw new FareQuoteUpstreamError('DB fare source unavailable');
      }
      return { profile: FARE_QUOTE_PROFILE, quotes: [...quotesByKey.values()] };
    },
  };
}

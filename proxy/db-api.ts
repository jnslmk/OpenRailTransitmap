/**
 * Deutsche Bahn API Marketplace client and cache for rail-api.lemke.dev:
 *   - StaDa v2 (station metadata, EVA <-> RIL100 <-> coordinates, cached daily)
 *   - FaSta v2 (live elevator & escalator outages, cached every 2 minutes)
 *   - Timetables v1 (XML fallback behind iris.noncd.db.de, short TTL cache)
 *
 * Gracefully degrades when DB_CLIENT_ID / DB_API_KEY are unset.
 * Runs on Node's native fetch and type stripping with zero npm dependencies.
 */
import type { Coord } from '../pipeline/lib/railpath.ts';
import { operatingPointKey } from '../shared/disruption-network.ts';
import type {
  FacilityOutage,
  StationFacilities,
  StationLiveFacilities,
  SteplessAccess,
} from '../shared/station-facilities.ts';
import { cached } from './cache.ts';

export const DEFAULT_DB_API_BASE = 'https://apis.deutschebahn.com/db-api-marketplace/apis';

export interface DbApiConfig {
  clientId: string;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface StadaStation {
  stationNumber: number;
  name: string;
  category?: number;
  evas: string[];
  ril100s: string[];
  steplessAccess: SteplessAccess;
  bicycleParking: boolean;
  lockers: boolean;
  wifi: boolean;
  coord: Coord | null;
}

export interface StadaIndex {
  byEva: Map<string, StadaStation>;
  byStationNumber: Map<number, StadaStation>;
  byRil100: Map<string, StadaStation>;
  ril100Coords: Record<string, Coord>;
  ril100Names: Record<string, string>;
}

export interface FastaStationSummary {
  elevatorsTotal: number;
  escalatorsTotal: number;
  outages: FacilityOutage[];
}

export interface FastaIndex {
  byStationNumber: Map<number, FastaStationSummary>;
}

interface RawStadaEva {
  number?: number;
  isMain?: boolean;
  geographicCoordinates?: { coordinates?: [number, number] };
}

interface RawStadaRil {
  rilIdentifier?: string;
  isMain?: boolean;
  geographicCoordinates?: { coordinates?: [number, number] };
}

export interface RawStadaStation {
  number: number;
  name?: string;
  category?: number;
  evaNumbers?: RawStadaEva[];
  ril100Identifiers?: RawStadaRil[];
  hasSteplessAccess?: string | boolean;
  hasBicycleParking?: boolean;
  hasLockerSystem?: boolean;
  hasWiFi?: boolean;
}

export interface RawFastaFacility {
  equipmentnumber: number;
  type?: string;
  description?: string;
  state?: string;
  stateExplanation?: string;
  stationnumber?: number;
}

function parseStepless(value: string | boolean | undefined): SteplessAccess {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  const norm = value?.trim().toLowerCase();
  if (norm === 'yes') return 'yes';
  if (norm === 'partial') return 'partial';
  if (norm === 'no') return 'no';
  return 'unknown';
}

function validCoord(c: unknown): c is Coord {
  return (
    Array.isArray(c) &&
    c.length >= 2 &&
    typeof c[0] === 'number' &&
    typeof c[1] === 'number' &&
    Number.isFinite(c[0]) &&
    Number.isFinite(c[1])
  );
}

/** Build lookup maps from a StaDa v2 stations list. */
export function buildStadaIndex(rawStations: readonly RawStadaStation[]): StadaIndex {
  const byEva = new Map<string, StadaStation>();
  const byStationNumber = new Map<number, StadaStation>();
  const byRil100 = new Map<string, StadaStation>();
  const ril100Coords: Record<string, Coord> = {};
  const ril100Names: Record<string, string> = {};

  for (const raw of rawStations) {
    if (!Number.isFinite(raw.number)) continue;
    const name = raw.name?.trim() || '';
    const evas: string[] = [];
    let mainCoord: Coord | null = null;

    for (const eva of raw.evaNumbers ?? []) {
      if (Number.isFinite(eva.number)) {
        evas.push(String(eva.number));
      }
      const c = eva.geographicCoordinates?.coordinates;
      if (validCoord(c) && (eva.isMain || !mainCoord)) {
        mainCoord = [c[0], c[1]];
      }
    }

    const ril100s: string[] = [];
    for (const ril of raw.ril100Identifiers ?? []) {
      const key = ril.rilIdentifier ? operatingPointKey(ril.rilIdentifier) : '';
      if (!key) continue;
      ril100s.push(key);
      const c = ril.geographicCoordinates?.coordinates;
      const coord: Coord | null = validCoord(c) ? [c[0], c[1]] : mainCoord;
      if (coord && !ril100Coords[key]) ril100Coords[key] = coord;
      if (name && !ril100Names[key]) ril100Names[key] = name;
    }

    const station: StadaStation = {
      stationNumber: raw.number,
      name,
      category: Number.isFinite(raw.category) ? raw.category : undefined,
      evas,
      ril100s,
      steplessAccess: parseStepless(raw.hasSteplessAccess),
      bicycleParking: Boolean(raw.hasBicycleParking),
      lockers: Boolean(raw.hasLockerSystem),
      wifi: Boolean(raw.hasWiFi),
      coord: mainCoord,
    };

    byStationNumber.set(station.stationNumber, station);
    for (const eva of evas) {
      if (!byEva.has(eva)) byEva.set(eva, station);
    }
    for (const ril of ril100s) {
      if (!byRil100.has(ril)) byRil100.set(ril, station);
    }
  }

  return { byEva, byStationNumber, byRil100, ril100Coords, ril100Names };
}

/** Build per-station lift/escalator totals and outages from a FaSta v2 list. */
export function buildFastaIndex(rawFacilities: readonly RawFastaFacility[]): FastaIndex {
  const byStationNumber = new Map<number, FastaStationSummary>();

  for (const raw of rawFacilities) {
    if (!Number.isFinite(raw.stationnumber)) continue;
    const type =
      raw.type === 'ELEVATOR' ? 'elevator' : raw.type === 'ESCALATOR' ? 'escalator' : null;
    if (!type) continue;

    let entry = byStationNumber.get(raw.stationnumber!);
    if (!entry) {
      entry = { elevatorsTotal: 0, escalatorsTotal: 0, outages: [] };
      byStationNumber.set(raw.stationnumber!, entry);
    }
    if (type === 'elevator') entry.elevatorsTotal++;
    else entry.escalatorsTotal++;

    const state =
      raw.state === 'INACTIVE' ? 'inactive' : raw.state === 'UNKNOWN' ? 'unknown' : null;
    if (state) {
      entry.outages.push({
        id: raw.equipmentnumber,
        type,
        description: raw.description?.trim() || '',
        state,
        ...(raw.stateExplanation?.trim() ? { explanation: raw.stateExplanation.trim() } : {}),
      });
    }
  }

  for (const entry of byStationNumber.values()) {
    entry.outages.sort((a, b) => {
      if (a.state !== b.state) return a.state === 'inactive' ? -1 : 1;
      if (a.type !== b.type) return a.type === 'elevator' ? -1 : 1;
      return a.description.localeCompare(b.description, 'de');
    });
  }

  return { byStationNumber };
}

/** Validate and map a `/timetables/...` subpath to an upstream DB Timetables v1 path. */
export function parseTimetablePath(
  subpath: string,
): { upstreamPath: string; ttlMs: number } | null {
  const planMatch = /^\/plan\/(\d{7})\/(\d{6})\/(\d{2})$/.exec(subpath);
  if (planMatch) {
    return {
      upstreamPath: `/timetables/v1/plan/${planMatch[1]}/${planMatch[2]}/${planMatch[3]}`,
      ttlMs: 15 * 60_000,
    };
  }
  const fchgMatch = /^\/fchg\/(\d{7})$/.exec(subpath);
  if (fchgMatch) {
    return {
      upstreamPath: `/timetables/v1/fchg/${fchgMatch[1]}`,
      ttlMs: 60_000,
    };
  }
  const stationMatch = /^\/station\/([^/]+)$/.exec(subpath);
  if (stationMatch) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(stationMatch[1]);
    } catch {
      return null;
    }
    if (!decoded || decoded.length > 80 || decoded.includes('..') || decoded.includes('/')) {
      return null;
    }
    return {
      upstreamPath: `/timetables/v1/station/${encodeURIComponent(decoded)}`,
      ttlMs: 24 * 3_600_000,
    };
  }
  return null;
}

export interface DbApiService {
  readonly configured: boolean;
  getStadaIndex(): Promise<StadaIndex | null>;
  getStation(eva: string): Promise<StationFacilities | null>;
  getStations(evas: readonly string[]): Promise<Record<string, StationFacilities> | null>;
  getTimetable(subpath: string): Promise<{ status: number; body: string } | null>;
}

const MAX_TIMETABLE_CACHE = 500;

export function createDbApi(
  config: DbApiConfig | null,
  options: {
    stadaTtlMs?: number;
    fastaTtlMs?: number;
    now?: () => number;
    onError?: (err: unknown) => void;
  } = {},
): DbApiService {
  const configured = Boolean(config?.clientId && config?.apiKey);
  if (!configured || !config) {
    return {
      configured: false,
      getStadaIndex: () => Promise.resolve(null),
      getStation: () => Promise.resolve(null),
      getStations: () => Promise.resolve(null),
      getTimetable: () => Promise.resolve(null),
    };
  }

  const base = (config.baseUrl ?? DEFAULT_DB_API_BASE).replace(/\/$/, '');
  const fetchFn = config.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? console.error;

  const headers = (accept: string) => ({
    'DB-Client-Id': config.clientId,
    'DB-Api-Key': config.apiKey,
    Accept: accept,
  });

  const stadaReading = cached<StadaIndex>(
    async () => {
      const res = await fetchFn(`${base}/station-data/v2/stations`, {
        headers: headers('application/json'),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`StaDa responded ${res.status}`);
      const json = (await res.json()) as { result?: RawStadaStation[] } | RawStadaStation[];
      const list = Array.isArray(json) ? json : (json.result ?? []);
      return buildStadaIndex(list);
    },
    { ttlMs: options.stadaTtlMs ?? 24 * 3_600_000, patienceMs: 5000, now, onError },
  );

  const fastaReading = cached<FastaIndex>(
    async () => {
      const res = await fetchFn(`${base}/fasta/v2/facilities?type=ELEVATOR,ESCALATOR`, {
        headers: headers('application/json'),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`FaSta responded ${res.status}`);
      const json = (await res.json()) as RawFastaFacility[] | { facilities?: RawFastaFacility[] };
      const list = Array.isArray(json) ? json : (json.facilities ?? []);
      return buildFastaIndex(list);
    },
    { ttlMs: options.fastaTtlMs ?? 120_000, patienceMs: 5000, now, onError },
  );

  const timetableCache = new Map<string, { status: number; body: string; expiresAt: number }>();
  const timetableInflight = new Map<string, Promise<{ status: number; body: string }>>();

  function toStationFacilities(
    eva: string,
    station: StadaStation,
    stadaAt: Date,
    fasta: { value: FastaIndex; fetchedAt: Date } | null,
  ): StationFacilities {
    let facilities: StationLiveFacilities | null = null;
    if (fasta) {
      const summary = fasta.value.byStationNumber.get(station.stationNumber);
      facilities = {
        fetchedAt: fasta.fetchedAt.toISOString(),
        elevatorsTotal: summary?.elevatorsTotal ?? 0,
        escalatorsTotal: summary?.escalatorsTotal ?? 0,
        outages: summary?.outages ?? [],
      };
    }
    return {
      eva,
      stationNumber: station.stationNumber,
      name: station.name,
      ...(station.category !== undefined ? { category: station.category } : {}),
      steplessAccess: station.steplessAccess,
      bicycleParking: station.bicycleParking,
      lockers: station.lockers,
      wifi: station.wifi,
      facilities,
      fetchedAt: stadaAt.toISOString(),
    };
  }

  return {
    configured: true,

    async getStadaIndex() {
      const r = await stadaReading();
      return r?.value ?? null;
    },

    async getStation(eva: string) {
      const [stada, fasta] = await Promise.all([stadaReading(), fastaReading()]);
      if (!stada) return null;
      const station = stada.value.byEva.get(eva);
      if (!station) return null;
      return toStationFacilities(eva, station, stada.fetchedAt, fasta);
    },

    async getStations(evas: readonly string[]) {
      const [stada, fasta] = await Promise.all([stadaReading(), fastaReading()]);
      if (!stada) return null;
      const out: Record<string, StationFacilities> = {};
      for (const eva of evas) {
        const station = stada.value.byEva.get(eva);
        if (station) out[eva] = toStationFacilities(eva, station, stada.fetchedAt, fasta);
      }
      return out;
    },

    async getTimetable(subpath: string) {
      const parsed = parseTimetablePath(subpath);
      if (!parsed) return null;

      const tNow = now();
      const hit = timetableCache.get(parsed.upstreamPath);
      if (hit && hit.expiresAt > tNow) {
        return { status: hit.status, body: hit.body };
      }

      let pending = timetableInflight.get(parsed.upstreamPath);
      if (!pending) {
        pending = (async () => {
          const res = await fetchFn(`${base}${parsed.upstreamPath}`, {
            headers: headers('application/xml'),
            signal: AbortSignal.timeout(10_000),
          });
          const body = await res.text();
          // Cache successful XML responses and 404/410 misses briefly.
          const ttl = res.ok ? parsed.ttlMs : res.status === 404 || res.status === 410 ? 60_000 : 0;
          if (ttl > 0) {
            if (timetableCache.size >= MAX_TIMETABLE_CACHE) {
              const oldestKey = timetableCache.keys().next().value;
              if (oldestKey !== undefined) timetableCache.delete(oldestKey);
            }
            timetableCache.set(parsed.upstreamPath, {
              status: res.status,
              body,
              expiresAt: now() + ttl,
            });
          }
          return { status: res.status, body };
        })().finally(() => {
          timetableInflight.delete(parsed.upstreamPath);
        });
        timetableInflight.set(parsed.upstreamPath, pending);
      }

      return pending;
    },
  };
}

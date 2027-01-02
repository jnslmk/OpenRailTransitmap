/**
 * Client seam for shared BRouter bike-commute routing across web and offline
 * Android. Both platforms serve the exact same `GET /bike-route` JSON contract
 * defined in `shared/bike-routing.ts`.
 */

import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  bikeRouteApiParams,
  bikeRouteFingerprint,
  normalizeBikeRouteOptions,
  type BikeRouteOptions,
  type BikeRouteResponse,
} from '../shared/bike-routing.ts';
import { LiveDataError } from './live.ts';
import type { Itinerary, Leg, LegPlace, Place } from './routing.ts';

const DISABLED_VALUES = new Set(['', '0', 'false', 'off', 'none', 'disabled']);

let testApiUrlOverride: string | null | undefined = undefined;

/** Test hook to override `VITE_BIKE_API_URL` without mutating `import.meta.env`. */
export function setBikeApiUrlForTest(url: string | null | undefined): void {
  testApiUrlOverride = url;
}

/**
 * Resolve the configured bike routing API base URL.
 *
 * - Opt-in via `VITE_BIKE_API_URL` (e.g. `https://bike-api.lemke.dev` on web or
 *   `https://appassets.androidplatform.net/api` on Android).
 * - Returns `null` when unset or explicitly disabled (`""`, `"off"`, `"false"`, `"0"`),
 *   so builds without a deployed BRouter backend fall back cleanly to existing
 *   Transitous behavior with cycling-style controls hidden.
 */
export function bikeApiBaseUrl(): string | null {
  const raw =
    testApiUrlOverride !== undefined
      ? testApiUrlOverride
      : (import.meta.env?.VITE_BIKE_API_URL as string | undefined);
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (DISABLED_VALUES.has(trimmed.toLowerCase())) return null;
  return trimmed.replace(/\/$/, '');
}

export function isBikeRoutingEnabled(): boolean {
  return bikeApiBaseUrl() !== null;
}

export interface BikeCoverageResponse {
  available: boolean;
  tiles: string[];
  bounds: [number, number, number, number][];
  updatedAt?: string;
}

interface BikeCacheEntry {
  response: BikeRouteResponse;
  fetchedAt: number;
}

const bikeRouteCache = new Map<string, BikeCacheEntry>();
const BIKE_CACHE_MAX = 24;
const BIKE_CACHE_TTL_MS = 10 * 60_000;
let nextRequestSeq = 0;

export function clearBikeRouteCache(): void {
  bikeRouteCache.clear();
}

function bikeCacheKey(baseUrl: string, from: Place, to: Place, options: BikeRouteOptions): string {
  return `${baseUrl}|${from.lat.toFixed(5)},${from.lon.toFixed(5)}|${to.lat.toFixed(5)},${to.lon.toFixed(5)}|${bikeRouteFingerprint(options)}`;
}

async function parseErrorResponse(res: Response): Promise<LiveDataError> {
  const status = res.status;
  let payload: {
    error?: unknown;
    reason?: unknown;
    maxDistanceKm?: unknown;
    missingTiles?: unknown;
  } | null = null;
  try {
    payload = (await res.json()) as {
      error?: unknown;
      reason?: unknown;
      maxDistanceKm?: unknown;
      missingTiles?: unknown;
    };
  } catch {
    // Non-JSON error body
  }
  const msg =
    typeof payload?.error === 'string' && payload.error
      ? payload.error
      : `/bike-route responded ${status}`;
  const reason = typeof payload?.reason === 'string' ? payload.reason : '';

  if (status === 429 || reason === 'rate-limit') return new LiveDataError(msg, 'rate-limit');
  if (reason === 'too-far') {
    const maxKm =
      typeof payload?.maxDistanceKm === 'number' && Number.isFinite(payload.maxDistanceKm)
        ? payload.maxDistanceKm
        : undefined;
    return new LiveDataError(msg, 'too-far', undefined, maxKm);
  }
  if (reason === 'out-of-coverage') {
    const missingTiles = Array.isArray(payload?.missingTiles)
      ? payload.missingTiles.filter((item): item is string => typeof item === 'string' && !!item)
      : undefined;
    return new LiveDataError(
      msg,
      'out-of-coverage',
      undefined,
      undefined,
      missingTiles?.length ? missingTiles : undefined,
    );
  }
  if (status === 504 || reason === 'timeout') return new LiveDataError(msg, 'timeout');
  if (status >= 500) return new LiveDataError(msg, 'server');
  return new LiveDataError(msg, 'other');
}

function isValidBikeRouteResponse(value: unknown): value is BikeRouteResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (!v.summary || typeof v.summary !== 'object' || !Array.isArray(v.geometry)) return false;
  const s = v.summary as Record<string, unknown>;
  return (
    s.engine === 'brouter' &&
    typeof s.distanceM === 'number' &&
    typeof s.durationS === 'number' &&
    v.geometry.length >= 2
  );
}

/**
 * Fetch a cycling route from the configured BRouter adapter (web proxy or
 * offline Android local bridge).
 *
 * Pure bike routing is time-independent, so cached responses are reused across
 * departure-time changes while `bikeResponseToItinerary()` shifts clock times.
 */
export async function fetchBikeRoute(
  from: Place,
  to: Place,
  rawOptions: BikeRouteOptions = DEFAULT_BIKE_ROUTE_OPTIONS,
  signal: AbortSignal,
  refresh = false,
): Promise<{ response: BikeRouteResponse; fetchedAt: Date }> {
  signal.throwIfAborted();
  const baseUrl = bikeApiBaseUrl();
  if (!baseUrl) {
    throw new LiveDataError('bike routing is disabled', 'server');
  }

  const options = normalizeBikeRouteOptions(rawOptions);
  const key = bikeCacheKey(baseUrl, from, to, options);
  const hit = bikeRouteCache.get(key);
  if (!refresh && hit && Date.now() - hit.fetchedAt < BIKE_CACHE_TTL_MS) {
    return { response: hit.response, fetchedAt: new Date(hit.fetchedAt) };
  }
  bikeRouteCache.delete(key);

  const params = new URLSearchParams(bikeRouteApiParams(from, to, options));
  const isAndroidBridge = baseUrl.startsWith('https://appassets.androidplatform.net/');
  const reqId = isAndroidBridge ? `bike-${++nextRequestSeq}` : null;
  if (reqId) params.set('reqId', reqId);

  const onAbort = () => {
    if (reqId) {
      // Notify Android's WebViewClient bridge so RoutingEngine.terminate() runs immediately.
      void fetch(`${baseUrl}/bike-route/cancel?reqId=${encodeURIComponent(reqId)}`, {
        cache: 'no-store',
      }).catch(() => {});
    }
  };
  if (reqId) signal.addEventListener('abort', onAbort, { once: true });

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/bike-route?${params.toString()}`, { signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new LiveDataError(
      `/bike-route request failed: ${err instanceof Error ? err.message : String(err)}`,
      'unreachable',
    );
  } finally {
    if (reqId) signal.removeEventListener('abort', onAbort);
  }

  if (!res.ok) throw await parseErrorResponse(res);

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new LiveDataError('/bike-route returned invalid JSON', 'other');
  }
  if (!isValidBikeRouteResponse(data)) {
    throw new LiveDataError('/bike-route returned unexpected payload', 'other');
  }

  const fetchedAt = Date.now();
  bikeRouteCache.set(key, { response: data, fetchedAt });
  if (bikeRouteCache.size > BIKE_CACHE_MAX) {
    const oldest = bikeRouteCache.keys().next().value;
    if (oldest !== undefined) bikeRouteCache.delete(oldest);
  }
  return { response: data, fetchedAt: new Date(fetchedAt) };
}

/** Query installed regional tile coverage (used by offline Android UI). */
export async function fetchBikeCoverage(
  signal?: AbortSignal,
): Promise<BikeCoverageResponse | null> {
  const baseUrl = bikeApiBaseUrl();
  if (!baseUrl) return null;
  try {
    const res = await fetch(`${baseUrl}/bike-coverage`, { signal, cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<BikeCoverageResponse>;
    if (typeof data.available !== 'boolean' || !Array.isArray(data.tiles)) return null;
    return {
      available: data.available,
      tiles: data.tiles,
      bounds: Array.isArray(data.bounds) ? data.bounds : [],
      ...(typeof data.updatedAt === 'string' ? { updatedAt: data.updatedAt } : {}),
    };
  } catch {
    return null;
  }
}

/** Convert a `BikeRouteResponse` into the planner's standard `Itinerary` shape. */
export function bikeResponseToItinerary(
  response: BikeRouteResponse,
  from: Place,
  to: Place,
  time: Date,
  arriveBy: boolean,
): Itinerary {
  const durationS = Math.max(0, Math.round(response.summary.durationS));
  const start = arriveBy ? new Date(time.getTime() - durationS * 1000) : new Date(time.getTime());
  const end = arriveBy ? new Date(time.getTime()) : new Date(time.getTime() + durationS * 1000);

  const fromPlace: LegPlace = {
    name: from.name,
    stopId: from.stopId,
    lon: from.lon,
    lat: from.lat,
    scheduled: start,
    actual: start,
    track: null,
    scheduledTrack: null,
    tz: 'Europe/Berlin',
  };
  const toPlace: LegPlace = {
    name: to.name,
    stopId: to.stopId,
    lon: to.lon,
    lat: to.lat,
    scheduled: end,
    actual: end,
    track: null,
    scheduledTrack: null,
    tz: 'Europe/Berlin',
  };

  const leg: Leg = {
    mode: 'BIKE',
    transit: false,
    line: '',
    headsign: '',
    operator: '',
    colour: null,
    from: fromPlace,
    to: toPlace,
    seconds: durationS,
    metres: response.summary.distanceM,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: response.geometry.map(([lon, lat]) => [lon, lat]),
    bikeSummary: response.summary,
  };

  return {
    id: `brouter-${bikeRouteFingerprint(response.summary.options)}-${start.getTime()}`,
    start,
    end,
    seconds: durationS,
    transfers: 0,
    legs: [leg],
    bikeSeconds: durationS,
    direct: true,
    fare: null,
  };
}

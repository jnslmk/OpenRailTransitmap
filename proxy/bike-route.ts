/**
 * Hardened parameter-only proxy service in front of a private `brouter-server`.
 *
 * Never accepts user `.brf` uploads or arbitrary weights. Validates coordinates,
 * enforces coverage bounds and straight-line distance caps, rate-limits per IP,
 * bounds concurrency so live rail endpoints cannot be starved, caches compact
 * responses by 5-decimal quantized coordinates, and summarizes BRouter GeoJSON
 * server-side using `shared/bike-routing.ts`.
 */

import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BIKE_COVERAGE_BOUNDS,
  DEFAULT_BIKE_MAX_DISTANCE_KM,
  MIN_BIKE_ROUTE_DISTANCE_M,
  bikeRouteFingerprint,
  haversineDistanceM,
  isWithinCoverageBounds,
  parseBRouterGeoJson,
  parseBikeRouteApiOptions,
  parseLatLon,
  resolveBRouterProfile,
  type BikeRouteOptions,
  type BikeRouteResponse,
  type LatLon,
} from '../shared/bike-routing.ts';

export interface CoverageBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface BikeRouteServiceConfig {
  /** Internal BRouter HTTP base URL (e.g. `http://brouter:17777`). */
  brouterUrl: string;
  /** Straight-line distance cap in km (default 150). */
  maxDistanceKm?: number;
  /** Per-request timeout in ms (default 8000). */
  timeoutMs?: number;
  /** Maximum concurrent in-flight BRouter queries (default 4). */
  maxConcurrent?: number;
  /** Allowed coverage bounding box (default Germany + border buffer). */
  coverageBounds?: CoverageBounds;
  /** Per-IP rate limit sustained requests per minute (default 30). */
  rateLimitPerMinute?: number;
  /** Per-IP burst capacity (default 10). */
  rateLimitBurst?: number;
  /** Maximum LRU cache entries (default 500). */
  cacheMaxEntries?: number;
  /** Cache entry TTL in ms (default 24 h). */
  cacheTtlMs?: number;
  /** Optional path to `.rd5` manifest.json containing `updatedAt`. */
  manifestPath?: string;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock for tests. */
  now?: () => number;
}

export type BikeRouteErrorKind =
  'invalid' | 'out-of-coverage' | 'too-far' | 'rate-limit' | 'timeout' | 'server' | 'unconfigured';

export interface BikeRouteResultOk {
  ok: true;
  status: 200;
  body: BikeRouteResponse;
  cacheHit: boolean;
}

export interface BikeRouteResultError {
  ok: false;
  status: 400 | 422 | 429 | 502 | 503 | 504;
  reason: BikeRouteErrorKind;
  error: string;
  retryAfterSeconds?: number;
  maxDistanceKm?: number;
}

export type BikeRouteResult = BikeRouteResultOk | BikeRouteResultError;

export interface ParsedBikeRouteQuery {
  from: LatLon;
  to: LatLon;
  options: BikeRouteOptions;
}

export interface BikeRouteService {
  readonly configured: boolean;
  route(
    searchParams: URLSearchParams,
    clientIp: string,
    signal: AbortSignal,
  ): Promise<BikeRouteResult>;
}

const MAX_RATE_BUCKETS = 4096;
const MANIFEST_RELOAD_MS = 60_000;

interface RateBucket {
  tokens: number;
  lastMs: number;
}

interface CacheEntry {
  response: BikeRouteResponse;
  storedAt: number;
}

function positiveFinite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function parsePositiveEnv(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Extract client IP for per-IP rate limiting. Prefers `X-Real-IP` set by the
 * trusted reverse proxy (Traefik) and falls back to the socket peer address
 * rather than client-spoofable leftmost `X-Forwarded-For` values.
 */
export function extractClientIp(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string,
): string {
  const realIp = headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  return remoteAddress?.trim() || 'unknown';
}

export function createBikeRouteServiceFromEnv(
  env: Record<string, string | undefined> = process.env,
): BikeRouteService {
  const brouterUrl = env.BROUTER_URL?.trim() ?? '';
  if (!brouterUrl) return createBikeRouteService(null);
  return createBikeRouteService({
    brouterUrl,
    maxDistanceKm: parsePositiveEnv(env.BIKE_MAX_DISTANCE_KM),
    timeoutMs: parsePositiveEnv(env.BIKE_ROUTE_TIMEOUT_MS),
    maxConcurrent: parsePositiveEnv(env.BIKE_MAX_CONCURRENT),
    manifestPath: env.BIKE_SEGMENTS_MANIFEST?.trim() || undefined,
  });
}

/** Shared HTTP handler for `GET /bike-route` used by both `proxy/server.ts` and `proxy/bike-server.ts`. */
export function handleBikeRouteHttp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  bikeRoute: BikeRouteService,
  origin: string | undefined,
  allowedOrigin: boolean,
  cors: Record<string, string>,
  send: (status: number, body: unknown, headers?: Record<string, string>) => void,
): void {
  if (origin && !allowedOrigin) {
    send(403, { error: 'origin not allowed' });
    return;
  }
  if (!bikeRoute.configured) {
    send(503, { error: 'bike routing not configured', configured: false }, cors);
    return;
  }
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort(new Error('client closed'));
  };
  res.once('close', onClose);
  const clientIp = extractClientIp(req.headers, req.socket.remoteAddress);

  void bikeRoute
    .route(url.searchParams, clientIp, controller.signal)
    .then((result) => {
      if (res.destroyed || res.writableEnded) return;
      if (result.ok) {
        send(200, result.body, {
          ...cors,
          'Cache-Control': 'public, max-age=3600',
          'X-Bike-Cache': result.cacheHit ? 'HIT' : 'MISS',
        });
      } else {
        const extra: Record<string, string> = { ...cors };
        if (result.retryAfterSeconds) extra['Retry-After'] = String(result.retryAfterSeconds);
        send(
          result.status,
          {
            error: result.error,
            reason: result.reason,
            ...(result.maxDistanceKm ? { maxDistanceKm: result.maxDistanceKm } : {}),
          },
          extra,
        );
      }
    })
    .catch((err) => {
      console.error(err);
      if (!res.destroyed && !res.writableEnded) send(500, { error: 'internal error' }, cors);
    })
    .finally(() => {
      res.off('close', onClose);
    });
}

export function parseBikeRouteQuery(
  searchParams: URLSearchParams,
  coverageBounds: CoverageBounds = BIKE_COVERAGE_BOUNDS,
  maxDistanceKm: number = DEFAULT_BIKE_MAX_DISTANCE_KM,
): { ok: true; query: ParsedBikeRouteQuery } | BikeRouteResultError {
  const from = parseLatLon(searchParams.get('from'));
  const to = parseLatLon(searchParams.get('to'));
  if (!from || !to) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid',
      error: 'invalid or missing from/to coordinates',
    };
  }

  const options = parseBikeRouteApiOptions(searchParams);
  if (!options) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid',
      error: 'invalid bike routing options',
    };
  }

  const directDistanceM = haversineDistanceM(from, to);
  if (directDistanceM < MIN_BIKE_ROUTE_DISTANCE_M) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid',
      error: 'origin and destination are too close',
    };
  }

  if (
    !isWithinCoverageBounds(from, coverageBounds) ||
    !isWithinCoverageBounds(to, coverageBounds)
  ) {
    return {
      ok: false,
      status: 422,
      reason: 'out-of-coverage',
      error: 'bike routing is not available for this area yet',
    };
  }

  if (directDistanceM > maxDistanceKm * 1000) {
    return {
      ok: false,
      status: 422,
      reason: 'too-far',
      error: `bike routes are limited to ${maxDistanceKm} km`,
      maxDistanceKm,
    };
  }

  return { ok: true, query: { from, to, options } };
}

export function buildBRouterUpstreamUrl(
  brouterBaseUrl: string,
  from: LatLon,
  to: LatLon,
  options: BikeRouteOptions,
): string {
  const resolved = resolveBRouterProfile(options);
  const base = brouterBaseUrl.replace(/\/$/, '');
  const params = new URLSearchParams({
    lonlats: `${from.lon.toFixed(5)},${from.lat.toFixed(5)}|${to.lon.toFixed(5)},${to.lat.toFixed(5)}`,
    profile: resolved.profileName,
    alternativeidx: '0',
    format: 'geojson',
  });
  for (const [key, value] of Object.entries(resolved.keyValues)) {
    params.set(`profile:${key}`, value);
  }
  return `${base}/brouter?${params.toString()}`;
}

export function createBikeRouteService(config: BikeRouteServiceConfig | null): BikeRouteService {
  if (!config || !config.brouterUrl.trim()) {
    return {
      configured: false,
      route(): Promise<BikeRouteResult> {
        return Promise.resolve({
          ok: false,
          status: 503,
          reason: 'unconfigured',
          error: 'bike routing not configured',
        });
      },
    };
  }

  const brouterUrl = config.brouterUrl.trim().replace(/\/$/, '');
  const maxDistanceKm = positiveFinite(config.maxDistanceKm, DEFAULT_BIKE_MAX_DISTANCE_KM);
  const timeoutMs = positiveFinite(config.timeoutMs, 8_000);
  const maxConcurrent = Math.max(1, Math.floor(positiveFinite(config.maxConcurrent, 4)));
  const coverageBounds = config.coverageBounds ?? BIKE_COVERAGE_BOUNDS;
  const ratePerMin = Math.max(1, positiveFinite(config.rateLimitPerMinute, 30));
  const burst = Math.max(1, positiveFinite(config.rateLimitBurst, 10));
  const cacheMax =
    typeof config.cacheMaxEntries === 'number' &&
    Number.isFinite(config.cacheMaxEntries) &&
    config.cacheMaxEntries >= 0
      ? Math.floor(config.cacheMaxEntries)
      : 500;
  const cacheTtlMs = positiveFinite(config.cacheTtlMs, 24 * 3_600_000);
  const manifestPath = config.manifestPath;
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? (() => Date.now());

  const buckets = new Map<string, RateBucket>();
  const cache = new Map<string, CacheEntry>();
  let inFlight = 0;

  let manifestCheckedAt = 0;
  let manifestTimestamp: string | undefined;

  function readManifestTimestamp(currentMs: number): string | undefined {
    if (!manifestPath) return undefined;
    if (currentMs - manifestCheckedAt < MANIFEST_RELOAD_MS) return manifestTimestamp;
    manifestCheckedAt = currentMs;
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        updatedAt?: unknown;
      };
      manifestTimestamp =
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : undefined;
    } catch {
      // Keep last known timestamp if manifest is missing or mid-swap.
    }
    return manifestTimestamp;
  }

  function consumeRateToken(ip: string, currentMs: number): boolean {
    const refillPerMs = ratePerMin / 60_000;
    let bucket = buckets.get(ip);
    if (!bucket) {
      if (buckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      bucket = { tokens: burst, lastMs: currentMs };
      buckets.set(ip, bucket);
    } else {
      const elapsed = Math.max(0, currentMs - bucket.lastMs);
      bucket.tokens = Math.min(burst, bucket.tokens + elapsed * refillPerMs);
      bucket.lastMs = currentMs;
      // Refresh recency
      buckets.delete(ip);
      buckets.set(ip, bucket);
    }
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  function cacheKey(from: LatLon, to: LatLon, options: BikeRouteOptions, dataTs?: string): string {
    return `${from.lat.toFixed(5)},${from.lon.toFixed(5)}|${to.lat.toFixed(5)},${to.lon.toFixed(5)}|${bikeRouteFingerprint(options)}|${dataTs ?? ''}`;
  }

  return {
    configured: true,
    async route(
      searchParams: URLSearchParams,
      clientIp: string,
      signal: AbortSignal,
    ): Promise<BikeRouteResult> {
      const currentMs = now();
      if (!consumeRateToken(clientIp, currentMs)) {
        return {
          ok: false,
          status: 429,
          reason: 'rate-limit',
          error: 'too many bike route requests',
          retryAfterSeconds: 5,
        };
      }

      const parsed = parseBikeRouteQuery(searchParams, coverageBounds, maxDistanceKm);
      if (!parsed.ok) return parsed;
      const { from, to, options } = parsed.query;

      const dataTimestamp = readManifestTimestamp(currentMs);
      const key = cacheKey(from, to, options, dataTimestamp);
      if (cacheMax > 0) {
        const hit = cache.get(key);
        if (hit) {
          if (currentMs - hit.storedAt < cacheTtlMs) {
            cache.delete(key);
            cache.set(key, hit);
            return { ok: true, status: 200, body: hit.response, cacheHit: true };
          }
          cache.delete(key);
        }
      }

      if (inFlight >= maxConcurrent) {
        return {
          ok: false,
          status: 503,
          reason: 'server',
          error: 'bike routing service is busy',
          retryAfterSeconds: 2,
        };
      }

      inFlight++;
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('bike route timeout'));
      }, timeoutMs);
      const onCallerAbort = () => controller.abort(signal.reason);
      if (signal.aborted) {
        clearTimeout(timer);
        inFlight--;
        return { ok: false, status: 504, reason: 'timeout', error: 'request aborted' };
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const upstreamUrl = buildBRouterUpstreamUrl(brouterUrl, from, to, options);
        const res = await fetchImpl(upstreamUrl, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          const text = (await res.text().catch(() => '')).trim();
          if (/datafile .* not found|not mapped in existing datafile/i.test(text)) {
            return {
              ok: false,
              status: 422,
              reason: 'out-of-coverage',
              error: 'bike routing is not available for this area yet',
            };
          }
          if (/timeout|time-?out/i.test(text)) {
            return {
              ok: false,
              status: 504,
              reason: 'timeout',
              error: 'bike route calculation timed out',
            };
          }
          return {
            ok: false,
            status: res.status >= 500 ? 502 : 422,
            reason: res.status >= 500 ? 'server' : 'invalid',
            error: text
              ? `bike router rejected route: ${text.slice(0, 160)}`
              : `bike router responded ${res.status}`,
          };
        }

        const rawJson: unknown = await res.json();
        const response = parseBRouterGeoJson(rawJson, options, dataTimestamp);
        if (cacheMax > 0) {
          cache.set(key, { response, storedAt: now() });
          if (cache.size > cacheMax) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
        }
        return { ok: true, status: 200, body: response, cacheHit: false };
      } catch (err) {
        if (timedOut) {
          return {
            ok: false,
            status: 504,
            reason: 'timeout',
            error: 'bike route calculation timed out',
          };
        }
        if (signal.aborted) {
          return {
            ok: false,
            status: 504,
            reason: 'timeout',
            error: 'request aborted',
          };
        }
        return {
          ok: false,
          status: 502,
          reason: 'server',
          error: err instanceof Error ? err.message : 'bike routing backend unavailable',
        };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onCallerAbort);
        inFlight--;
      }
    },
  };
}

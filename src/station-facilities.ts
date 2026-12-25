/**
 * Client for station metadata (DB StaDa) and live elevator/escalator outages
 * (DB FaSta) served by rail-api.lemke.dev.
 *
 * Gracefully returns null / empty when the proxy has no DB API credentials
 * configured (503), the station is unknown (404), or the request fails.
 */
import type { StationFacilities, StationFacilitiesBatch } from '../shared/station-facilities.ts';
import { RAIL_API_URL } from './live.ts';

const EVA_RE = /^\d{7}$/;
const CACHE_TTL_MS = 60_000;

const cache = new Map<string, { value: StationFacilities | null; expiresAt: number }>();

export function clearStationFacilitiesCache(): void {
  cache.clear();
}

export async function fetchStationFacilities(
  eva: string,
  signal: AbortSignal,
  baseUrl = RAIL_API_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<StationFacilities | null> {
  if (!EVA_RE.test(eva) || !baseUrl) return null;

  const now = Date.now();
  const key = `${baseUrl}|${eva}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.value;

  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/stations/${eva}`, { signal });
    if (!res.ok) {
      if (res.status === 404 || res.status === 503) {
        cache.set(key, { value: null, expiresAt: now + CACHE_TTL_MS });
      }
      return null;
    }
    const body = (await res.json()) as StationFacilities;
    if (!body || typeof body.eva !== 'string') return null;
    cache.set(key, { value: body, expiresAt: now + CACHE_TTL_MS });
    return body;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

export async function fetchStationsFacilities(
  evas: readonly string[],
  signal: AbortSignal,
  baseUrl = RAIL_API_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, StationFacilities>> {
  const clean = [...new Set(evas.filter((e) => EVA_RE.test(e)))];
  if (!clean.length || !baseUrl) return {};

  const now = Date.now();
  const out: Record<string, StationFacilities> = {};
  const missing: string[] = [];
  for (const eva of clean) {
    const hit = cache.get(`${baseUrl}|${eva}`);
    if (hit && hit.expiresAt > now) {
      if (hit.value) out[eva] = hit.value;
    } else {
      missing.push(eva);
    }
  }
  if (!missing.length) return out;

  try {
    const res = await fetchImpl(
      `${baseUrl.replace(/\/$/, '')}/stations?evas=${encodeURIComponent(missing.join(','))}`,
      { signal },
    );
    if (!res.ok) return out;
    const body = (await res.json()) as StationFacilitiesBatch;
    if (!body?.stations) return out;
    for (const eva of missing) {
      const value = body.stations[eva] ?? null;
      cache.set(`${baseUrl}|${eva}`, { value, expiresAt: now + CACHE_TTL_MS });
      if (value) out[eva] = value;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }
  return out;
}

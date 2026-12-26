/**
 * Client for station metadata (DB StaDa) and live elevator/escalator outages
 * (DB FaSta) served by rail-api.lemke.dev.
 *
 * Gracefully returns null when the proxy has no DB API credentials
 * configured (503), the station is unknown (404), or the request fails.
 */
import type { StationFacilities } from '../shared/station-facilities.ts';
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

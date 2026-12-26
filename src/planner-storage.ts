import type { Place } from './routing.ts';

export function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function isStoredPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.name === 'string' &&
    typeof p.lat === 'number' &&
    Number.isFinite(p.lat) &&
    typeof p.lon === 'number' &&
    Number.isFinite(p.lon) &&
    (p.stopId === null || typeof p.stopId === 'string') &&
    typeof p.area === 'string' &&
    (p.kind === 'STOP' || p.kind === 'PLACE' || p.kind === 'ADDRESS')
  );
}

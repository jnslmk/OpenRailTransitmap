import type { Place } from './routing.ts';

const SAVED_START_KEY = 'openrail.saved-start.v1';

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

export function loadSavedStart(store: Storage | null = defaultStorage()): Place | null {
  try {
    const raw = store?.getItem(SAVED_START_KEY);
    const place: unknown = raw ? JSON.parse(raw) : null;
    return isStoredPlace(place) && place.name.trim() ? place : null;
  } catch {
    return null;
  }
}

export function saveStartingPoint(place: Place | null, store = defaultStorage()): boolean {
  if (!store) return false;
  try {
    if (place) store.setItem(SAVED_START_KEY, JSON.stringify(place));
    else store.removeItem(SAVED_START_KEY);
    return true;
  } catch {
    return false;
  }
}

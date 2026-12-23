/**
 * Browser-local recent places and recent trips for the journey planner.
 *
 * Kept strictly in `localStorage` so no account or server state is required,
 * and always clearable by the rider. Every read is resilient to missing or
 * disabled storage (private mode, quota errors, or corrupted entries).
 */

import type { Place } from './routing.ts';

export interface RecentPlace {
  place: Place;
  at: number;
}

export interface RecentTrip {
  from: Place;
  to: Place;
  bikeMinutes: number;
  carriage: boolean;
  at: number;
}

export const RECENT_PLACES_KEY = 'openrail.recent-places.v1';
export const RECENT_TRIPS_KEY = 'openrail.recent-trips.v1';
const MAX_PLACES = 6;
const MAX_TRIPS = 5;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isValidPlace(value: unknown): value is Place {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.name === 'string' &&
    p.name.trim().length > 0 &&
    typeof p.lat === 'number' &&
    Number.isFinite(p.lat) &&
    typeof p.lon === 'number' &&
    Number.isFinite(p.lon) &&
    (p.stopId === null || typeof p.stopId === 'string') &&
    typeof p.area === 'string' &&
    (p.kind === 'STOP' || p.kind === 'PLACE' || p.kind === 'ADDRESS')
  );
}

export function sameRecentPlace(a: Place, b: Place): boolean {
  if (a.stopId && b.stopId) return a.stopId === b.stopId;
  if (a.name.trim().toLowerCase() !== b.name.trim().toLowerCase()) return false;
  const distM =
    111_000 * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));
  return distM <= 150;
}

export function loadRecentPlaces(store: Storage | null = storage()): RecentPlace[] {
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_PLACES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentPlace =>
          !!entry &&
          typeof entry === 'object' &&
          isValidPlace((entry as Record<string, unknown>).place) &&
          typeof (entry as Record<string, unknown>).at === 'number' &&
          Number.isFinite((entry as Record<string, unknown>).at),
      )
      .slice(0, MAX_PLACES);
  } catch {
    return [];
  }
}

export function recordRecentPlace(
  place: Place,
  now = Date.now(),
  store: Storage | null = storage(),
): RecentPlace[] {
  if (!isValidPlace(place)) return loadRecentPlaces(store);
  const existing = loadRecentPlaces(store).filter((entry) => !sameRecentPlace(entry.place, place));
  const next: RecentPlace[] = [{ place, at: now }, ...existing].slice(0, MAX_PLACES);
  if (store) {
    try {
      store.setItem(RECENT_PLACES_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / private-mode write failures.
    }
  }
  return next;
}

export function loadRecentTrips(store: Storage | null = storage()): RecentTrip[] {
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_TRIPS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is RecentTrip => {
        if (!entry || typeof entry !== 'object') return false;
        const e = entry as Record<string, unknown>;
        return (
          isValidPlace(e.from) &&
          isValidPlace(e.to) &&
          typeof e.bikeMinutes === 'number' &&
          Number.isFinite(e.bikeMinutes) &&
          e.bikeMinutes >= 0 &&
          typeof e.carriage === 'boolean' &&
          typeof e.at === 'number' &&
          Number.isFinite(e.at)
        );
      })
      .slice(0, MAX_TRIPS);
  } catch {
    return [];
  }
}

export function recordRecentTrip(
  trip: Omit<RecentTrip, 'at'>,
  now = Date.now(),
  store: Storage | null = storage(),
): RecentTrip[] {
  if (!isValidPlace(trip.from) || !isValidPlace(trip.to)) return loadRecentTrips(store);
  const existing = loadRecentTrips(store).filter(
    (entry) =>
      !(
        sameRecentPlace(entry.from, trip.from) &&
        sameRecentPlace(entry.to, trip.to) &&
        entry.bikeMinutes === trip.bikeMinutes &&
        entry.carriage === trip.carriage
      ),
  );
  const next: RecentTrip[] = [{ ...trip, at: now }, ...existing].slice(0, MAX_TRIPS);
  if (store) {
    try {
      store.setItem(RECENT_TRIPS_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / private-mode write failures.
    }
  }
  return next;
}

export function clearRecents(store: Storage | null = storage()): void {
  if (!store) return;
  try {
    store.removeItem(RECENT_PLACES_KEY);
    store.removeItem(RECENT_TRIPS_KEY);
  } catch {
    // Ignore storage failures.
  }
}

/** Human-friendly relative day label for a recent trip timestamp. */
export function formatRecentDay(
  timestamp: number,
  labels: { today: string; yesterday: string },
  now = Date.now(),
): string {
  const then = new Date(timestamp);
  const current = new Date(now);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOf(current) - startOf(then)) / 86_400_000);
  if (diffDays <= 0) return labels.today;
  if (diffDays === 1) return labels.yesterday;
  if (diffDays < 7) {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(then);
  }
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(then);
}

/**
 * Browser-local saved/bookmarked journeys (no accounts, no ticketing).
 *
 * Stores enough snapshot metadata to list saved trips immediately on load
 * without sending a routing request to Transitous, alongside the query
 * parameters and journey identity needed to reopen or live-recheck them.
 */

import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  isDefaultBikeRouteOptions,
  normalizeBikeRouteOptions,
  type BikeRouteOptions,
} from '../shared/bike-routing.ts';
import { defaultStorage, isStoredPlace } from './planner-storage.ts';
import {
  journeyIdentity,
  MODE_GROUPS,
  placeParam,
  readTravelMode,
  type FareFilter,
  type Itinerary,
  type Place,
  type TravelMode,
} from './routing.ts';
import type { PlannerState } from './planner.ts';

export const SAVED_JOURNEYS_STORAGE_KEY = 'ortm.savedJourneys.v1';
export const MAX_SAVED_JOURNEYS = 20;

export interface SavedJourneySummary {
  start: string;
  scheduledStart?: string;
  end: string;
  startTz: string | null;
  endTz: string | null;
  seconds: number;
  transfers: number;
  lines: string[];
  bikeSeconds: number;
  direct: boolean;
}

export interface SavedJourney {
  id: string;
  savedAt: string;
  from: Place;
  to: Place;
  queryTime: string;
  /** The time the traveller asked for; null for "Leave now". */
  requestedTime: string | null;
  cursor?: string;
  identity: string;
  arriveBy: boolean;
  groups: string[];
  fare: FareFilter;
  travelMode: TravelMode;
  bikeMinutes: number;
  carriage: boolean;
  bikeRoute?: BikeRouteOptions;
  summary: SavedJourneySummary;
}

const VALID_GROUP_KEYS = new Set(MODE_GROUPS.map((g) => g.key));
const VALID_FARES = new Set<string>(['any', 'regional', 'ticket']);

export function savedJourneyId(identity: string, from: Place, to: Place): string {
  // Round like the shared URL does, so a reload still recognises the journey.
  const key = (p: Place) =>
    p.stopId ?? placeParam({ ...p, lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5) });
  return `${key(from)}|${key(to)}|${identity}`;
}

export function buildSavedJourney(
  itinerary: Itinerary,
  state: Pick<
    PlannerState,
    | 'from'
    | 'to'
    | 'time'
    | 'arriveBy'
    | 'groups'
    | 'fare'
    | 'bikeMinutes'
    | 'carriage'
    | 'travelMode'
    | 'bikeRoute'
  >,
  queryTime: Date,
  cursor?: string,
  now = new Date(),
): SavedJourney | null {
  if (!state.from || !state.to) return null;
  const identity = journeyIdentity(itinerary);
  const first = itinerary.legs[0]?.from;
  const last = itinerary.legs[itinerary.legs.length - 1]?.to;
  const lines = itinerary.legs
    .filter((leg) => leg.transit)
    .map((leg) => leg.line || leg.mode)
    .filter(Boolean);
  return {
    id: savedJourneyId(identity, state.from, state.to),
    savedAt: now.toISOString(),
    from: { ...state.from },
    to: { ...state.to },
    queryTime: queryTime.toISOString(),
    requestedTime: state.time?.toISOString() ?? null,
    ...(cursor ? { cursor } : {}),
    identity,
    arriveBy: state.arriveBy,
    groups: [...state.groups].filter((g) => VALID_GROUP_KEYS.has(g)),
    fare: state.fare,
    travelMode: state.travelMode,
    bikeMinutes: state.bikeMinutes,
    carriage: state.bikeMinutes > 0 && state.carriage,
    ...(state.bikeRoute && !isDefaultBikeRouteOptions(state.bikeRoute)
      ? { bikeRoute: normalizeBikeRouteOptions(state.bikeRoute) }
      : {}),
    summary: {
      start: itinerary.start.toISOString(),
      scheduledStart: (first?.scheduled ?? itinerary.start).toISOString(),
      end: itinerary.end.toISOString(),
      startTz: first?.tz ?? null,
      endTz: last?.tz ?? null,
      seconds: itinerary.seconds,
      transfers: itinerary.transfers,
      lines,
      bikeSeconds: itinerary.bikeSeconds,
      direct: itinerary.direct,
    },
  };
}

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isTimeZone(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function parseSavedJourney(value: unknown): SavedJourney | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== 'string' ||
    !v.id ||
    !isValidIso(v.savedAt) ||
    !isStoredPlace(v.from) ||
    !isStoredPlace(v.to) ||
    !isValidIso(v.queryTime) ||
    typeof v.identity !== 'string' ||
    !v.identity ||
    typeof v.arriveBy !== 'boolean' ||
    !Array.isArray(v.groups) ||
    typeof v.fare !== 'string' ||
    !VALID_FARES.has(v.fare) ||
    typeof v.bikeMinutes !== 'number' ||
    !Number.isFinite(v.bikeMinutes) ||
    typeof v.carriage !== 'boolean' ||
    !v.summary ||
    typeof v.summary !== 'object'
  ) {
    return null;
  }
  const s = v.summary as Record<string, unknown>;
  if (
    !isValidIso(s.start) ||
    !isValidIso(s.end) ||
    !isTimeZone(s.startTz) ||
    !isTimeZone(s.endTz) ||
    typeof s.seconds !== 'number' ||
    !Number.isFinite(s.seconds) ||
    typeof s.transfers !== 'number' ||
    !Number.isFinite(s.transfers) ||
    !Array.isArray(s.lines) ||
    typeof s.bikeSeconds !== 'number' ||
    !Number.isFinite(s.bikeSeconds) ||
    typeof s.direct !== 'boolean'
  ) {
    return null;
  }
  const groups = v.groups.filter(
    (g): g is string => typeof g === 'string' && VALID_GROUP_KEYS.has(g),
  );
  return {
    id: v.id,
    savedAt: v.savedAt,
    from: { ...v.from },
    to: { ...v.to },
    queryTime: v.queryTime,
    requestedTime: isValidIso(v.requestedTime) ? v.requestedTime : null,
    ...(typeof v.cursor === 'string' && v.cursor ? { cursor: v.cursor } : {}),
    identity: v.identity,
    arriveBy: v.arriveBy,
    groups: groups.length ? groups : MODE_GROUPS.map((g) => g.key),
    fare: v.fare as FareFilter,
    travelMode:
      readTravelMode(v.travelMode) ??
      (s.direct ? (s.bikeSeconds > 0 ? 'bike' : 'walk') : 'transit'),
    bikeMinutes: Math.max(0, v.bikeMinutes),
    carriage: v.bikeMinutes > 0 && v.carriage,
    ...(v.bikeRoute && typeof v.bikeRoute === 'object'
      ? {
          bikeRoute: normalizeBikeRouteOptions(v.bikeRoute),
        }
      : {}),
    summary: {
      start: s.start,
      ...(isValidIso(s.scheduledStart) ? { scheduledStart: s.scheduledStart } : {}),
      end: s.end,
      startTz: s.startTz,
      endTz: s.endTz,
      seconds: s.seconds,
      transfers: s.transfers,
      lines: s.lines.filter((line): line is string => typeof line === 'string'),
      bikeSeconds: s.bikeSeconds,
      direct: s.direct,
    },
  };
}

export function loadSavedJourneys(storage?: Pick<Storage, 'getItem'> | null): SavedJourney[] {
  try {
    const target = storage === undefined ? defaultStorage() : storage;
    if (!target) return [];
    const raw = target.getItem(SAVED_JOURNEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: SavedJourney[] = [];
    for (const item of parsed) {
      const entry = parseSavedJourney(item);
      if (entry && !seen.has(entry.id)) {
        seen.add(entry.id);
        out.push(entry);
        if (out.length >= MAX_SAVED_JOURNEYS) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveSavedJourneys(
  list: readonly SavedJourney[],
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? defaultStorage() : storage;
    if (!target) return;
    target.setItem(SAVED_JOURNEYS_STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SAVED_JOURNEYS)));
  } catch {
    // Ignore storage errors (private browsing, quota exceeded, SSR/Node).
  }
}

export function upsertSavedJourney(
  list: readonly SavedJourney[],
  entry: SavedJourney,
): SavedJourney[] {
  return [entry, ...list.filter((item) => item.id !== entry.id)].slice(0, MAX_SAVED_JOURNEYS);
}

export function removeSavedJourney(list: readonly SavedJourney[], id: string): SavedJourney[] {
  return list.filter((item) => item.id !== id);
}

export function isJourneySaved(list: readonly SavedJourney[], id: string): boolean {
  return list.some((item) => item.id === id);
}

/**
 * Restore a saved journey's parameters onto `PlannerState`.
 * - `open`: replays the exact saved query/cursor to reopen the bookmarked trip.
 * - `live`: targets the journey's scheduled departure time with no cursor so a
 *   fresh uncached query can check live delays, cancellations, or platform changes.
 */
export function applySavedJourney(
  state: PlannerState,
  saved: SavedJourney,
  mode: 'open' | 'live',
): void {
  const replayDate = new Date(
    mode === 'live' ? (saved.summary.scheduledStart ?? saved.summary.start) : saved.queryTime,
  );
  state.from = { ...saved.from };
  state.to = { ...saved.to };
  // "Leave now" stays that way for later searches; only the replay is pinned.
  state.time = saved.requestedTime === null ? null : replayDate;
  state.arriveBy = mode === 'live' ? false : saved.arriveBy;
  state.groups = new Set(saved.groups.length ? saved.groups : MODE_GROUPS.map((g) => g.key));
  state.fare = saved.fare;
  state.travelMode = saved.travelMode;
  state.bikeMinutes = saved.bikeMinutes;
  state.carriage = saved.bikeMinutes > 0 && saved.carriage;
  state.bikeRoute = saved.bikeRoute
    ? normalizeBikeRouteOptions(saved.bikeRoute)
    : { ...DEFAULT_BIKE_ROUTE_OPTIONS };
  state.selected = null;
  state.sharedJourney = {
    time: replayDate,
    ...(mode === 'open' && saved.cursor ? { cursor: saved.cursor } : {}),
    identity: saved.identity,
  };
}

/**
 * Browser-local saved/bookmarked journeys (no accounts, no ticketing).
 *
 * Stores enough snapshot metadata to list saved trips immediately on load
 * without sending a routing request to Transitous, alongside the query
 * parameters and journey identity needed to reopen or live-recheck them.
 */

import {
  journeyIdentity,
  MODE_GROUPS,
  placeParam,
  type FareFilter,
  type Itinerary,
  type Place,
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
  cursor?: string;
  identity: string;
  arriveBy: boolean;
  groups: string[];
  fare: FareFilter;
  bikeMinutes: number;
  carriage: boolean;
  summary: SavedJourneySummary;
}

const VALID_GROUP_KEYS = new Set(MODE_GROUPS.map((g) => g.key));
const VALID_FARES = new Set<string>(['any', 'regional', 'ticket']);

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function savedJourneyId(identity: string, from: Place, to: Place): string {
  return `${placeParam(from)}|${placeParam(to)}|${identity}`;
}

export function buildSavedJourney(
  itinerary: Itinerary,
  state: Pick<
    PlannerState,
    'from' | 'to' | 'arriveBy' | 'groups' | 'fare' | 'bikeMinutes' | 'carriage'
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
    ...(cursor ? { cursor } : {}),
    identity,
    arriveBy: state.arriveBy,
    groups: [...state.groups].filter((g) => VALID_GROUP_KEYS.has(g)),
    fare: state.fare,
    bikeMinutes: state.bikeMinutes,
    carriage: state.bikeMinutes > 0 && state.carriage,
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

function isPlace(value: unknown): value is Place {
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

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function parseSavedJourney(value: unknown): SavedJourney | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== 'string' ||
    !v.id ||
    !isValidIso(v.savedAt) ||
    !isPlace(v.from) ||
    !isPlace(v.to) ||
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
    (s.startTz !== null && typeof s.startTz !== 'string') ||
    (s.endTz !== null && typeof s.endTz !== 'string') ||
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
    ...(typeof v.cursor === 'string' && v.cursor ? { cursor: v.cursor } : {}),
    identity: v.identity,
    arriveBy: v.arriveBy,
    groups: groups.length ? groups : MODE_GROUPS.map((g) => g.key),
    fare: v.fare as FareFilter,
    bikeMinutes: Math.max(0, v.bikeMinutes),
    carriage: v.bikeMinutes > 0 && v.carriage,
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
  state.time = replayDate;
  state.arriveBy = mode === 'live' ? false : saved.arriveBy;
  state.groups = new Set(saved.groups.length ? saved.groups : MODE_GROUPS.map((g) => g.key));
  state.fare = saved.fare;
  state.bikeMinutes = saved.bikeMinutes;
  state.carriage = saved.bikeMinutes > 0 && saved.carriage;
  state.selected = null;
  state.sharedJourney = {
    time: replayDate,
    ...(mode === 'open' && saved.cursor ? { cursor: saved.cursor } : {}),
    identity: saved.identity,
  };
}

/**
 * Live timing for VBN trams that Transitous only has as planned, above all
 * Braunschweig's. VBN publishes delays per stop; Transitous's trip details give
 * the stops and the path they apply to. Whatever cannot be matched without
 * doubt keeps its timetable estimate. See docs/live-data.md.
 */
import type { VbnStopUpdate, VbnTripUpdate, VbnTripUpdates } from '../shared/vbn.ts';
import { VBN_MAX_TRIPS } from '../shared/vbn.ts';
import { approxMetres } from './itinerary.ts';
import { request } from './live.ts';
import { decodePolyline } from './routing.ts';
import {
  measurePath,
  sortRun,
  type Segment,
  type Stop,
  type TrainRuns,
} from './train-positions.ts';

export const TRIP_UPDATES_URL =
  (import.meta.env?.VITE_TRIP_UPDATES_URL as string | undefined) ??
  'https://rail-api.lemke.dev/trip-updates';

// VBN's snapshot, not our copy of it, has to be this recent.
export const VBN_MAX_AGE_MS = 3 * 60_000;
// Trip details are one request each; a city's trams fill up over a few rounds.
const MAX_DETAILS_PER_ROUND = 30;
const PARALLEL = 4;
const MAX_STOP_OFFSET_M = 150;
// Kept a little past the planned end, for a tram running late.
const KEEP_AFTER_END_MS = 30 * 60_000;

type Coordinate = [number, number];

interface TripStop extends Stop {
  scheduledArrival?: string;
  scheduledDeparture?: string;
}

export interface TripDetails {
  legs: {
    from: TripStop;
    to: TripStop;
    intermediateStops?: TripStop[];
    legGeometry: { points: string; precision: number };
    displayName?: string;
    routeShortName?: string;
  }[];
}

export interface Trip {
  label: string;
  routeShortName?: string;
  stops: TripStop[];
  /** The path from each stop to the next. */
  paths: Coordinate[][];
  end: number;
}

const TRIP_ID = /^(\d{8})_(\d{1,2}):(\d\d)_de-VBN_(.+)$/;

/** Transitous's id carries the service date, start time and VBN's trip id. */
export function vbnTripId(id: string) {
  const match = TRIP_ID.exec(id);
  if (!match) return null;
  const [, startDate, hours, minutes, tripId] = match;
  return { startDate, startMinute: Number(hours) * 60 + Number(minutes), tripId };
}

/** The update for this very run: same service date and start time. */
function updateFor(id: string, updates: VbnTripUpdates): VbnTripUpdate | undefined {
  const own = vbnTripId(id);
  return updates.trips[own?.tripId ?? '']?.find((update) => {
    const [hours, minutes] = update.startTime.split(':').map(Number);
    return own?.startDate === update.startDate && own.startMinute === hours * 60 + minutes;
  });
}

/** Trams Transitous knows no live time for. Where it does, it is left alone. */
export function fallbackCandidates(runs: TrainRuns): string[] {
  return [...runs].flatMap(([id, run]) =>
    vbnTripId(id) && run.every((leg) => leg.mode === 'tram' && !leg.realTime) ? [id] : [],
  );
}

/** Cut the trip's path at its stops. Null if a stop is not on it. */
export function readTrip(details: TripDetails): Trip | null {
  const leg = details.legs?.length === 1 ? details.legs[0] : undefined;
  if (!leg?.legGeometry) return null;
  const stops = [leg.from, ...(leg.intermediateStops ?? []), leg.to];
  const path = decodePolyline(leg.legGeometry.points, leg.legGeometry.precision);
  const cuts: number[] = [];
  for (const { lon, lat } of stops) {
    if (lon === undefined || lat === undefined) return null;
    const off = (i: number) => approxMetres(path[i], [lon, lat]);
    // The first time the path comes by, so that a loop is not cut short.
    let best = -1;
    for (let i = cuts.at(-1) ?? 0; i < path.length; i++) {
      if (best >= 0 && off(i) > MAX_STOP_OFFSET_M) break;
      if (off(i) <= MAX_STOP_OFFSET_M && (best < 0 || off(i) < off(best))) best = i;
    }
    if (best < 0) return null;
    cuts.push(best);
  }
  const last = stops.at(-1)!;
  return {
    label: leg.displayName || leg.routeShortName || 'Tram',
    routeShortName: leg.routeShortName,
    stops,
    paths: cuts.slice(1).map((cut, i) => path.slice(cuts[i], cut + 1)),
    end: Date.parse(last.scheduledArrival ?? '') || 0,
  };
}

/**
 * The updates name stops by their place in the trip. VBN numbers stops apart
 * from the timetable, but many share the last three digits, so a trip that has
 * changed under us shows up as hardly any of them agreeing.
 */
function stopsAgree(updates: VbnStopUpdate[], stops: TripStop[]): boolean {
  let agree = 0;
  for (const { sequence, stopId } of updates) {
    const own = stops[sequence]?.stopId;
    if (!own) return false;
    // The timetable's id ends in three digits for the platform.
    if (own.slice(0, -3).slice(-3) === stopId.slice(-3)) agree++;
  }
  return agree * 2 >= updates.length;
}

/** The trip's legs at VBN's times, or null to keep the timetable estimate. */
export function delayedRun(trip: Trip, update: VbnTripUpdate): Segment[] | null {
  if (!update.stops.length || !stopsAgree(update.stops, trip.stops)) return null;
  const bySequence = new Map(update.stops.map((s) => [s.sequence, s]));
  let delay: number | undefined;
  const times = trip.stops.map((_, i) => {
    const at = bySequence.get(i);
    if (at?.noData) delay = undefined;
    const arrival = at?.noData ? undefined : (at?.arrivalDelay ?? delay);
    const departure = at?.noData ? undefined : (at?.departureDelay ?? at?.arrivalDelay ?? delay);
    delay = departure;
    return { arrival, departure };
  });

  const run: Segment[] = [];
  let previous = -Infinity;
  for (const [i, path] of trip.paths.entries()) {
    const from = trip.stops[i];
    const to = trip.stops[i + 1];
    const scheduledDeparture = Date.parse(from.scheduledDeparture ?? '');
    const scheduledArrival = Date.parse(to.scheduledArrival ?? '');
    if (!Number.isFinite(scheduledDeparture) || !Number.isFinite(scheduledArrival)) return null;
    const live = times[i].departure !== undefined && times[i + 1].arrival !== undefined;
    const departure = Math.max(previous, scheduledDeparture + (times[i].departure ?? 0) * 1000);
    // Stops planned in the same minute still take a moment to run between.
    const arrival = Math.max(
      departure + 15_000,
      scheduledArrival + (times[i + 1].arrival ?? 0) * 1000,
    );
    previous = arrival;
    const shape = measurePath(path);
    if (!shape) continue;
    run.push({
      label: trip.label,
      routeShortName: trip.routeShortName,
      mode: 'tram',
      departure,
      arrival,
      from,
      to,
      realTime: live,
      scheduledDeparture,
      scheduledArrival,
      ...(live ? { source: 'vbn' as const } : {}),
      ...shape,
    });
  }
  return sortRun(run);
}

export function applyVbn(
  runs: TrainRuns,
  updates: VbnTripUpdates | null,
  trips: ReadonlyMap<string, Trip | null>,
  now: number,
): TrainRuns {
  if (!updates || !(now - Date.parse(updates.timestamp) <= VBN_MAX_AGE_MS)) return runs;
  const out: TrainRuns = new Map(runs);
  const candidates = new Set(fallbackCandidates(runs));
  // A late tram has left the planned legs Transitous still returns.
  for (const id of trips.keys()) if (!runs.has(id)) candidates.add(id);
  for (const id of candidates) {
    const update = updateFor(id, updates);
    if (!update) continue;
    if (update.cancelled) {
      out.delete(id);
      continue;
    }
    const trip = trips.get(id);
    const run = trip && delayedRun(trip, update);
    if (run) out.set(id, run);
  }
  return out;
}

export function createVbnFallback(url = TRIP_UPDATES_URL) {
  const trips = new Map<string, Trip | null>();
  let updates: VbnTripUpdates | null = null;
  let loading = false;

  /** True once there is something new to draw. */
  async function load(runs: TrainRuns, now = Date.now()): Promise<boolean> {
    if (loading) return false;
    for (const [id, trip] of trips)
      if (trip && trip.end + KEEP_AFTER_END_MS < now) trips.delete(id);
    const current = fallbackCandidates(runs);
    const ids = [...new Set([...current, ...[...trips.keys()].filter((id) => !runs.has(id))])];
    if (!ids.length) return false;
    loading = true;
    try {
      const asked = ids.slice(0, VBN_MAX_TRIPS).map((id) => vbnTripId(id)!.tripId);
      const res = await fetch(`${url}?trips=${asked.map(encodeURIComponent).join(',')}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`trip updates responded ${res.status}`);
      updates = (await res.json()) as VbnTripUpdates;
      const missing = current
        .filter((id) => {
          const update = updateFor(id, updates!);
          return !trips.has(id) && update && !update.cancelled;
        })
        .slice(0, MAX_DETAILS_PER_ROUND);
      const next = async (): Promise<void> => {
        const id = missing.shift();
        if (!id) return;
        try {
          const signal = AbortSignal.timeout(15_000);
          const details = await request<TripDetails>('/trip', { tripId: id }, signal, 'v6');
          trips.set(id, readTrip(details));
        } catch {
          // Asked again next round; until then the timetable estimate stands.
        }
        return next();
      };
      await Promise.all(Array.from({ length: PARALLEL }, next));
      return true;
    } catch {
      // The last answer stays until it is too old to use.
      return false;
    } finally {
      loading = false;
    }
  }

  return {
    load,
    apply: (runs: TrainRuns, now: number) => applyVbn(runs, updates, trips, now),
  };
}

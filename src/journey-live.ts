/**
 * Bringing one open journey up to date, without searching for it again.
 *
 * A new search is the wrong question: it is the dearest call Transitous has, it
 * reorders the list being read, and a journey whose change has broken is no
 * longer an answer to it, so the one case that matters would vanish. Asking
 * each service of the journey how it is running is cheap and says exactly that.
 */
import { approxMetres, stationKey } from './itinerary.ts';
import { request, LiveDataError } from './live.ts';
import { applyLive } from './db-live.ts';
import {
  copyJourney,
  toStopOnTheWay,
  toLegPlace,
  type Itinerary,
  type Leg,
  type LegPlace,
  type RawLegPlace,
} from './routing.ts';

const MINUTE = 60_000;

/** Live times older than this are asked for again when the rider looks back. */
const STALE_AFTER = 2 * MINUTE;
/** The least time between two attempts nobody asked for, after a failed one. */
export const RETRY_AFTER = MINUTE;
/** Feeds rarely predict further ahead; the timetable's live view uses the same. */
export const LIVE_AHEAD = 180 * MINUTE;
/** A late train can still be running when its last known arrival has passed. */
export const LIVE_BEHIND = 30 * MINUTE;

/** How old times may get before they are asked for again: older while little can change yet. */
export const staleAfter = (itinerary: Itinerary, now: Date): number =>
  itinerary.start.getTime() - now.getTime() > 60 * MINUTE ? 10 * MINUTE : STALE_AFTER;

/** Close enough to now for its live times, and where the rider is, to mean something. */
export function isCurrent(itinerary: Itinerary, now: Date): boolean {
  return (
    itinerary.start.getTime() - LIVE_AHEAD <= now.getTime() &&
    now.getTime() <= itinerary.end.getTime() + LIVE_BEHIND
  );
}

/** Services that may still be running or are yet to come, by leg index. */
function openLegs(itinerary: Itinerary, now: Date): number[] {
  return itinerary.legs.flatMap((leg, index) => {
    const end = leg.to.actual ?? leg.to.scheduled ?? itinerary.end;
    return leg.transit && end.getTime() + LIVE_BEHIND >= now.getTime() ? [index] : [];
  });
}

/** Whether every service left can be asked about, so that "updated" is true of all. */
export function canRefresh(itinerary: Itinerary, now: Date): boolean {
  const open = openLegs(itinerary, now);
  return (
    isCurrent(itinerary, now) && !!open.length && open.every((i) => !!itinerary.legs[i].tripId)
  );
}

export interface RawJourneyTrip {
  legs?: {
    realTime?: boolean;
    cancelled?: boolean;
    from?: RawLegPlace;
    to?: RawLegPlace;
    intermediateStops?: RawLegPlace[];
  }[];
}

/** How far apart two platforms or bus stands of one stop can lie, in metres. */
const SAME_STOP = 500;

const when = (iso: string | undefined): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? null : at;
};

/**
 * The call the rider uses, found by its planned time. The stop id can change
 * with the platform, so a like name or a place nearby will do as well, but some
 * other stop in the same minute will not: its live time would be passed off as
 * this one's.
 */
function findCall(
  calls: readonly RawLegPlace[],
  place: LegPlace,
  side: 'scheduledDeparture' | 'scheduledArrival',
  from: number,
): number {
  const planned = place.scheduled?.getTime();
  if (planned === undefined) return -1;
  const same = calls.flatMap((call, i) => (i >= from && when(call[side]) === planned ? [i] : []));
  return (
    same.find((i) => !!place.stopId && calls[i].stopId === place.stopId) ??
    same.find((i) => stationKey(calls[i].name ?? '') === stationKey(place.name)) ??
    same.find((i) => {
      const { lat, lon } = calls[i];
      return (
        lat !== undefined &&
        lon !== undefined &&
        approxMetres([lon, lat], [place.lon, place.lat]) <= SAME_STOP
      );
    }) ??
    -1
  );
}

function updatedPlace(place: LegPlace, call: RawLegPlace, reported: LegPlace): LegPlace {
  const track = call.track?.trim() || call.scheduledTrack?.trim();
  // Another day's platform was never a plan for this one, so nothing changed from it.
  const before = place.trackUsual ? null : place.scheduledTrack || place.track;
  const keepObserved = place.departureObserved && !reported.departureObserved;
  return {
    ...place,
    actual: keepObserved ? place.actual : (reported.actual ?? place.scheduled),
    departureObserved: keepObserved || reported.departureObserved,
    timeReported: keepObserved || reported.timeReported,
    // Without one of its own the trip says nothing about the platform there was.
    ...(track && {
      track,
      // A platform published before and different now has changed, said or not.
      scheduledTrack: call.scheduledTrack?.trim() || before,
      trackUsual: false,
    }),
    cancelled: !!call.cancelled,
  };
}

function matchTrip(leg: Leg, trip: RawJourneyTrip) {
  const parts = trip.legs ?? [];
  const calls: RawLegPlace[] = [];
  /** The last call of each part, to tell which parts are ridden. */
  const ends: number[] = [];
  for (const part of parts) {
    for (const call of [part.from, ...(part.intermediateStops ?? []), part.to]) {
      if (!call) continue;
      // Legs joined at a stop name it twice: as one's end and the next's start.
      const last = calls[calls.length - 1];
      if (last?.stopId && last.stopId === call.stopId) {
        const given = Object.entries(call).filter(([, value]) => value !== undefined);
        calls[calls.length - 1] = { ...last, ...Object.fromEntries(given) };
      } else calls.push(call);
    }
    ends.push(calls.length - 1);
  }
  const fromIndex = findCall(calls, leg.from, 'scheduledDeparture', 0);
  if (fromIndex < 0) return null;
  const toIndex = findCall(calls, leg.to, 'scheduledArrival', fromIndex + 1);
  if (toIndex < 0) return null;
  return { calls, ends, parts, fromIndex, toIndex };
}

function requestTrip(tripId: string, signal: AbortSignal): Promise<RawJourneyTrip> {
  return request('/trip', { tripId, detailedLegs: 'false' }, signal, 'v6');
}

export type TripStop = LegPlace & {
  realTime: boolean;
  plannedArrival?: Date;
  plannedDeparture?: Date;
};

export interface TripStops {
  before: TripStop[];
  after: TripStop[];
}

/** Stops outside the ridden stretch, from the exact run used by the connection. */
export async function fetchTripStops(leg: Leg, signal: AbortSignal): Promise<TripStops | null> {
  if (!leg.tripId) return null;
  const match = matchTrip(leg, await requestTrip(leg.tripId, signal));
  if (!match) return null;
  const { calls, parts, ends, fromIndex, toIndex } = match;
  const stop = (call: RawLegPlace, index: number) => {
    const part = parts[ends.findIndex((end) => end >= index)];
    return {
      ...toStopOnTheWay({ ...call, cancelled: call.cancelled || part?.cancelled }),
      realTime: part?.realTime === true,
      plannedArrival: call.scheduledArrival ? new Date(call.scheduledArrival) : undefined,
      plannedDeparture: call.scheduledDeparture ? new Date(call.scheduledDeparture) : undefined,
    };
  };
  return {
    before: calls.slice(0, fromIndex).map(stop),
    after: calls.slice(toIndex + 1).map((call, index) => stop(call, toIndex + 1 + index)),
  };
}

/** The leg as the trip says it is running, or null if the trip is not its own. */
export function overlayTrip(leg: Leg, trip: RawJourneyTrip): Leg | null {
  const match = matchTrip(leg, trip);
  if (!match) return null;
  const { calls, ends, parts, fromIndex, toIndex } = match;
  // What happens to the train before boarding or after getting off is not ours.
  const ridden = parts.filter((_, i) => (ends[i - 1] ?? 0) < toIndex && ends[i] > fromIndex);
  const fromCall = calls[fromIndex];
  const toCall = calls[toIndex];
  const fromPart = parts[ends.findIndex((end) => end > fromIndex)];
  const toPart = parts[ends.findIndex((end) => end >= toIndex)];
  const from = updatedPlace(
    leg.from,
    fromCall,
    toLegPlace(fromCall, 'from', leg.from.scheduled?.toISOString(), fromPart?.realTime),
  );
  const to = updatedPlace(
    leg.to,
    toCall,
    toLegPlace(toCall, 'to', leg.to.scheduled?.toISOString(), toPart?.realTime),
  );
  return {
    ...leg,
    // Said of the times before.
    dbLive: undefined,
    notes: undefined,
    estimate: undefined,
    from,
    to,
    seconds:
      from.actual && to.actual
        ? Math.max(0, (to.actual.getTime() - from.actual.getTime()) / 1000)
        : leg.seconds,
    realTime: ridden.some((part) => part.realTime),
    cancelled: ridden.some((part) => part.cancelled) || !!from.cancelled || !!to.cancelled,
    intermediateStops: calls.slice(fromIndex + 1, toIndex).map(toStopOnTheWay),
  };
}

const later = (date: Date | null, by: number) => date && new Date(date.getTime() + by);
const moved = (now: Date | null, before: Date | null) =>
  now && before ? now.getTime() - before.getTime() : 0;

/**
 * The journey with some legs replaced. Walks and the arrival move with the leg
 * before, the way to the first service with its departure, as `applyLive` moves
 * them: were the two to differ, every update would push the start further.
 */
export function withLegs(itinerary: Itinerary, updated: ReadonlyMap<number, Leg>): Itinerary {
  const first = itinerary.legs.findIndex((leg) => leg.transit);
  let shift = moved(
    updated.get(first)?.from.actual ?? null,
    itinerary.legs[first]?.from.actual ?? null,
  );
  const legs = itinerary.legs.map((leg, index) => {
    if (leg.transit) {
      const next = updated.get(index) ?? leg;
      shift = moved(next.to.actual, leg.to.actual);
      return next;
    }
    return shift
      ? {
          ...leg,
          from: { ...leg.from, actual: later(leg.from.actual, shift) },
          to: { ...leg.to, actual: later(leg.to.actual, shift) },
        }
      : leg;
  });
  const startShift = moved(legs[0]?.from.actual ?? null, itinerary.legs[0]?.from.actual ?? null);
  const start = new Date(itinerary.start.getTime() + startShift);
  const end = new Date(itinerary.end.getTime() + shift);
  return { ...itinerary, start, end, legs, seconds: (end.getTime() - start.getTime()) / 1000 };
}

/** All or nothing: a journey half from now and half from before has no one age. */
export async function refreshJourney(
  itinerary: Itinerary,
  now: Date,
  signal: AbortSignal,
): Promise<Itinerary> {
  const updated = new Map<number, Leg>();
  await Promise.all(
    openLegs(itinerary, now).map(async (index) => {
      const leg = itinerary.legs[index];
      const trip = await requestTrip(leg.tripId ?? '', signal);
      const next = overlayTrip(leg, trip);
      if (!next) throw new LiveDataError('/trip answered with another run');
      updated.set(index, next);
    }),
  );
  // Both sources before anything is shown, so that no train Deutsche Bahn has
  // cancelled is back for as long as its answer takes.
  const next = copyJourney(withLegs(itinerary, updated));
  await applyLive([next]);
  signal.throwIfAborted();
  // Each end is another station's answer, and only one may know of a cancellation.
  const lost = (i: number, end: 'from' | 'to') =>
    itinerary.legs[i].dbLive?.[end] && !next.legs[i].dbLive?.[end];
  if ([...updated.keys()].some((i) => lost(i, 'from') || lost(i, 'to')))
    throw new LiveDataError('Deutsche Bahn no longer answers for a train it had');
  return next;
}

/**
 * Bringing one open journey up to date, without searching for it again.
 *
 * A new search is the wrong question: it is the dearest call Transitous has, it
 * reorders the list being read, and a journey whose change has broken is no
 * longer an answer to it, so the one case that matters would vanish. Asking
 * each service of the journey how it is running is cheap and says exactly that.
 */
import { request, LiveDataError } from './live.ts';
import { fillPlatforms } from './platforms.ts';
import {
  toStopOnTheWay,
  type Itinerary,
  type Leg,
  type LegPlace,
  type RawLegPlace,
} from './routing.ts';

const MINUTE = 60_000;

/** Live times older than this are asked for again when the rider looks back. */
export const STALE_AFTER = 2 * MINUTE;
/** The least time between two attempts nobody asked for, after a failed one. */
export const RETRY_AFTER = MINUTE;
/** Feeds rarely predict further ahead; the timetable's live view uses the same. */
export const LIVE_AHEAD = 180 * MINUTE;
/** A late train can still be running when its last known arrival has passed. */
export const LIVE_BEHIND = 30 * MINUTE;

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

const when = (iso: string | undefined): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? null : at;
};

/**
 * The call the rider uses, found by its planned time. The stop id only settles
 * two calls in one minute: it can change with the platform.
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
    same.find((i) => calls[i].name === place.name) ??
    same[0] ??
    -1
  );
}

function updatedPlace(place: LegPlace, call: RawLegPlace, time: string | undefined): LegPlace {
  const at = when(time);
  const track = call.track?.trim() || call.scheduledTrack?.trim();
  // Another day's platform was never a plan for this one, so nothing changed from it.
  const before = place.trackUsual ? null : place.scheduledTrack || place.track;
  return {
    ...place,
    actual: at === null ? place.scheduled : new Date(at),
    // Without one of its own the trip says nothing about the platform there was.
    ...(track && {
      track,
      // A platform published before and different now has changed, said or not.
      scheduledTrack: call.scheduledTrack?.trim() || before,
      trackUsual: false,
      trackLookedUp: false,
    }),
    cancelled: !!call.cancelled,
  };
}

/** The leg as the trip says it is running, or null if the trip is not its own. */
export function overlayTrip(leg: Leg, trip: RawJourneyTrip): Leg | null {
  const parts = trip.legs ?? [];
  const calls: RawLegPlace[] = [];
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
  }
  const fromIndex = findCall(calls, leg.from, 'scheduledDeparture', 0);
  if (fromIndex < 0) return null;
  const toIndex = findCall(calls, leg.to, 'scheduledArrival', fromIndex + 1);
  if (toIndex < 0) return null;
  const from = updatedPlace(leg.from, calls[fromIndex], calls[fromIndex].departure);
  const to = updatedPlace(leg.to, calls[toIndex], calls[toIndex].arrival);
  return {
    ...leg,
    from,
    to,
    seconds:
      from.actual && to.actual
        ? Math.max(0, (to.actual.getTime() - from.actual.getTime()) / 1000)
        : leg.seconds,
    realTime: parts.some((part) => part.realTime),
    cancelled: parts.every((part) => part.cancelled) || !!from.cancelled || !!to.cancelled,
    intermediateStops: calls.slice(fromIndex + 1, toIndex).map(toStopOnTheWay),
  };
}

const later = (date: Date | null, by: number) => date && new Date(date.getTime() + by);
const moved = (now: Date | null, before: Date | null) =>
  now && before ? now.getTime() - before.getTime() : 0;

/** The journey with some legs replaced; walks and the arrival move with the leg before. */
export function withLegs(itinerary: Itinerary, updated: ReadonlyMap<number, Leg>): Itinerary {
  let shift = 0;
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
      const trip = await request<RawJourneyTrip>(
        '/trip',
        { tripId: leg.tripId ?? '', detailedLegs: 'false' },
        signal,
        'v6',
      );
      const next = overlayTrip(leg, trip);
      if (!next) throw new LiveDataError('/trip answered with another run');
      updated.set(index, next);
    }),
  );
  signal.throwIfAborted();
  return withLegs(itinerary, updated);
}

/**
 * The journey with the platforms Transitous does not have asked for again, or
 * null if that changes nothing. One that cannot be found now stays as it was.
 */
export async function refreshPlatforms(itinerary: Itinerary, now: Date): Promise<Itinerary | null> {
  const open = new Set(openLegs(itinerary, now));
  const blank = (place: LegPlace): LegPlace =>
    place.trackLookedUp
      ? { ...place, track: null, scheduledTrack: null, trackUsual: false }
      : { ...place };
  const asked = itinerary.legs.map((leg, index) =>
    open.has(index) ? { ...leg, from: blank(leg.from), to: blank(leg.to) } : leg,
  );
  if (!(await fillPlatforms([{ ...itinerary, legs: asked.filter((_, i) => open.has(i)) }])))
    return null;
  let changed = false;
  const settle = (place: LegPlace, was: LegPlace): LegPlace => {
    if (!place.track) return was;
    changed ||=
      place.track !== was.track ||
      !!place.trackUsual !== !!was.trackUsual ||
      (place.scheduledTrack ?? null) !== (was.scheduledTrack ?? null);
    return place;
  };
  const legs = asked.map((leg, index) => {
    const was = itinerary.legs[index];
    return open.has(index)
      ? { ...leg, from: settle(leg.from, was.from), to: settle(leg.to, was.to) }
      : leg;
  });
  return changed ? { ...itinerary, legs } : null;
}

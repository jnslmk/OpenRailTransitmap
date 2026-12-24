/**
 * What the live times say about a journey: whether a stop is on time, whether a
 * change still leaves room, and what has broken. No DOM here.
 *
 * `LegPlace.actual` falls back to the timetable, so a time on its own never
 * proves anything live. Every claim below that needs live evidence asks for the
 * leg's `realTime` as well.
 */
import { journeyView, type Interchange } from './itinerary.ts';
import { changeMinutes, shorterThanWalk } from './journey-compare.ts';
import type { Itinerary, Leg, LegPlace } from './routing.ts';

const MINUTE = 60_000;

/** Spare minutes at a change, up to which it is called tight. */
export const TIGHT_SPARE = 2;

export interface StopTiming {
  planned: Date | null;
  /** What to go by: live where there is live data, else the timetable. */
  time: Date | null;
  state: 'planned' | 'onTime' | 'late' | 'early';
  /** Whole minutes late or early, always positive. */
  minutes: number;
}

/**
 * Counted between the clock times as shown, so that 18:01 beside 18:02 is never
 * called on time.
 */
export function stopTiming(place: LegPlace, live: boolean): StopTiming {
  const planned = place.scheduled;
  const time = place.actual ?? planned;
  if (!live || !planned || !time) return { planned, time, state: 'planned', minutes: 0 };
  const late = Math.floor(time.getTime() / MINUTE) - Math.floor(planned.getTime() / MINUTE);
  return {
    planned,
    time,
    state: late > 0 ? 'late' : late < 0 ? 'early' : 'onTime',
    minutes: Math.abs(late),
  };
}

export interface JourneyTiming {
  from: StopTiming;
  to: StopTiming;
  /** Cancelled or missed on the way: it cannot be made as planned. */
  broken: boolean;
}

/**
 * How late the journey leaves and arrives, by its first and last services. The
 * ways to and from them move along, so both ends are the journey's own. Null
 * where nothing runs, and so nothing runs late.
 */
export function journeyTiming(itinerary: Itinerary): JourneyTiming | null {
  const services = itinerary.legs.filter((leg) => leg.transit);
  if (!services.length) return null;
  const broken =
    services.some((leg) => leg.cancelled) ||
    changesState(journeyView(itinerary).interchanges).kind === 'gone';
  /** The journey's end at `at`, late by what the service's stop there is. */
  const end = (leg: Leg, place: LegPlace, at: Date, reached: boolean): StopTiming => {
    const { scheduled, actual } = place;
    const moved = scheduled && actual ? actual.getTime() - scheduled.getTime() : 0;
    const planned = new Date(at.getTime() - moved);
    return stopTiming(
      { ...place, scheduled: planned, actual: reached ? at : planned },
      reached && leg.realTime && !leg.cancelled,
    );
  };
  const first = services[0];
  const last = services[services.length - 1];
  return {
    broken,
    from: end(first, first.from, itinerary.start, true),
    // A broken journey has no expected arrival, only the timetable's.
    to: end(last, last.to, itinerary.end, !broken),
  };
}

/**
 * Whether live data has this service late enough (`minutes`) that it would no
 * longer count as on time. Past punctuality then says nothing about today. A
 * cancelled journey is given no figures at all.
 */
export function offToday(leg: Leg, minutes: number): boolean {
  if (!leg.transit) return false;
  return [leg.from, leg.to].some((place) => {
    const timing = stopTiming(place, leg.realTime);
    return timing.state === 'late' && timing.minutes >= minutes;
  });
}

export const walkMinutes = (change: Interchange): number => Math.round(change.walkingSeconds / 60);

/** Minutes left at a change once the walk is done; null without both times. */
export function spareMinutes(change: Interchange): number | null {
  const minutes = changeMinutes(change);
  return minutes === null ? null : minutes - walkMinutes(change);
}

export function plannedChangeMinutes(change: Interchange): number | null {
  const { arrival, departure } = change;
  return arrival.scheduled && departure.scheduled
    ? Math.round((departure.scheduled.getTime() - arrival.scheduled.getTime()) / MINUTE)
    : null;
}

/**
 * - `gone`: the onward service leaves before you arrive.
 * - `short`: less time than the walk takes.
 * - `tight`: none or hardly any to spare.
 */
export type ChangeRoom = 'gone' | 'short' | 'tight' | 'ok' | 'unknown';

export function changeRoom(change: Interchange): ChangeRoom {
  const minutes = changeMinutes(change);
  const spare = spareMinutes(change);
  if (minutes === null || spare === null) return 'unknown';
  if (minutes < 0) return 'gone';
  if (shorterThanWalk(change)) return 'short';
  return spare <= TIGHT_SPARE ? 'tight' : 'ok';
}

/** What the row of a journey with changes has to say about them, worst first. */
export type ChangesState =
  | { kind: 'gone' }
  | { kind: 'short'; change: Interchange; minutes: number; walk: number; others: number }
  | { kind: 'unknown' }
  | { kind: 'ok'; minutes: number[] };

export function changesState(changes: readonly Interchange[]): ChangesState {
  const rooms = changes.map(changeRoom);
  if (rooms.includes('gone')) return { kind: 'gone' };
  const short = changes.filter((_, i) => rooms[i] === 'short');
  if (short.length) {
    // Name the one with the most missing.
    const change = short.reduce((a, b) => (spareMinutes(a)! <= spareMinutes(b)! ? a : b));
    return {
      kind: 'short',
      change,
      minutes: changeMinutes(change)!,
      walk: walkMinutes(change),
      others: short.length - 1,
    };
  }
  const minutes = changes.map(changeMinutes);
  return minutes.every((m) => m !== null) ? { kind: 'ok', minutes } : { kind: 'unknown' };
}

export type JourneyProblem =
  | { kind: 'cancelled'; legIndex: number; change: Interchange | null }
  | { kind: 'gone' | 'short'; legIndex: number; change: Interchange };

/**
 * What live data has broken, in the order the rider meets it. A change that was
 * already short in the timetable is not here: nothing happened to it, and its
 * own card says so.
 */
export function journeyProblems(
  itinerary: Itinerary,
  changes: readonly Interchange[],
): JourneyProblem[] {
  const out: JourneyProblem[] = [];
  itinerary.legs.forEach((leg, legIndex) => {
    if (!leg.transit) return;
    const change = changes.find((c) => c.departureIndex === legIndex) ?? null;
    if (leg.cancelled) {
      out.push({ kind: 'cancelled', legIndex, change });
      return;
    }
    // Nobody arrives on a cancelled service, so its times say nothing more.
    if (!change || itinerary.legs[change.arrivalIndex]?.cancelled) return;
    if (!change.arrivalLive && !change.departureLive) return;
    const room = changeRoom(change);
    if (room === 'gone') out.push({ kind: 'gone', legIndex, change });
    else if (room === 'short') {
      const planned = plannedChangeMinutes(change);
      if (planned !== null && planned >= walkMinutes(change))
        out.push({ kind: 'short', legIndex, change });
    }
  });
  return out;
}

/** Trains use numbered platforms; at a bus or tram stop none is missing. */
const PLATFORM_MODES = new Set([
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'NIGHT_RAIL',
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
  'RAIL',
  'SUBURBAN',
  'METRO',
]);

export const platformExpected = (leg: Leg): boolean => PLATFORM_MODES.has(leg.mode);

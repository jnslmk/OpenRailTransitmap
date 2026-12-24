/**
 * Today's delays and cancellations, laid over the day's timetable.
 *
 * The timetable itself stays the plan: it is cached, and rows that moved
 * about with every delay would be hard to follow. What is live is asked for
 * separately and only near now, where it means something: one cheap answer
 * for the departures from the chosen stop, and the trip itself for the run
 * being read. Anything that cannot be matched is simply shown as planned.
 *
 * For trains in Germany, Deutsche Bahn has the last word on the departures from
 * the chosen stop, as it does on a station's board. Not on the rest of a run: it
 * answers by station, so a run of thirty stops would take some ninety requests.
 */

import type { Mode } from '../shared/lnvg.ts';
import { disruptionsOf, expectedAt } from './db-live.ts';
import { dbTime, matchTrain, platformMoved, trainsAt } from './iris.ts';
import { request } from './live.ts';
import {
  REQUEST_MODES,
  isSameService,
  type RawEvent,
  type Run,
  type Stop,
  type TimetableLine,
} from './timetable.ts';

const MINUTE = 60000;
/** How far back a train is still worth showing live: it may still be running. */
export const LIVE_BEHIND = 90 * MINUTE;
/** How far ahead: feeds rarely predict further, and the answer grows with it. */
export const LIVE_AHEAD = 3 * 60 * MINUTE;
/** Two feeds' copies of a train leave within this of each other. */
const SAME_TIME = MINUTE;

interface RawPlace {
  stopId?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  arrival?: string;
  departure?: string;
  cancelled?: boolean;
}

interface RawLiveEvent extends RawEvent {
  place?: RawEvent['place'] & RawPlace;
  realTime?: boolean;
  cancelled?: boolean;
  tripCancelled?: boolean;
}

interface RawLeg {
  realTime?: boolean;
  cancelled?: boolean;
  from?: RawPlace;
  to?: RawPlace;
  intermediateStops?: RawPlace[];
}

export interface RawTrip {
  legs?: RawLeg[];
}

/** A departure as it is running: the trip to ask about, and how late it leaves. */
export interface LiveDeparture {
  tripId: string;
  realTime: boolean;
  cancelled: boolean;
  /** Whole minutes late at the stop it was asked about; negative is early. */
  delay: number;
}

/** Epoch milliseconds, expected. Null where the feed gives no time. */
export interface LiveCall {
  arrive: number | null;
  depart: number | null;
  cancelled: boolean;
}

export interface LiveRun {
  realTime: boolean;
  cancelled: boolean;
  /** Lined up with the run's calls; null where a call was not found in the trip. */
  calls: (LiveCall | null)[];
}

const when = (iso: string | undefined): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? null : at;
};

const near = (a: number | null, b: number | null) =>
  a !== null && b !== null && Math.abs(a - b) <= SAME_TIME;

/** Whether a run is close enough to now for a feed to know how it is doing. */
export function isNearNow(run: Run, now: number): boolean {
  const first = run.calls[0];
  const last = run.calls[run.calls.length - 1];
  const start = first.depart ?? first.arrive ?? 0;
  const end = last.arrive ?? last.depart ?? start;
  return start <= now + LIVE_AHEAD && end >= now - LIVE_BEHIND;
}

/** Whole minutes between an expected and a planned time, or 0 if either is missing. */
export const lateBy = (expected: number | null, planned: number | null) =>
  expected === null || planned === null ? 0 : Math.round((expected - planned) / MINUTE);

/**
 * Pair the departures on the board with what the stop says about them now.
 * Matched on the planned time, not the trip id: the timetable keeps one feed's
 * copy of a train, and the live one is often the other feed's.
 */
export function matchBoard(
  line: TimetableLine,
  board: { run: Run; at: number }[],
  events: RawLiveEvent[],
): Map<string, LiveDeparture> {
  const ours = events.filter((e) => e.tripId && isSameService(line, e));
  const found = new Map<string, LiveDeparture>();
  for (const { run, at } of board) {
    const same = ours.filter((e) => near(when(e.place?.scheduledDeparture), at));
    const best =
      same.find((e) => e.tripId === run.id && e.realTime) ??
      same.find((e) => e.realTime) ??
      same.find((e) => e.tripId === run.id) ??
      same[0];
    if (!best) continue;
    found.set(run.id, {
      tripId: best.tripId!,
      realTime: !!best.realTime,
      cancelled: !!(best.cancelled || best.tripCancelled || best.place?.cancelled),
      delay: best.realTime
        ? lateBy(when(best.place?.departure), when(best.place?.scheduledDeparture))
        : 0,
    });
  }
  return found;
}

/**
 * Line a trip's stops up with the run's calls, in order and by planned time:
 * the trip may come from the other feed, under other stop ids.
 */
export function matchTrip(run: Run, trip: RawTrip): LiveRun | null {
  const legs = trip.legs ?? [];
  if (!legs.length) return null;
  const places: RawPlace[] = [];
  for (const leg of legs) {
    for (const p of [leg.from, ...(leg.intermediateStops ?? []), leg.to]) {
      if (!p) continue;
      // Legs joined at a stop name it twice: as one's end and the next's start.
      const last = places[places.length - 1];
      if (last && p.stopId && last.stopId === p.stopId) {
        const given = Object.entries(p).filter(([, v]) => v !== undefined);
        places[places.length - 1] = { ...last, ...Object.fromEntries(given) };
      } else places.push(p);
    }
  }
  let next = 0;
  const calls = run.calls.map((call): LiveCall | null => {
    for (let i = next; i < places.length; i++) {
      const p = places[i];
      if (
        near(when(p.scheduledDeparture), call.depart) ||
        near(when(p.scheduledArrival), call.arrive)
      ) {
        next = i + 1;
        return {
          arrive: when(p.arrival) ?? when(p.scheduledArrival),
          depart: when(p.departure) ?? when(p.scheduledDeparture),
          cancelled: !!p.cancelled,
        };
      }
    }
    return null;
  });
  if (!calls.some(Boolean)) return null;
  return {
    realTime: legs.some((l) => l.realTime),
    cancelled: legs.every((l) => l.cancelled),
    calls,
  };
}

/** The line's departures from one stop around now, with their delays. */
export async function fetchBoardLive(
  line: TimetableLine,
  stop: { at: [number, number]; stopId?: string },
  board: { run: Run; at: number }[],
  now: number,
  signal: AbortSignal,
): Promise<Map<string, LiveDeparture>> {
  const params: Record<string, string> = {
    center: `${stop.at[1]},${stop.at[0]}`,
    radius: '200',
    time: new Date(now - LIVE_BEHIND).toISOString(),
    window: String((LIVE_BEHIND + LIVE_AHEAD) / 1000),
    n: '1',
    direction: 'LATER',
    mode: REQUEST_MODES[line.mode],
    // Windowed and ordered by the plan, as the board is, but with the delays.
    realtimeMode: 'REALTIME_ANNOTATION_ONLY',
    withAlerts: 'false',
  };
  if (stop.stopId) params.stopId = stop.stopId;
  const data = await request<{ stopTimes?: RawLiveEvent[] }>('/stoptimes', params, signal, 'v6');
  return matchBoard(line, board, data.stopTimes ?? []);
}

/** One run, stop by stop, as it is running. */
export async function fetchRunLive(
  run: Run,
  tripId: string,
  signal: AbortSignal,
): Promise<LiveRun | null> {
  const trip = await request<RawTrip>('/trip', { tripId, detailedLegs: 'false' }, signal, 'v6');
  return matchTrip(run, trip);
}

/** What Deutsche Bahn says of one departure. */
export interface DbDeparture {
  cancelled: boolean;
  /** Epoch milliseconds; null where it has not said when. */
  expected: number | null;
  platform: string | null;
  /** Where it was planned to leave from, if that is somewhere else. */
  platformWas: string | null;
  /** Why it is late or cancelled, as keys of `trainNotes` in `strings.ts`. */
  notes: string[];
}

const DB_MODES = new Set<Mode>(['regional', 'suburban', 'longdistance']);
/** Further back, a train has left and its platform is no longer news. */
const DB_BEHIND = 60 * MINUTE;

/** The departures of a board that Deutsche Bahn is worth asking about. */
export const dbBoard = <T extends { run: Run; at: number }>(
  line: TimetableLine,
  board: T[],
  now: number,
): T[] =>
  DB_MODES.has(line.mode)
    ? board.filter(({ at }) => at >= now - DB_BEHIND && at <= now + LIVE_AHEAD)
    : [];

/**
 * Deutsche Bahn's word on the line's departures from one stop, by run. Null if
 * it has none of them: the stop is abroad, not on its network, or IRIS is down.
 */
export async function fetchBoardDb(
  line: TimetableLine,
  stop: Pick<Stop, 'name' | 'at'>,
  board: { run: Run; at: number }[],
  stops: ReadonlyMap<string, Pick<Stop, 'name'>>,
  now: number,
): Promise<Map<string, DbDeparture> | null> {
  const wanted = dbBoard(line, board, now);
  if (!wanted.length) return null;
  const hours = new Set(wanted.map(({ at }) => dbTime(new Date(at)).slice(0, 8)));
  const [lon, lat] = stop.at;
  const places = await trainsAt({ name: stop.name, lon, lat }, hours);
  const found = new Map<string, DbDeparture>();
  for (const { run, at } of wanted) {
    const scheduled = new Date(at);
    const here = run.calls.findIndex((c) => c.depart === at);
    const want = {
      line: run.train ?? line.ref,
      number: run.number,
      time: dbTime(scheduled),
      towards: run.calls.slice(here + 1).flatMap((c) => stops.get(c.stop)?.name ?? []),
    };
    for (const { trains } of places) {
      const train = matchTrain(trains, 'dp', want);
      const event = train?.dp;
      if (!event) continue;
      const expected = expectedAt(event, scheduled)?.getTime() ?? null;
      const was = event.plannedPlatform;
      const troubled = event.cancelled || lateBy(expected, at) >= 1;
      found.set(run.id, {
        cancelled: event.cancelled,
        // Running again after all, or known to be on its way: on time if not said.
        expected: event.cancelled ? null : (expected ?? (event.live ? at : null)),
        platform: event.platform,
        platformWas: event.platform && was && platformMoved(event.platform, was) ? was : null,
        notes: troubled
          ? [...(event.reason ? [event.reason] : []), ...disruptionsOf(train, event.planned ?? '')]
          : [],
      });
      break;
    }
  }
  return found.size ? found : null;
}

/** Both sources' word on a board: Deutsche Bahn's, where it has given one. */
export function overlayDb(
  live: ReadonlyMap<string, LiveDeparture>,
  db: ReadonlyMap<string, DbDeparture>,
  board: { run: Run; at: number }[],
): Map<string, LiveDeparture> {
  const both = new Map(live);
  for (const { run, at } of board) {
    const said = db.get(run.id);
    if (!said || (!said.cancelled && said.expected === null)) continue;
    both.set(run.id, {
      tripId: live.get(run.id)?.tripId ?? run.id,
      realTime: true,
      cancelled: said.cancelled,
      delay: lateBy(said.expected, at),
    });
  }
  return both;
}

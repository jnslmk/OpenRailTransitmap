/**
 * What the list of journeys needs to set them side by side: the parts of each
 * bar, the time there is at each change, the one score worth a row, the day a
 * journey leaves on, and what to take when a change is missed. No DOM here.
 */
import type { Interchange } from './itinerary.ts';
import type { JourneyReliability, TransferRisk } from './journey-reliability.ts';
import type { Itinerary, Leg } from './routing.ts';

/** A part of a journey's bar: a leg, or (`index: null`) the wait before one. */
export interface BarPart {
  index: number | null;
  minutes: number;
}

/**
 * The parts of one journey in order, sized in minutes. Street legs inside a
 * change, and those under a minute, are left to the wait around them.
 */
export function legBar(legs: readonly Leg[], inChange: ReadonlySet<number>): BarPart[] {
  const parts: BarPart[] = [];
  let reached: number | null = null;
  legs.forEach((leg, index) => {
    const minutes = Math.round(leg.seconds / 60);
    if (!leg.transit && (inChange.has(index) || minutes === 0)) return;
    const from = (leg.from.actual ?? leg.from.scheduled)?.getTime();
    const to = (leg.to.actual ?? leg.to.scheduled)?.getTime();
    const wait = from !== undefined && reached !== null ? Math.round((from - reached) / 60_000) : 0;
    if (wait > 0) parts.push({ index: null, minutes: wait });
    parts.push({ index, minutes: Math.max(1, minutes) });
    reached = to ?? (from !== undefined ? from + leg.seconds * 1000 : null);
  });
  return parts;
}

/**
 * Minutes between getting off and the next departure, walk included. Negative
 * when live times say the onward service has gone; null without both times.
 */
export function changeMinutes(change: Interchange): number | null {
  const arrives = change.arrival.actual ?? change.arrival.scheduled;
  const departs = change.departure.actual ?? change.departure.scheduled;
  return arrives && departs ? Math.round((departs.getTime() - arrives.getTime()) / 60000) : null;
}

/** Whether the walk takes longer than the whole change, in minutes as shown. */
export function shorterThanWalk(change: Interchange): boolean {
  const minutes = changeMinutes(change);
  return minutes !== null && minutes >= 0 && minutes < Math.round(change.walkingSeconds / 60);
}

/**
 * Whether live times have moved the change. The catch estimate is worked out on
 * the planned times, so beside other times it would claim what nothing supports.
 */
export function retimed(change: Interchange): boolean {
  const { arrival, departure } = change;
  const planned =
    arrival.scheduled && departure.scheduled
      ? Math.round((departure.scheduled.getTime() - arrival.scheduled.getTime()) / 60000)
      : null;
  const now = changeMinutes(change);
  return now !== null && planned !== null && (now < 0 || now !== planned);
}

/**
 * The earliest a rider who missed a change can leave: after that departure, and
 * not before they have arrived and walked over.
 */
export function earliestAfterMissed(change: Interchange): Date | null {
  const due = change.departure.actual ?? change.departure.scheduled;
  if (!due) return null;
  const arrives = change.arrival.actual ?? change.arrival.scheduled;
  return new Date(
    Math.max(
      due.getTime() + 60_000,
      arrives ? arrives.getTime() + change.walkingSeconds * 1000 : 0,
    ),
  );
}

export interface RowVerdict {
  kind: 'catch' | 'onTime';
  percents: number[];
  tone: 'good' | 'fair' | 'poor';
}

const RISK_TONE: Record<Exclude<TransferRisk, 'unknown'>, RowVerdict['tone']> = {
  comfortable: 'good',
  tight: 'fair',
  risky: 'poor',
};

/**
 * With changes, the chance of catching each one, and only when every one has an
 * estimate and time for its walk. With a single service, how often it is on time. Otherwise nothing.
 */
export function rowVerdict(
  reliability: JourneyReliability,
  changes: readonly Interchange[] = [],
): RowVerdict | null {
  const { transfers, legs } = reliability;
  if (transfers.length) {
    if (transfers.some((t) => t.catchProbability === null)) return null;
    // The estimate is for planned times, and counts a change too short to walk as
    // merely one with no slack.
    if (changes.some((c) => retimed(c) || shorterThanWalk(c))) return null;
    const worst = transfers.reduce((a, b) => (a.catchProbability! <= b.catchProbability! ? a : b));
    return {
      kind: 'catch',
      percents: transfers.map((t) => Math.round(t.catchProbability! * 100)),
      tone: worst.risk === 'unknown' ? 'poor' : RISK_TONE[worst.risk],
    };
  }
  const only = legs.length === 1 ? legs[0].onTime : null;
  if (only === null) return null;
  return {
    kind: 'onTime',
    percents: [Math.round(only * 100)],
    tone: only >= 0.8 ? 'good' : only >= 0.5 ? 'fair' : 'poor',
  };
}

const dateKey = (date: Date, tz: string | null) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz ?? undefined, dateStyle: 'short' }).format(date);

/** `Wed 23 Dec` when `date` is not on the day of `reference`, else ''. */
export function dayLabel(date: Date, reference: Date, tz: string | null): string {
  if (dateKey(date, tz) === dateKey(reference, tz)) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz ?? undefined,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(date)
    .replace(',', '');
}

/** Calendar days between departure and arrival, for the `+1` after a clock time. */
export function daysAfter(from: Date, to: Date, tz: string | null): number {
  const day = (date: Date) => Date.parse(`${dateKey(date, tz)}T00:00:00Z`);
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/**
 * The soonest arrival among the services that leave after the missed one. The
 * router's answers are filtered rather than trusted: a cached reply can start
 * before the time asked for.
 */
export function nextAfterMissed(
  itineraries: readonly Itinerary[],
  gone: Leg | undefined,
  after: Date,
): Itinerary | null {
  const usable = itineraries.filter((itinerary) => {
    const legs = itinerary.legs.filter((l) => l.transit);
    const first = legs[0];
    const leaves = first?.from.actual ?? first?.from.scheduled;
    return (
      !!first &&
      !!leaves &&
      leaves >= after &&
      !legs.some((l) => l.cancelled) &&
      // Live times may have broken a change further on.
      !legs.some((l, i) => {
        const [comes, goes] = [legs[i - 1]?.to.actual, l.from.actual];
        return !!comes && !!goes && goes < comes;
      }) &&
      !(gone?.tripId && first.tripId === gone.tripId)
    );
  });
  usable.sort((a, b) => a.end.getTime() - b.end.getTime() || b.start.getTime() - a.start.getTime());
  return usable[0] ?? null;
}

/**
 * Where a rider is in a journey at a given moment, going by its latest times.
 *
 * It cannot know whether they really caught anything, so it follows the plan
 * until the plan stops working: a cancelled service, or one that left before
 * they arrived, is where it ends, and nothing after it is claimed.
 */
import { changeMinutes } from './journey-compare.ts';
import { journeyView, type Interchange } from './itinerary.ts';
import type { Itinerary, Leg } from './routing.ts';

export type NowPhase =
  | 'leave' // set off, on foot or by bike, once it is time
  | 'street' // on the way to the first service or from the last one
  | 'board' // wait for the first service
  | 'ride' // on board until the stop to get off at
  | 'change' // between two services
  | 'broken' // the next service cannot be used
  | 'over';

export interface JourneyNow {
  phase: NowPhase;
  /** The leg it is about: the one ridden or walked, or the next to board. */
  legIndex: number | null;
  change: Interchange | null;
  /** Legs before this index are finished. */
  done: number;
  /** When the step ends: what the countdown runs to. */
  until: Date | null;
}

const startOf = (leg: Leg) => leg.from.actual ?? leg.from.scheduled;
const endOf = (leg: Leg) => leg.to.actual ?? leg.to.scheduled;

function unusable(leg: Leg, change: Interchange | null): boolean {
  if (leg.cancelled) return true;
  // In minutes, as the change card and the banner count it: a step that ends the
  // journey over a few seconds would have nothing beside it to say why.
  const minutes = change && changeMinutes(change);
  return minutes !== null && minutes < 0;
}

export function journeyNow(itinerary: Itinerary, now: Date): JourneyNow {
  const { legs } = itinerary;
  const { interchanges } = journeyView(itinerary);
  let clock = itinerary.start;

  for (const [index, leg] of legs.entries()) {
    const start = startOf(leg) ?? clock;
    const end = endOf(leg) ?? new Date(start.getTime() + leg.seconds * 1000);
    clock = end;
    const change =
      interchanges.find((c) => index > c.arrivalIndex && index <= c.departureIndex) ?? null;

    // The service this step leads to, which has to be there for the step to help.
    const nextIndex = legs.findIndex((l, i) => i >= index && l.transit);
    const next = legs[nextIndex];
    if (next && unusable(next, change))
      return { phase: 'broken', legIndex: nextIndex, change, done: index, until: null };

    if (change && now < (startOf(legs[change.departureIndex]) ?? end))
      return {
        phase: 'change',
        legIndex: change.departureIndex,
        change,
        done: change.arrivalIndex + 1,
        until: startOf(legs[change.departureIndex]),
      };

    if (now < start && !change) {
      if (leg.transit)
        return { phase: 'board', legIndex: index, change, done: index, until: start };
      if (index === 0) return { phase: 'leave', legIndex: index, change, done: 0, until: start };
    }
    if (now < end)
      return {
        phase: leg.transit ? 'ride' : 'street',
        legIndex: index,
        change: null,
        done: index,
        until: end,
      };
  }
  return { phase: 'over', legIndex: null, change: null, done: legs.length, until: null };
}

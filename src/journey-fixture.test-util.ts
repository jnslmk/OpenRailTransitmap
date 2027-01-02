/** Small journeys for the tests of what runs when. Times are Berlin clock times. */
import type { Itinerary, Leg, LegPlace } from './routing.ts';

export const at = (clock: string) => new Date(`2026-11-18T${clock}:00+01:00`);

/** One clock time for plan and live alike, or `[planned, live]`. */
type Times = string | [string, string];

const place = (name: string, times: Times, extra: Partial<LegPlace> = {}): LegPlace => {
  const [scheduled, actual] = typeof times === 'string' ? [times, times] : times;
  return {
    name,
    stopId: name,
    lon: 9.7,
    lat: 52.4,
    scheduled: at(scheduled),
    actual: at(actual),
    track: null,
    scheduledTrack: null,
    tz: 'Europe/Berlin',
    ...extra,
  };
};

export const leg = (
  from: string,
  leaves: Times,
  to: string,
  arrives: Times,
  extra: Partial<Leg> = {},
): Leg => {
  const start = place(from, leaves);
  const end = place(to, arrives);
  return {
    mode: 'REGIONAL_RAIL',
    transit: true,
    tripId: `${from}-${to}`,
    line: 'RE1',
    headsign: '',
    operator: '',
    colour: null,
    from: start,
    to: end,
    seconds: (end.actual!.getTime() - start.actual!.getTime()) / 1000,
    metres: null,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: [],
    ...extra,
  };
};

export const walk = (from: string, to: string, leaves: string, minutes: number): Leg => {
  const ends = new Date(at(leaves).getTime() + minutes * 60_000);
  const street = leg(from, leaves, to, leaves, {
    mode: 'WALK',
    transit: false,
    line: '',
    tripId: undefined,
    seconds: minutes * 60,
    metres: minutes * 80,
  });
  return { ...street, to: { ...street.to, scheduled: ends, actual: ends } };
};

export const evening = (legs: Leg[]): Itinerary => {
  const start = legs[0].from.actual!;
  const end = legs[legs.length - 1].to.actual!;
  return {
    id: 'evening',
    start,
    end,
    seconds: (end.getTime() - start.getTime()) / 1000,
    transfers: 0,
    legs,
    bikeSeconds: 0,
    direct: false,
    fare: null,
  };
};

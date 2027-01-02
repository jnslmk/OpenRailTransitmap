import { fetchTripStops } from './journey-live.ts';
import { request } from './live.ts';
import {
  dbBookingSearch,
  toLegPlace,
  type Itinerary,
  type LegPlace,
  type RawLegPlace,
} from './routing.ts';

const rail = [
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
  'SUBURBAN',
  'NIGHT_RAIL',
];
const MINUTE = 60_000;
const LIMIT = 120 * MINUTE;
const STOP_LIMIT = 4;
const MAX_ADJACENT = 3;

/** Places without coordinates fall back to `0,0`; treat that sentinel as missing. */
export function hasCoordinates(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    typeof lon === 'number' &&
    Number.isFinite(lon) &&
    (lat !== 0 || lon !== 0)
  );
}

export function bookingRailLegs(itinerary: Pick<Itinerary, 'legs'>) {
  const legs = itinerary.legs.filter((leg) => leg.transit);
  return legs.length &&
    legs.every(
      (leg) =>
        rail.includes(leg.mode) &&
        !/flix/i.test(leg.operator) &&
        leg.tripId &&
        !leg.cancelled &&
        !leg.from.cancelled &&
        !leg.to.cancelled &&
        !leg.intermediateStops.some((call) => call.cancelled) &&
        leg.from.boardingAllowed !== false &&
        leg.to.alightingAllowed !== false &&
        leg.from.scheduled &&
        leg.to.scheduled,
    )
    ? legs
    : [];
}

interface StopEvent {
  tripId?: string;
  tripShortName?: string;
  routeShortName?: string;
  mode?: string;
  cancelled?: boolean;
  tripCancelled?: boolean;
  place?: RawLegPlace;
  previousStops?: RawLegPlace[];
  nextStops?: RawLegPlace[];
  tripFrom?: RawLegPlace;
  tripTo?: RawLegPlace;
}

async function adjacent(
  anchor: LegPlace,
  at: Date,
  before: boolean,
  ridden: Set<string | undefined>,
  signal: AbortSignal,
) {
  if (!anchor.stopId) return [];
  const start = +at + (before ? -45 : 5) * MINUTE;
  const { stopTimes = [] } = await request<{ stopTimes?: StopEvent[] }>(
    '/stoptimes',
    {
      stopId: anchor.stopId,
      time: new Date(start).toISOString(),
      window: String(40 * 60),
      n: '1',
      direction: 'LATER',
      arriveBy: String(before),
      fetchStops: 'true',
      mode: rail.join(','),
      realtimeMode: 'OFF',
    },
    signal,
    'v6',
  );
  return stopTimes.flatMap((event) => {
    if (
      !event.tripId ||
      ridden.has(event.tripId) ||
      !rail.includes(event.mode ?? '') ||
      event.cancelled ||
      event.tripCancelled ||
      event.place?.cancelled ||
      (before ? event.place?.alightingAllowed : event.place?.boardingAllowed) === false ||
      event.place?.stopId !== anchor.stopId
    )
      return [];
    const callTime = before ? event.place.scheduledArrival : event.place.scheduledDeparture;
    const wait = (Date.parse(callTime ?? '') - +at) * (before ? -1 : 1);
    if (!(wait >= 5 * MINUTE && wait <= 45 * MINUTE)) return [];
    const train = event.tripShortName || event.routeShortName;
    if (!train) return [];
    const stops = before
      ? [event.tripFrom, ...(event.previousStops ?? [])]
      : [...(event.nextStops ?? []), event.tripTo];
    return stops.flatMap((stop) => {
      if (
        !stop?.stopId ||
        stop.stopId === anchor.stopId ||
        stop.cancelled ||
        (before ? stop.boardingAllowed : stop.alightingAllowed) === false
      )
        return [];
      const end = toLegPlace(stop, before ? 'from' : 'to');
      return end.scheduled && (+end.scheduled - +at) * (before ? -1 : 1) > wait
        ? [
            {
              end,
              train,
              via: anchor.name,
              tripId: event.tripId!,
              viaId: anchor.stopId,
              ...(hasCoordinates(anchor.lat, anchor.lon)
                ? { viaLat: anchor.lat, viaLon: anchor.lon }
                : {}),
              at: new Date(callTime!).toISOString(),
            },
          ]
        : [];
    });
  });
}

export interface BookingAlternative {
  url: string;
  from: string;
  to: string;
  fromId: string | null;
  toId: string | null;
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
  departure: string;
  extra?: {
    train: string;
    via: string;
    tripId: string;
    viaId: string | null;
    viaLat?: number;
    viaLon?: number;
    at: string;
    before: boolean;
  };
}

export async function findBookingAlternatives(itinerary: Itinerary, signal: AbortSignal) {
  const legs = bookingRailLegs(itinerary);
  if (!legs.length) return { options: [], incomplete: false };
  const first = legs[0];
  const last = legs[legs.length - 1];
  const ridden = new Set(legs.map((leg) => leg.tripId));
  const firstTrip = fetchTripStops(first, signal);
  const lastTrip = first === last ? firstTrip : fetchTripStops(last, signal);

  const searchSide = async (before: boolean) => {
    const boundary = before ? first.from : last.to;
    const boundaryTime = boundary.scheduled!;
    const elapsed = (at: Date) => (+at - +boundaryTime) * (before ? -1 : 1);
    let incomplete = false;
    const stops = await (before ? firstTrip : lastTrip).catch(() => null);
    if (!stops) incomplete = true;
    const calls = (before ? (stops?.before ?? []).slice().reverse() : (stops?.after ?? []))
      .flatMap((call) => {
        const at = before ? call.plannedDeparture : call.plannedArrival;
        const allowed = before ? call.boardingAllowed : call.alightingAllowed;
        return at && !call.cancelled && allowed !== false && elapsed(at) > 0 && elapsed(at) <= LIMIT
          ? [{ call, at }]
          : [];
      })
      .slice(0, STOP_LIMIT);
    const nearby = await Promise.all(
      [{ call: boundary, at: boundaryTime }, ...calls].map(async ({ call, at }) => {
        const allowed = before ? call.boardingAllowed : call.alightingAllowed;
        return allowed === false
          ? []
          : adjacent(call, at, before, ridden, signal).catch(() => {
              incomplete = true;
              return [];
            });
      }),
    );
    const build = (end: LegPlace, at: Date, extra?: BookingAlternative['extra']) => {
      const from = before ? end : first.from;
      const to = before ? last.to : end;
      if (
        end.name === boundary.name ||
        (end.stopId && end.stopId === boundary.stopId) ||
        from.name === to.name ||
        (from.stopId && from.stopId === to.stopId)
      )
        return [];
      const search = dbBookingSearch(from, to, before ? at : first.from.scheduled!);
      return search
        ? [
            {
              url: search.url,
              from: from.name,
              to: to.name,
              fromId: from.stopId,
              toId: to.stopId,
              ...(hasCoordinates(from.lat, from.lon)
                ? { fromLat: from.lat, fromLon: from.lon }
                : {}),
              ...(hasCoordinates(to.lat, to.lon) ? { toLat: to.lat, toLon: to.lon } : {}),
              departure: (before ? at : first.from.scheduled!).toISOString(),
              extra,
            },
          ]
        : [];
    };
    const seen = new Set<string>();
    const unique = (options: BookingAlternative[]) =>
      options.filter((option) => {
        const key = JSON.stringify([option.url, option.extra]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const direct = unique(calls.flatMap(({ call, at }) => build(call, at)));
    const connections = unique(
      nearby
        .flat()
        .filter(({ end }) => end.scheduled && elapsed(end.scheduled) <= LIMIT)
        .sort(
          (a, b) =>
            elapsed(a.end.scheduled!) - elapsed(b.end.scheduled!) ||
            a.train.localeCompare(b.train, 'en') ||
            a.end.name.localeCompare(b.end.name, 'en'),
        )
        .flatMap(({ end, ...extra }) => build(end, end.scheduled!, { ...extra, before })),
    );
    return { options: [...direct, ...connections.slice(0, MAX_ADJACENT)], incomplete };
  };

  const sides = await Promise.all([searchSide(true), searchSide(false)]);
  return {
    options: sides.flatMap((side) => side.options),
    incomplete: sides.some((side) => side.incomplete),
  };
}

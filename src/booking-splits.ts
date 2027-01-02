import { bookingRailLegs, hasCoordinates } from './booking-alternatives.ts';
import { approxMetres, stationKey } from './itinerary.ts';
import { dbBookingSearch, type Itinerary, type Leg, type LegPlace } from './routing.ts';

const SPLIT_LIMIT = 3;

interface SplitHalf {
  legs: Leg[];
  url: string;
}

export interface BookingSplit {
  station: string;
  transfer: boolean;
  halves: [SplitHalf, SplitHalf];
}

function sameStation(a: LegPlace, b: LegPlace): boolean {
  if (a.stopId === b.stopId) return true;
  const name = stationKey(a.name);
  return (
    !!name &&
    name === stationKey(b.name) &&
    hasCoordinates(a.lat, a.lon) &&
    hasCoordinates(b.lat, b.lon) &&
    approxMetres([a.lon, a.lat], [b.lon, b.lat]) <= 500
  );
}

function validCalls(leg: Leg): boolean {
  const calls = [leg.from, ...leg.intermediateStops, leg.to];
  return calls.every((call, index) => {
    const time = call.scheduled?.getTime();
    return (
      !!call.stopId &&
      !call.cancelled &&
      time !== undefined &&
      Number.isFinite(time) &&
      (index === 0 || time > +calls[index - 1].scheduled!)
    );
  });
}

export function findBookingSplits(itinerary: Itinerary): BookingSplit[] {
  const legs = bookingRailLegs(itinerary);
  if (!legs.length || !legs.every(validCalls)) return [];
  for (const [index, leg] of legs.entries()) {
    const next = legs[index + 1];
    if (!next) break;
    const between = itinerary.legs.slice(
      itinerary.legs.indexOf(leg) + 1,
      itinerary.legs.indexOf(next),
    );
    const walkSeconds = between.reduce((total, step) => total + step.seconds, 0);
    if (
      !sameStation(leg.to, next.from) ||
      between.some((step) => step.mode !== 'WALK' || step.cancelled) ||
      !(+next.from.scheduled! - +leg.to.scheduled! >= walkSeconds * 1000)
    )
      return [];
  }

  const origin = legs[0].from;
  const destination = legs[legs.length - 1].to;
  const midpoint = (+origin.scheduled! + +destination.scheduled!) / 2;
  const candidates: { split: BookingSplit; distance: number }[] = [];
  const add = (left: Leg[], right: Leg[], transfer: boolean) => {
    const arrival = left[left.length - 1].to;
    const departure = right[0].from;
    if (sameStation(origin, arrival) || sameStation(departure, destination)) return;
    const first = dbBookingSearch(origin, arrival, origin.scheduled!);
    const second = dbBookingSearch(departure, destination, departure.scheduled!);
    if (!first || !second) return;
    candidates.push({
      split: {
        station: arrival.name,
        transfer,
        halves: [
          { legs: left, url: first.url },
          { legs: right, url: second.url },
        ],
      },
      distance: Math.abs((+arrival.scheduled! + +departure.scheduled!) / 2 - midpoint),
    });
  };

  for (const [index, leg] of legs.entries()) {
    const next = legs[index + 1];
    if (next) add(legs.slice(0, index + 1), legs.slice(index + 1), leg.tripId !== next.tripId);

    const calls = [leg.from, ...leg.intermediateStops, leg.to];
    for (const [stopIndex, call] of leg.intermediateStops.entries()) {
      const { plannedArrival, plannedDeparture } = call;
      if (
        !plannedArrival ||
        !plannedDeparture ||
        !(+plannedArrival <= +plannedDeparture) ||
        call.boardingAllowed === false ||
        call.alightingAllowed === false ||
        calls.some((other) => other !== call && sameStation(other, call))
      )
        continue;
      const left = {
        ...leg,
        to: { ...call, scheduled: plannedArrival, actual: plannedArrival },
        intermediateStops: leg.intermediateStops.slice(0, stopIndex),
      };
      const right = {
        ...leg,
        from: { ...call, scheduled: plannedDeparture, actual: plannedDeparture },
        intermediateStops: leg.intermediateStops.slice(stopIndex + 1),
      };
      if (!validCalls(left) || !validCalls(right)) continue;
      add([...legs.slice(0, index), left], [right, ...legs.slice(index + 1)], false);
    }
  }

  candidates.sort((a, b) => a.distance - b.distance);
  const transfer = candidates.find(({ split }) => split.transfer);
  const sameTrain = candidates.find(({ split }) => !split.transfer);
  return [
    ...(transfer ? [transfer] : []),
    ...(sameTrain ? [sameTrain] : []),
    ...candidates.filter((candidate) => candidate !== transfer && candidate !== sameTrain),
  ]
    .slice(0, SPLIT_LIMIT)
    .map(({ split }) => split);
}

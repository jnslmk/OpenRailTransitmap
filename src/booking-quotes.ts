import {
  bookingRailLegs,
  hasCoordinates,
  type BookingAlternative,
} from './booking-alternatives.ts';
import type { Itinerary } from './routing.ts';

const PROFILE = 'db/one-way/adult-27-64/second/no-discounts/no-extras/EUR';
export const BOOKING_QUOTE_WINDOW = 10 * 60_000;
export const bookingQuoteEndpoint = import.meta.env?.VITE_RAIL_FARE_QUOTES_URL as
  string | undefined;

type Call = [stationId: string, scheduledTime: string];
type Train = { tripId: string; calls: Call[] };

export interface BookingPrice {
  cents: number;
  coverage: 'list' | 'partial' | 'full';
  product?: string;
  capturedAt: string;
  omission: 'allowed' | 'prohibited' | 'unknown';
}

interface Quote extends BookingPrice {
  candidate: number;
  trains: Train[];
  available: boolean;
  omissionSource?: string;
}

export interface BookingQuoteStation {
  name: string;
  lat?: number;
  lon?: number;
}

function addStation(
  stations: Record<string, BookingQuoteStation>,
  id: string | null | undefined,
  name: string,
  lat?: number,
  lon?: number,
) {
  if (!id || !name || stations[id]) return;
  const point =
    typeof lat === 'number' && typeof lon === 'number' && hasCoordinates(lat, lon)
      ? { lat, lon }
      : undefined;
  stations[id] = { name, ...point };
}

export interface BookingPrices {
  baseline: BookingPrice[];
  alternatives: BookingPrice[][];
}

export function freshBookingPrice(price: BookingPrice): boolean {
  const age = Date.now() - Date.parse(price.capturedAt);
  return age >= -30_000 && age <= BOOKING_QUOTE_WINDOW;
}

function quoteMatches(quote: Quote, ride: Train[], option?: BookingAlternative): boolean {
  const { trains, available, cents, coverage, capturedAt } = quote;
  if (
    available !== true ||
    !Number.isSafeInteger(cents) ||
    cents < 0 ||
    !['list', 'partial', 'full'].includes(coverage) ||
    typeof capturedAt !== 'string' ||
    !freshBookingPrice(quote) ||
    !Array.isArray(trains) ||
    trains.length !== ride.length + Number(!!option?.extra)
  )
    return false;
  if (
    trains.some(
      (train) =>
        !Array.isArray(train?.calls) ||
        train.calls.length < 2 ||
        train.calls.some(
          (call) =>
            !Array.isArray(call) ||
            typeof call[0] !== 'string' ||
            !Number.isFinite(Date.parse(call[1])),
        ),
    )
  )
    return false;

  const start = trains[0].calls[0];
  const end = trains.at(-1)!.calls.at(-1)!;
  if (
    option &&
    (start[0] !== option.fromId ||
      end[0] !== option.toId ||
      Date.parse(start[1]) !== Date.parse(option.departure))
  )
    return false;

  const extendsStart = !!option && option.fromId !== ride[0].calls[0][0];
  const extendsEnd = !!option && option.toId !== ride.at(-1)!.calls.at(-1)![0];
  if (option && extendsStart === extendsEnd) return false;
  const extra = option?.extra;
  const offset = extra?.before ? 1 : 0;
  if (extra) {
    const connection = extra.before ? trains[0] : trains.at(-1)!;
    const transfer = extra.before ? connection.calls.at(-1)! : connection.calls[0];
    const main = extra.before ? trains[1].calls[0] : trains.at(-2)!.calls.at(-1)!;
    if (
      connection.tripId !== extra.tripId ||
      transfer[0] !== extra.viaId ||
      main[0] !== extra.viaId ||
      Date.parse(transfer[1]) !== Date.parse(extra.at)
    )
      return false;
  }
  return ride.every((leg, index) => {
    const booked = trains[index + offset];
    if (booked.tripId !== leg.tripId) return false;
    return booked.calls.some((_, at) => {
      if ((!extendsStart || index > 0) && at !== 0) return false;
      if ((!extendsEnd || index < ride.length - 1) && at + leg.calls.length !== booked.calls.length)
        return false;
      return leg.calls.every(([station, time], i) => {
        const call = booked.calls[at + i];
        return call?.[0] === station && Date.parse(call[1]) === Date.parse(time);
      });
    });
  });
}

/** Prices are shown only for a matching run and ordered scheduled calls. */
export async function fetchBookingPrices(
  itinerary: Pick<Itinerary, 'legs'>,
  options: BookingAlternative[],
  signal: AbortSignal,
  endpoint = bookingQuoteEndpoint,
): Promise<BookingPrices | null> {
  if (!endpoint) return null;
  const legs = bookingRailLegs(itinerary);
  const ride = legs.map((leg) => ({
    tripId: leg.tripId!,
    calls: [leg.from, ...leg.intermediateStops, leg.to].map(
      (call) => [call.stopId ?? '', call.scheduled?.toISOString() ?? ''] as Call,
    ),
  }));
  if (!ride.length || ride.some((train) => train.calls.some(([id, time]) => !id || !time)))
    return null;

  const stations: Record<string, BookingQuoteStation> = {};
  for (const leg of legs) {
    for (const call of [leg.from, ...leg.intermediateStops, leg.to]) {
      addStation(stations, call.stopId, call.name, call.lat, call.lon);
    }
  }
  for (const option of options) {
    addStation(stations, option.fromId, option.from, option.fromLat, option.fromLon);
    addStation(stations, option.toId, option.to, option.toLat, option.toLon);
    if (option.extra) {
      addStation(
        stations,
        option.extra.viaId,
        option.extra.via,
        option.extra.viaLat,
        option.extra.viaLon,
      );
    }
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: PROFILE, ride, candidates: options, stations }),
    signal,
  });
  if (!response.ok) return null;
  const data = (await response.json()) as { profile?: string; quotes?: Quote[] };
  if (data?.profile !== PROFILE || !Array.isArray(data.quotes)) return null;

  const select = (i: number, option?: BookingAlternative): BookingPrice[] => {
    const matched = data.quotes!.filter(
      (quote) => quote?.candidate === i && quoteMatches(quote, ride, option),
    );
    const rank = { full: 0, list: 1, partial: 2 } as const;
    for (const quote of matched) {
      if (
        quote.coverage === 'full' &&
        (typeof quote.product !== 'string' || !quote.product.trim())
      ) {
        quote.coverage = 'list';
      }
    }
    matched.sort(
      (a, b) =>
        rank[a.coverage] - rank[b.coverage] ||
        a.cents - b.cents ||
        Date.parse(b.capturedAt) - Date.parse(a.capturedAt),
    );
    return matched.map((quote) => ({
      cents: quote.cents,
      coverage: quote.coverage,
      product: typeof quote.product === 'string' ? quote.product.trim() : undefined,
      capturedAt: quote.capturedAt,
      omission:
        quote.omission === 'prohibited' ||
        (quote.omission === 'allowed' &&
          typeof quote.omissionSource === 'string' &&
          quote.omissionSource.trim())
          ? quote.omission
          : 'unknown',
    }));
  };
  return { baseline: select(-1), alternatives: options.map((option, i) => select(i, option)) };
}

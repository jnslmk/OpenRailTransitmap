import { findBookingAlternatives, type BookingAlternative } from './booking-alternatives.ts';
import {
  bookingQuoteEndpoint,
  BOOKING_QUOTE_WINDOW,
  fetchBookingPrices,
  freshBookingPrice,
  type BookingPrice,
} from './booking-quotes.ts';
import { findBookingSplits, type BookingSplit } from './booking-splits.ts';
import type { Itinerary } from './routing.ts';

type QuotedLonger = { option: BookingAlternative; prices: BookingPrice[] };
type QuotedSplit = {
  split: BookingSplit;
  prices: [BookingPrice[], BookingPrice[]];
  failed: boolean;
};

export interface BookingComparison {
  exact: BookingPrice[];
  longer: QuotedLonger[];
  splits: QuotedSplit[];
  incomplete: boolean;
}

const pendingQuotes: (() => void)[] = [];
let quoteRequests = 0;

function drainQuoteQueue(): void {
  while (quoteRequests < 2 && pendingQuotes.length) {
    quoteRequests++;
    pendingQuotes.shift()!();
  }
}

function quote(ride: Pick<Itinerary, 'legs'>, options: BookingAlternative[], signal: AbortSignal) {
  return new Promise<Awaited<ReturnType<typeof fetchBookingPrices>>>((resolve) => {
    const request = async () => {
      try {
        resolve(
          signal.aborted
            ? null
            : await fetchBookingPrices(
                ride,
                options,
                AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
              ),
        );
      } catch {
        resolve(null);
      } finally {
        quoteRequests--;
        drainQuoteQueue();
      }
    };
    if (options.length) pendingQuotes.unshift(() => void request());
    else pendingQuotes.push(() => void request());
    drainQuoteQueue();
  });
}

export async function compareBookingPrices(
  itinerary: Itinerary,
  splits: ReturnType<typeof findBookingSplits>,
  signal: AbortSignal,
  onExactPrices?: (prices: BookingPrice[]) => void,
): Promise<BookingComparison> {
  const discovery = findBookingAlternatives(
    itinerary,
    AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  ).catch(() => ({ options: [], incomplete: true }));
  const longer = discovery.then(async ({ options, incomplete }) => {
    const prices = bookingQuoteEndpoint ? await quote(itinerary, options, signal) : null;
    // A failed extension batch must not leave matched split tickets without a baseline.
    const exact =
      prices ??
      (bookingQuoteEndpoint && options.length ? await quote(itinerary, [], signal) : null);
    const baseline = exact?.baseline ?? [];
    if (!signal.aborted) onExactPrices?.(baseline);
    return { options, incomplete, prices, exact: baseline };
  });
  const splitQuotes = splits.map(async (split): Promise<QuotedSplit> => {
    const [left, right] = bookingQuoteEndpoint
      ? await Promise.all(split.halves.map((half) => quote(half, [], signal)))
      : [null, null];
    return {
      split,
      prices: [left?.baseline ?? [], right?.baseline ?? []],
      failed: !!bookingQuoteEndpoint && (!left || !right),
    };
  });
  const [{ options, incomplete, prices, exact }, quotedSplits] = await Promise.all([
    longer,
    Promise.all(splitQuotes),
  ]);
  return {
    exact,
    longer: options.map((option, i) => ({ option, prices: prices?.alternatives[i] ?? [] })),
    splits: quotedSplits,
    incomplete:
      incomplete || (!!bookingQuoteEndpoint && (!prices || quotedSplits.some((row) => row.failed))),
  };
}

export interface SplitPrice {
  cents: number;
  coverage: 'full' | 'list';
  halves: [BookingPrice, BookingPrice];
}

export function splitPrices(prices: QuotedSplit['prices']): SplitPrice[] {
  const [left, right] = prices.map((side) =>
    (['full', 'list'] as const).flatMap((coverage) => {
      const price = side.find((offer) => offer.coverage === coverage && freshBookingPrice(offer));
      return price ? [price] : [];
    }),
  );
  return left
    .flatMap((first) =>
      right.map((second): SplitPrice => ({
        cents: first.cents + second.cents,
        coverage: first.coverage === 'full' && second.coverage === 'full' ? 'full' : 'list',
        halves: [first, second],
      })),
    )
    .filter(({ cents }) => Number.isSafeInteger(cents))
    .sort(
      (a, b) => Number(a.coverage === 'list') - Number(b.coverage === 'list') || a.cents - b.cents,
    );
}

type FareCandidate = (
  { kind: 'longer'; price: BookingPrice } | { kind: 'split'; price: SplitPrice }
) & {
  index: number;
};

type FareLead = FareCandidate & {
  difference: number;
  verified: boolean;
};

export function fareLeads(comparison: BookingComparison): FareLead[] {
  const leads: FareLead[] = [];
  const consider = (candidate: FareCandidate) => {
    const { price } = candidate;
    if (price.coverage === 'partial' || ('omission' in price && price.omission === 'prohibited'))
      return;
    const exact = comparison.exact.find(
      (offer) => offer.coverage === price.coverage && freshBookingPrice(offer),
    );
    if (!exact || price.cents >= exact.cents) return;
    const captured = [
      Date.parse(exact.capturedAt),
      ...('halves' in price
        ? price.halves.map((half) => Date.parse(half.capturedAt))
        : [Date.parse(price.capturedAt)]),
    ];
    const verified =
      price.coverage === 'full' &&
      Math.max(...captured) - Math.min(...captured) <= BOOKING_QUOTE_WINDOW &&
      (!('omission' in price) || price.omission === 'allowed');
    leads.push({ ...candidate, difference: exact.cents - price.cents, verified });
  };
  comparison.longer.forEach(({ prices }, index) => {
    for (const price of prices)
      if (freshBookingPrice(price)) consider({ kind: 'longer', index, price });
  });
  comparison.splits.forEach(({ prices }, index) => {
    for (const price of splitPrices(prices)) consider({ kind: 'split', index, price });
  });
  return leads.sort(
    (a, b) =>
      Number(b.verified) - Number(a.verified) ||
      Number(a.price.coverage === 'list') - Number(b.price.coverage === 'list') ||
      a.price.cents - b.price.cents,
  );
}

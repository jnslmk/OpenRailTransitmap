import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAHNCARD_STORAGE_KEY,
  estimateTransitDistanceKm,
  formatFareAmount,
  loadBahnCard,
  resolveItineraryFare,
  saveBahnCard,
  type BahnCard,
} from './fares.ts';
import type { Itinerary, Leg, LegPlace } from './routing.ts';

function makePlace(name: string, lon: number, lat: number): LegPlace {
  return {
    name,
    stopId: null,
    lon,
    lat,
    scheduled: new Date('2026-05-01T08:00:00Z'),
    actual: null,
    track: null,
    tz: 'Europe/Berlin',
  };
}

function makeLeg(overrides: Partial<Leg> = {}): Leg {
  return {
    mode: 'REGIONAL_RAIL',
    transit: true,
    line: 'RE60',
    headsign: 'Rheine',
    operator: 'WestfalenBahn',
    colour: null,
    from: makePlace('Braunschweig Hbf', 10.5403, 52.2521),
    to: makePlace('Oldenburg (Oldb) Hbf', 8.2219, 53.1439),
    seconds: 7200,
    metres: null,
    realTime: false,
    cancelled: false,
    bikesAllowed: null,
    wheelchairAccessible: null,
    reservation: null,
    intermediateStops: [],
    url: '',
    path: [],
    ...overrides,
  };
}

function makeItinerary(overrides: Partial<Itinerary> = {}): Itinerary {
  return {
    id: 'it-1',
    start: new Date('2026-05-01T08:00:00Z'),
    end: new Date('2026-05-01T10:00:00Z'),
    seconds: 7200,
    transfers: 0,
    legs: [makeLeg()],
    bikeSeconds: 0,
    direct: false,
    fare: null,
    ...overrides,
  };
}

test('loadBahnCard and saveBahnCard round-trip valid values and fall back safely', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(loadBahnCard(storage), 'none');

  for (const card of ['none', 'bc25', 'bc50', 'bc100'] as BahnCard[]) {
    saveBahnCard(card, storage);
    assert.equal(map.get(BAHNCARD_STORAGE_KEY), card);
    assert.equal(loadBahnCard(storage), card);
  }

  map.set(BAHNCARD_STORAGE_KEY, 'bc99');
  assert.equal(loadBahnCard(storage), 'none');

  map.set(BAHNCARD_STORAGE_KEY, '');
  assert.equal(loadBahnCard(storage), 'none');

  assert.equal(loadBahnCard(null), 'none');
  assert.doesNotThrow(() => saveBahnCard('bc50', null));

  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(loadBahnCard(throwingStorage), 'none');
  assert.doesNotThrow(() => saveBahnCard('bc25', throwingStorage));
});

test('resolveItineraryFare returns null for direct or transit-free itineraries', () => {
  const walkOnly = makeItinerary({
    direct: true,
    legs: [makeLeg({ mode: 'WALK', transit: false, line: '', operator: '', metres: 1200 })],
  });
  assert.equal(resolveItineraryFare(walkOnly, 'none'), null);

  const bikeOnly = makeItinerary({
    direct: true,
    bikeSeconds: 900,
    legs: [makeLeg({ mode: 'BIKE', transit: false, line: '', operator: '', metres: 4500 })],
  });
  assert.equal(resolveItineraryFare(bikeOnly, 'bc50'), null);

  const noTransit = makeItinerary({
    direct: false,
    legs: [makeLeg({ mode: 'WALK', transit: false, line: '', operator: '', metres: 500 })],
  });
  assert.equal(resolveItineraryFare(noTransit, 'none'), null);
});

test('resolveItineraryFare returns null for FlixBus-only itineraries', () => {
  const flixCoach = makeItinerary({
    legs: [
      makeLeg({ mode: 'WALK', transit: false, metres: 200 }),
      makeLeg({
        mode: 'COACH',
        transit: true,
        operator: 'FlixBus',
        line: 'FlixBus 042',
        metres: 250_000,
      }),
    ],
  });
  assert.equal(resolveItineraryFare(flixCoach, 'bc50'), null);

  const flixByLine = makeItinerary({
    legs: [
      makeLeg({
        mode: 'COACH',
        transit: true,
        operator: 'Coach GmbH',
        line: 'Flix 170',
        metres: 180_000,
      }),
    ],
  });
  assert.equal(resolveItineraryFare(flixByLine, 'none'), null);

  const flixByOperator = makeItinerary({
    legs: [
      makeLeg({
        mode: 'BUS',
        transit: true,
        operator: 'FlixBus DACH',
        line: 'N12',
        metres: 180_000,
      }),
    ],
  });
  assert.equal(resolveItineraryFare(flixByOperator, 'none'), null);
});

test('resolveItineraryFare passes through published Transitous fares untouched', () => {
  const itinerary = makeItinerary({
    fare: { amount: 24.9, currency: 'EUR', partial: true },
  });

  const resolved = resolveItineraryFare(itinerary, 'bc50');
  assert.deepEqual(resolved, {
    kind: 'published',
    amount: 24.9,
    baseAmount: null,
    currency: 'EUR',
    partial: true,
    card: 'none',
    distanceKm: null,
    tier: null,
  });
});

test('resolveItineraryFare estimates regional fare (Braunschweig -> Oldenburg ~185 km) with BahnCard discounts', () => {
  const itinerary = makeItinerary({
    legs: [
      makeLeg({ mode: 'WALK', transit: false, metres: 600 }),
      makeLeg({
        mode: 'REGIONAL_RAIL',
        transit: true,
        metres: 185_000,
      }),
    ],
  });

  // 34.50 + (185 - 150) * 0.15 = 39.75 -> rounds to 40.00
  const none = resolveItineraryFare(itinerary, 'none');
  assert.deepEqual(none, {
    kind: 'estimated',
    amount: 40,
    baseAmount: null,
    currency: 'EUR',
    partial: false,
    card: 'none',
    distanceKm: 185,
    tier: 'regional',
  });

  const bc25 = resolveItineraryFare(itinerary, 'bc25');
  assert.deepEqual(bc25, {
    kind: 'estimated',
    amount: 30,
    baseAmount: 40,
    currency: 'EUR',
    partial: false,
    card: 'bc25',
    distanceKm: 185,
    tier: 'regional',
  });

  const bc50 = resolveItineraryFare(itinerary, 'bc50');
  assert.deepEqual(bc50, {
    kind: 'estimated',
    amount: 20,
    baseAmount: 40,
    currency: 'EUR',
    partial: false,
    card: 'bc50',
    distanceKm: 185,
    tier: 'regional',
  });

  const bc100 = resolveItineraryFare(itinerary, 'bc100');
  assert.deepEqual(bc100, {
    kind: 'estimated',
    amount: 0,
    baseAmount: 40,
    currency: 'EUR',
    partial: false,
    card: 'bc100',
    distanceKm: 185,
    tier: 'regional',
  });
});

test('resolveItineraryFare estimates long-distance ICE fare (~350 km) with BahnCard discounts', () => {
  const itinerary = makeItinerary({
    legs: [
      makeLeg({ mode: 'SUBURBAN', transit: true, line: 'S1', metres: 10_000 }),
      makeLeg({ mode: 'HIGHSPEED_RAIL', transit: true, line: 'ICE 572', metres: 340_000 }),
    ],
  });

  // 84 + (350 - 300) * 0.17 = 92.50
  const none = resolveItineraryFare(itinerary, 'none');
  assert.deepEqual(none, {
    kind: 'estimated',
    amount: 92.5,
    baseAmount: null,
    currency: 'EUR',
    partial: false,
    card: 'none',
    distanceKm: 350,
    tier: 'longdistance',
  });

  // 92.5 * 0.75 = 69.375 -> 69.50
  const bc25 = resolveItineraryFare(itinerary, 'bc25');
  assert.equal(bc25?.amount, 69.5);
  assert.equal(bc25?.baseAmount, 92.5);
  assert.equal(bc25?.tier, 'longdistance');

  // 92.5 * 0.50 = 46.25 -> 46.50
  const bc50 = resolveItineraryFare(itinerary, 'bc50');
  assert.equal(bc50?.amount, 46.5);
  assert.equal(bc50?.baseAmount, 92.5);

  const bc100 = resolveItineraryFare(itinerary, 'bc100');
  assert.equal(bc100?.amount, 0);
  assert.equal(bc100?.baseAmount, 92.5);
});

test('resolveItineraryFare respects exact tariff floor and ceiling clamps', () => {
  const shortRegional = makeItinerary({
    legs: [makeLeg({ mode: 'REGIONAL_RAIL', transit: true, metres: 6_000 })],
  });
  assert.equal(resolveItineraryFare(shortRegional, 'none')?.amount, 3.5);

  const veryLongRegional = makeItinerary({
    legs: [makeLeg({ mode: 'REGIONAL_RAIL', transit: true, metres: 500_000 })],
  });
  assert.equal(resolveItineraryFare(veryLongRegional, 'none')?.amount, 62);

  const shortIce = makeItinerary({
    legs: [makeLeg({ mode: 'HIGHSPEED_RAIL', transit: true, metres: 15_000 })],
  });
  assert.equal(resolveItineraryFare(shortIce, 'none')?.amount, 17.9);

  const veryLongIce = makeItinerary({
    legs: [makeLeg({ mode: 'LONG_DISTANCE', transit: true, metres: 1_000_000 })],
  });
  assert.equal(resolveItineraryFare(veryLongIce, 'none')?.amount, 159);
});

test('estimateTransitDistanceKm uses metres, then polyline, then straight-line * 1.22', () => {
  // 1) leg.metres takes priority and ignores non-transit legs
  const withMetres = makeItinerary({
    legs: [
      makeLeg({ mode: 'WALK', transit: false, metres: 5_000 }),
      makeLeg({ mode: 'REGIONAL_RAIL', transit: true, metres: 42_500, path: [] }),
    ],
  });
  assert.equal(estimateTransitDistanceKm(withMetres), 42.5);

  // 2) Polyline haversine fallback when metres is null:
  // Braunschweig Hbf -> Hannover Hbf -> Oldenburg Hbf
  const polylineItinerary = makeItinerary({
    legs: [
      makeLeg({
        metres: null,
        path: [
          [10.5403, 52.2521],
          [9.7417, 52.3768],
          [8.2219, 53.1439],
        ],
      }),
    ],
  });
  const polylineKm = estimateTransitDistanceKm(polylineItinerary);
  // BS->H (~56 km) + H->OL (~133 km) ≈ 189 km
  assert.ok(polylineKm > 180 && polylineKm < 200, `expected ~189 km, got ${polylineKm}`);

  // 3) Straight-line * 1.22 fallback when both metres and path are absent
  const straightFallback = makeItinerary({
    legs: [
      makeLeg({
        metres: null,
        path: [],
        from: makePlace('Braunschweig Hbf', 10.5403, 52.2521),
        to: makePlace('Oldenburg (Oldb) Hbf', 8.2219, 53.1439),
      }),
    ],
  });
  const fallbackKm = estimateTransitDistanceKm(straightFallback);
  // Straight-line BS->OL is ~185 km, * 1.22 ≈ 225 km
  assert.ok(fallbackKm > 215 && fallbackKm < 235, `expected ~225 km, got ${fallbackKm}`);
});

test('formatFareAmount formats EUR in de-DE locale and falls back on invalid currency', () => {
  const eur = formatFareAmount(39.5, 'EUR');
  assert.match(eur, /39,50\s*€/);

  const fallback = formatFareAmount(12.5, 'NOT_A_CURRENCY');
  assert.equal(fallback, '12,50 NOT_A_CURRENCY');
});

test('bike access to a non-Flix coach keeps published fares and omits DB estimates', () => {
  const bike = makeLeg({ mode: 'BIKE', transit: false });
  const coach = makeLeg({ mode: 'COACH', operator: 'UAB Kautra', line: 'M-4003' });
  const itinerary = makeItinerary({ legs: [bike, coach, bike], bikeSeconds: 1920 });
  assert.equal(resolveItineraryFare(itinerary, 'bc25'), null);
  assert.equal(resolveItineraryFare({ ...itinerary, legs: [makeLeg(), coach] }, 'none'), null);
  const published = { ...itinerary, fare: { amount: 19, currency: 'EUR', partial: false } };
  assert.equal(resolveItineraryFare(published, 'bc25')?.amount, 19);
});

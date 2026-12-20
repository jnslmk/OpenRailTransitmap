/**
 * Ticket fare resolution and BahnCard preference persistence.
 *
 * Transitous returns `itinerary.fare` when a GTFS feed publishes GTFS-Fares v2,
 * which German DB/DELFI feeds currently omit. When no published fare is present,
 * this module produces a distance-based 2nd-class DB Flexpreis estimate so users
 * can still gauge ticket cost (and apply their BahnCard discount) before opening
 * the live booking link.
 */

import type { Itinerary, Leg } from './routing.ts';

export type BahnCard = 'none' | 'bc25' | 'bc50' | 'bc100';

export const BAHNCARD_STORAGE_KEY = 'ortm.bahncard';

const VALID_BAHNCARDS = new Set<string>(['none', 'bc25', 'bc50', 'bc100']);

function isBahnCard(value: unknown): value is BahnCard {
  return typeof value === 'string' && VALID_BAHNCARDS.has(value);
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadBahnCard(storage?: Pick<Storage, 'getItem'> | null): BahnCard {
  try {
    const target = storage === undefined ? defaultStorage() : storage;
    if (!target) return 'none';
    const raw = target.getItem(BAHNCARD_STORAGE_KEY);
    return isBahnCard(raw) ? raw : 'none';
  } catch {
    return 'none';
  }
}

export function saveBahnCard(card: BahnCard, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const target = storage === undefined ? defaultStorage() : storage;
    if (!target) return;
    target.setItem(BAHNCARD_STORAGE_KEY, card);
  } catch {
    // Ignore storage errors (private browsing, quota exceeded, SSR/Node).
  }
}

export interface FareDisplay {
  kind: 'published' | 'estimated';
  /** Final price in currency (after BahnCard discount for estimated fares). */
  amount: number;
  /** Base undiscounted price before BahnCard, or null when no discount was applied. */
  baseAmount: number | null;
  currency: string;
  partial: boolean;
  card: BahnCard;
  /** Total transit distance in km used for estimation, or null for published fares. */
  distanceKm: number | null;
  /** Tariff tier for estimated fares, or null for published fares. */
  tier: 'longdistance' | 'regional' | null;
}

const EARTH_RADIUS_KM = 6371.0088;
const RAIL_WINDING_FACTOR = 1.22;

const LONG_DISTANCE_MODES = new Set(['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL']);

function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function legDistanceKm(leg: Leg): number {
  if (leg.metres !== null && leg.metres > 0) {
    return leg.metres / 1000;
  }
  if (leg.path.length >= 2) {
    let total = 0;
    for (let i = 1; i < leg.path.length; i++) {
      const [lon1, lat1] = leg.path[i - 1];
      const [lon2, lat2] = leg.path[i];
      total += haversineKm(lon1, lat1, lon2, lat2);
    }
    return total;
  }
  return haversineKm(leg.from.lon, leg.from.lat, leg.to.lon, leg.to.lat) * RAIL_WINDING_FACTOR;
}

export function estimateTransitDistanceKm(itinerary: Itinerary): number {
  let total = 0;
  for (const leg of itinerary.legs) {
    if (!leg.transit) continue;
    total += legDistanceKm(leg);
  }
  return total;
}

function roundToHalfEuro(amount: number): number {
  return Math.round(amount * 2) / 2;
}

function estimateLongDistanceBaseEur(distanceKm: number): number {
  const d = Math.max(0, distanceKm);
  let raw: number;
  if (d <= 100) {
    raw = 12 + d * 0.28;
  } else if (d <= 300) {
    raw = 40 + (d - 100) * 0.22;
  } else {
    raw = 84 + (d - 300) * 0.17;
  }
  if (raw <= 17.9) return 17.9;
  if (raw >= 159) return 159;
  return Math.max(17.9, roundToHalfEuro(raw));
}

function estimateRegionalBaseEur(distanceKm: number): number {
  const d = Math.max(0, distanceKm);
  let raw: number;
  if (d <= 15) {
    raw = 3.5;
  } else if (d <= 50) {
    raw = 4.5 + d * 0.22;
  } else if (d <= 150) {
    raw = 15.5 + (d - 50) * 0.19;
  } else {
    raw = 34.5 + (d - 150) * 0.15;
  }
  if (raw <= 3.5) return 3.5;
  if (raw >= 62) return 62;
  return roundToHalfEuro(raw);
}

const REGIONAL_RAIL_MODES = new Set(['REGIONAL_RAIL', 'REGIONAL_FAST_RAIL', 'SUBURBAN']);

export function resolveItineraryFare(itinerary: Itinerary, card: BahnCard): FareDisplay | null {
  if (itinerary.direct) return null;

  const transitLegs = itinerary.legs.filter((l) => l.transit);
  if (!transitLegs.length) return null;

  if (itinerary.fare) {
    return {
      kind: 'published',
      amount: itinerary.fare.amount,
      baseAmount: null,
      currency: itinerary.fare.currency,
      partial: itinerary.fare.partial,
      card: 'none',
      distanceKm: null,
      tier: null,
    };
  }

  // The distance model prices rail. It cannot quote a coach, a local
  // connecting bus or a journey containing a separately ticketed operator.
  if (
    !transitLegs.every(
      (leg) =>
        (LONG_DISTANCE_MODES.has(leg.mode) || REGIONAL_RAIL_MODES.has(leg.mode)) &&
        !/\bflix/i.test(`${leg.operator} ${leg.line}`),
    )
  )
    return null;

  const distanceKm = estimateTransitDistanceKm(itinerary);
  const tier: 'longdistance' | 'regional' = transitLegs.some((l) => LONG_DISTANCE_MODES.has(l.mode))
    ? 'longdistance'
    : 'regional';

  const baseAmount =
    tier === 'longdistance'
      ? estimateLongDistanceBaseEur(distanceKm)
      : estimateRegionalBaseEur(distanceKm);

  let amount: number;
  switch (card) {
    case 'bc25':
      amount = roundToHalfEuro(baseAmount * 0.75);
      break;
    case 'bc50':
      amount = roundToHalfEuro(baseAmount * 0.5);
      break;
    case 'bc100':
      amount = 0;
      break;
    case 'none':
    default:
      amount = baseAmount;
      break;
  }

  return {
    kind: 'estimated',
    amount,
    baseAmount: card === 'none' ? null : baseAmount,
    currency: 'EUR',
    partial: false,
    card,
    distanceKm: Math.round(distanceKm),
    tier,
  };
}

const currencyFormatters = new Map<string, Intl.NumberFormat>();

export function formatFareAmount(amount: number, currency: string): string {
  try {
    let formatter = currencyFormatters.get(currency);
    if (!formatter) {
      formatter = new Intl.NumberFormat('de-DE', { style: 'currency', currency });
      currencyFormatters.set(currency, formatter);
    }
    return formatter.format(amount);
  } catch {
    return `${amount.toFixed(2).replace('.', ',')} ${currency}`;
  }
}

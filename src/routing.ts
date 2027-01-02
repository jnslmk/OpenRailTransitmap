/**
 * The journey planner's half of the live-data seam (`live.ts`, and
 * docs/live-data.md §6 for why there is a seam at all). Every call goes through
 * `request()` over there, so a caching proxy is still a one-line change.
 *
 * ## What this models
 *
 * MOTIS returns a great deal per itinerary - measured, 140 KB for three - and
 * most of it is of no interest to a map. The types below are the subset the UI
 * actually draws, converted once here so that nothing downstream has to know
 * that times arrive as ISO strings, that geometry arrives as a precision-7
 * encoded polyline, or that the mode vocabulary of the request does not match
 * the mode vocabulary of the response.
 *
 * ## Fields the API collapses
 *
 * **`bikesAllowed: false` means "the feed did not say".** MOTIS reports the
 * GTFS `bikes_allowed` value, and where the field is absent - which is most of
 * Germany, measured in docs/spike-transitous.md - it reports `false` rather
 * than nothing. So `false` and "no bikes" are indistinguishable, and this module
 * deliberately narrows the type to `true | null`: a promise where the feed makes
 * one, and silence otherwise. Rendering `false` as "no bikes" would be inventing
 * a refusal the operator never published.
 *
 * **`wheelchairAccessible: NOT_ACCESSIBLE` means "not stated".** MOTIS reports
 * `ACCESSIBLE` only when both the boarding and alighting stops carry the
 * wheelchair flag; otherwise it reports `NOT_ACCESSIBLE`, including when the
 * feed has no flag at all. It is narrowed to `true | null` for the same reason.
 *
 * **`reservation: COMPULSORY` means "not stated as unnecessary".** MOTIS returns
 * `NONE` only where both stops set `reservation_not_required`; everything else,
 * including absent data, becomes `COMPULSORY`. The trip is kept as
 * `not_required | may_be_required | null` so the UI can say "may be required"
 * rather than turning missing data into a booking demand.
 *
 * **`routeShortName` is not a badge.** It comes back as `RE8 (14045)` - the line
 * and the trip number together - so the trailing number is stripped for display.
 *
 * ## Load
 *
 * Transitous names routing as resource-intensive and asks to be contacted before
 * heavy use. Two things here honour that: nothing calls `plan()` except a
 * deliberate act by the user (never a pan, never a keystroke), and identical
 * queries are answered from `planCache` for two minutes rather than re-asked.
 * Explicit refresh bypasses that cache; expiry never sends a request itself.
 * Debouncing the geocoder is the UI's job, because only the UI knows what a keystroke is.
 */

import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  bikeRouteFingerprint,
  normalizeBikeRouteOptions,
  type BikeRouteOptions,
  type BikeRouteSummary,
} from '../shared/bike-routing.ts';
import { bikeResponseToItinerary, fetchBikeRoute, isBikeRoutingEnabled } from './bike-routing.ts';
import type { DelayEstimate } from './delay-estimate.ts';
import { deadStops, request, trainNumber, LiveDataError } from './live.ts';
import { normaliseColour } from '../shared/lnvg.ts';
import { decodeDepartureTimes, toDate, type RawDepartureTimes } from './transitous-times.ts';

export { LiveDataError };

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

/**
 * The transit modes the planner offers, in the request vocabulary.
 *
 * Not the same set as the map's `Mode`: MOTIS splits long-distance rail into
 * high-speed and the rest, and has no notion of the operator families this map
 * draws. `MODE_GROUPS` below is the mapping between the two, which is what lets
 * the planner start from whatever the map is currently showing.
 */
export type TransitMode =
  | 'HIGHSPEED_RAIL'
  | 'LONG_DISTANCE'
  | 'REGIONAL_RAIL'
  | 'SUBURBAN'
  | 'SUBWAY'
  | 'TRAM'
  | 'BUS'
  | 'COACH'
  | 'FERRY';

/** The chips the Plan panel offers, in the order it offers them. */
export const MODE_GROUPS: { key: string; label: string; modes: TransitMode[] }[] = [
  { key: 'rail', label: 'Rail', modes: ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'REGIONAL_RAIL'] },
  { key: 'urban', label: 'S/U/Tram', modes: ['SUBURBAN', 'SUBWAY', 'TRAM'] },
  { key: 'bus', label: 'Bus', modes: ['BUS'] },
  { key: 'coach', label: 'Coach', modes: ['COACH'] },
  { key: 'ferry', label: 'Ferry', modes: ['FERRY'] },
];

export const ALL_TRANSIT_MODES: TransitMode[] = MODE_GROUPS.flatMap((g) => g.modes);

/**
 * The fare presets the Plan panel offers, and the modes each may route on.
 *
 * Both are "what a ticket covers decides what the router may use": ICE, IC/EC
 * and FlixTrain come back as `HIGHSPEED_RAIL`/`LONG_DISTANCE`, FlixBus as
 * `COACH`, and none of those carry a Deutschland-Ticket - so leaving the modes
 * out is the whole filter, measured against the Transitous API. The two differ
 * in whether the city networks ride along: `regional` is trains only,
 * `ticket` is everything the Deutschland-Ticket is valid on. `any` is not a
 * set - it means the mode chips decide.
 */
export type FareFilter = 'any' | 'regional' | 'ticket';

export const FARE_MODES: Record<Exclude<FareFilter, 'any'>, TransitMode[]> = {
  regional: ['REGIONAL_RAIL', 'SUBURBAN'],
  ticket: ['REGIONAL_RAIL', 'SUBURBAN', 'SUBWAY', 'TRAM', 'BUS', 'FERRY'],
};

/**
 * Response-side modes that count as a transit leg. The request and response
 * vocabularies do not line up - asking for `SUBURBAN` yields legs whose mode
 * reads `METRO` - so this is matched as a set, never by equality with what was
 * requested. Same trap `live.ts` documents for `/stoptimes`.
 */
const TRANSIT_RESPONSE_MODES = new Set([
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'NIGHT_RAIL',
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
  'SUBURBAN',
  'METRO',
  'SUBWAY',
  'TRAM',
  'BUS',
  'COACH',
  'FERRY',
  'AIRPLANE',
  'RAIL',
  'TRANSIT',
]);

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

export interface Place {
  name: string;
  lat: number;
  lon: number;
  /** MOTIS stop id where the place is a stop; null for an address or a POI. */
  stopId: string | null;
  /** The town it is in, for the second line of a suggestion. */
  area: string;
  kind: 'STOP' | 'PLACE' | 'ADDRESS';
}

/** `lat,lon` is accepted anywhere a stop id is, which is how a map pin becomes a place. */
export function placeParam(p: Place): string {
  return p.stopId ?? `${p.lat},${p.lon}`;
}

export function placeFromLonLat(lon: number, lat: number, name: string): Place {
  return { name, lat, lon, stopId: null, area: '', kind: 'PLACE' };
}

interface RawArea {
  name?: string;
  adminLevel?: number;
  default?: boolean;
}

interface RawGeocode {
  type?: string;
  category?: string;
  name?: string;
  id?: string;
  lat?: number;
  lon?: number;
  areas?: RawArea[];
  country?: string;
  modes?: string[];
}

/**
 * The town, for the suggestion's second line. MOTIS marks one area `default`,
 * which is the one a person would name; failing that the admin level closest to
 * a municipality wins, because "Deutschland" is not a useful disambiguator.
 */
function areaName(areas: RawArea[] | undefined): string {
  if (!areas?.length) return '';
  const preferred = areas.find((a) => a.default) ?? areas.find((a) => a.adminLevel === 8);
  return (preferred ?? areas[areas.length - 1]).name ?? '';
}

function toPlace(raw: RawGeocode): Place | null {
  if (typeof raw.lat !== 'number' || typeof raw.lon !== 'number' || !raw.name) return null;
  const kind = raw.type === 'STOP' ? 'STOP' : raw.type === 'ADDRESS' ? 'ADDRESS' : 'PLACE';
  return {
    name: raw.name,
    lat: raw.lat,
    lon: raw.lon,
    // Only a STOP carries an id the router can be given directly; a PLACE's id
    // is an OSM reference (`node/[123]`), which MOTIS will not accept back.
    stopId: kind === 'STOP' && raw.id ? raw.id : null,
    area: areaName(raw.areas),
    kind,
  };
}

const LONG_DISTANCE_RAIL_MODES = new Set(['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL']);

const MAINLINE_RAIL_MODES = new Set([
  ...LONG_DISTANCE_RAIL_MODES,
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
]);

const RAIL_STOP_MODES = new Set([...MAINLINE_RAIL_MODES, 'SUBURBAN']);

function stopRank(raw: RawGeocode): number {
  if (raw.modes?.some((mode) => LONG_DISTANCE_RAIL_MODES.has(mode))) return 3;
  if (raw.modes?.some((mode) => MAINLINE_RAIL_MODES.has(mode))) return 2;
  return Number(raw.modes?.some((mode) => RAIL_STOP_MODES.has(mode)) ?? false);
}

function samePlaceLabel(a: Place, b: Place): boolean {
  return a.name === b.name && a.area === b.area;
}

function placeDistanceMetres(a: Place, b: Place): number {
  return 111_000 * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));
}

/** Collapse duplicate feed records for one nearby, identically labelled stop. */
function uniquePlaces(results: RawGeocode[]): Place[] {
  const valid = results.flatMap((raw) => {
    const place = toPlace(raw);
    return place ? [{ raw, place }] : [];
  });
  const stops = valid.filter(({ place }) => place.kind === 'STOP');
  const places: { place: Place; raw: RawGeocode; anchor: Place }[] = [];
  for (const { raw, place } of valid) {
    // The geocoder also returns unclassified OSM ways for platforms and
    // station buildings. Prefer the routable stop for the very same label.
    if (
      place.kind === 'PLACE' &&
      (!raw.category || raw.category === 'none') &&
      stops.some(
        ({ raw: source, place: stop }) =>
          source.country === raw.country &&
          samePlaceLabel(place, stop) &&
          placeDistanceMetres(place, stop) <= 400,
      )
    )
      continue;
    const duplicate = places.findIndex(
      ({ anchor: other, raw: source }) =>
        place.kind === 'STOP' &&
        other.kind === 'STOP' &&
        source.country === raw.country &&
        samePlaceLabel(place, other) &&
        placeDistanceMetres(place, other) <= 250,
    );
    if (duplicate === -1) places.push({ place, raw, anchor: place });
    else if (stopRank(raw) > stopRank(places[duplicate].raw)) {
      places[duplicate].place = place;
      places[duplicate].raw = raw;
    }
  }
  return places.map(({ place }) => place);
}

function isCityPlace(raw: RawGeocode | undefined, queryLower: string): boolean {
  return (
    raw?.type === 'PLACE' &&
    /^(place_|city$|town$|village$|hamlet$)/.test(raw.category ?? '') &&
    !!raw.name?.toLocaleLowerCase('de').startsWith(queryLower)
  );
}

function pickBestStation(results: RawGeocode[], city: RawGeocode): RawGeocode | undefined {
  const cityArea = areaName(city.areas);
  const stations = results.filter(
    (p) =>
      p.type === 'STOP' &&
      p.id &&
      p.country === city.country &&
      areaName(p.areas) === cityArea &&
      p.modes?.some((mode) => RAIL_STOP_MODES.has(mode)),
  );
  if (!stations.length) return undefined;
  const longDistance = stations.filter((p) =>
    p.modes?.some((m) => LONG_DISTANCE_RAIL_MODES.has(m)),
  );
  const mainline = stations.filter((p) => p.modes?.some((m) => MAINLINE_RAIL_MODES.has(m)));
  const pool = longDistance.length ? longDistance : mainline.length ? mainline : stations;
  return (
    pool.find(
      (p) => /\b(hbf|hauptbahnhof)\b/i.test(p.name ?? '') && !/\bzob\b/i.test(p.name ?? ''),
    ) ??
    pool.find((p) => /\b(hbf|hauptbahnhof)\b/i.test(p.name ?? '')) ??
    pool.find((p) => !/\bzob\b/i.test(p.name ?? '')) ??
    pool[0]
  );
}

export async function geocode(text: string, signal: AbortSignal, limit = 8): Promise<Place[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const raw = await request<RawGeocode[]>('/geocode', { text, language: 'de' }, signal);
  const results = Array.isArray(raw) ? [...raw] : [];
  const queryLower = trimmed.toLocaleLowerCase('de');

  // Prefer a German city place over a foreign homonym stop (e.g. "Halle" returns
  // Halle, Belgium first, pushing Halle (Saale) into second place), and treat a
  // German mainline rail stop labelled as a ZOB (e.g. "Ulm ZOB") as a city search
  // when the user did not ask for a ZOB so it can be upgraded to its Hbf label.
  const first = results[0];
  const queryMentionsZob = queryLower.includes('zob');
  const isZobMainlineStop =
    first?.type === 'STOP' &&
    first.country === 'DE' &&
    !queryMentionsZob &&
    /\bzob\b/i.test(first.name ?? '') &&
    !!first.modes?.some((m) => MAINLINE_RAIL_MODES.has(m));
  const city = isCityPlace(first, queryLower)
    ? first
    : (first?.country && first.country !== 'DE') || isZobMainlineStop
      ? results.find((p) => p.country === 'DE' && isCityPlace(p, queryLower))
      : undefined;

  // A city centre is a geocoder's best hit, but not a rail journey's best end.
  // Keep explicit stations, addresses and POIs in the provider's order.
  if (city) {
    let preferred = pickBestStation(results, city);
    const hasMainline = !!preferred?.modes?.some((m) => MAINLINE_RAIL_MODES.has(m));
    const needsZobUpgrade = !queryMentionsZob && /\bzob\b/i.test(preferred?.name ?? '');
    // If a German city's main station was crowded out of the top-10 global results
    // (e.g. "Halle" returns only "Halle Zoo" in DE) or surfaced under a ZOB synonym
    // (e.g. "Hannover ZOB"), query "<area> Hbf" once.
    if ((!hasMainline || needsZobUpgrade) && city.country === 'DE') {
      const targetName = areaName(city.areas) || city.name || trimmed;
      try {
        const extra = await request<RawGeocode[]>(
          '/geocode',
          { text: `${targetName} Hbf`, language: 'de', type: 'STOP' },
          signal,
        );
        if (Array.isArray(extra)) {
          const fallback = pickBestStation(extra, city);
          const fallbackMainline = !!fallback?.modes?.some((m) => MAINLINE_RAIL_MODES.has(m));
          if (fallbackMainline && (!needsZobUpgrade || !/\bzob\b/i.test(fallback?.name ?? ''))) {
            preferred = fallback;
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        // Fallback lookup is best-effort; keep initial results on network error.
      }
    }
    if (preferred) {
      const existingIdx = results.findIndex((p) => p.id && p.id === preferred.id);
      if (existingIdx >= 0) results.splice(existingIdx, 1);
      results.unshift(preferred);
    } else if (city !== first) {
      const cityIdx = results.indexOf(city);
      if (cityIdx > 0) {
        results.splice(cityIdx, 1);
        results.unshift(city);
      }
    }
  }
  return uniquePlaces(results).slice(0, limit);
}

export async function reverseGeocode(
  lon: number,
  lat: number,
  signal: AbortSignal,
): Promise<Place | null> {
  const raw = await request<RawGeocode[]>('/reverse-geocode', { place: `${lat},${lon}` }, signal);
  const list = (Array.isArray(raw) ? raw : []).map(toPlace).filter((p): p is Place => !!p);
  // Stops first: a shop in the station outranked the station itself in the
  // probe recorded in docs/live-data.md, and a planner wants the station.
  return list.find((p) => p.kind === 'STOP') ?? list[0] ?? null;
}

// ---------------------------------------------------------------------------
// The query
// ---------------------------------------------------------------------------

export interface BikeProfile {
  /**
   * How long the rider will cycle at each end, in seconds. Zero means walk:
   * the bike controls disappear from the request entirely rather than asking
   * for a zero-length bike leg.
   */
  maxRideSeconds: number;
  /**
   * Require every transit leg to accept a bike. Off by default and it must stay
   * that way - measured in docs/spike-transitous.md, turning it on returns zero
   * itineraries for Hannover-Bremen and München-Stuttgart, because the feeds do
   * not populate `bikes_allowed` and MOTIS reads absent as forbidden.
   */
  carriage: boolean;
}

export const NO_BIKE: BikeProfile = { maxRideSeconds: 0, carriage: false };

export interface PlanQuery {
  from: Place;
  to: Place;
  time: Date;
  arriveBy: boolean;
  modes: Set<TransitMode>;
  bike: BikeProfile;
  /** Active travel view; drives whether standalone cycling routes through BRouter. */
  travelMode?: TravelMode;
  /** Whole-trip cycling preferences for BRouter (`bike` and `compare` modes). */
  bikeRoute?: BikeRouteOptions;
  /** From a previous result, for Earlier / Later. */
  pageCursor?: string;
  /**
   * Answer from the cache only for this very minute. For a question where a
   * departure a few minutes earlier is a different answer.
   */
  exactTime?: boolean;
}

// ---------------------------------------------------------------------------
// The result
// ---------------------------------------------------------------------------

export interface LegPlace {
  name: string;
  stopId: string | null;
  lon: number;
  lat: number;
  scheduled: Date | null;
  /** Both timetable times when this is an intermediate passenger call. */
  plannedArrival?: Date | null;
  plannedDeparture?: Date | null;
  boardingAllowed?: boolean;
  alightingAllowed?: boolean;
  actual: Date | null;
  departureObserved?: boolean;
  /** This endpoint has its own live time, separate from a timetable or inferred shift. */
  timeReported?: boolean;
  track: string | null;
  scheduledTrack?: string | null;
  /** `track` is what another day's timetable shows, not yet announced for this one. */
  trackUsual?: boolean;
  /**
   * IANA zone of this stop. Kept per place rather than per journey because a
   * coach to Prague crosses one: a departure board reads in local time, and
   * showing 14:20 for a train that leaves at 15:20 where it leaves from would
   * be a worse error than any this planner can otherwise make.
   */
  tz: string | null;
  /** The service runs but will not call here, as far as the live feed knows. */
  cancelled?: boolean;
}

export type ReservationStatus = 'not_required' | 'may_be_required' | null;

export interface Leg {
  /** The response's own mode string, e.g. `BIKE`, `WALK`, `REGIONAL_RAIL`. */
  mode: string;
  /** Whether this is a public transport leg rather than a street leg. */
  transit: boolean;
  /** Feed trip identifier, where available. */
  tripId?: string;
  /** The badge - `RE8`, `765`, `FlixBus 170` - or '' on a street leg. */
  line: string;
  /** The number of this very train, or null; see `trainNumber` in `live.ts`. */
  trainNumber?: string | null;
  headsign: string;
  operator: string;
  /** Feed-provided colour metadata, or null; independent of the UI's journey-leg colours. */
  colour: string | null;
  from: LegPlace;
  to: LegPlace;
  seconds: number;
  metres: number | null;
  realTime: boolean;
  cancelled: boolean;
  /** Deutsche Bahn's timetables had this train, and so the last word on it. */
  dbLive?: { from: boolean; to: boolean };
  /** How late we expect it at either end, whatever DB says; see `delay-estimate.ts`. */
  estimate?: { from: DelayEstimate | null; to: DelayEstimate | null };
  /** Why it is late or cancelled, and what it lacks: keys of `trainNotes` in `strings.ts`. */
  notes?: string[];
  /**
   * `true` when the feed says bikes are carried, `null` when it says nothing.
   * Never `false` - see the module note: MOTIS cannot tell those two apart, so
   * neither can this.
   */
  bikesAllowed: true | null;
  /** `true` only when the feed explicitly marks both stops wheelchair accessible. */
  wheelchairAccessible: true | null;
  /** Motis's `NONE` / `COMPULSORY`, without reading absence as a requirement. */
  reservation: ReservationStatus;
  /** Where it calls in between, for the "11 stops" fold; timed by departure. */
  intermediateStops: LegPlace[];
  /** The operator's page for this service, where the feed gives one. */
  url: string;
  /** Decoded `[lon, lat]`, ready for GeoJSON. */
  path: [number, number][];
  /** Present on whole-trip cycling legs routed via BRouter. */
  bikeSummary?: BikeRouteSummary;
}

export interface ItineraryFare {
  amount: number;
  currency: string;
  partial: boolean;
}

export interface Itinerary {
  id: string;
  start: Date;
  end: Date;
  seconds: number;
  transfers: number;
  legs: Leg[];
  /** Seconds in the saddle across the whole journey - the headline for this map. */
  bikeSeconds: number;
  /** True when there is no transit at all: cycled or walked the whole way. */
  direct: boolean;
  /** Fare from the routing feed when published, or null when omitted. */
  fare: ItineraryFare | null;
}

export interface PlanResult {
  itineraries: Itinerary[];
  earlierCursor: string | null;
  laterCursor: string | null;
  /** The time asked for, including on cache hits. Not when it was asked: see `fetchedAt`. */
  queryTime: Date;
  /** When the answer came in, which is how old its live times are. Kept on cache hits. */
  fetchedAt: Date;
  /** In `compare` mode, a BRouter failure is kept inline so transit/walk remain interactive. */
  bikeError?: unknown;
}

/** Match the service and leg sequence across responses even if live times change. */
export function journeyIdentity(itinerary: Itinerary): string {
  const place = (p: LegPlace) => p.stopId ?? [Number(p.lat.toFixed(5)), Number(p.lon.toFixed(5))];
  return JSON.stringify(
    itinerary.legs.map((leg) =>
      leg.transit
        ? [
            leg.mode,
            place(leg.from),
            place(leg.to),
            leg.tripId ?? [leg.operator, leg.line, leg.headsign],
            (leg.from.scheduled ?? leg.from.actual)?.getTime(),
            (leg.to.scheduled ?? leg.to.actual)?.getTime(),
          ]
        : leg.bikeSummary
          ? [leg.mode, 'brouter', bikeRouteFingerprint(leg.bikeSummary.options)]
          : // The shared query already fixes both ends, and transit legs identify
            // the connection stops. A different street path is the same journey.
            [leg.mode],
    ),
  );
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/**
 * Encoded-polyline decoder. MOTIS reports the precision per geometry (7 on
 * every leg measured, against Google's original 5), so it is read from the
 * response rather than assumed.
 */
export function decodePolyline(encoded: string, precision = 7): [number, number][] {
  const factor = 10 ** precision;
  const out: [number, number][] = [];
  let lat = 0;
  let lon = 0;
  let i = 0;

  while (i < encoded.length) {
    let value: number;
    for (let k = 0; k < 2; k++) {
      let shift = 0;
      let result = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(i++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20 && i < encoded.length);
      value = result & 1 ? ~(result >> 1) : result >> 1;
      if (k === 0) lat += value;
      else lon += value;
    }
    out.push([lon / factor, lat / factor]);
  }
  return out;
}

interface RawGeometry {
  points?: string;
  precision?: number;
}

export interface RawLegPlace extends RawDepartureTimes {
  name?: string;
  stopId?: string;
  lat?: number;
  lon?: number;
  scheduledArrival?: string;
  arrival?: string;
  arrivalTimestampReason?: string;
  track?: string;
  scheduledTrack?: string;
  tz?: string;
  cancelled?: boolean;
  boardingAllowed?: boolean;
  alightingAllowed?: boolean;
}

interface RawLeg {
  mode?: string;
  tripId?: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  routeShortName?: string;
  tripShortName?: string;
  displayName?: string;
  headsign?: string;
  agencyName?: string;
  routeColor?: string;
  routeUrl?: string;
  from?: RawLegPlace;
  to?: RawLegPlace;
  duration?: number;
  distance?: number;
  realTime?: boolean;
  cancelled?: boolean;
  bikesAllowed?: boolean;
  wheelchairAccessible?: string;
  reservation?: string;
  intermediateStops?: RawLegPlace[];
  legGeometry?: RawGeometry;
}

interface RawFareProduct {
  amount?: number;
  currency?: string;
  price?: { amount?: number; currency?: string };
}

interface RawFareTransfer {
  effectiveFareLegProducts?: RawFareProduct[][][];
}

interface RawItinerary {
  duration?: number;
  startTime?: string;
  endTime?: string;
  transfers?: number;
  legs?: RawLeg[];
  fareTransfers?: RawFareTransfer[];
}

interface RawPlanResponse {
  itineraries?: RawItinerary[];
  direct?: RawItinerary[];
  previousPageCursor?: string;
  nextPageCursor?: string;
}

function cleanTrack(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

export function toLegPlace(
  raw: RawLegPlace | undefined,
  side: 'from' | 'to',
  scheduledTime?: string,
  realTime = false,
): LegPlace {
  const r = raw ?? {};
  const departure = side === 'from' ? decodeDepartureTimes(r, scheduledTime) : null;
  const scheduled = departure
    ? departure.scheduled
    : (toDate(r.scheduledArrival) ?? toDate(scheduledTime));
  const reported = toDate(side === 'from' ? r.departure : r.arrival);
  const reason = side === 'from' ? r.departureTimestampReason : r.arrivalTimestampReason;
  const timeReported =
    reported &&
    (reason === 'OBSERVED' ||
      (realTime && (reason === 'PREDICTED' || (scheduled && +reported !== +scheduled))));
  const scheduledTrack = cleanTrack(r.scheduledTrack);
  const track = cleanTrack(r.track) ?? scheduledTrack;
  return {
    name: r.name ?? '',
    stopId: r.stopId ?? null,
    lon: r.lon ?? 0,
    lat: r.lat ?? 0,
    scheduled,
    actual: reported ?? scheduled,
    ...(timeReported ? { timeReported: true } : {}),
    ...(departure?.departureObserved ? { departureObserved: true } : {}),
    track,
    scheduledTrack,
    tz: r.tz ?? null,
    ...(r.cancelled ? { cancelled: true } : {}),
    ...(r.boardingAllowed === false ? { boardingAllowed: false } : {}),
    ...(r.alightingAllowed === false ? { alightingAllowed: false } : {}),
  };
}

/** A stop on the way, by its departure, or by its arrival where it has none. */
export function toStopOnTheWay(raw: RawLegPlace): LegPlace {
  return {
    ...toLegPlace(raw, raw.departure || raw.scheduledDeparture ? 'from' : 'to'),
    plannedArrival: toDate(raw.scheduledArrival),
    plannedDeparture: toDate(raw.scheduledDeparture),
  };
}

/** `RE8 (14045)` is a line and a trip number; only the line belongs on a badge. */
export function badgeOf(routeShortName: string): string {
  return routeShortName.replace(/\s*\(\d+\)\s*$/, '').trim();
}

function toLeg(raw: RawLeg): Leg {
  const mode = raw.mode ?? '';
  const geometry = raw.legGeometry;
  return {
    mode,
    transit: TRANSIT_RESPONSE_MODES.has(mode),
    tripId: raw.tripId,
    line: badgeOf(raw.routeShortName ?? raw.displayName ?? ''),
    trainNumber: trainNumber(raw),
    headsign: raw.headsign ?? '',
    operator: raw.agencyName ?? '',
    colour: normaliseColour(raw.routeColor ? `#${raw.routeColor.replace(/^#/, '')}` : undefined),
    from: toLegPlace(raw.from, 'from', raw.scheduledStartTime, raw.realTime),
    to: toLegPlace(raw.to, 'to', raw.scheduledEndTime, raw.realTime),
    seconds: raw.duration ?? 0,
    metres: typeof raw.distance === 'number' ? raw.distance : null,
    realTime: !!raw.realTime,
    // A service that skips the stop you board or leave at is no use to you either.
    cancelled: !!(raw.cancelled || raw.from?.cancelled || raw.to?.cancelled),
    // Narrowed on purpose - see the module note on what MOTIS collapses.
    bikesAllowed: raw.bikesAllowed === true ? true : null,
    wheelchairAccessible: raw.wheelchairAccessible === 'ACCESSIBLE' ? true : null,
    reservation:
      raw.reservation === 'NONE'
        ? 'not_required'
        : raw.reservation === 'COMPULSORY'
          ? 'may_be_required'
          : null,
    intermediateStops: (raw.intermediateStops ?? []).map(toStopOnTheWay),
    url: raw.routeUrl ?? '',
    path: geometry?.points ? decodePolyline(geometry.points, geometry.precision ?? 7) : [],
  };
}

export const BIKE_MODES = new Set(['BIKE', 'BICYCLE', 'RENTAL', 'BIKE_RENTAL']);

export const TRAVEL_MODES = ['transit', 'bike', 'walk', 'compare'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

export function readTravelMode(value: unknown): TravelMode | undefined {
  return TRAVEL_MODES.find((mode) => mode === value);
}

export function itineraryTravelMode(itinerary: Itinerary): Exclude<TravelMode, 'compare'> {
  if (!itinerary.direct) return 'transit';
  return itinerary.legs.some((leg) => BIKE_MODES.has(leg.mode)) ? 'bike' : 'walk';
}

function parseFareTransfers(transfers: RawFareTransfer[] | undefined): ItineraryFare | null {
  if (!transfers?.length) return null;
  let total = 0;
  let currency: string | null = null;
  let pricedLegs = 0;
  let totalLegs = 0;

  for (const transfer of transfers) {
    for (const legGroup of transfer?.effectiveFareLegProducts ?? []) {
      if (!Array.isArray(legGroup)) continue;
      totalLegs++;
      let cheapest: { amount: number; currency: string } | null = null;
      for (const product of legGroup.flat()) {
        const amount = product?.price?.amount ?? product?.amount;
        const curr = product?.price?.currency ?? product?.currency;
        if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && curr) {
          if (!cheapest || amount < cheapest.amount) cheapest = { amount, currency: curr };
        }
      }
      if (cheapest) {
        if (currency && currency !== cheapest.currency) return null;
        currency = cheapest.currency;
        total += cheapest.amount;
        pricedLegs++;
      }
    }
  }

  if (!pricedLegs || !currency) return null;
  return {
    amount: Math.round(total * 100) / 100,
    currency,
    partial: pricedLegs < totalLegs,
  };
}

function toItinerary(raw: RawItinerary, index: number): Itinerary | null {
  const start = toDate(raw.startTime);
  const end = toDate(raw.endTime);
  if (!start || !end) return null;

  const legs = (raw.legs ?? []).map(toLeg);
  const bikeSeconds = legs.filter((l) => BIKE_MODES.has(l.mode)).reduce((n, l) => n + l.seconds, 0);

  return {
    // Stable within one result set, which is all the UI needs it for: it keys
    // the selected itinerary and the URL, and both are re-read on every plan.
    id: `${start.getTime()}-${end.getTime()}-${index}`,
    start,
    end,
    seconds: raw.duration ?? Math.round((end.getTime() - start.getTime()) / 1000),
    transfers: raw.transfers ?? 0,
    legs,
    bikeSeconds,
    direct: !legs.some((l) => l.transit),
    fare: parseFareTransfers(raw.fareTransfers),
  };
}

const DTICKET_MODES = new Set([
  'REGIONAL_RAIL',
  'REGIONAL_FAST_RAIL',
  'SUBURBAN',
  'METRO',
  'SUBWAY',
  'TRAM',
  'BUS',
  'FERRY',
]);

/** True when every transit leg is local/regional public transport covered by Deutschland-Ticket. */
export function isDeutschlandTicketEligible(itinerary: Itinerary): boolean {
  const transitLegs = itinerary.legs.filter((l) => l.transit);
  if (!transitLegs.length) return false;
  return transitLegs.every(
    (l) => DTICKET_MODES.has(l.mode) && !/\bflix/i.test(l.operator) && !/^flx\b/i.test(l.line),
  );
}

function formatBerlinLocalIso(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

export interface BookingLink {
  url: string;
  provider: 'bahn' | 'flix';
}

/**
 * Construct a direct booking/search link for an itinerary so the user can check
 * live prices and purchase tickets in one click.
 */
export function bookingLink(itinerary: Itinerary): BookingLink | null {
  const transitLegs = itinerary.legs.filter((l) => l.transit);
  if (!transitLegs.length) return null;

  const allFlixCoach = transitLegs.every(
    (l) =>
      (l.mode === 'COACH' && /\bflix/i.test(`${l.operator} ${l.line}`)) ||
      /\bflixbus\b/i.test(l.operator),
  );
  if (allFlixCoach) {
    return { url: 'https://shop.flixbus.de/', provider: 'flix' };
  }

  if (transitLegs.some((leg) => leg.mode === 'COACH')) return null;

  const first = transitLegs[0].from;
  const last = transitLegs[transitLegs.length - 1].to;
  const departureTime = first.actual ?? first.scheduled ?? itinerary.start;
  return dbBookingSearch(first, last, departureTime, isDeutschlandTicketEligible(itinerary));
}

export function dbBookingSearch(
  first: LegPlace,
  last: LegPlace,
  departureTime: Date,
  regionalOnly = false,
): BookingLink | null {
  const fromName = first.name.trim();
  const toName = last.name.trim();
  if (!fromName || !toName) return null;

  const soid = `A=1@O=${fromName}@X=${Math.round(first.lon * 1_000_000)}@Y=${Math.round(first.lat * 1_000_000)}@`;
  const zoid = `A=1@O=${toName}@X=${Math.round(last.lon * 1_000_000)}@Y=${Math.round(last.lat * 1_000_000)}@`;

  const hash = new URLSearchParams({
    sts: 'true',
    so: fromName,
    zo: toName,
    soid,
    zoid,
    sot: 'ST',
    zot: 'ST',
    hd: formatBerlinLocalIso(departureTime),
    hza: 'D',
    kl: '2',
    r: '13:16:KLASSENLOS:1',
    dlt: 'false',
    dltv: 'false',
  });
  if (regionalOnly) {
    hash.set('vm', '03,04,05,06,07,08,09');
  }

  return {
    url: `https://www.bahn.de/buchung/fahrplan/suche#${hash.toString()}`,
    provider: 'bahn',
  };
}

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------

/** A stop whose id is gone is planned from where it is. */
const endParam = (p: Place) =>
  p.stopId && deadStops.has(p.stopId) ? `${p.lat},${p.lon}` : placeParam(p);

/** `/plan`, asked again by position for each end whose stop id MOTIS does not know. */
async function requestPlan(
  q: PlanQuery,
  signal: AbortSignal,
  minTransferMinutes = 4,
  directModes = 'WALK,BIKE',
): Promise<RawPlanResponse> {
  for (;;) {
    try {
      return await request<RawPlanResponse>(
        '/plan',
        planParams(q, minTransferMinutes, directModes),
        signal,
      );
    } catch (err) {
      if (!(err instanceof LiveDataError && err.unknownStop)) throw err;
      // It names the stop, or for a whole feed that is gone only the feed.
      const feed = /unknown feed id \\?"([^"\\]+)/.exec(err.message)?.[1];
      const dead = [q.from.stopId, q.to.stopId].filter(
        (id): id is string =>
          !!id &&
          !deadStops.has(id) &&
          (err.message.includes(id) || (!!feed && id.startsWith(`${feed}_`))),
      );
      if (!dead.length) throw err;
      for (const id of dead) deadStops.add(id);
    }
  }
}

function planParams(
  q: PlanQuery,
  minTransferMinutes: number,
  directModes = 'WALK,BIKE',
): Record<string, string> {
  const params: Record<string, string> = {
    fromPlace: endParam(q.from),
    toPlace: endParam(q.to),
    time: q.time.toISOString(),
    arriveBy: String(q.arriveBy),
    numItineraries: '10',
    minTransferTime: String(minTransferMinutes),
    withFares: 'true',
    transitModes: [...q.modes].join(','),
    directModes,
    maxDirectTime: '3600',
  };

  if (q.bike.maxRideSeconds > 0) {
    params.preTransitModes = 'BIKE';
    params.postTransitModes = 'BIKE';
    params.maxPreTransitTime = String(q.bike.maxRideSeconds);
    params.maxPostTransitTime = String(q.bike.maxRideSeconds);
    if (q.bike.carriage) params.requireBikeTransport = 'true';
  }

  if (q.pageCursor) params.pageCursor = q.pageCursor;
  return params;
}

function hasTightTransfer(itinerary: Itinerary): boolean {
  let arrival: Date | null = null;
  let walkSeconds = 0;
  for (const leg of itinerary.legs) {
    if (!leg.transit) {
      if (leg.mode === 'WALK') walkSeconds += leg.seconds;
      continue;
    }

    const departure = leg.from.actual ?? leg.from.scheduled;
    if (
      arrival &&
      departure &&
      departure.getTime() - arrival.getTime() < (walkSeconds + 120) * 1000
    )
      return true;
    arrival = leg.to.actual ?? leg.to.scheduled;
    walkSeconds = 0;
  }
  return false;
}

// A much earlier departure can be useful, but should not lead the first page.
const ARRIVE_BY_DEPARTURE_WINDOW_MS = 15 * 60_000;

/** Promote one practical arrival while keeping the other journeys in time order. */
function recommendArrival(itineraries: Itinerary[], deadline: Date): void {
  const onTime = itineraries.filter(
    (itinerary) =>
      !itinerary.direct &&
      itinerary.end <= deadline &&
      !itinerary.legs.some((leg) => leg.cancelled),
  );
  const latest = onTime.at(-1);
  if (!latest) return;

  const earliest = latest.start.getTime() - ARRIVE_BY_DEPARTURE_WINDOW_MS;
  const nearby = onTime.filter((itinerary) => itinerary.start.getTime() >= earliest);
  const sameTicket = isDeutschlandTicketEligible(latest);
  const recommended =
    nearby
      .filter((itinerary) => !hasTightTransfer(itinerary))
      .sort(
        (a, b) =>
          (sameTicket
            ? Number(isDeutschlandTicketEligible(b)) - Number(isDeutschlandTicketEligible(a))
            : 0) ||
          a.transfers - b.transfers ||
          b.start.getTime() - a.start.getTime() ||
          a.end.getTime() - b.end.getTime(),
      )[0] ?? latest;
  itineraries.splice(itineraries.indexOf(recommended), 1);
  itineraries.unshift(recommended);
}

/**
 * An earlier departure to catch the same onward train can be absent from an
 * arrive-by page when MOTIS finds a later departure with a fragile change.
 * Ask for one alternative while keeping the original journeys and cursors.
 */
async function bufferedAlternative(
  q: PlanQuery,
  signal: AbortSignal,
  itineraries: Itinerary[],
  nextIndex: number,
): Promise<Itinerary | undefined> {
  if (!q.arriveBy || q.pageCursor) return;
  const transit = itineraries.filter((itinerary) => !itinerary.direct);
  if (!transit.length) return;
  const latest = transit.reduce((a, b) => (a.start >= b.start ? a : b));
  if (!hasTightTransfer(latest)) return;

  const earliest = Math.min(...transit.map((itinerary) => itinerary.start.getTime()));
  const seen = new Set(transit.map(journeyIdentity));
  // Keep the safer option usable with the same ticket when the later journey
  // is regional. A long-distance train can hide the regional option again.
  const modes = isDeutschlandTicketEligible(latest)
    ? new Set(FARE_MODES.ticket.filter((mode) => q.modes.has(mode)))
    : q.modes;
  if (!modes.size) return;
  let data: RawPlanResponse;
  try {
    const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    data = await requestPlan({ ...q, modes }, lookupSignal, 8);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof LiveDataError)) throw error;
    return;
  }
  signal.throwIfAborted();

  return (data.itineraries ?? [])
    .map((raw) => toItinerary(raw, nextIndex))
    .filter(
      (itinerary): itinerary is Itinerary =>
        !!itinerary &&
        !itinerary.direct &&
        itinerary.start.getTime() >= earliest &&
        itinerary.end <= q.time &&
        !hasTightTransfer(itinerary) &&
        !seen.has(journeyIdentity(itinerary)),
    )
    .sort((a, b) => b.start.getTime() - a.start.getTime())[0];
}

/**
 * Identical queries are answered from here for two minutes after a successful
 * response rather than re-asked, making a return to a bike-slider value free
 * within that window. Expiry is checked only on demand; explicit refresh also
 * drops a fresh entry. Capped because a session can generate a lot of these and
 * each holds decoded geometry; oldest out first.
 */
const planCache = new Map<string, { result: PlanResult; completedAt: number }>();
const PLAN_CACHE_MAX = 24;
const PLAN_CACHE_TTL = 120_000;

function cacheKey(q: PlanQuery, useBRouter: boolean): string {
  const mode = q.travelMode ?? 'transit';
  const bikeRoute = useBRouter
    ? bikeRouteFingerprint(normalizeBikeRouteOptions(q.bikeRoute ?? DEFAULT_BIKE_ROUTE_OPTIONS))
    : '';
  return JSON.stringify([
    placeParam(q.from),
    placeParam(q.to),
    // To the quarter hour: "leave now" moves every second, and re-planning
    // because a clock ticked is exactly the load Transitous asked us not to add.
    q.exactTime ? `at ${q.time.getTime()}` : Math.floor(q.time.getTime() / 900_000),
    q.arriveBy,
    [...q.modes].sort(),
    q.bike.maxRideSeconds,
    q.bike.carriage,
    q.pageCursor ?? '',
    mode,
    bikeRoute,
  ]);
}

/** A copy that `applyLive` can write to without touching the original. */
export const copyJourney = (itinerary: Itinerary): Itinerary => ({
  ...itinerary,
  legs: itinerary.legs.map((leg) => ({ ...leg, from: { ...leg.from }, to: { ...leg.to } })),
});

/** A copy whose times and platforms can be overruled without touching the cached answer. */
function copyOf(result: PlanResult): PlanResult {
  return { ...result, itineraries: result.itineraries.map(copyJourney) };
}

/** `refresh` bypasses even a fresh entry; ordinary callers keep cache reuse. */
export async function plan(
  q: PlanQuery,
  signal: AbortSignal,
  refresh = false,
): Promise<PlanResult> {
  signal.throwIfAborted();
  const mode = q.travelMode ?? 'transit';
  const brouterEnabled = isBikeRoutingEnabled();
  const useBRouter = brouterEnabled && (mode === 'bike' || mode === 'compare');
  const bikeOptions = normalizeBikeRouteOptions(q.bikeRoute ?? DEFAULT_BIKE_ROUTE_OPTIONS);

  // Standalone bike mode routes exclusively via BRouter (time-independent cache
  // inside `fetchBikeRoute`, removing Transitous's 1-hour direct cap).
  if (mode === 'bike' && useBRouter) {
    const { response, fetchedAt } = await fetchBikeRoute(
      q.from,
      q.to,
      bikeOptions,
      signal,
      refresh,
    );
    signal.throwIfAborted();
    return {
      itineraries: [bikeResponseToItinerary(response, q.from, q.to, q.time, q.arriveBy)],
      earlierCursor: null,
      laterCursor: null,
      queryTime: q.time,
      fetchedAt,
    };
  }

  const key = cacheKey(q, useBRouter);
  const hit = planCache.get(key);
  if (!refresh && hit && Date.now() - hit.completedAt < PLAN_CACHE_TTL) return copyOf(hit.result);
  planCache.delete(key);

  const directModes = mode === 'walk' || (mode === 'compare' && useBRouter) ? 'WALK' : 'WALK,BIKE';

  const bikePromise: Promise<{ itinerary: Itinerary | null; error?: unknown }> =
    mode === 'compare' && useBRouter
      ? fetchBikeRoute(q.from, q.to, bikeOptions, signal, refresh).then(
          ({ response }) => ({
            itinerary: bikeResponseToItinerary(response, q.from, q.to, q.time, q.arriveBy),
          }),
          (error: unknown) => {
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            return { itinerary: null, error };
          },
        )
      : Promise.resolve({ itinerary: null });

  const [data, bikeOutcome] = await Promise.all([
    requestPlan(q, signal, 4, directModes),
    bikePromise,
  ]);
  signal.throwIfAborted();
  const completedAt = Date.now();

  const rawItineraries = data.itineraries ?? [];
  const itineraries = rawItineraries.map(toItinerary).filter((i): i is Itinerary => !!i);
  const alternative = await bufferedAlternative(q, signal, itineraries, rawItineraries.length);
  signal.throwIfAborted();

  // Keep the first transit itinerary selected by default when there is one.
  // Street routes share the same selection and deep-link machinery.
  const direct = (data.direct ?? [])
    .map((raw, i) => toItinerary(raw, rawItineraries.length + Number(!!alternative) + i))
    .filter(
      (i): i is Itinerary =>
        !!i &&
        !(mode === 'compare' && useBRouter && i.legs.some((leg) => BIKE_MODES.has(leg.mode))),
    );
  if (bikeOutcome.itinerary) direct.unshift(bikeOutcome.itinerary);

  const result: PlanResult = {
    itineraries: [...itineraries, ...(alternative ? [alternative] : []), ...direct].sort(
      (a, b) => Number(a.direct) - Number(b.direct) || a.start.getTime() - b.start.getTime(),
    ),
    earlierCursor: data.previousPageCursor ?? null,
    laterCursor: data.nextPageCursor ?? null,
    queryTime: q.time,
    fetchedAt: new Date(completedAt),
    ...(bikeOutcome.error !== undefined ? { bikeError: bikeOutcome.error } : {}),
  };
  if (q.arriveBy && !q.pageCursor) recommendArrival(result.itineraries, q.time);

  // Do not cache partial compare results when BRouter failed so Retry/re-queries recover cleanly.
  if (bikeOutcome.error === undefined) {
    planCache.set(key, { result, completedAt });
    if (planCache.size > PLAN_CACHE_MAX) {
      planCache.delete(planCache.keys().next().value!);
    }
  }
  return copyOf(result);
}

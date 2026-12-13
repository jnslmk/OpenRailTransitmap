/**
 * Deutsche Bahn Routing Oracle (`pipeline/oracle-db.ts`).
 *
 * Queries Deutsche Bahn's Vendo mobile API (`app.services-bahn.de`) as a
 * reference oracle and compares its results side-by-side against our own
 * `src/routing.ts` (`geocode` + `plan` over Transitous MOTIS).
 *
 * Usage:
 *   npm run oracle:db
 *   npm run oracle:db -- --suite all --time 2026-12-14T09:00:00+01:00
 *   npm run oracle:db -- --route "Halle -> Berlin" --compare .work/oracle-round1.json
 *   npm run oracle:db -- --regional-only --out .work/oracle-round2.json --md .work/oracle-round2.md
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_TRANSIT_MODES,
  FARE_MODES,
  NO_BIKE,
  geocode,
  plan,
  type Itinerary,
  type Place,
  type TransitMode,
} from '../src/routing.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RouteSpec {
  from: string;
  to: string;
  label?: string;
}

export interface OracleLocation {
  name: string;
  id: string;
  evaNr?: string;
  lat: number;
  lon: number;
  kind: string;
}

export interface OracleLeg {
  transit: boolean;
  mode: string;
  line: string;
  from: string;
  to: string;
  departure: string | null;
  arrival: string | null;
  durationMin: number;
}

export interface OraclePrice {
  amount: number;
  currency: string;
  partial: boolean;
}

export interface OracleConnection {
  departure: string;
  arrival: string;
  durationMin: number;
  transfers: number;
  legs: OracleLeg[];
  price: OraclePrice | null;
}

export interface RouteComparison {
  route: RouteSpec;
  queryTime: string;
  regionalOnly: boolean;
  db: {
    from: OracleLocation | null;
    to: OracleLocation | null;
    connections: OracleConnection[];
    error: string | null;
  };
  ours: {
    from: OracleLocation | null;
    to: OracleLocation | null;
    connections: OracleConnection[];
    error: string | null;
  };
  metrics: {
    fromDistanceKm: number | null;
    toDistanceKm: number | null;
    dbFastestMin: number | null;
    oursFastestMin: number | null;
    fastestDeltaMin: number | null;
    dbMinTransfers: number | null;
    oursMinTransfers: number | null;
    dbMinPriceEur: number | null;
    matchedDbConnections: number;
    dbConnectionCount: number;
    oursConnectionCount: number;
    flags: string[];
  };
}

export interface OracleReport {
  generatedAt: string;
  queryTime: string;
  regionalOnly: boolean;
  routes: RouteComparison[];
}

// ---------------------------------------------------------------------------
// Benchmark route suites
// ---------------------------------------------------------------------------

export const DEFAULT_ROUTES: RouteSpec[] = [
  { from: 'Braunschweig', to: 'Oldenburg' },
  { from: 'Berlin', to: 'Oldenburg' },
  { from: 'Berlin', to: 'Hamburg' },
  { from: 'Hamburg', to: 'Braunschweig' },
];

export const STRESS_ROUTES: RouteSpec[] = [
  { from: 'Halle', to: 'Berlin' },
  { from: 'Frankfurt', to: 'Stuttgart' },
  { from: 'Göttingen', to: 'Bremen' },
  { from: 'Wolfsburg', to: 'Münster' },
  { from: 'Freiburg', to: 'Nürnberg' },
  { from: 'München', to: 'Köln' },
  { from: 'Hannover', to: 'Ulm' },
  { from: 'Braunschweig', to: 'Celle' },
];

export const GERMANY_ROUTES: RouteSpec[] = [
  { from: 'Hamburg', to: 'Kiel' },
  { from: 'Rostock', to: 'Berlin' },
  { from: 'Berlin', to: 'Dresden' },
  { from: 'Leipzig', to: 'Erfurt' },
  { from: 'Magdeburg', to: 'Hannover' },
  { from: 'Dortmund', to: 'Düsseldorf' },
  { from: 'Köln', to: 'Saarbrücken' },
  { from: 'Trier', to: 'Frankfurt' },
  { from: 'Kassel', to: 'Würzburg' },
  { from: 'Nürnberg', to: 'Regensburg' },
  { from: 'München', to: 'Passau' },
  { from: 'Augsburg', to: 'Stuttgart' },
  { from: 'Stuttgart', to: 'Konstanz' },
  { from: 'Hamburg', to: 'München' },
  { from: 'Dresden', to: 'Köln' },
  { from: 'Lüneburg', to: 'Lübeck' },
];

// ---------------------------------------------------------------------------
// DB Vendo client
// ---------------------------------------------------------------------------

const DB_BASE = 'https://app.services-bahn.de/mob';
const DB_USER_AGENT = 'DBNavigator/24.10.0';
const TRANSITOUS_USER_AGENT =
  'OpenRailTransitmap-Oracle/0.1 (+https://github.com/jnslmk/OpenRailTransitmap)';

/**
 * Transitous rejects Node's default `User-Agent: node` with HTTP 403, whereas
 * browsers send their own UA automatically. Wrap `fetch` in CLI runs so
 * `src/routing.ts` (which does not set UA headers in the browser) works cleanly
 * from Node.js without modifying production request headers.
 */
function installTransitousUserAgent(): void {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://api.transitous.org/')) {
      const headers = new Headers(init?.headers);
      if (!headers.has('User-Agent')) headers.set('User-Agent', TRANSITOUS_USER_AGENT);
      return origFetch(input, { ...init, headers });
    }
    return origFetch(input, init);
  };
}

function dbHeaders(contentType: string): Record<string, string> {
  return {
    Accept: contentType,
    'Content-Type': contentType,
    'X-Correlation-ID': `${randomUUID()}_${randomUUID()}`,
    'User-Agent': DB_USER_AGENT,
  };
}

interface RawDbLocation {
  locationId?: string;
  locationType?: string;
  name?: string;
  evaNr?: string;
  coordinates?: { latitude?: number; longitude?: number };
}

export async function dbLocate(query: string, signal: AbortSignal): Promise<OracleLocation[]> {
  const res = await fetch(`${DB_BASE}/location/search`, {
    method: 'POST',
    headers: dbHeaders('application/x.db.vendo.mob.location.v3+json'),
    body: JSON.stringify({
      searchTerm: query,
      locationTypes: ['ST', 'ALL'],
      maxResults: 5,
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`DB location search failed (${res.status}) for "${query}"`);
  }
  const data = (await res.json()) as RawDbLocation[];
  if (!Array.isArray(data)) return [];
  return data
    .filter(
      (item): item is Required<Pick<RawDbLocation, 'locationId' | 'name'>> & RawDbLocation =>
        !!item.locationId && !!item.name,
    )
    .map((item) => ({
      name: item.name,
      id: item.locationId,
      evaNr: item.evaNr,
      lat: item.coordinates?.latitude ?? 0,
      lon: item.coordinates?.longitude ?? 0,
      kind: item.locationType ?? 'ST',
    }));
}

/** DB represents city-wide meta-stations in ALL CAPS (e.g. `HAMBURG`, `KÖLN`, `FRANKFURT(MAIN)`). */
export function isDbMetaStation(loc: OracleLocation): boolean {
  return loc.name === loc.name.toUpperCase() && /[A-ZÄÖÜ]{3}/.test(loc.name);
}

/**
 * Resolve a DB station for comparison. When DB returns an all-caps city meta-station
 * (which matches any mainline stop in the city, like Köln Messe/Deutz), prefer the
 * concrete Hauptbahnhof so we compare apples-to-apples against our app's station.
 */
export async function dbResolveStation(
  query: string,
  signal: AbortSignal,
): Promise<OracleLocation | null> {
  const hits = await dbLocate(query, signal);
  const first = hits[0] ?? null;
  if (!first || !isDbMetaStation(first)) return first;

  const hbfInHits = hits.find((h) => !isDbMetaStation(h) && /\b(hbf|hauptbahnhof)\b/i.test(h.name));
  if (hbfInHits) return hbfInHits;

  const hbfHits = await dbLocate(`${query} Hbf`, signal);
  const concrete = hbfHits.find(
    (h) => !isDbMetaStation(h) && /\b(hbf|hauptbahnhof)\b/i.test(h.name),
  );
  return concrete ?? first;
}

interface RawDbAbschnitt {
  typ?: string;
  kurztext?: string;
  mitteltext?: string;
  langtext?: string;
  produktGattung?: string;
  abschnittsDauer?: number;
  abgangsOrt?: { name?: string };
  ankunftsOrt?: { name?: string };
  abgangsDatum?: string;
  ankunftsDatum?: string;
}

interface RawDbVerbindungWrapper {
  verbindung?: {
    reiseDauer?: number;
    umstiegeAnzahl?: number;
    verbindungsAbschnitte?: RawDbAbschnitt[];
  };
  angebote?: {
    preise?: {
      istTeilpreis?: boolean;
      gesamt?: {
        ab?: { waehrung?: string; betrag?: number };
      };
    };
  };
}

interface RawDbFahrplanResponse {
  verbindungen?: RawDbVerbindungWrapper[];
}

export function parseDbConnection(wrapper: RawDbVerbindungWrapper): OracleConnection | null {
  const v = wrapper.verbindung;
  const abschnitte = v?.verbindungsAbschnitte ?? [];
  if (!abschnitte.length) return null;

  const legs: OracleLeg[] = abschnitte.map((a) => {
    const transit = a.typ === 'FAHRZEUG';
    const mode = transit ? (a.produktGattung ?? a.kurztext ?? 'TRANSIT') : (a.typ ?? 'WALK');
    const line = transit ? (a.mitteltext ?? a.kurztext ?? '').trim() : '';
    return {
      transit,
      mode,
      line,
      from: a.abgangsOrt?.name ?? '',
      to: a.ankunftsOrt?.name ?? '',
      departure: a.abgangsDatum ?? null,
      arrival: a.ankunftsDatum ?? null,
      durationMin: Math.round((a.abschnittsDauer ?? 0) / 60),
    };
  });

  const departure = legs[0]?.departure ?? '';
  const arrival = legs[legs.length - 1]?.arrival ?? '';
  if (!departure || !arrival) return null;

  const durationMin =
    typeof v?.reiseDauer === 'number'
      ? Math.round(v.reiseDauer / 60)
      : Math.round((new Date(arrival).getTime() - new Date(departure).getTime()) / 60000);

  const ab = wrapper.angebote?.preise?.gesamt?.ab;
  const price: OraclePrice | null =
    typeof ab?.betrag === 'number'
      ? {
          amount: ab.betrag,
          currency: ab.waehrung ?? 'EUR',
          partial: !!wrapper.angebote?.preise?.istTeilpreis,
        }
      : null;

  return {
    departure,
    arrival,
    durationMin,
    transfers: v?.umstiegeAnzahl ?? Math.max(0, legs.filter((l) => l.transit).length - 1),
    legs,
    price,
  };
}

/**
 * DB Vendo occasionally returns two entries for the same physical train when
 * a segment carries both IC and regional tariffs (e.g. `IC 2432` and `RE IC56`).
 * Collapse exact (departure, arrival, transitLegCount) duplicates, keeping the
 * better-priced non-partial offer.
 */
export function deduplicateConnections(connections: OracleConnection[]): OracleConnection[] {
  const byKey = new Map<string, OracleConnection>();
  for (const conn of connections) {
    const transitCount = conn.legs.filter((l) => l.transit).length;
    const key = `${conn.departure}|${conn.arrival}|${transitCount}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, conn);
      continue;
    }
    const existingScore = existing.price
      ? (existing.price.partial ? 10_000 : 0) + existing.price.amount
      : Number.POSITIVE_INFINITY;
    const nextScore = conn.price
      ? (conn.price.partial ? 10_000 : 0) + conn.price.amount
      : Number.POSITIVE_INFINITY;
    if (nextScore < existingScore) {
      byKey.set(key, conn);
    }
  }
  return [...byKey.values()];
}

/**
 * DB Vendo may return connections departing slightly before the requested
 * `queryTime`, whereas MOTIS strictly searches `>= queryTime` for departure
 * queries. Drop pre-queryTime DB entries so comparisons stay aligned.
 */
export function filterConnectionsFromQueryTime(
  connections: OracleConnection[],
  queryTimeIso: string,
): OracleConnection[] {
  const queryMs = new Date(queryTimeIso).getTime();
  if (Number.isNaN(queryMs)) return connections;
  return connections.filter((c) => {
    const depMs = new Date(c.departure).getTime();
    return Number.isNaN(depMs) || depMs >= queryMs;
  });
}

export async function dbPlan(
  from: OracleLocation,
  to: OracleLocation,
  timeIso: string,
  regionalOnly: boolean,
  signal: AbortSignal,
): Promise<OracleConnection[]> {
  const verkehrsmittel = regionalOnly
    ? ['NAHVERKEHRSONSTIGEZUEGE', 'SBAHNEN', 'BUSSE', 'SCHIFFE', 'UBAHN', 'STRASSENBAHN']
    : ['ALL'];

  const res = await fetch(`${DB_BASE}/angebote/fahrplan`, {
    method: 'POST',
    headers: dbHeaders('application/x.db.vendo.mob.verbindungssuche.v9+json'),
    body: JSON.stringify({
      autonomeReservierung: false,
      einstiegsTypList: ['STANDARD'],
      fahrverguenstigungen: {
        deutschlandTicketVorhanden: false,
        nurDeutschlandTicketVerbindungen: regionalOnly,
      },
      klasse: 'KLASSE_2',
      reisendenProfil: {
        reisende: [
          {
            ermaessigungen: ['KEINE_ERMAESSIGUNG KLASSENLOS'],
            reisendenTyp: 'ERWACHSENER',
          },
        ],
      },
      reservierungsKontingenteVorhanden: false,
      reiseHin: {
        wunsch: {
          abgangsLocationId: from.id,
          zielLocationId: to.id,
          verkehrsmittel,
          alternativeHalteBerechnung: true,
          zeitWunsch: {
            reiseDatum: timeIso,
            zeitPunktArt: 'ABFAHRT',
          },
          fahrradmitnahme: false,
        },
      },
    }),
    signal,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`DB fahrplan failed (${res.status}): ${body.slice(0, 200)}`);
  }

  const data = (await res.json()) as RawDbFahrplanResponse;
  const parsed = (data.verbindungen ?? [])
    .map(parseDbConnection)
    .filter((c): c is OracleConnection => c !== null);
  return filterConnectionsFromQueryTime(deduplicateConnections(parsed), timeIso);
}

// ---------------------------------------------------------------------------
// App routing adapter (uses our actual src/routing.ts)
// ---------------------------------------------------------------------------

function toOracleLocation(place: Place): OracleLocation {
  return {
    name: place.name,
    id: place.stopId ?? `${place.lat},${place.lon}`,
    lat: place.lat,
    lon: place.lon,
    kind: place.kind,
  };
}

export function fromAppItinerary(it: Itinerary): OracleConnection {
  return {
    departure: it.start.toISOString(),
    arrival: it.end.toISOString(),
    durationMin: Math.round(it.seconds / 60),
    transfers: it.transfers,
    legs: it.legs.map((l) => ({
      transit: l.transit,
      mode: l.mode,
      line: l.line,
      from: l.from.name,
      to: l.to.name,
      departure: l.from.actual?.toISOString() ?? l.from.scheduled?.toISOString() ?? null,
      arrival: l.to.actual?.toISOString() ?? l.to.scheduled?.toISOString() ?? null,
      durationMin: Math.round(l.seconds / 60),
    })),
    price: it.fare,
  };
}

// ---------------------------------------------------------------------------
// Comparison & metrics
// ---------------------------------------------------------------------------

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normaliseLine(line: string): string {
  return line.replace(/\s+/g, '').toUpperCase();
}

function normaliseStationName(name: string): string {
  return name
    .toLowerCase()
    .replace(/hauptbahnhof/g, 'hbf')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isSameStation(a: string, b: string): boolean {
  const na = normaliseStationName(a);
  return na.length > 0 && na === normaliseStationName(b);
}

/**
 * True when `appConn` Pareto-dominates (or matches) `dbConn`: departs at or
 * after `dbConn`, arrives at or before `dbConn`, and requires no more transfers.
 */
export function connectionDominates(appConn: OracleConnection, dbConn: OracleConnection): boolean {
  const appDep = new Date(appConn.departure).getTime();
  const dbDep = new Date(dbConn.departure).getTime();
  const appArr = new Date(appConn.arrival).getTime();
  const dbArr = new Date(dbConn.arrival).getTime();
  if (Number.isNaN(appDep) || Number.isNaN(dbDep) || Number.isNaN(appArr) || Number.isNaN(dbArr)) {
    return false;
  }
  return appDep >= dbDep && appArr <= dbArr && appConn.transfers <= dbConn.transfers;
}

export function connectionMatches(dbConn: OracleConnection, appConn: OracleConnection): boolean {
  const depDiffMin = Math.abs(
    (new Date(dbConn.departure).getTime() - new Date(appConn.departure).getTime()) / 60000,
  );
  const arrDiffMin = Math.abs(
    (new Date(dbConn.arrival).getTime() - new Date(appConn.arrival).getTime()) / 60000,
  );
  if (depDiffMin <= 5 && arrDiffMin <= 5) return true;

  if (depDiffMin <= 10) {
    const dbLines = dbConn.legs
      .filter((l) => l.transit && l.line)
      .map((l) => normaliseLine(l.line));
    const appLines = appConn.legs
      .filter((l) => l.transit && l.line)
      .map((l) => normaliseLine(l.line));
    if (dbLines.length > 0 && dbLines.length === appLines.length) {
      if (dbLines.every((l, i) => l === appLines[i])) return true;
    }
  }
  return connectionDominates(appConn, dbConn);
}

export function diagnoseWalkAndTransfers(connections: OracleConnection[]): string[] {
  const flags = new Set<string>();
  for (const conn of connections) {
    const legs = conn.legs;
    const first = legs[0];
    const last = legs[legs.length - 1];
    if (
      (first &&
        !first.transit &&
        first.mode === 'WALK' &&
        first.durationMin >= 5 &&
        !isSameStation(first.from, first.to)) ||
      (last &&
        !last.transit &&
        last.mode === 'WALK' &&
        last.durationMin >= 5 &&
        !isSameStation(last.from, last.to))
    ) {
      flags.add('ACCESS_EGRESS_WALK');
    }

    for (let i = 1; i < legs.length - 1; i++) {
      const leg = legs[i];
      if (!leg.transit && leg.mode === 'WALK') {
        if (!isSameStation(leg.from, leg.to) && leg.durationMin >= 8) {
          flags.add('CROSS_STATION_WALK');
        }
      }
    }

    for (let i = 0; i < legs.length - 1; i++) {
      if (!legs[i].transit) continue;
      let j = i + 1;
      while (j < legs.length && !legs[j].transit) j++;
      if (j < legs.length && legs[i].arrival && legs[j].departure) {
        const gapMin =
          (new Date(legs[j].departure!).getTime() - new Date(legs[i].arrival!).getTime()) / 60000;
        if (gapMin >= 0 && gapMin < 4) {
          flags.add('TIGHT_TRANSFER');
        }
      }
    }
  }
  return [...flags];
}

export function compareConnections(
  route: RouteSpec,
  queryTime: string,
  regionalOnly: boolean,
  db: RouteComparison['db'],
  ours: RouteComparison['ours'],
): RouteComparison {
  const fromDistanceKm =
    db.from && ours.from
      ? Number(haversineKm(db.from.lat, db.from.lon, ours.from.lat, ours.from.lon).toFixed(2))
      : null;
  const toDistanceKm =
    db.to && ours.to
      ? Number(haversineKm(db.to.lat, db.to.lon, ours.to.lat, ours.to.lon).toFixed(2))
      : null;

  const dbFastestMin = db.connections.length
    ? Math.min(...db.connections.map((c) => c.durationMin))
    : null;
  const oursFastestMin = ours.connections.length
    ? Math.min(...ours.connections.map((c) => c.durationMin))
    : null;
  const fastestDeltaMin =
    dbFastestMin !== null && oursFastestMin !== null ? oursFastestMin - dbFastestMin : null;

  const dbMinTransfers = db.connections.length
    ? Math.min(...db.connections.map((c) => c.transfers))
    : null;
  const oursMinTransfers = ours.connections.length
    ? Math.min(...ours.connections.map((c) => c.transfers))
    : null;

  const eurPrices = db.connections
    .map((c) => c.price)
    .filter((p): p is OraclePrice => p !== null && p.currency === 'EUR')
    .map((p) => p.amount);
  const dbMinPriceEur = eurPrices.length ? Math.min(...eurPrices) : null;

  const matchedDbConnections = db.connections.filter((dc) =>
    ours.connections.some((oc) => connectionMatches(dc, oc)),
  ).length;

  const flags: string[] = [];
  if (fromDistanceKm !== null && fromDistanceKm > 2) flags.push('GEOCODE_FROM_MISMATCH');
  if (toDistanceKm !== null && toDistanceKm > 2) flags.push('GEOCODE_TO_MISMATCH');
  if (db.connections.length > 0 && ours.connections.length === 0) flags.push('NO_APP_RESULTS');
  if (fastestDeltaMin !== null && fastestDeltaMin > 10) flags.push('SLOWER_FASTEST');
  if (dbMinTransfers !== null && oursMinTransfers !== null && oursMinTransfers > dbMinTransfers) {
    flags.push('EXTRA_TRANSFERS');
  }
  if (dbMinTransfers === 0 && oursMinTransfers !== null && oursMinTransfers > 0) {
    flags.push('MISSING_DIRECT');
  }
  if (ours.from && ours.from.kind !== 'STOP') flags.push('ORIGIN_NOT_STOP');
  if (ours.to && ours.to.kind !== 'STOP') flags.push('DEST_NOT_STOP');
  if (
    (ours.from && /\bzob\b/i.test(ours.from.name)) ||
    (ours.to && /\bzob\b/i.test(ours.to.name))
  ) {
    flags.push('ZOB_LABEL');
  }
  const diagnosticWindow = ours.connections.slice(0, Math.max(6, db.connections.length));
  flags.push(...diagnoseWalkAndTransfers(diagnosticWindow));

  return {
    route,
    queryTime,
    regionalOnly,
    db,
    ours,
    metrics: {
      fromDistanceKm,
      toDistanceKm,
      dbFastestMin,
      oursFastestMin,
      fastestDeltaMin,
      dbMinTransfers,
      oursMinTransfers,
      dbMinPriceEur,
      matchedDbConnections,
      dbConnectionCount: db.connections.length,
      oursConnectionCount: ours.connections.length,
      flags,
    },
  };
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export async function runRouteComparison(
  route: RouteSpec,
  queryTime: string,
  regionalOnly: boolean,
  signal: AbortSignal,
): Promise<RouteComparison> {
  const dbState: RouteComparison['db'] = {
    from: null,
    to: null,
    connections: [],
    error: null,
  };
  const oursState: RouteComparison['ours'] = {
    from: null,
    to: null,
    connections: [],
    error: null,
  };

  try {
    const [fromLoc, toLoc] = await Promise.all([
      dbResolveStation(route.from, signal),
      dbResolveStation(route.to, signal),
    ]);
    dbState.from = fromLoc;
    dbState.to = toLoc;
    if (dbState.from && dbState.to) {
      dbState.connections = await dbPlan(dbState.from, dbState.to, queryTime, regionalOnly, signal);
    } else {
      dbState.error = 'Could not resolve origin or destination on DB';
    }
  } catch (err) {
    dbState.error = err instanceof Error ? err.message : String(err);
  }

  try {
    const [fromHits, toHits] = await Promise.all([
      geocode(route.from, signal, 5),
      geocode(route.to, signal, 5),
    ]);
    const fromPlace = fromHits[0] ?? null;
    const toPlace = toHits[0] ?? null;
    oursState.from = fromPlace ? toOracleLocation(fromPlace) : null;
    oursState.to = toPlace ? toOracleLocation(toPlace) : null;

    if (fromPlace && toPlace) {
      const modes = new Set<TransitMode>(regionalOnly ? FARE_MODES.ticket : ALL_TRANSIT_MODES);
      const result = await plan(
        {
          from: fromPlace,
          to: toPlace,
          time: new Date(queryTime),
          arriveBy: false,
          modes,
          bike: NO_BIKE,
        },
        signal,
        true,
      );
      oursState.connections = result.itineraries.filter((i) => !i.direct).map(fromAppItinerary);
    } else {
      oursState.error = 'Could not resolve origin or destination via src/routing.ts';
    }
  } catch (err) {
    oursState.error = err instanceof Error ? err.message : String(err);
  }

  return compareConnections(route, queryTime, regionalOnly, dbState, oursState);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function formatBerlinLocalIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.replace(/([+-]\d{2}:\d{2}|Z)$/, '');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  }).format(d);
}

function fmtDur(min: number | null): string {
  if (min === null) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

function fmtLegs(legs: OracleLeg[], style: 'db' | 'app'): string {
  return legs
    .map((l) => {
      if (l.transit) return l.line || l.mode;
      const label = style === 'db' && l.mode === 'FUSSWEG' ? 'change' : l.mode.toLowerCase();
      return `${label}(${l.durationMin}m)`;
    })
    .join(' → ');
}

export function formatDiffSection(prev: OracleReport, curr: OracleReport): string {
  const prevByKey = new Map(prev.routes.map((r) => [`${r.route.from}→${r.route.to}`, r]));
  const rows: string[] = [];
  for (const r of curr.routes) {
    const key = `${r.route.from}→${r.route.to}`;
    const p = prevByKey.get(key);
    if (!p) continue;
    const prevDelta = p.metrics.fastestDeltaMin;
    const currDelta = r.metrics.fastestDeltaMin;
    const prevMatch = `${p.metrics.matchedDbConnections}/${p.metrics.dbConnectionCount}`;
    const currMatch = `${r.metrics.matchedDbConnections}/${r.metrics.dbConnectionCount}`;
    const prevFlags = p.metrics.flags.length ? p.metrics.flags.join(', ') : 'OK';
    const currFlags = r.metrics.flags.length ? r.metrics.flags.join(', ') : 'OK';
    rows.push(
      `| ${r.route.from} → ${r.route.to} | ${prevDelta ?? '—'}m → ${currDelta ?? '—'}m | ${prevMatch} → ${currMatch} | ${prevFlags} → ${currFlags} |`,
    );
  }
  if (!rows.length) return '';
  return [
    '',
    '## Delta vs Previous Round',
    '',
    '| Route | Fastest Delta | Matched | Flags |',
    '|---|---:|---:|---|',
    ...rows,
    '',
  ].join('\n');
}

export function formatMarkdownReport(report: OracleReport, previous?: OracleReport | null): string {
  const lines: string[] = [];
  lines.push(`# DB Routing Oracle Report`);
  lines.push('');
  lines.push(
    `- **Generated**: ${report.generatedAt}`,
    `- **Query departure**: ${report.queryTime}`,
    `- **Scope**: ${report.regionalOnly ? 'Regional / D-Ticket only' : 'All transit modes'}`,
  );
  lines.push('');
  lines.push(
    '| Route | DB Fastest | Ours Fastest | Delta | DB Transfers | Ours Transfers | Matched | DB Min Price | Flags |',
  );
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---|');

  for (const r of report.routes) {
    const m = r.metrics;
    const delta =
      m.fastestDeltaMin === null
        ? '—'
        : m.fastestDeltaMin > 0
          ? `+${m.fastestDeltaMin}m`
          : `${m.fastestDeltaMin}m`;
    const price = m.dbMinPriceEur !== null ? `€${m.dbMinPriceEur.toFixed(2)}` : '—';
    const flags = m.flags.length ? m.flags.join(', ') : 'OK';
    lines.push(
      `| ${r.route.from} → ${r.route.to} | ${fmtDur(m.dbFastestMin)} | ${fmtDur(m.oursFastestMin)} | ${delta} | ${m.dbMinTransfers ?? '—'} | ${m.oursMinTransfers ?? '—'} | ${m.matchedDbConnections}/${m.dbConnectionCount} | ${price} | ${flags} |`,
    );
  }

  if (previous) {
    const diff = formatDiffSection(previous, report);
    if (diff) lines.push(diff);
  }

  for (const r of report.routes) {
    lines.push('');
    lines.push(`## ${r.route.from} → ${r.route.to}`);
    lines.push(
      `- **DB stations**: \`${r.db.from?.name ?? 'NONE'}\` → \`${r.db.to?.name ?? 'NONE'}\``,
    );
    lines.push(
      `- **Our stations**: \`${r.ours.from?.name ?? 'NONE'}\` (${r.ours.from?.kind ?? '?'}) → \`${r.ours.to?.name ?? 'NONE'}\` (${r.ours.to?.kind ?? '?'}) — offset ${r.metrics.fromDistanceKm ?? '?'} km / ${r.metrics.toDistanceKm ?? '?'} km`,
    );
    if (r.db.from && r.db.to) {
      const hash = new URLSearchParams({
        sts: 'true',
        so: r.db.from.name,
        zo: r.db.to.name,
        soid: r.db.from.id,
        zoid: r.db.to.id,
        sot: 'ST',
        zot: 'ST',
        hd: formatBerlinLocalIso(r.queryTime),
        hza: 'D',
        kl: '2',
        r: '13:16:KLASSENLOS:1',
        dlt: 'false',
        dltv: 'false',
      });
      if (r.regionalOnly) hash.set('vm', '03,04,05,06,07,08,09');
      lines.push(
        `- **DB booking link**: [Open on bahn.de](https://www.bahn.de/buchung/fahrplan/suche#${hash.toString()})`,
      );
    }
    if (r.db.error) lines.push(`- **DB error**: ${r.db.error}`);
    if (r.ours.error) lines.push(`- **App error**: ${r.ours.error}`);

    lines.push('');
    lines.push('### Deutsche Bahn (Oracle)');
    for (const c of r.db.connections.slice(0, 6)) {
      const priceStr = c.price
        ? ` · ${c.price.partial ? 'partial ' : ''}€${c.price.amount.toFixed(2)}`
        : '';
      lines.push(
        `- **${fmtTime(c.departure)}–${fmtTime(c.arrival)}** (${fmtDur(c.durationMin)}, ${c.transfers} chg${priceStr}): ${fmtLegs(c.legs, 'db')}`,
      );
    }

    lines.push('');
    lines.push('### OpenRailTransitmap (Current)');
    for (const c of r.ours.connections.slice(0, 6)) {
      lines.push(
        `- **${fmtTime(c.departure)}–${fmtTime(c.arrival)}** (${fmtDur(c.durationMin)}, ${c.transfers} chg): ${fmtLegs(c.legs, 'app')}`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function nextWeekdayMorningIso(): string {
  const now = new Date();
  const d = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T09:00:00+01:00`;
}

export function parseCliArgs(argv: string[]): {
  routes: RouteSpec[];
  time: string;
  regionalOnly: boolean;
  outJson: string | null;
  outMd: string | null;
  comparePath: string | null;
} {
  const customRoutes: RouteSpec[] = [];
  let suite: 'default' | 'stress' | 'germany' | 'all' = 'default';
  let time = nextWeekdayMorningIso();
  let regionalOnly = false;
  let outJson: string | null = null;
  let outMd: string | null = null;
  let comparePath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--route' && argv[i + 1]) {
      const spec = argv[++i];
      const parts = spec.split(/->|→/).map((s) => s.trim());
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error(`Invalid --route "${spec}". Expected "Origin -> Destination".`);
      }
      customRoutes.push({ from: parts[0], to: parts[1] });
    } else if (arg === '--suite' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'default' || val === 'stress' || val === 'germany' || val === 'all') suite = val;
      else throw new Error(`Invalid --suite "${val}". Expected default, stress, germany, or all.`);
    } else if (arg === '--time' && argv[i + 1]) {
      time = argv[++i];
    } else if (arg === '--regional-only') {
      regionalOnly = true;
    } else if (arg === '--out' && argv[i + 1]) {
      outJson = argv[++i];
    } else if (arg === '--md' && argv[i + 1]) {
      outMd = argv[++i];
    } else if (arg === '--compare' && argv[i + 1]) {
      comparePath = argv[++i];
    }
  }

  const suiteRoutes =
    suite === 'all'
      ? [...DEFAULT_ROUTES, ...STRESS_ROUTES, ...GERMANY_ROUTES]
      : suite === 'stress'
        ? STRESS_ROUTES
        : suite === 'germany'
          ? GERMANY_ROUTES
          : DEFAULT_ROUTES;

  return {
    routes: customRoutes.length ? customRoutes : suiteRoutes,
    time,
    regionalOnly,
    outJson,
    outMd,
    comparePath,
  };
}

async function main(): Promise<void> {
  installTransitousUserAgent();
  const opts = parseCliArgs(process.argv.slice(2));
  const ac = new AbortController();
  const results: RouteComparison[] = [];

  for (const route of opts.routes) {
    const comparison = await runRouteComparison(route, opts.time, opts.regionalOnly, ac.signal);
    results.push(comparison);
    await new Promise((r) => setTimeout(r, 400));
  }

  const report: OracleReport = {
    generatedAt: new Date().toISOString(),
    queryTime: opts.time,
    regionalOnly: opts.regionalOnly,
    routes: results,
  };

  let previous: OracleReport | null = null;
  if (opts.comparePath) {
    previous = JSON.parse(readFileSync(opts.comparePath, 'utf8')) as OracleReport;
  }

  const md = formatMarkdownReport(report, previous);
  process.stdout.write(md);

  if (opts.outJson) {
    mkdirSync(dirname(opts.outJson), { recursive: true });
    writeFileSync(opts.outJson, JSON.stringify(report, null, 2));
  }
  if (opts.outMd) {
    mkdirSync(dirname(opts.outMd), { recursive: true });
    writeFileSync(opts.outMd, md);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

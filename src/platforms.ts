/**
 * Platforms Transitous does not have. The German feeds give none for regional
 * trains, but Deutsche Bahn's station timetables (IRIS) do. A platform is filled
 * only where station, line, planned minute and a stop on the way all agree: a
 * missing platform is better than a wrong one.
 */

import { requestDbTimetable, type Departure } from './live.ts';
import { badgeOf, type Itinerary, type Leg, type LegPlace } from './routing.ts';

const RAIL_MODES = new Set([
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'NIGHT_RAIL',
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
  'SUBURBAN',
  'METRO',
  'RAIL',
]);

/** Two sources' spellings of one station, reduced to what they share. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/hauptbahnhof/g, 'hbf')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(^|[^\p{L}])(?:bahnhof|bf|zob)(?![\p{L}])/gu, '$1 ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** The words of a name, for a feed that adds a street or square to the town. */
function words(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .split(/[\s,/]+/)
    .filter(Boolean)
    .join(' ');
}

/** `Frankfurt(Oder)` is not `Frankfurt (Main)`; a name without either may be both. */
function qualifiersAgree(a: string, b: string): boolean {
  const qualifier = (s: string) => /\(([^)]*)\)/.exec(s.toLowerCase())?.[1];
  const [x, y] = [qualifier(a), qualifier(b)];
  return !x || !y || x === y;
}

/** Whether a stop on DB's path is the stop a feed calls `name`. */
function sameStop(stop: string, name: string): boolean {
  if (!qualifiersAgree(stop, name)) return false;
  if (nameKey(stop) === nameKey(name)) return true;
  // Only for a name that says it is a station somewhere in that town, as
  // `Vechelde Marktplatz/Bahnhof` does and `Frankfurt Flughafen` does not.
  const local = /(?:^|[^\p{L}])(?:bahnhof|bf|zob)(?![\p{L}])/iu.test(name);
  return local && words(name).startsWith(`${words(stop)} `);
}

/** `sz` for `salzgitter`: the same first letter, the rest in order. */
function abbreviates(short: string, long: string): boolean {
  let at = 0;
  return short[0] === long[0] && [...short].every((c) => (at = long.indexOf(c, at) + 1) > 0);
}

/**
 * A terminus DB spells out and the feed abbreviates, `SZ-Lebenstedt` for
 * `Salzgitter-Lebenstedt`: the same last word, after a first one that fits.
 */
function sameTerminus(stop: string, name: string): boolean {
  const parts = (s: string) =>
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !/^(?:bahnhof|bf|zob|hbf)$/.test(w));
  const [a, b] = [parts(stop), parts(name)];
  if (a.length < 2 || b.length < 2 || a.at(-1) !== b.at(-1)) return false;
  return abbreviates(a[0], b[0]) || abbreviates(b[0], a[0]);
}

/** The ways DB may spell the station a feed calls `name`. */
export function dbStationNames(name: string): string[] {
  const plain = name
    .replace(/hauptbahnhof/gi, 'Hbf')
    .replace(/[,/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:\s+(?:Bahnhof|Bf|ZOB))+$/i, '');
  return [...new Set([plain, plain.replace(/ \(/g, '(').replace(/\) /g, ')')])];
}

function attribute(tag: string, name: string): string | null {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1].replace(/&amp;/g, '&') ?? null;
}

function stops(xml: string): { id: string; body: string }[] {
  return [...xml.matchAll(/<s id="([^"]+)"[^>]*>([\s\S]*?)<\/s>/g)].map((m) => ({
    id: m[1],
    body: m[2],
  }));
}

/** `YYMMDDHHmm` on a German clock, which is how DB writes a time. */
export function dbTime(at: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return ['year', 'month', 'day', 'hour', 'minute'].map(part).join('');
}

type Side = 'ar' | 'dp';

/** The one planned platform a station timetable gives this train, if any. */
export function findPlatform(
  xml: string,
  side: Side,
  train: { line: string; time: string; towards: string[] },
): { id: string; platform: string } | null {
  const squash = (s: string) => s.replace(/\s+/g, '').toUpperCase();
  const line = squash(train.line);
  const found = stops(xml).flatMap(({ id, body }) => {
    const label = /<tl\b[^>]*>/.exec(body)?.[0] ?? '';
    const event = new RegExp(`<${side}\\b[^>]*>`).exec(body)?.[0];
    if (!event || attribute(event, 'pt') !== train.time) return [];
    const category = attribute(label, 'c') ?? '';
    const own = attribute(event, 'l');
    const names = [own, own && category + own, category + (attribute(label, 'n') ?? ''), category];
    if (!names.some((n) => n && squash(n) === line)) return [];
    const path = attribute(event, 'ppth')?.split('|') ?? [];
    const terminus = path.at(side === 'dp' ? -1 : 0) ?? '';
    const bound = train.towards.some(
      (name) => sameTerminus(terminus, name) || path.some((stop) => sameStop(stop, name)),
    );
    if (!bound) return [];
    const platform = attribute(event, 'pp');
    return platform ? [{ id, platform }] : [];
  });
  return found.length && found.every((f) => f.platform === found[0].platform) ? found[0] : null;
}

/** The platform a train has been moved to, from a station's change list. */
export function findChange(xml: string, side: Side, id: string): string | null {
  const stop = stops(xml).find((s) => s.id === id);
  const event = stop && new RegExp(`<${side}\\b[^>]*>`).exec(stop.body)?.[0];
  return event ? attribute(event, 'cp') : null;
}

/** How long a change list is trusted before it is asked for again. */
const CHANGES_MS = 60_000;
/** DB publishes less than a day of timetable. Beyond this, a miss is expected. */
const PUBLISHED_MS = 12 * 3600_000;
const DAY_MS = 24 * 3600_000;
const cache = new Map<string, { at: number; failed: boolean; body: Promise<string> }>();

/** A failure is remembered as long, so an unpublished hour is not asked for on repeat. */
function load(path: string, maxAge = Infinity): Promise<string> {
  const held = cache.get(path);
  if (held && Date.now() - held.at < (held.failed ? CHANGES_MS : maxAge)) return held.body;
  // Its own deadline, not a search's: the next search may want the same answer.
  const body = requestDbTimetable(path, AbortSignal.timeout(8000));
  const entry = { at: Date.now(), failed: false, body };
  cache.set(path, entry);
  body.catch(() => {
    entry.failed = true;
  });
  return body;
}

export interface Station {
  name: string;
  lon: number;
  lat: number;
}

/** The station numbers the map's own data has near a point, nearest first. */
type NearbyNumbers = (lon: number, lat: number) => Promise<string[]>;
let nearby: NearbyNumbers = () => Promise.resolve([]);

export function setStationNumbers(lookup: NearbyNumbers): void {
  nearby = lookup;
}

/** A station this close is the same place, whatever either source calls it. */
const SAME_STATION_METRES = 600;

/** The DB numbers of the stations in `stations` that lie at this point. */
export function numbersNear(
  stations: readonly { at: [number, number]; uicRef: string }[],
  lon: number,
  lat: number,
): string[] {
  const east = 111_320 * Math.cos((lat * Math.PI) / 180);
  return stations
    .filter((s) => /^8\d{6}$/.test(s.uicRef))
    .map((s) => ({
      eva: s.uicRef,
      metres: Math.hypot((s.at[0] - lon) * east, (s.at[1] - lat) * 111_320),
    }))
    .filter((s) => s.metres <= SAME_STATION_METRES)
    .sort((a, b) => a.metres - b.metres)
    .slice(0, 3)
    .map((s) => s.eva);
}

async function namedNumber(name: string): Promise<string | null> {
  for (const candidate of dbStationNames(name)) {
    const xml = await load(`/station/${encodeURIComponent(candidate)}`);
    for (const [tag] of xml.matchAll(/<station\b[^>]*>/g)) {
      if (nameKey(attribute(tag, 'name') ?? '') === nameKey(candidate)) {
        return attribute(tag, 'eva');
      }
    }
  }
  return null;
}

/** By position first; the name catches what the map's data has no number for. */
async function* numbers(station: Station): AsyncGenerator<string> {
  const near = await nearby(station.lon, station.lat).catch((): string[] => []);
  yield* near;
  const named = await namedNumber(station.name);
  if (named && !near.includes(named)) yield named;
}

/**
 * The same clock time on the days around now, where to read a train's usual
 * platform when its own day is not out yet: the next occurrence, then the one
 * before, since DB keeps some hours of the past but less than a day ahead.
 */
export function usualTimes(time: string, now: Date): [string, string] {
  const on = (offset: number) =>
    dbTime(new Date(+now + offset * DAY_MS)).slice(0, 6) + time.slice(6);
  return on(0) >= dbTime(now) ? [on(0), on(-1)] : [on(1), on(0)];
}

export interface Platform {
  track: string;
  scheduledTrack: string | null;
  /** Read from another day's timetable: likely, not announced. */
  usual: boolean;
}

async function platformAt(
  eva: string,
  side: Side,
  train: { line: string; time: string; towards: string[] },
): Promise<{ id: string; platform: string } | null> {
  const xml = await load(`/plan/${eva}/${train.time.slice(0, 6)}/${train.time.slice(6, 8)}`);
  return findPlatform(xml, side, train);
}

/** The platform of one train at one station, or null if DB cannot say. */
export async function lookUpPlatform(
  station: Station,
  side: Side,
  train: { line: string; at: Date; towards: string[] },
): Promise<Platform | null> {
  const time = dbTime(train.at);
  for await (const eva of numbers(station)) {
    const wanted = { ...train, time };
    let found;
    try {
      found = await platformAt(eva, side, wanted);
    } catch {
      if (+train.at - Date.now() < PUBLISHED_MS) continue;
      for (const other of usualTimes(time, new Date())) {
        const usual = await platformAt(eva, side, { ...train, time: other }).catch(() => null);
        if (usual) return { track: usual.platform, scheduledTrack: null, usual: true };
      }
      continue;
    }
    if (!found) continue;
    // Without the change list the train may have been moved, and a platform
    // that might be wrong is worse than none.
    const changes = await load(`/fchg/${eva}`, CHANGES_MS);
    return {
      track: findChange(changes, side, found.id) ?? found.platform,
      scheduledTrack: found.platform,
      usual: false,
    };
  }
  return null;
}

async function fillPlace(leg: Leg, side: Side): Promise<boolean> {
  const place: LegPlace = side === 'dp' ? leg.from : leg.to;
  if (place.track || !place.scheduled || !place.stopId?.startsWith('de-')) return false;
  const found = await lookUpPlatform(place, side, {
    line: leg.line,
    at: place.scheduled,
    // The headsign is where a departure is bound, however its last stop is spelled.
    towards: side === 'dp' ? [leg.to.name, leg.headsign] : [leg.from.name],
  });
  if (!found) return false;
  place.track = found.track;
  place.scheduledTrack = found.scheduledTrack;
  place.trackUsual = found.usual;
  place.trackLookedUp = true;
  return true;
}

/**
 * Fills in the missing platforms of these journeys' trains, in place. Resolves
 * to whether any was found; a station DB cannot answer for is left as it was.
 */
export async function fillPlatforms(itineraries: Itinerary[]): Promise<boolean> {
  const places = itineraries
    .flatMap((itinerary) => itinerary.legs)
    .filter((leg) => RAIL_MODES.has(leg.mode))
    .flatMap((leg) => [fillPlace(leg, 'dp'), fillPlace(leg, 'ar')]);
  const results = await Promise.allSettled(places);
  return results.some((r) => r.status === 'fulfilled' && r.value);
}

/** The same for a station's departure board. */
export async function fillDeparturePlatforms(
  departures: Departure[],
  station: Station,
): Promise<boolean> {
  const results = await Promise.allSettled(
    departures.map(async (d) => {
      const street = d.lineModes.includes('tram') || d.lineModes.includes('subway');
      if (d.track || !d.scheduled || street) return false;
      const found = await lookUpPlatform(station, 'dp', {
        // The board keeps the trip number, `RE70 (95836)`, that DB files apart.
        line: badgeOf(d.line),
        at: d.scheduled,
        towards: [d.headsign],
      });
      if (!found) return false;
      d.track = found.track;
      d.trackUsual = found.usual;
      return true;
    }),
  );
  return results.some((r) => r.status === 'fulfilled' && r.value);
}

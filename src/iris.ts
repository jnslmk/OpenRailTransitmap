/**
 * Deutsche Bahn's station timetables (IRIS), read and matched to a train that
 * another source named. For each station there is a plan by the hour and a list
 * of everything that has changed since; joined, they say when and where a train
 * really stops. `db-live.ts` puts the answers over what Transitous said.
 *
 * What is matched here overrides data that may be right, so a doubtful match is
 * no match: see `matchTrain`.
 */

import { requestDbTimetable } from './live.ts';

export type Side = 'ar' | 'dp';

/** A train's arrival at a station, or its departure. Times are DB's `YYMMDDHHmm`. */
export interface StationEvent {
  planned: string | null;
  /** The time now expected; null where DB has not said, which is not "on time". */
  expected: string | null;
  plannedPlatform: string | null;
  platform: string | null;
  cancelled: boolean;
  /** DB has said whether it runs, and is not merely repeating the timetable. */
  live: boolean;
  /** Not for passengers, such as a train running on to its sidings. */
  hidden: boolean;
  line: string | null;
  /** The stops still to come, or those behind it, as planned. */
  path: string[];
  /** The last stop of `path` as it is now: where a departure is bound. */
  terminus: string | null;
  /** The latest delay reason, as a message code. */
  reason: string | null;
  /** What is wrong with the train itself, as message codes. */
  quality: string[];
}

export interface StationTrain {
  id: string;
  category: string;
  /** DB's code for who runs it. */
  owner: string;
  /** DB's class of train: `F` for long distance. */
  flag: string;
  /** It is in the timetable, and not only in the changes to it. */
  planned: boolean;
  /** Its number, and those of the trains it stands in for. */
  numbers: string[];
  ar: StationEvent | null;
  dp: StationEvent | null;
  /** Categories of the disruptions named for it, such as `POLIZEIEINSATZ`. */
  disruptions: { category: string; from: string; to: string }[];
}

// --- names -------------------------------------------------------------------

/** Two sources' spellings of one station, reduced to what they share. */
export function nameKey(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/hauptbahnhof/g, 'hbf')
      .replace(/stra(?:ß|ss)e/g, 'str')
      .replace(/\([^)]*\)| am main(?![\p{L}])/gu, ' ')
      // `D-Benrath S`, `Köln Worringen S-Bahn`, `Hauptbahnhof tief`: which part of it.
      .replace(/(?:\s+(?:s|s-bahn|tief))+\s*$/, '')
      .replace(/(\p{L})bahnhof(?![\p{L}])/gu, '$1bf')
      .replace(/(^|[^\p{L}])(?:bahnhof|bf|zob)(?![\p{L}])/gu, '$1 ')
      .replace(/[^\p{L}\p{N}]/gu, '')
  );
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

/**
 * `Frankfurt(Oder)` is not `Frankfurt (Main)`, which DB also shortens to `(M)`;
 * a name without either may be both.
 */
function qualifiersAgree(a: string, b: string): boolean {
  const qualifier = (s: string) => /\((?!tief\))([^)]*)\)/.exec(s.toLowerCase())?.[1];
  const [x, y] = [qualifier(a), qualifier(b)];
  return !x || !y || x.startsWith(y) || y.startsWith(x);
}

/** Whether a stop on DB's path is the stop a feed calls `name`. */
function sameStop(stop: string, name: string): boolean {
  if (!qualifiersAgree(stop, name)) return false;
  if (nameKey(stop) === nameKey(name)) return true;
  // `Marienplatz` for a feed of one city, `München Marienplatz` for DB.
  if (words(name).length > 3 && words(stop).endsWith(` ${words(name)}`)) return true;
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
    .replace(/(?:\s+(?:Bahnhof|Bf\.?|ZOB|tief))+$/i, '');
  const close = plain.replace(/ \(/g, '(').replace(/\) /g, ')');
  return [...new Set([plain, close, close.replace('(Main)', '(M)')])];
}

/**
 * The track of a platform, and the part of it. Sources write one platform as
 * `Gl.14`, `14` or `14 D-F`, so the part only counts where both name one.
 */
function platformParts(platform: string): { track: string; part: string } {
  const plain = platform.replace(/^\s*(?:gleis|gl|bstg|pl)\.?\s*(?=\d)/i, '').trim();
  const flat = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  // A small letter is a track of its own, `3 a`; a capital is a section, `3 A-C`.
  const split = /^0*(\d+)\s*([a-z](?!\p{L}))?(.*)$/u.exec(plain);
  if (!split) return { track: flat(plain), part: '' };
  return { track: split[1] + (split[2] ?? ''), part: flat(split[3]) };
}

/** The same track, whichever part of it. */
export function sameTrack(a: string, b: string): boolean {
  return platformParts(a).track === platformParts(b).track;
}

/** Whether a rider sent to `a` would stand in the wrong place for `b`. */
export function platformMoved(a: string, b: string): boolean {
  const [x, y] = [platformParts(a), platformParts(b)];
  return x.track !== y.track || (!!x.part && !!y.part && x.part !== y.part);
}

// --- times -------------------------------------------------------------------

const GERMAN_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  year: '2-digit',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** `YYMMDDHHmm` on a German clock, which is how DB writes a time. */
export function dbTime(at: Date): string {
  const parts = GERMAN_CLOCK.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return ['year', 'month', 'day', 'hour', 'minute'].map(part).join('');
}

/**
 * The instant DB means by `time`. In the hour a German clock shows twice, the
 * one closer to `near`; null for a time no clock shows.
 */
export function dbInstant(time: string, near: Date): Date | null {
  if (!/^\d{10}$/.test(time)) return null;
  const [yy, mm, dd, hh, min] = time.match(/\d\d/g)!.map(Number);
  const instants = [1, 2]
    .map((offset) => new Date(Date.UTC(2000 + yy, mm - 1, dd, hh - offset, min)))
    .filter((at) => dbTime(at) === time);
  const distance = (at: Date) => Math.abs(+at - +near);
  return instants.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

// --- the feed ----------------------------------------------------------------

type Attributes = Record<string, string>;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function attributes(tag: string): Attributes {
  const found: Attributes = {};
  for (const [, name, value] of tag.matchAll(/([\w-]+)=(?:"([^"]*)"|'[^']*')/g)) {
    if (value !== undefined)
      found[name] = value.replace(
        /&(amp|lt|gt|quot|apos);/g,
        (_, entity: string) => ENTITIES[entity],
      );
  }
  return found;
}

const messages = (xml: string) => [...xml.matchAll(/<m\b[^>]*>/g)].map(([tag]) => attributes(tag));

interface RawEvent {
  at: Attributes;
  messages: Attributes[];
}

/** What DB's id of a train at a stop says: the run, and when it sets off. */
export function runOf(id: string): { run: string; start: string } | null {
  const parts = /^(.+-(\d{10}))-\d+$/.exec(id);
  return parts && { run: parts[1], start: parts[2] };
}

/** One train in a plan or a change list; a change names only what is different. */
export interface RawTrain {
  id: string;
  label: Attributes | null;
  numbers: string[];
  events: Partial<Record<Side, RawEvent>>;
  messages: Attributes[];
}

export function readTrains(xml: string): RawTrain[] {
  return [...xml.matchAll(/<s\b([^>]*\sid="[^>]*[^/>])>([\s\S]*?)<\/s>/g)].map(
    ([, tag, content]) => {
      // The trains this one replaces have a label of their own, inside `ref`.
      const replaced = /<ref\b[^>]*>([\s\S]*?)<\/ref>/.exec(content)?.[1] ?? '';
      let rest = content.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/g, '');
      const events: RawTrain['events'] = {};
      rest = rest.replace(
        /<(ar|dp)\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/\1>)/g,
        (_, side: Side, at: string, body: string | undefined) => {
          events[side] = { at: attributes(at), messages: messages(body ?? '') };
          return '';
        },
      );
      const labels = (part: string) =>
        [...part.matchAll(/<tl\b[^>]*>/g)].map(([label]) => attributes(label));
      const label = labels(rest)[0] ?? null;
      return {
        id: attributes(tag).id,
        label,
        numbers: [label, ...labels(replaced)].flatMap((l) => (l?.n ? [l.n] : [])),
        events,
        messages: messages(rest),
      };
    },
  );
}

/** The latest word on each message, without those taken back. */
function standing(all: Attributes[]): Attributes[] {
  const sent = (m: Attributes) => m['ts-tts'] ?? m.ts ?? '';
  const latest = new Map<string, Attributes>();
  for (const m of [...all].sort((a, b) => sent(a).localeCompare(sent(b)))) {
    latest.delete(m.id);
    latest.set(m.id, m);
  }
  return [...latest.values()].filter((m) => m.del !== '1');
}

/** The notes an all-clear takes back. */
const SUPERSEDES: Record<string, string[]> = {
  '88': '70 71 72 77 78 79 82 83 85 90 91 92 93 94 95 96 97 98'.split(' '),
  '89': ['86', '87'],
};

function qualityOf(standingMessages: Attributes[]): string[] {
  let codes: string[] = [];
  for (const { t, c } of standingMessages) {
    // Some notes on the train arrive as `f`, which otherwise counts updates.
    if ((t !== 'q' && t !== 'f') || !c || Number(c) < 70 || Number(c) > 98) continue;
    codes = codes.filter((held) => held !== c && !SUPERSEDES[c]?.includes(held));
    if (!SUPERSEDES[c]) codes.push(c);
  }
  return codes;
}

/**
 * A change on top of the plan. An empty value, as in `cp=""`, changes nothing.
 * But an empty way there or onward, without a cancellation, is a train that now
 * begins or ends here: DB still gives it an event on the side that is no more.
 */
function joinEvent(plan?: RawEvent, change?: RawEvent): StationEvent | null {
  if (!plan && !change) return null;
  const now = change?.at ?? {};
  if (now.cpth === '' && now.cs !== 'c') return null;
  const value = (name: string) => now[name] || plan?.at[name] || null;
  const notes = standing(change?.messages ?? []);
  const path = value('ppth')?.split('|') ?? [];
  const current = now.cpth?.split('|').filter(Boolean) ?? [];
  return {
    planned: value('pt'),
    expected: now.ct || null,
    plannedPlatform: value('pp'),
    platform: now.cp || value('pp'),
    cancelled: now.cs === 'c',
    live: !!(now.ct || now.cs),
    hidden: value('hi') === '1',
    line: value('l'),
    path,
    terminus: (current.length ? current : path).at(-1) ?? null,
    reason: notes.filter((m) => m.t === 'd' && m.c).at(-1)?.c ?? null,
    quality: qualityOf(notes),
  };
}

/** A station's plan with its changes. A train only in the changes was added. */
export function joinTrains(plan: RawTrain[], changes: Map<string, RawTrain>): StationTrain[] {
  const planned = new Set(plan.map((train) => train.id));
  const added = [...changes.values()].filter((train) => train.label && !planned.has(train.id));
  return [...plan, ...added].map((train) => {
    const change = changes.get(train.id);
    const base = change === train ? undefined : train;
    const ar = joinEvent(base?.events.ar, change?.events.ar);
    const dp = joinEvent(base?.events.dp, change?.events.dp);
    // It cannot leave before it is here, also where DB only says when it comes.
    const comes = !ar?.cancelled && ar?.expected;
    if (dp && !dp.cancelled && !dp.expected && comes && comes > (dp.planned ?? '')) {
      dp.expected = comes;
      dp.live = true;
    }
    return {
      id: train.id,
      category: train.label?.c ?? '',
      owner: train.label?.o ?? '',
      flag: train.label?.f ?? '',
      planned: planned.has(train.id),
      numbers: [...new Set([...train.numbers, ...(change?.numbers ?? [])])],
      ar,
      dp,
      disruptions: standing(change?.messages ?? []).flatMap((m) =>
        m.t === 'h' && m.cat ? [{ category: m.cat, from: m.from ?? '', to: m.to ?? '' }] : [],
      ),
    };
  });
}

// --- matching ----------------------------------------------------------------

export interface WantedTrain {
  line: string;
  /** Its train number without leading zeros, or null where the feed gives none. */
  number: string | null | undefined;
  /** The planned time, as `dbTime` writes it. */
  time: string;
  /** Stops it should call at beyond this one, or before it for an arrival. */
  towards: string[];
}

const squash = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/** What a rider calls a train: `RE60`, `ICE 586`. */
export function lineName(train: StationTrain, event: StationEvent): string {
  const own = event.line;
  if (own && !/^\d/.test(own)) return own;
  return `${train.category} ${own ?? train.numbers[0] ?? ''}`.trim();
}

function sameLine(train: StationTrain, event: StationEvent, line: string): boolean {
  const { category } = train;
  const names = [event.line, event.line && category + event.line, category + train.numbers[0]];
  return [...names, category].some((name) => name && squash(name) === squash(line));
}

function sameWay(event: StationEvent, side: Side, towards: string[]): boolean {
  const end = event.path.at(side === 'dp' ? -1 : 0) ?? '';
  return towards.some(
    (name) => sameTerminus(end, name) || event.path.some((stop) => sameStop(stop, name)),
  );
}

/** A bus in a train's place has its number too, but not its platform. */
export const isTrain = (train: StationTrain) => !/^bus$/i.test(train.category);

/** Trains of this line at this minute that go the same way, whatever their number. */
function lineMatches(trains: StationTrain[], side: Side, want: WantedTrain): StationTrain[] {
  return trains.filter((train) => {
    const event = train[side];
    return (
      !!event &&
      isTrain(train) &&
      event.planned === want.time &&
      sameLine(train, event, want.line) &&
      sameWay(event, side, want.towards)
    );
  });
}

/** Whether `train` runs in place of the one with this number, which DB notes on it. */
export const standsInFor = (train: StationTrain, number: string | null | undefined): boolean =>
  !!number && train.numbers.indexOf(number) > 0;

/**
 * The one meant by a number DB has several times over: a train taken out of
 * service is kept, cancelled, beside the one that runs in its place. That one is
 * what a rider can board, so the cancelled one only counts if neither runs.
 */
function trainMeant(found: StationTrain[], side: Side, number: string): StationTrain | null {
  if (found.length < 2) return found[0] ?? null;
  const running = found.filter((train) => !train[side]!.cancelled);
  const meant = running.length ? running : found.filter((train) => !standsInFor(train, number));
  if (meant.length !== 1) return null;
  return running.length && !standsInFor(meant[0], number) ? null : meant[0];
}

/** Sources can plan one train some minutes apart. The most seen was five. */
const PLANS_APART = 5;

/** Minutes between two of DB's times. */
function minutesApart(a: string, b: string): number {
  const minute = (time: string) => {
    const [yy, mm, dd, hh, min] = (time.match(/\d\d/g) ?? []).map(Number);
    return Date.UTC(2000 + yy, mm - 1, dd, hh, min) / 60_000;
  };
  return Math.abs(minute(a) - minute(b));
}

/**
 * The one train at a station that is the one wanted, or null if there is doubt.
 *
 * A train number settles it, at the planned minute and with the line or the way
 * agreeing: two portions of a split train share all but the number. If DB plans
 * no such train at that minute, one planned a few minutes off is taken, but only
 * with the line and the way both agreeing and no other train of that number.
 * Where the feed's number is not one DB has there, the train is not guessed from
 * its line, since the train found would be another one. Only a feed without
 * numbers is matched by line and way, and only if a single train fits.
 */
export function matchTrain(
  trains: StationTrain[],
  side: Side,
  want: WantedTrain,
): StationTrain | null {
  const { number } = want;
  if (!number) {
    const found = lineMatches(trains, side, want);
    return found.length === 1 ? found[0] : null;
  }
  const numbered = trains.filter(
    (train) => train[side] && isTrain(train) && train.numbers.includes(number),
  );
  const line = (train: StationTrain) => sameLine(train, train[side]!, want.line);
  const way = (train: StationTrain) => sameWay(train[side]!, side, want.towards);
  const onTime = numbered.filter((train) => train[side]!.planned === want.time);
  if (onTime.length)
    return trainMeant(
      onTime.filter((train) => line(train) || way(train)),
      side,
      number,
    );
  const near = trainMeant(numbered, side, number);
  const planned = near?.[side]?.planned;
  return near &&
    planned &&
    minutesApart(planned, want.time) <= PLANS_APART &&
    line(near) &&
    way(near)
    ? near
    : null;
}

/** The platform trains of this line use at this minute, if they all use one. */
export function usualPlatform(
  trains: StationTrain[],
  side: Side,
  want: WantedTrain,
): string | null {
  const platforms = lineMatches(trains, side, want).map((t) => t[side]?.plannedPlatform ?? null);
  return platforms.length && platforms.every((p) => p === platforms[0]) ? platforms[0] : null;
}

// --- loading -----------------------------------------------------------------

/** How long a change list is trusted before it is asked for again. */
const CHANGES_MS = 60_000;
/** DB publishes less than a day of timetable. Beyond this, a miss is expected. */
export const PUBLISHED_MS = 12 * HOUR_MS;
/** A session of station hopping should not hold every timetable it saw. */
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; failed: boolean; value: Promise<unknown> }>();

/** A failure is remembered as long, so an unpublished hour is not asked for on repeat. */
function load<T>(path: string, read: (xml: string) => T, maxAge = Infinity): Promise<T> {
  const held = cache.get(path);
  if (held && Date.now() - held.at < (held.failed ? CHANGES_MS : maxAge))
    return held.value as Promise<T>;
  // No signal of the caller's: the next search may want the same answer.
  const value = requestDbTimetable(path).then(read);
  const entry = { at: Date.now(), failed: false, value };
  cache.delete(path);
  cache.set(path, entry);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  value.catch(() => {
    entry.failed = true;
  });
  return value;
}

const byId = (xml: string) => new Map(readTrains(xml).map((train) => [train.id, train]));

/** The trains planned at a station in one hour, `YYMMDDHH`, as they are now. */
export async function trainsIn(eva: string, hour: string): Promise<StationTrain[]> {
  const [plan, changes] = await Promise.all([
    load(`/plan/${eva}/${hour.slice(0, 6)}/${hour.slice(6, 8)}`, readTrains),
    // Without the changes a train may have been moved or cancelled, and what
    // might be wrong is worse than what the other source has.
    load(`/fchg/${eva}`, byId, CHANGES_MS),
  ]);
  return joinTrains(plan, changes);
}

export interface Station {
  name: string;
  lon: number;
  lat: number;
}

/** What the map calls a station, and the number it has for it. */
export interface NumberedStation {
  eva: string;
  name: string;
}

/** The numbered stations the map's own data has near a point, nearest first. */
type NearbyStations = (lon: number, lat: number) => Promise<NumberedStation[]>;
let nearby: NearbyStations = () => Promise.resolve([]);
let ambiguous: (station: Station) => Promise<boolean> = () => Promise.resolve(false);

export function setNearbyStations(lookup: NearbyStations, shared = ambiguous): void {
  nearby = lookup;
  ambiguous = shared;
}

/** A station this close is the same place, whatever either source calls it. */
const SAME_STATION_METRES = 600;

/** DB's numbers for stations in Germany; it knows some abroad, under 81, 85, 87… */
const GERMAN = /^80\d{5}$/;

/** The stations in `stations` that have a DB number and lie at this point. */
export function stationsNear(
  stations: readonly { at: [number, number]; uicRef: string; name: string }[],
  lon: number,
  lat: number,
): NumberedStation[] {
  const east = 111_320 * Math.cos((lat * Math.PI) / 180);
  return stations
    .filter((s) => GERMAN.test(s.uicRef))
    .map((s) => ({
      eva: s.uicRef,
      name: s.name,
      metres: Math.hypot((s.at[0] - lon) * east, (s.at[1] - lat) * 111_320),
    }))
    .filter((s) => s.metres <= SAME_STATION_METRES)
    .sort((a, b) => a.metres - b.metres)
    .slice(0, 3)
    .map(({ eva, name }) => ({ eva, name }));
}

/**
 * What the map calls the station at a point. Some feeds write `D-Gerresheim S`
 * for `Düsseldorf-Gerresheim`, which DB's own names cannot be compared with.
 */
export const nameAt = async (lon: number, lat: number): Promise<string | null> =>
  (await nearby(lon, lat).catch((): NumberedStation[] => []))[0]?.name ?? null;

/** The map's nearest numbered station at a point, if any. */
export const stationAt = async (lon: number, lat: number): Promise<NumberedStation | null> =>
  (await nearby(lon, lat).catch((): NumberedStation[] => []))[0] ?? null;

/** `Vaihingen (Enz)` is another town than `Vaihingen`, and DB is asked for all of it. */
const fullName = (name: string) => nameKey(name.replace(/[()]/g, ' '));

type Located = { at: [number, number]; name: string };
const byName = new WeakMap<readonly Located[], Map<string, Located[]>>();

/**
 * Whether another place has this name too, as Stelle in Stuttgart and Stelle
 * near Hamburg do. What DB finds by name may then be the other one: it gives no
 * position. Good enough to look for a train, not to list its departures.
 */
export function nameIsShared(stations: readonly Located[], { name, lon, lat }: Station): boolean {
  let names = byName.get(stations);
  if (!names) {
    names = new Map();
    for (const s of stations) {
      const key = fullName(s.name);
      const same = names.get(key);
      if (same) same.push(s);
      else names.set(key, [s]);
    }
    byName.set(stations, names);
  }
  const east = 111_320 * Math.cos((lat * Math.PI) / 180);
  return !!names
    .get(fullName(name))
    ?.some(({ at }) => Math.hypot((at[0] - lon) * east, (at[1] - lat) * 111_320) > 5000);
}

/** DB files some stations under several numbers, one for each set of platforms. */
const PARTS: Record<string, string[]> = {
  '8000096': ['8098096'], // Stuttgart Hbf (tief)
  '8000105': ['8098105'], // Frankfurt Hbf (tief)
  '8000193': ['8098193'], // Kassel Hbf (tief)
  '8000261': ['8098261', '8098262', '8098263'], // München Hbf Gl.27-36, Gl.5-10, (tief)
  '8002549': ['8098549'], // Hamburg Hbf (S-Bahn)
  '8003368': ['8073368'], // Köln Messe/Deutz Gl.11-12
  '8010205': ['8098205'], // Leipzig Hbf (tief)
  '8011160': ['8098160', '8089021'], // Berlin Hbf (tief), (S-Bahn)
};

/** The stations DB finds by name, or the one it has under a number. */
const askStation = (wanted: string) =>
  load(`/station/${encodeURIComponent(wanted)}`, (xml) =>
    [...xml.matchAll(/<station\b[^>]*>/g)]
      .map(([tag]) => attributes(tag))
      .filter((s) => s.eva && s.name),
  );

/** DB's number for the station it calls `name`, if there is one in Germany. */
export async function namedStation(name: string): Promise<string | null> {
  for (const candidate of dbStationNames(name)) {
    const same = (await askStation(candidate)).find((s) => nameKey(s.name) === nameKey(candidate));
    if (same && GERMAN.test(same.eva)) return same.eva;
  }
  return null;
}

export interface StationNumber {
  eva: string;
  /** Whether it is the station asked for, and not one beside it. */
  own: boolean;
}

/**
 * Whether a place may be in Germany. Its stop id does not say: Transitous has
 * German stations under Austrian and Czech feeds too. The corners of this box
 * reach abroad, where only DB's own number tells.
 */
const maybeGerman = ({ lon, lat }: Station) => lon > 5.8 && lon < 15.1 && lat > 47.2 && lat < 55.1;

/**
 * The DB numbers of the stations at a place: by position first, since names
 * differ, then by name for what the map's data has no number for.
 *
 * The map's numbers cannot be taken as they are. Many are another register's,
 * where the same number is another place: Frankfurt's main station has that of
 * Bad Brambach. One counts only if DB's name for it fits the map's.
 */
export async function* stationsAt(station: Station): AsyncGenerator<StationNumber> {
  if (!maybeGerman(station)) return;
  const seen = new Set<string>();
  function* withParts(eva: string, own: boolean) {
    for (const number of [eva, ...(PARTS[eva] ?? [])]) {
      if (seen.has(number)) continue;
      seen.add(number);
      yield { eva: number, own };
    }
  }
  const asked = nameKey(station.name);
  const near = await nearby(station.lon, station.lat).catch((): NumberedStation[] => []);
  for (const { eva, name } of near) {
    const called = (await askStation(eva).catch(() => []))[0]?.name;
    if (!called) continue;
    // `Harras` is DB's `München Harras`; two unrelated places never fit so.
    const [ours, theirs] = [nameKey(name), nameKey(called)];
    if (!ours || !(ours.includes(theirs) || theirs.includes(ours))) continue;
    yield* withParts(eva, ours === asked || theirs === asked);
  }
  const named = await namedStation(station.name).catch(() => null);
  if (named) yield* withParts(named, !(await ambiguous(station).catch(() => true)));
  // The feed's name may be one only its own region knows, and the map's DB's.
  if (seen.size || !near.length || nameKey(near[0].name) === asked) return;
  const mapped = await namedStation(near[0].name).catch(() => null);
  if (mapped) yield* withParts(mapped, false);
}

/** The trains of several hours at each of a place's stations. */
export async function trainsAt(
  station: Station,
  hours: Iterable<string>,
): Promise<{ own: boolean; trains: StationTrain[] }[]> {
  const wanted = [...hours];
  const stations: StationNumber[] = [];
  for await (const place of stationsAt(station)) stations.push(place);
  return Promise.all(
    stations.map(async ({ eva, own }) => {
      const lists = await Promise.allSettled(wanted.map((hour) => trainsIn(eva, hour)));
      const trains = new Map<string, StationTrain>();
      for (const list of lists)
        if (list.status === 'fulfilled')
          for (const train of list.value) trains.set(train.id, train);
      return { own, trains: [...trains.values()] };
    }),
  );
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

/** What DB says of one stop of a train: how it runs, or only where it usually does. */
export type Sighting =
  | { kind: 'live'; eva: string; train: StationTrain; event: StationEvent }
  | { kind: 'usual'; platform: string };

/** One train at one station, or null if DB cannot say. */
export async function lookUpTrain(
  station: Station,
  side: Side,
  wanted: Omit<WantedTrain, 'time'> & { at: Date },
): Promise<Sighting | null> {
  const want: WantedTrain = { ...wanted, time: dbTime(wanted.at) };
  const hour = want.time.slice(0, 8);
  // A plan some minutes off can be in the hour before or after.
  const beside = [-PLANS_APART, PLANS_APART]
    .map((by) => dbTime(new Date(+wanted.at + by * 60_000)).slice(0, 8))
    .find((other) => other !== hour);
  for await (const { eva } of stationsAt(station)) {
    try {
      const trains = await trainsIn(eva, hour);
      let train = matchTrain(trains, side, want);
      if (!train && want.number && beside) {
        const more = await trainsIn(eva, beside).catch((): StationTrain[] => []);
        train = matchTrain(
          [...new Map([...trains, ...more].map((t) => [t.id, t])).values()],
          side,
          want,
        );
      }
      if (train) return { kind: 'live', eva, train, event: train[side]! };
    } catch {
      if (+wanted.at - Date.now() < PUBLISHED_MS) continue;
      for (const time of usualTimes(want.time, new Date())) {
        const trains = await trainsIn(eva, time.slice(0, 8)).catch((): StationTrain[] => []);
        const platform = usualPlatform(trains, side, { ...want, time });
        if (platform) return { kind: 'usual', platform };
      }
    }
  }
  return null;
}

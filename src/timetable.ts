/**
 * One line's timetable for one day: every run, every stop, every time.
 *
 * Nothing upstream answers "what does RE50 do on Saturday" directly. MOTIS
 * answers "what calls at this stop", and with `fetchStops` each answer carries
 * the rest of its run - so a line's day is read off a stop it passes through
 * (the *anchor*): the departures there hold everything after it, the arrivals
 * everything before it, and joining the two on the trip id gives whole runs.
 *
 * A stop the first anchor's runs never reach - a branch, a short working on
 * the far side - is asked about in turn, up to `MAX_ANCHORS`. See
 * docs/live-data.md for what was measured and what this cannot see.
 */

import { LiveDataError, request } from './live.ts';
import { refKey } from './search.ts';
import type { Mode } from '../shared/lnvg.ts';

const TZ = 'Europe/Berlin';
/**
 * The railway day turns at 3 am, not at midnight: the 00:40 home on Friday
 * night is Friday's last train, and belongs at the end of Friday's list.
 */
const DAY_START_HOUR = 3;
/** Runs that straddle the edge of the day reach the anchor once just outside it. */
const SLACK_S = 45 * 60;
const MAX_ANCHORS = 3;
/** Once one answer has shown the line, how many more to ask for what it missed. */
const EXTRA_ANCHORS = 1;
/** The same physical stop, however far apart its platforms and its OSM node are. */
const SAME_STOP_M = 500;

export interface TimetableLine {
  id: string;
  ref: string;
  mode: Mode;
}

export interface TimetableStation {
  id: string;
  name: string;
  at: [number, number];
  /** Transitous id, or empty: the coordinates are sent as a fallback. */
  stopId: string;
  /** How many lines call here; fewer means less of the answer is thrown away. */
  lineCount: number;
}

/** A stop on the line, under one key however many feeds and platforms it has. */
export interface Stop {
  key: string;
  name: string;
  at: [number, number];
}

/** Epoch milliseconds, scheduled. The first call has no arrival, the last no departure. */
export interface Call {
  stop: string;
  arrive: number | null;
  depart: number | null;
}

export interface Run {
  id: string;
  /** The train's own number, where riders know it by one: `ICE 791`. */
  train: string | null;
  calls: Call[];
}

export interface Direction {
  /** Where its runs end, most common first. */
  ends: string[];
  /** Every stop any of its runs makes, in travel order. */
  stops: string[];
  runs: Run[];
}

export interface DayTimetable {
  day: string;
  /** When the day begins, to compare times of day across days. */
  dayStart: number;
  stops: Map<string, Stop>;
  directions: Direction[];
  /** Names of the stops the runs were read from. */
  anchors: string[];
}

// --- days -------------------------------------------------------------------

/** Berlin wall-clock minus UTC at an instant, in milliseconds. */
function offsetAt(at: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  return wall - Math.floor(at / 60000) * 60000;
}

// A construction notice supplies German wall time regardless of browser location.
export function noticeInstant(day: string, departure: string) {
  const utc = Date.parse(day + 'T' + departure + ':00Z');
  const at = utc - offsetAt(utc);
  return new Date(utc - offsetAt(at));
}

export type BerlinInstant =
  | { kind: 'ok'; at: Date }
  /** The clocks go back and show this time twice; both instants. */
  | { kind: 'repeated'; first: Date; second: Date }
  /** The clocks go forward over this time. */
  | { kind: 'skipped' };

/** A German wall-clock `day` and `HH:MM` as an instant, whatever zone the browser is in. */
export function berlinInstant(day: string, clock: string): BerlinInstant {
  const utc = Date.parse(`${day}T${clock}:00Z`);
  // Years still being typed predate clock changes, and time zones: any offset will do.
  if (utc < Date.UTC(1900, 0, 1)) return { kind: 'ok', at: new Date(utc - 3_600_000) };
  // The offsets on either side of any change near this time.
  const [first, second] = [...new Set([-1, 1].map((d) => utc - offsetAt(utc + d * 86400000)))]
    .filter((at) => at + offsetAt(at) === utc)
    .sort((a, b) => a - b);
  if (first === undefined) return { kind: 'skipped' };
  return second === undefined
    ? { kind: 'ok', at: new Date(first) }
    : { kind: 'repeated', first: new Date(first), second: new Date(second) };
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

export function isDay(value: string | null): value is string {
  return (
    !!value &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) &&
    addDays(value, 0) === value
  );
}

/** When a service day begins. Clock changes happen before 3 am, so this is never ambiguous. */
export function dayStart(day: string): number {
  const utc = Date.parse(`${day}T0${DAY_START_HOUR}:00:00Z`);
  return utc - offsetAt(utc);
}

/**
 * The date on the calendar in Germany. Not the service day: at half past
 * midnight a reader who asks for today means the date they can see.
 */
export function berlinDate(at: number): string {
  return new Date(at + offsetAt(at)).toISOString().slice(0, 10);
}

/** The Monday of the week a day is in. */
export function weekStart(day: string): string {
  const weekday = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const formatClock = (at: number) => clock.format(at);

// --- places -----------------------------------------------------------------

function metres(a: [number, number], b: [number, number]): number {
  const k = Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  return Math.hypot((a[0] - b[0]) * k, a[1] - b[1]) * 111320;
}

/**
 * OSM maps some stops more than once - a tram stop per direction, a deep-level
 * platform beside the main hall - and to a timetable they are one place.
 */
export function groupStations(stations: TimetableStation[]): (Stop & TimetableStation)[] {
  const groups: (Stop & TimetableStation)[] = [];
  for (const st of stations) {
    const twin = groups.find((g) => {
      const d = metres(g.at, st.at);
      return d < 150 || (d < SAME_STOP_M && refKey(g.name) === refKey(st.name));
    });
    if (!twin) groups.push({ ...st, key: st.id });
    else if (!twin.stopId) twin.stopId = st.stopId;
  }
  return groups;
}

/**
 * Stops to read the line from, best first: near the middle, where every run
 * passes whichever way it goes and wherever it turns, and away from the hubs,
 * where most of the answer would be other lines.
 *
 * If that quiet stop turns out not to be served, the busiest one is the safest
 * second guess. Once the line has been found, the question is what is missing,
 * and the stop farthest from those already asked knows most about that.
 */
export function pickAnchor<T extends TimetableStation>(
  candidates: T[],
  tried: T[],
  found = false,
): T | null {
  if (!candidates.length) return null;
  if (!found && tried.length === 1) {
    return candidates.reduce((best, st) => (st.lineCount > best.lineCount ? st : best));
  }
  if (tried.length) {
    const spread = (st: T) => Math.min(...tried.map((x) => metres(x.at, st.at)));
    return candidates.reduce((best, st) => (spread(st) > spread(best) ? st : best));
  }
  const farthest = (from: [number, number]) =>
    candidates.reduce((best, st) => (metres(st.at, from) > metres(best.at, from) ? st : best));
  const a = farthest(candidates[0].at);
  const b = farthest(a.at);
  const length = metres(a.at, b.at) || 1;
  const cost = (st: T) =>
    Math.abs(metres(st.at, a.at) - metres(st.at, b.at)) / length +
    0.2 * Math.log2(Math.max(1, st.lineCount)) +
    (st.stopId ? 0 : 0.1);
  return candidates.reduce((best, st) => (cost(st) < cost(best) ? st : best));
}

// --- the request ------------------------------------------------------------

/** Wider than the line's own mode, because feeds file the same train differently. */
export const REQUEST_MODES: Record<Mode, string> = {
  longdistance: 'HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_RAIL',
  regional: 'REGIONAL_RAIL,SUBURBAN',
  // The map includes OSM light rail in this group. Transitous lists some
  // Stadtbahn services, including Hannover line 10, under SUBWAY.
  suburban: 'SUBURBAN,REGIONAL_RAIL,TRAM,SUBWAY',
  subway: 'SUBWAY,TRAM',
  tram: 'TRAM,SUBWAY,SUBURBAN',
  coach: 'COACH',
};
const LONG_DISTANCE_MODES = new Set(['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL']);

interface RawCall {
  name?: string;
  stopId?: string;
  lat?: number;
  lon?: number;
  scheduledArrival?: string;
  scheduledDeparture?: string;
}

export interface RawEvent {
  place?: RawCall;
  mode?: string;
  routeShortName?: string;
  tripId?: string;
  tripShortName?: string;
  tripFrom?: RawCall;
  tripTo?: RawCall;
  previousStops?: RawCall[];
  nextStops?: RawCall[];
}

/**
 * Whether a feed's service is this line. Feeds append the train number
 * (`RE50 (83589)`) or the brand (`FlixBus 025`), and the national one drops the product from a
 * long-distance line altogether: ICE 13 is plain `13`, told apart by its mode.
 */
export function isSameService(line: TimetableLine, event: RawEvent): boolean {
  const want = refKey(line.ref);
  const got = refKey(
    (event.routeShortName ?? '')
      .replace(/^Flix(Bus|Train)\s+/i, '')
      .replace(/\s*\([^()]*\)\s*$/, ''),
  );
  if (!want || !got) return false;
  if (want === got) return true;
  return (
    line.mode === 'longdistance' &&
    LONG_DISTANCE_MODES.has(event.mode ?? '') &&
    want.replace(/^[a-zäöü]+/, '') === got
  );
}

async function fetchEvents(
  anchor: TimetableStation,
  mode: Mode,
  arriveBy: boolean,
  from: number,
  seconds: number,
  signal: AbortSignal,
): Promise<RawEvent[]> {
  const params: Record<string, string> = {
    // Feeds renumber their stops, so the position stands in for a stale id.
    center: `${anchor.at[1]},${anchor.at[0]}`,
    radius: '200',
    time: new Date(from).toISOString(),
    window: String(seconds),
    n: '1',
    direction: 'LATER',
    arriveBy: String(arriveBy),
    fetchStops: 'true',
    mode: REQUEST_MODES[mode],
    // The plan for the day, not today's delays: those would move the rows about.
    realtimeMode: 'OFF',
    withAlerts: 'false',
  };
  if (anchor.stopId) params.stopId = anchor.stopId;
  const data = await request<{ stopTimes?: RawEvent[] }>(
    '/stoptimes',
    params,
    signal,
    // v1 puts the train number where the line should be: every ICE 13 comes
    // back as an `ICE 791`, and nothing in the answer says which line it is.
    'v6',
  );
  return data.stopTimes ?? [];
}

// --- assembling runs --------------------------------------------------------

const when = (iso: string | undefined): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? null : at;
};

const samePlace = (a: RawCall | undefined, b: RawCall | undefined) =>
  !!a &&
  !!b &&
  ((!!a.stopId && a.stopId === b.stopId) ||
    (a.lat !== undefined &&
      b.lat !== undefined &&
      metres([a.lon!, a.lat], [b.lon!, b.lat]) < SAME_STOP_M));

/**
 * Join an anchor's departures and arrivals into whole runs. A trip seen only
 * from one side is whole when the anchor is where it starts or ends; otherwise
 * its other half fell outside the window, and half a run is not shown as one.
 */
export function joinRuns(
  departures: RawEvent[],
  arrivals: RawEvent[],
  from: number,
  to: number,
): { id: string; event: RawEvent; calls: RawCall[] }[] {
  const trips = new Map<string, { out?: RawEvent; in?: RawEvent }>();
  for (const e of departures) if (e.tripId) trips.set(e.tripId, { out: e });
  for (const e of arrivals) {
    if (e.tripId) trips.set(e.tripId, { ...trips.get(e.tripId), in: e });
  }
  const runs: { id: string; event: RawEvent; calls: RawCall[] }[] = [];
  for (const [id, { out, in: into }] of trips) {
    const here = { ...into?.place, ...out?.place };
    const at = when(here.scheduledDeparture) ?? when(here.scheduledArrival);
    if (at === null || at < from || at >= to) continue;
    if (!into && !samePlace(out?.tripFrom, out?.place)) continue;
    if (!out && !samePlace(into?.tripTo, into?.place)) continue;
    const calls = [
      ...(into?.previousStops ?? []),
      {
        ...here,
        scheduledArrival: into?.place?.scheduledArrival ?? here.scheduledArrival,
      },
      ...(out?.nextStops ?? []),
    ];
    if (calls.length > 1) runs.push({ id, event: (out ?? into)!, calls });
  }
  return runs;
}

/** `Hildesheim Hauptbahnhof`, `Elze/Bahnhof`, `Weddel, Bahnhof`: the last word is not the name. */
function tidyName(name: string): string {
  // VBB's way of writing it: `S+U Zoologischer Garten Bhf (Berlin)`.
  const berlin = /^(?:S\+U|S|U)\s+(?:Berlin\s+)?(.+?)(?:\s+Bhf)?\s+\(Berlin\)$/.exec(name);
  return (
    (berlin ? `Berlin ${berlin[1]}` : name)
      .replace(/[,/]?\s*\b(Bahnhof|Bhf|Bf)$/i, '')
      .replace(/,?\s*\b(Hauptbahnhof|Hbf)\b/i, ' Hbf')
      .replace(/(\S)\(/, '$1 (')
      .replace(/\s+(Süd|Nord|West|Ost)seite$|\s*\(tief\)$/i, '')
      .trim() || name
  );
}

/** A name that only means something inside its own city. Both OSM and the feeds have these. */
const GENERIC_NAME = /^(haupt|nord|süd|ost|west)?(bahnhof|bf|hbf)$/i;

/**
 * Names runs' stops after the map's stations, so the two feeds that call one
 * stop two things, and the platform each uses, come out as one row.
 */
class StopIndex {
  readonly stops = new Map<string, Stop>();
  private readonly seen = new Map<string, string>();

  constructor(private readonly line: Stop[]) {}

  /** `Hauptbahnhof` to a whole name, if the feed's own name for it is one. */
  private label(stop: Stop, feedName: string): string {
    const whole = GENERIC_NAME.test(stop.name) && feedName && !GENERIC_NAME.test(feedName);
    return tidyName(whole ? feedName : stop.name);
  }

  /** Name whatever is still only a `Hauptbahnhof` after a station beside it. */
  async nameGeneric(everywhere: () => Promise<Pick<Stop, 'name' | 'at'>[]>): Promise<void> {
    const generic = [...this.stops.values()].filter((stop) => GENERIC_NAME.test(stop.name));
    if (!generic.length) return;
    const stations = await everywhere();
    for (const stop of generic) {
      const word = ` ${stop.name}`.toLowerCase();
      const whole = stations.find(
        (s) => metres(s.at, stop.at) < SAME_STOP_M && tidyName(s.name).toLowerCase().endsWith(word),
      );
      if (whole) this.stops.set(stop.key, { ...stop, name: tidyName(whole.name) });
    }
  }

  onLine(key: string) {
    return this.line.some((s) => s.key === key);
  }

  key(call: RawCall): string {
    const name = call.name ?? '';
    const id = call.stopId ?? name;
    const known = this.seen.get(id);
    if (known) return known;
    const at: [number, number] = [call.lon ?? 0, call.lat ?? 0];
    const nearest = (stops: Iterable<Stop>) => {
      let best: Stop | null = null;
      for (const s of stops) {
        const d = metres(s.at, at);
        if (d < SAME_STOP_M && (!best || d < metres(best.at, at))) best = s;
      }
      return best;
    };
    const stop = nearest(this.line) ??
      nearest(this.stops.values()) ?? { key: `feed:${id}`, name, at };
    if (!this.stops.has(stop.key)) {
      this.stops.set(stop.key, { ...stop, name: this.label(stop, name) });
    }
    this.seen.set(id, stop.key);
    return stop.key;
  }
}

const runStart = (run: Run) => run.calls[0].depart ?? run.calls[0].arrive ?? 0;

/**
 * The same train filed by two feeds arrives as two trips, one of them often
 * shorter because that operator's feed stops at its own border. A run is
 * dropped when another makes all its calls, each within a minute.
 */
export function dropRepeats(runs: Run[]): Run[] {
  const minute = (c: Call) => Math.round((c.depart ?? c.arrive ?? 0) / 60000);
  const kept: Run[] = [];
  const index = new Map<string, Run[]>();
  for (const run of [...runs].sort((a, b) => b.calls.length - a.calls.length)) {
    const first = run.calls[0];
    const near = [-1, 0, 1].flatMap((d) => index.get(`${first.stop}@${minute(first) + d}`) ?? []);
    const repeat = near.some((other) =>
      run.calls.every((c) =>
        other.calls.some((o) => {
          if (o.stop !== c.stop) return false;
          const times = [o.arrive, o.depart].filter((x): x is number => x !== null);
          return [c.arrive, c.depart].some(
            (x) => x !== null && times.some((y) => Math.abs(x - y) <= 60000),
          );
        }),
      ),
    );
    if (repeat) continue;
    kept.push(run);
    for (const c of run.calls) {
      const slot = `${c.stop}@${minute(c)}`;
      const at = index.get(slot);
      if (at) at.push(run);
      else index.set(slot, [run]);
    }
  }
  return kept.sort((a, b) => runStart(a) - runStart(b));
}

/**
 * Whether a run goes the way `order` lists its stops: positive with it,
 * negative against, zero when they share too little to say. Counted step by
 * step rather than end to end, so a ring that starts elsewhere still agrees.
 */
export function sense(order: string[], calls: string[]): number {
  const at = new Map(order.map((key, i) => [key, i]));
  const known = calls.map((key) => at.get(key)).filter((i): i is number => i !== undefined);
  let sum = 0;
  for (let i = 1; i < known.length; i++) sum += Math.sign(known[i] - known[i - 1]);
  return sum;
}

/** Fold a run's stops into an ordering, each new one after the stop it follows. */
function mergeOrder(order: string[], calls: string[]): void {
  for (let i = 0; i < calls.length; i++) {
    if (order.includes(calls[i])) continue;
    const previous = calls
      .slice(0, i)
      .reverse()
      .find((key) => order.includes(key));
    const next = calls.slice(i + 1).find((key) => order.includes(key));
    const at =
      previous !== undefined
        ? order.indexOf(previous) + 1
        : next !== undefined
          ? order.indexOf(next)
          : order.length;
    order.splice(at, 0, calls[i]);
  }
}

/** Sort runs into the line's two directions, by the order they call in. */
export function splitDirections(runs: Run[]): Direction[] {
  if (!runs.length) return [];
  const keys = (run: Run) => run.calls.map((c) => c.stop);
  const queue = [...runs].sort((a, b) => b.calls.length - a.calls.length);
  const sides: Run[][] = [[], []];
  const order = [...new Set(keys(queue[0]))];
  let pending = queue;
  // A run that only shares stops with a branch waits until a run on that
  // branch has been placed and its stops are known.
  while (pending.length) {
    const left: Run[] = [];
    for (const run of pending) {
      const way = sense(order, keys(run));
      if (!way) {
        left.push(run);
        continue;
      }
      sides[way > 0 ? 0 : 1].push(run);
      mergeOrder(order, way > 0 ? keys(run) : keys(run).reverse());
    }
    if (left.length === pending.length) {
      // Nothing in common with anything placed: start again from its own order.
      const seed = left[0];
      sides[0].push(seed);
      mergeOrder(order, keys(seed));
      left.shift();
    }
    pending = left;
  }
  return sides
    .filter((side) => side.length)
    .map((side) => {
      const stops: string[] = [...new Set(keys(side[0]))];
      const ends = new Map<string, number>();
      for (const run of side) {
        mergeOrder(stops, keys(run));
        const end = run.calls[run.calls.length - 1].stop;
        ends.set(end, (ends.get(end) ?? 0) + 1);
      }
      return {
        ends: [...ends].sort((a, b) => b[1] - a[1]).map(([key]) => key),
        stops,
        runs: side.sort((a, b) => runStart(a) - runStart(b)),
      };
    });
}

/**
 * Departures from one stop, in time order. A run that ends there does not depart.
 *
 * A ring's trains turn up in several overlapping runs, each joined to the lap
 * before or after. Two that leave together for the same next stop are one
 * train, unless both go somewhere the other does not: those are coupled
 * portions, and a rider needs to see both.
 */
export function departuresFrom(direction: Direction, stop: string): { run: Run; at: number }[] {
  const board: { run: Run; at: number; next: string }[] = [];
  for (const run of direction.runs) {
    const i = run.calls.slice(0, -1).findIndex((c) => c.stop === stop);
    if (i < 0) continue;
    const at = run.calls[i].depart ?? run.calls[i].arrive;
    if (at) board.push({ run, at, next: run.calls[i + 1].stop });
  }
  board.sort((a, b) => a.at - b.at || a.run.calls.length - b.run.calls.length);
  const reaches = (a: Run, b: Run) =>
    a.calls.some((c) => c.stop === b.calls[b.calls.length - 1].stop);
  return board.filter(
    (d, i) =>
      !board
        .slice(0, i)
        .some(
          (e) =>
            e.at === d.at && e.next === d.next && (reaches(e.run, d.run) || reaches(d.run, e.run)),
        ),
  );
}

/**
 * Where to read a direction from: the first stop that nearly all its trains
 * leave from. Not simply the busiest, or one early train that starts halfway
 * would move the whole list there.
 */
export function mainOrigin(direction: Direction): string {
  const counts = direction.stops.map((stop) => departuresFrom(direction, stop).length);
  const enough = Math.max(...counts) * 0.8;
  return direction.stops[counts.findIndex((n) => n >= enough)];
}

// --- loading ----------------------------------------------------------------

/**
 * Read a line's day. `stations` are the map's stops on the line; `everywhere`
 * gets every stop the map knows, and is only called for a stop that neither the
 * line nor the feed has a whole name for: that list is large.
 */
export async function fetchTimetable(
  line: TimetableLine,
  stations: TimetableStation[],
  everywhere: () => Promise<Pick<Stop, 'name' | 'at'>[]>,
  day: string,
  signal: AbortSignal,
): Promise<DayTimetable> {
  const groups = groupStations(stations);
  const index = new StopIndex(groups);
  const from = dayStart(day);
  const to = dayStart(addDays(day, 1));
  const seconds = (to - from) / 1000 + 2 * SLACK_S;

  const runs = new Map<string, Run>();
  const tried: typeof groups = [];
  const anchors: string[] = [];
  let failure: LiveDataError | null = null;

  while (tried.length < MAX_ANCHORS && anchors.length <= EXTRA_ANCHORS) {
    const reached = new Set([...runs.values()].flatMap((r) => r.calls.map((c) => c.stop)));
    const missing = groups.filter((g) => !reached.has(g.key) && !tried.includes(g));
    // One stray stop is usually the map's idea of the line, not a branch.
    if (runs.size && missing.length < Math.max(2, groups.length * 0.15)) break;
    const anchor = pickAnchor(missing, tried, runs.size > 0);
    if (!anchor) break;
    tried.push(anchor);

    let events: [RawEvent[], RawEvent[]];
    try {
      const ask = (arriveBy: boolean) =>
        fetchEvents(anchor, line.mode, arriveBy, from - SLACK_S * 1000, seconds, signal);
      events = await Promise.all([ask(false), ask(true)]);
    } catch (err) {
      if (!(err instanceof LiveDataError)) throw err;
      failure = err;
      continue;
    }
    const [out, into] = events.map((list) => list.filter((e) => isSameService(line, e)));
    let found = false;
    for (const { id, event, calls } of joinRuns(out, into, from, to)) {
      const run: Run = {
        id,
        // Regional feeds fill the column too, with zero-padded internal numbers.
        train: /^[A-Z]+ ?\d+$/.test(event.tripShortName ?? '') ? event.tripShortName! : null,
        calls: calls.map((c) => ({
          stop: index.key(c),
          arrive: when(c.scheduledArrival),
          depart: when(c.scheduledDeparture),
        })),
      };
      // Another network's line of the same number shares a station at most.
      const shared = new Set(run.calls.map((c) => c.stop).filter((key) => index.onLine(key)));
      if (shared.size < 2 || shared.size < run.calls.length / 3) continue;
      run.calls[0].arrive = null;
      run.calls[run.calls.length - 1].depart = null;
      runs.set(id, run);
      found = true;
    }
    if (found) anchors.push(tidyName(anchor.name));
  }
  // Every stop refusing is an outage; some refusing is a smaller answer.
  if (!runs.size && failure) throw failure;
  await index.nameGeneric(everywhere);

  const name = (d: Direction) => index.stops.get(d.ends[0])?.name ?? '';
  return {
    day,
    dayStart: from,
    stops: index.stops,
    directions: splitDirections(dropRepeats([...runs.values()])).sort((a, b) =>
      name(a).localeCompare(name(b), 'de'),
    ),
    anchors,
  };
}

const CACHE_SIZE = 24;
const cache = new Map<string, DayTimetable>();

/** Let a day be asked for again: an empty answer may have been a feed's bad moment. */
export function forgetTimetable(line: TimetableLine, day: string) {
  cache.delete(`${line.id}@${day}`);
}

/** `fetchTimetable`, remembering the days already looked at. Failures are not remembered. */
export async function loadTimetable(
  line: TimetableLine,
  stations: TimetableStation[],
  everywhere: () => Promise<Pick<Stop, 'name' | 'at'>[]>,
  day: string,
  signal: AbortSignal,
): Promise<DayTimetable> {
  const key = `${line.id}@${day}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const result = await fetchTimetable(line, stations, everywhere, day, signal);
  cache.set(key, result);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return result;
}

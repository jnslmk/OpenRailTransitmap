/**
 * Deutsche Bahn's word on German trains, put over what Transitous said: the
 * platform, the time, whether the train runs and why not. Trains it cannot be
 * sure of, and everything that is not a train in Germany, stay as they were.
 *
 * Everything is looked up first and changed in one go, so a journey never shows
 * one train by the new times and the next by the old.
 */

import {
  PUBLISHED_MS,
  dbInstant,
  dbTime,
  isTrain,
  lineName,
  lookUpTrain,
  matchTrain,
  nameKey,
  platformMoved,
  standsInFor,
  trainsAt,
  type Side,
  type Sighting,
  type Station,
  type StationEvent,
  type StationTrain,
  type WantedTrain,
} from './iris.ts';
import { DEPARTURE_LOOKBACK_MS, type Departure } from './live.ts';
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

const MINUTE_MS = 60_000;
/** Changes to a list someone is already reading should come soon or not at all. */
const PATIENCE_MS = 10_000;

function soon<T>(answer: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PATIENCE_MS);
  });
  return Promise.race([answer.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** When DB now expects a train that is running, or null if it has not said. */
export function expectedAt(event: StationEvent, scheduled: Date): Date | null {
  return event.cancelled || !event.expected ? null : dbInstant(event.expected, scheduled);
}

/** The disruptions in force when the train is due. */
export function disruptionsOf(train: StationTrain, due: string): string[] {
  return train.disruptions
    .filter((d) => (!d.from || d.from <= due) && (!d.to || due <= d.to))
    .map((d) => d.category);
}

export const lateMinutes = (scheduled: Date, actual: Date | null) =>
  actual ? Math.round((+actual - +scheduled) / MINUTE_MS) : 0;

const isLate = (scheduled: Date | null, actual: Date | null) =>
  !!scheduled && !!actual && +actual - +scheduled >= MINUTE_MS;

// --- journeys ----------------------------------------------------------------

type Ends = Record<Side, Sighting | null>;

/** What DB says of a service where it is boarded and where it is left. */
export async function sightLeg(leg: Leg): Promise<Ends | null> {
  if (!RAIL_MODES.has(leg.mode)) return null;
  const sight = async (side: Side) => {
    const place = side === 'dp' ? leg.from : leg.to;
    if (!place.scheduled) return null;
    return soon(
      lookUpTrain(place, side, {
        line: leg.line,
        number: leg.trainNumber,
        at: place.scheduled,
        // The headsign is where a departure is bound, however its last stop is spelled.
        towards: side === 'dp' ? [leg.to.name, leg.headsign] : [leg.from.name],
      }),
    );
  };
  const [dp, ar] = await Promise.all([sight('dp'), sight('ar')]);
  if (!dp && !ar) return null;
  // Matched by line alone, both ends have to be the same run: DB's id is the
  // run, then the number of the stop on it.
  const run = (s: Sighting | null) => s?.kind === 'live' && s.train.id.replace(/-\d+$/, '');
  if (run(dp) && run(ar) && run(dp) !== run(ar)) {
    if (!leg.trainNumber) return null;
    // A train that takes over on the way is no word on the one that is boarded.
    if (ar?.kind === 'live' && standsInFor(ar.train, leg.trainNumber)) return { dp, ar: null };
  }
  return { dp, ar };
}

function applyPlatform(place: LegPlace, sighting: Sighting | null): boolean {
  if (sighting?.kind === 'usual') {
    if (place.track) return false;
    place.track = sighting.platform;
    place.scheduledTrack = null;
    place.trackUsual = true;
    return true;
  }
  if (!sighting?.event.platform) return false;
  place.track = sighting.event.platform;
  place.scheduledTrack = sighting.event.plannedPlatform;
  place.trackUsual = false;
  return true;
}

/**
 * The leg's times by DB's clock. Where DB knows only the departure, or its
 * arrival is older news and comes before that, the arrival moves with it: keeping the old one would have the train make up, or lose, the
 * whole difference between the two sources on the way.
 */
function applyTimes(leg: Leg, dp: StationEvent | null, ar: StationEvent | null): boolean {
  const { from, to } = leg;
  if (!from.scheduled || !to.scheduled || !from.actual || !to.actual) return false;
  const leaves = dp && !from.departureObserved ? expectedAt(dp, from.scheduled) : null;
  let arrives = ar && expectedAt(ar, to.scheduled);
  if (!leaves && !arrives) return false;
  const arrivalReported = !!arrives && (!leaves || arrives >= leaves);
  if (!arrives || !arrivalReported) {
    const moved = +to.actual + (+leaves! - +from.actual);
    // Early is not catching up further than the timetable.
    arrives = new Date(Math.max(moved, Math.min(+to.actual, +to.scheduled)));
  }
  if (+arrives < +(leaves ?? from.actual)) return false;
  const by = leaves ? +leaves - +from.actual : 0;
  const latest = +arrives;
  leg.intermediateStops = leg.intermediateStops.map((stop) => {
    if (!stop.actual) return stop;
    // Moved along with the departure, on the same terms as an arrival.
    const early = Math.min(+stop.actual, +(stop.scheduled ?? stop.actual));
    const at = Math.min(latest, Math.max(+stop.actual + by, early));
    return { ...stop, actual: new Date(at) };
  });
  if (leaves) {
    from.actual = leaves;
    from.timeReported = true;
  }
  to.actual = arrives;
  to.timeReported = arrivalReported;
  leg.realTime = true;
  return true;
}

function applyLeg(leg: Leg, ends: Ends): boolean {
  let changed = applyPlatform(leg.from, ends.dp);
  changed = applyPlatform(leg.to, ends.ar) || changed;

  const live = [ends.dp, ends.ar].flatMap((s) => (s?.kind === 'live' ? [s] : []));
  const [dp, ar] = [ends.dp, ends.ar].map((s) => (s?.kind === 'live' ? s.event : null));
  if (live.length) leg.dbLive = { from: !!dp, to: !!ar };
  if (live.some((s) => s.event.cancelled)) {
    leg.cancelled = changed = true;
  } else {
    // Not cancelled at one end says nothing of the other.
    if (leg.cancelled && dp?.live && ar?.live) {
      leg.cancelled = false;
      changed = true;
    }
    changed = applyTimes(leg, dp, ar) || changed;
  }

  const late =
    isLate(leg.from.scheduled, leg.from.actual) || isLate(leg.to.scheduled, leg.to.actual);
  const reasons = live.flatMap((s) => (s.event.reason ? [s.event.reason] : []));
  const notes = [
    ...(late || leg.cancelled ? reasons.slice(0, 1) : []),
    ...live.flatMap((s) => disruptionsOf(s.train, s.event.planned ?? '')),
    ...((!leg.cancelled && (dp ?? ar)?.quality) || []),
  ];
  if (notes.length) {
    leg.notes = [...new Set(notes)];
    changed = true;
  }
  return changed;
}

const after = (date: Date | null, ms: number) => date && new Date(+date + ms);

/**
 * Moves the walks and the ends of a journey along with its trains: the way to
 * the first train with its departure, every later one with the arrival before.
 */
function retime(itinerary: Itinerary, was: { from: number; to: number }[]): void {
  const { legs } = itinerary;
  const moved = legs.map((leg, i) => ({
    from: leg.from.actual ? +leg.from.actual - was[i].from : 0,
    to: leg.to.actual ? +leg.to.actual - was[i].to : 0,
  }));
  let by = moved[legs.findIndex((leg) => leg.transit)]?.from ?? 0;
  legs.forEach((leg, i) => {
    if (leg.transit) {
      leg.seconds += Math.round((moved[i].to - moved[i].from) / 1000);
      by = moved[i].to;
      return;
    }
    leg.from.actual = after(leg.from.actual, by);
    leg.to.actual = after(leg.to.actual, by);
    moved[i] = { from: by, to: by };
  });
  const [first, last] = [moved[0].from, moved[moved.length - 1].to];
  itinerary.start = new Date(+itinerary.start + first);
  itinerary.end = new Date(+itinerary.end + last);
  itinerary.seconds += Math.round((last - first) / 1000);
}

/**
 * Puts DB's live data over the trains of these journeys, in place and all at
 * once. Resolves to whether anything of DB's is now on show.
 */
export async function applyLive(itineraries: Itinerary[]): Promise<boolean> {
  const sighted = await Promise.all(
    itineraries.map((itinerary) => Promise.all(itinerary.legs.map(sightLeg))),
  );
  let changed = false;
  itineraries.forEach((itinerary, i) => {
    if (!sighted[i].some(Boolean)) return;
    const was = itinerary.legs.map(({ from, to }) => ({
      from: +(from.actual ?? 0),
      to: +(to.actual ?? 0),
    }));
    itinerary.legs.forEach((leg, j) => {
      const ends = sighted[i][j];
      if (ends && applyLeg(leg, ends)) changed = true;
    });
    retime(itinerary, was);
  });
  return changed;
}

// --- a station's departures --------------------------------------------------

const LONG_DISTANCE = /^(?:ICE|IC|EC|ECE|EN|NJ|RJ|RJX|TGV|FLX|ES|D)$/i;

/** One row by DB's data, on top of what Transitous had for the train, if it had it. */
function boardRow(
  train: StationTrain,
  event: StationEvent,
  row: Departure | null,
): Departure | null {
  // The two plans can be minutes apart. DB's is the one its delay is counted from.
  const planned = dbInstant(event.planned ?? '', row?.scheduled ?? new Date());
  const scheduled = planned ?? row?.scheduled;
  if (!scheduled) return null;
  // Transitous's estimate belongs to its own plan; a departure it saw is a fact.
  const samePlan = !!row?.scheduled && +row.scheduled === +scheduled;
  const theirs = row && (samePlan || row.departureObserved) ? row.actual : null;
  const line = row?.line ?? lineName(train, event);
  const expected = row?.departureObserved ? null : expectedAt(event, scheduled);
  const cancelled = event.cancelled || (!event.live && !!row?.cancelled);
  const actual = cancelled ? scheduled : (expected ?? theirs ?? scheduled);
  const track = event.platform ?? row?.track ?? null;
  const was = event.plannedPlatform;
  return {
    colour: null,
    headsign: event.terminus ?? '',
    trainNumber: train.numbers[0] ?? null,
    tz: 'Europe/Berlin',
    lineModes: LONG_DISTANCE.test(train.category)
      ? []
      : /^S\s?\d/.test(line)
        ? ['suburban']
        : ['regional', 'suburban'],
    ...row,
    line,
    scheduled,
    actual,
    cancelled,
    realTime: event.live || !!row?.realTime,
    delayMinutes: Math.round((+actual - +scheduled) / MINUTE_MS),
    track,
    trackWas: event.platform && was && platformMoved(event.platform, was) ? was : null,
    notes:
      cancelled || isLate(scheduled, actual)
        ? [
            ...new Set([
              ...(event.reason ? [event.reason] : []),
              ...disruptionsOf(train, event.planned ?? ''),
            ]),
          ]
        : [],
  };
}

const due = (d: Departure) => +((d.cancelled ? d.scheduled : (d.actual ?? d.scheduled)) ?? 0);

/** Give recent cancellations priority without crowding out upcoming trains. */
export function boardRows(departures: Departure[], now = Date.now()): Departure[] {
  const recent = departures.filter(
    (d) =>
      due(d) >= now - DEPARTURE_LOOKBACK_MS &&
      due(d) < now &&
      (d.cancelled || !d.departureObserved),
  );
  recent.sort((a, b) => Number(b.cancelled) - Number(a.cancelled) || due(b) - due(a));
  const upcoming = departures.filter((d) => due(d) >= now || !due(d));
  return [...recent.slice(0, 2).sort((a, b) => due(a) - due(b)), ...upcoming];
}

/** Fills in the usual platform of a train too far ahead for DB's timetable. */
async function usualTrack(d: Departure, station: Station, now: Date): Promise<boolean> {
  if (d.track || +d.scheduled! - +now < PUBLISHED_MS) return false;
  const want = { line: badgeOf(d.line), number: d.trainNumber, at: d.scheduled! };
  const found = await soon(lookUpTrain(station, 'dp', { ...want, towards: [d.headsign] }));
  if (found?.kind !== 'usual') return false;
  d.track = found.platform;
  d.trackUsual = true;
  return true;
}

/** Without Transitous rows to go by, as many as a board shows and as far ahead. */
const ALONE = { rows: 6, ms: 60 * MINUTE_MS };

/**
 * A station's departures by DB's live data, with the trains Transitous left out
 * of the same stretch of time. Null if DB has nothing to say about the station.
 */
export async function liveBoard(
  departures: Departure[],
  station: Station,
  now = new Date(),
  knownRailStation = false,
): Promise<Departure[] | null> {
  const isRail = (d: Departure) =>
    !!d.scheduled && !d.lineModes.includes('tram') && !d.lineModes.includes('subway');
  // A tram or U-Bahn stop is none of DB's.
  const rail = departures.filter(isRail);
  if (departures.length && !rail.length && !knownRailStation) return null;
  const until = rail.length ? Math.max(...departures.map(due)) : -Infinity;
  const horizon = until >= +now ? until : +now + ALONE.ms;

  // A train that is still to come may have been due in the hour before.
  const hours = new Set(rail.map((d) => dbTime(d.scheduled!).slice(0, 8)));
  for (let at = +now - ALONE.ms; at <= Math.min(horizon, +now + 2 * ALONE.ms); at += ALONE.ms)
    hours.add(dbTime(new Date(at)).slice(0, 8));
  hours.add(dbTime(new Date(Math.min(horizon, +now + 2 * ALONE.ms))).slice(0, 8));

  // A neighbour may help to find a train, but its other trains stop elsewhere.
  const places = await soon(trainsAt(station, hours));
  if (!places) return null;

  const seen = new Set<string>();
  const unsure: Departure[] = [];
  const rows = departures.flatMap((d): Departure[] => {
    if (!isRail(d)) return [d];
    const want: WantedTrain = {
      // The board keeps the train number, `RE70 (95836)`, that DB files apart.
      line: badgeOf(d.line),
      number: d.trainNumber,
      time: dbTime(d.scheduled!),
      towards: [d.headsign],
    };
    for (const { trains } of places) {
      const train = matchTrain(trains, 'dp', want);
      if (!train) continue;
      // Two feeds can file one train twice.
      if (seen.has(train.id)) return [];
      seen.add(train.id);
      const row = boardRow(train, train.dp!, d) ?? d;
      return [row];
    }
    const copy = { ...d };
    unsure.push(copy);
    return [copy];
  });
  const usual = await Promise.all(unsure.map((d) => usualTrack(d, station, now)));

  // A train Transitous lists and DB could not be matched to is not a second one.
  const listed = (row: Departure, numbers: string[]) =>
    unsure.some((d) => {
      const apart = Math.abs(+d.scheduled! - +row.scheduled!);
      if (d.trainNumber && numbers.includes(d.trainNumber)) return apart <= DEPARTURE_LOOKBACK_MS;
      if (row.cancelled && d.trainNumber && numbers.length) return false;
      return !apart && nameKey(badgeOf(d.line)) === nameKey(badgeOf(row.line));
    });
  const added = places
    .filter((place) => place.own)
    .flatMap((place) => place.trains)
    .flatMap((train, _, all) => {
      const event = train.dp;
      if (!event || event.hidden || !isTrain(train) || seen.has(train.id)) return [];
      // Cancelled in name only: another train runs in its place, and is listed.
      const replaced = all.some(
        ({ numbers, dp }) =>
          numbers.indexOf(train.numbers[0]) > 0 && !dp?.cancelled && dp?.planned === event.planned,
      );
      if (event.cancelled && replaced) return [];
      const row = boardRow(train, event, null);
      if (!row || due(row) > horizon || listed(row, train.numbers)) return [];
      if (due(row) < +now && (!row.cancelled || due(row) < +now - DEPARTURE_LOOKBACK_MS)) return [];
      seen.add(train.id);
      return [row];
    });

  // Trains that are added count as seen. Without any, none of this is DB's.
  if (!seen.size && !usual.includes(true)) return null;

  const board = [...rows, ...added].sort((a, b) => due(a) - due(b));
  const visible = boardRows(board, +now);
  return departures.length ? visible : visible.slice(0, ALONE.rows);
}

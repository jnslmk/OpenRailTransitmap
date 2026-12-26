/**
 * How late a journey's trains will probably be, worked out from Deutsche Bahn's station feeds
 * by the model in `likely-late.ts`. It is an estimate of ours: it stands beside DB's live times
 * and never moves them.
 *
 * The inputs have to mean what they meant in training (pipeline/delay-propagation/samples.py),
 * or the answers are wrong without looking it. Where this file seems fussy, that is why.
 *
 * What it asks for beyond what `db-live.ts` has already loaded, for each train: the last hour and
 * a half of the rider's station, and one more station, where the train was last seen or where it
 * sets off. If the train it is formed from is still on its way, that one is looked for as well. docs/research/delay-propagation.md says what each of them is worth.
 */

import { sightLeg } from './db-live.ts';
import {
  dbInstant,
  dbTime,
  isTrain,
  namedStation,
  runOf,
  trainsIn,
  type Side,
  type Sighting,
  type StationTrain,
} from './iris.ts';
import {
  LATE_MINUTES,
  LEAD_RANGE,
  lateLineKey,
  predictLate,
  type LateCategory,
  type LateDay,
  type LateInput,
  type LateModel,
} from './likely-late.ts';
import { LiveDataError } from './live.ts';
import type { Itinerary, Leg } from './routing.ts';

const MINUTE = 60_000;

export interface DelayEstimate {
  /** Whole minutes late, as likely to be more as less. Never below none. */
  minutes: number;
  /** Five minutes or more is this likely that it is worth a warning, and DB shows less. */
  warn: boolean;
}

/** From this chance on, 84 of 100 warnings that went beyond DB's came true. */
const WARN_FROM = 0.8;
/**
 * A train's delay is learned by its departure. Where it waits no longer than this, it arrives
 * as late as it leaves, give or take a minute; after a longer wait it may have made up time.
 */
const LONGEST_STOP = 2;

const minutesBetween = (from: Date, to: Date) => (+to - +from) / MINUTE;
const ago = (now: Date, minutes: number) => new Date(+now - minutes * MINUTE);

// --- one train at one station ------------------------------------------------

/** A train at a station: by its departure, or by its arrival where it ends. */
interface Call {
  planned: Date;
  /** Null where DB has not said, or has cancelled part of it. */
  expected: Date | null;
}

function callOf({ ar, dp }: StationTrain, now: Date): Call | null {
  const planned = dbInstant(dp?.planned ?? ar?.planned ?? '', now);
  if (!planned) return null;
  const said = ar?.cancelled || dp?.cancelled ? null : (dp?.expected ?? ar?.expected);
  return { planned, expected: dbInstant(said ?? '', now) };
}

const delayOf = ({ planned, expected }: Call) =>
  expected && Math.round(minutesBetween(planned, expected));

/** How late a train was where it has been, or null if it has not been there yet. */
function delayGone(train: StationTrain, now: Date): { planned: Date; delay: number } | null {
  const call = callOf(train, now);
  const delay = call && delayOf(call);
  return call?.expected && delay !== null && call.expected <= now
    ? { planned: call.planned, delay }
    : null;
}

/** The router's names for what is regional or S-Bahn at Deutsche Bahn, or may be. */
const COVERED_MODES = new Set(['REGIONAL_RAIL', 'REGIONAL_FAST_RAIL', 'SUBURBAN', 'METRO']);

const LONG_DISTANCE = /^(?:RJ|RJX|NJ|ECE|FLX|TGV|WB|EN)$/;

/** Null for a train the model does not cover. */
export function lateCategory({ category, flag }: StationTrain): LateCategory | null {
  if (flag === 'F' || LONG_DISTANCE.test(category)) return null;
  return category === 'S' || category === 'SBH' ? 'sbahn' : 'regional';
}

/** The clock and calendar of a German station. */
export function germanHour(at: Date): { hour: number; day: LateDay } {
  const [yy, mm, dd, hour] = dbTime(at).match(/\d\d/g)!.map(Number);
  const weekday = new Date(Date.UTC(2000 + yy, mm - 1, dd)).getUTCDay();
  return { hour, day: weekday === 0 ? 'sunday' : weekday === 6 ? 'saturday' : 'weekday' };
}

/** What is known of a train before it reaches the rider's station. */
export type Whereabouts = { seen: { planned: Date; delay: number } } | Pick<LateInput, 'incoming'>;

/**
 * What the model wants to know of one train at one station. `trains` are those of that station,
 * from an hour and a half ago until now. Null where the model has no answer.
 */
export function lateInput(
  { eva, train }: { eva: string; train: StationTrain },
  trains: readonly StationTrain[],
  whereabouts: Whereabouts,
  now: Date,
): LateInput | null {
  const category = lateCategory(train);
  const call = callOf(train, now);
  const setsOff = dbInstant(runOf(train.id)?.start ?? '', now);
  // DB's plan does not have a train it has added, so the model never saw one.
  if (!category || !call || !setsOff || !train.planned || !isTrain(train)) return null;

  const lineOf = ({ ar, dp }: StationTrain) => dp?.line ?? ar?.line ?? null;
  const nextStop = ({ dp }: StationTrain) => dp?.path[0] ?? null;
  const gone = trains.flatMap((other) => {
    const left = other.planned && isTrain(other) ? delayGone(other, now) : null;
    return left ? [{ other, ...left }] : [];
  });
  const sameWay = (other: StationTrain) =>
    other.owner === train.owner &&
    lineOf(other) === lineOf(train) &&
    nextStop(other) === nextStop(train);

  return {
    category,
    line: lateLineKey(train.owner, train.category, lineOf(train)),
    eva: Number(eva),
    lead: minutesBetween(now, call.planned),
    ...germanHour(call.planned),
    shown: delayOf(call),
    ...('seen' in whereabouts
      ? {
          seen: {
            delay: whereabouts.seen.delay,
            run: minutesBetween(whereabouts.seen.planned, call.planned),
          },
        }
      : whereabouts),
    ends: !train.dp?.planned,
    ride: minutesBetween(setsOff, call.planned),
    here: gone
      .filter(({ other, planned }) => planned >= ago(now, 90) && sameWay(other))
      .map(({ delay }) => delay),
    around: gone.filter(({ planned }) => planned >= ago(now, 45)).map(({ delay }) => delay),
  };
}

/** Planned minutes at the terminus between which one train can become the other. */
const TURN = { min: 3, max: 75 };

/**
 * The train this one is probably formed from: the last of its operator to end at the platform
 * it starts from, unless another train starts from there in between. `trains` are those of the
 * station where it sets off.
 */
export function incomingTrain(
  train: StationTrain,
  trains: readonly StationTrain[],
  now: Date,
): { other: StationTrain; delay: number; gap: number; arrived: boolean } | undefined {
  const run = runOf(train.id)?.run;
  const own = trains.find((other) => runOf(other.id)?.run === run);
  const leaves = own?.dp?.planned && dbInstant(own.dp.planned, now);
  const platform = own?.dp?.plannedPlatform;
  if (!leaves || !platform) return undefined;
  const alike = trains.filter((o) => o.planned && isTrain(o) && o.owner === train.owner);
  const [last] = alike
    .flatMap((other) => {
      const arrives = other.ar?.planned && !other.dp?.planned && dbInstant(other.ar.planned, now);
      if (!arrives || other.ar!.plannedPlatform !== platform) return [];
      const gap = minutesBetween(arrives, leaves);
      return gap >= TURN.min && gap <= TURN.max ? [{ other, arrives, gap }] : [];
    })
    .sort((a, b) => a.gap - b.gap);
  if (!last) return undefined;
  const taken = alike.some((other) => {
    const goes = other.dp?.planned && !other.ar?.planned && dbInstant(other.dp.planned, now);
    return (
      !!goes &&
      other.dp!.plannedPlatform === platform &&
      goes < leaves &&
      minutesBetween(last.arrives, goes) >= TURN.min
    );
  });
  const call = callOf(last.other, now);
  const delay = call && delayOf(call);
  if (taken || !call?.expected || delay === null) return undefined;
  return { other: last.other, delay, gap: last.gap, arrived: call.expected <= now };
}

// --- asking for the feeds ----------------------------------------------------

/** The trains of a station planned between two moments. An hour DB does not have is left out. */
async function trainsBetween(eva: string, from: Date, to: Date): Promise<StationTrain[]> {
  const hours = new Set<string>();
  for (let at = +from; at < +to; at += 60 * MINUTE) hours.add(dbTime(new Date(at)).slice(0, 8));
  hours.add(dbTime(to).slice(0, 8));
  const lists = await Promise.allSettled([...hours].map((hour) => trainsIn(eva, hour)));
  const trains = new Map<string, StationTrain>();
  for (const list of lists)
    if (list.status === 'fulfilled')
      for (const train of list.value)
        // Every hour lists all trains that were added, and may mistake one of another hour for one.
        if (train.planned || !trains.has(train.id)) trains.set(train.id, train);
  return [...trains.values()];
}

/**
 * Minutes a train should have been gone from a station that is asked for it: first, and again
 * further back if it has not been there yet. The later it was seen, the more that says.
 */
const GONE_FOR = [3, 10];

/**
 * Where on its way to be looked for a train is, going by how far along its stops it should be.
 * The feed names the stops before a station, but not when the train is there.
 */
export function lastStop(
  path: readonly string[],
  {
    setsOff,
    planned,
    late,
    goneFor,
  }: Record<'setsOff' | 'planned', Date> & Record<'late' | 'goneFor', number>,
  now: Date,
): { name: string; planned: Date } | null {
  const step = (+planned - +setsOff) / path.length;
  const since = +now - +setsOff - Math.max(late, 0) * MINUTE;
  if (!path.length || since < 0) return null;
  let i = Math.min(path.length - 1, Math.max(0, Math.floor((since - goneFor * MINUTE) / step)));
  // DB does not find a station by a name with a stroke in it.
  while (i > 0 && path[i].includes('/')) i--;
  return { name: path[i], planned: new Date(+setsOff + i * step) };
}

export type LiveSighting = Extract<Sighting, { kind: 'live' }>;

/** Where a train on its way to a station was last seen, and how late it was there. */
async function lastSeen(
  train: StationTrain,
  now: Date,
): Promise<{ planned: Date; delay: number } | null> {
  const run = runOf(train.id);
  const setsOff = dbInstant(run?.start ?? '', now);
  const call = callOf(train, now);
  if (!run || !setsOff || !call) return null;
  const late = delayOf(call) ?? 0;
  let asked: string | null = null;
  for (const goneFor of GONE_FOR) {
    const where = { setsOff, planned: call.planned, late, goneFor };
    const stop = lastStop(train.ar?.path ?? [], where, now);
    // Asked already, and it was not there.
    if (!stop || stop.name === asked) break;
    asked = stop.name;
    const there = await namedStation(stop.name).catch((err: unknown) => {
      quiet(err);
      return null;
    });
    if (!there) continue;
    const find = async (from: number, to: number) =>
      (await trainsBetween(there, ago(stop.planned, -from), ago(stop.planned, -to))).find(
        (other) => runOf(other.id)?.run === run.run,
      );
    // Its time there is a guess, and may be in the hour before or after.
    const other = (await find(0, 0)) ?? (await find(-20, 20));
    const seen = other && delayGone(other, now);
    if (seen) return seen;
  }
  return null;
}

/** Where a train was last seen or, if it has not set off, the train it is formed from. */
export async function whereaboutsOf({ eva, train }: LiveSighting, now: Date): Promise<Whereabouts> {
  const setsOff = dbInstant(runOf(train.id)?.start ?? '', now);
  if (!setsOff) return {};
  const path = train.ar?.path ?? [];

  if (setsOff > now) {
    const start = path.length ? await namedStation(path[0]) : eva;
    if (!start) return {};
    const trains = await trainsBetween(start, new Date(+setsOff - TURN.max * MINUTE), setsOff);
    const incoming = incomingTrain(train, trains, now);
    if (!incoming) return {};
    const { other, ...known } = incoming;
    // In training, a train still on its way counts with its delay so far, not as punctual.
    const seen = known.arrived ? known.delay : (await lastSeen(other, now))?.delay;
    return { incoming: { ...known, ...(seen !== undefined && { seen }) } };
  }
  const seen = await lastSeen(train, now);
  return seen ? { seen } : {};
}

/** The model's inputs for a train at the station it was sighted at. */
export async function inputAt(
  sighting: LiveSighting,
  whereabouts: Whereabouts,
  now: Date,
): Promise<LateInput | null> {
  const trains = await trainsBetween(sighting.eva, ago(now, 90), now);
  return lateInput(sighting, trains, whereabouts, now);
}

let model: Promise<LateModel> | null = null;
let version: string | null = null;

/** The model, fetched the first time a journey needs it. */
function loadModel(): Promise<LateModel> {
  model ??= import('./late-model.ts').then(({ lateModel }) => {
    version = lateModel.version;
    return lateModel;
  });
  model.catch(() => (model = null));
  return model;
}

const inRange = (at: Date | null, now: Date) => {
  const lead = at ? minutesBetween(now, at) : NaN;
  return lead >= LEAD_RANGE[0] && lead <= LEAD_RANGE[1];
};

async function estimateAt(
  sighting: LiveSighting,
  side: Side,
  scheduled: Date,
  whereabouts: Whereabouts,
  now: Date,
): Promise<DelayEstimate | null> {
  const { train, event } = sighting;
  const planned = dbInstant(event.planned ?? '', now);
  if (event.cancelled || !planned) return null;
  if (side === 'ar' && train.dp?.planned) {
    const goes = dbInstant(train.dp.planned, now);
    if (!goes || minutesBetween(planned, goes) > LONGEST_STOP) return null;
  }
  const input = await inputAt(sighting, whereabouts, now);
  const said = input && predictLate(await loadModel(), input);
  if (!said) return null;
  // The model counts from DB's plan, the rider from the time on show, which can be minutes apart.
  const apart = minutesBetween(scheduled, planned);
  return {
    minutes: Math.max(0, Math.round(said.expected + apart)),
    warn: said.chance >= WARN_FROM && apart >= 0 && (input.shown ?? 0) + apart < LATE_MINUTES,
  };
}

/** No estimate is normal where a feed or the model does not answer. Anything else is a defect. */
function quiet(err: unknown): void {
  if (!(err instanceof LiveDataError)) console.error('No delay estimate:', err);
}

async function estimateLeg(leg: Leg, sides: readonly Side[], now: Date): Promise<void> {
  const planned = (side: Side) => (side === 'dp' ? leg.from : leg.to).scheduled;
  const wanted = sides.filter((side) => inRange(planned(side), now));
  const note = (found: Partial<Record<Side, DelayEstimate | null>>) => {
    const { from = null, to = null } = leg.estimate ?? {};
    // Only of the ends asked about: the other's may come from another call.
    const next = {
      from: sides.includes('dp') ? (found.dp ?? null) : from,
      to: sides.includes('ar') ? (found.ar ?? null) : to,
    };
    leg.estimate = next.from || next.to ? next : undefined;
  };
  // What was expected before has no say any more, also where nothing takes its place.
  if (!leg.transit || leg.cancelled || !wanted.length) return note({});
  const ends = await sightLeg(leg);
  const live = (side: Side) => (ends?.[side]?.kind === 'live' ? ends[side] : null);
  const known = wanted.flatMap((side) => {
    const sighting = live(side);
    return sighting && lateCategory(sighting.train) ? [{ side, sighting }] : [];
  });
  if (!known.length) return note({});
  // One place for both ends. The way to the first stop it has yet to reach leads there.
  const whereabouts = await whereaboutsOf(known[0].sighting, now).catch((err: unknown) => {
    quiet(err);
    return {};
  });
  const found = await Promise.all(
    known.map(async ({ side, sighting }) => [
      side,
      await estimateAt(sighting, side, planned(side)!, whereabouts, now),
    ]),
  );
  note(Object.fromEntries(found) as Partial<Record<Side, DelayEstimate | null>>);
}

/**
 * Works out the delays to expect on these journeys and notes them on their legs. For a list,
 * `ends` keeps to what a row shows: how the first service leaves and the last arrives. Resolves
 * to whether there is anything to show; a train without an estimate just has none.
 */
export async function estimateDelays(
  itineraries: readonly Itinerary[],
  scope: 'ends' | 'all',
  now = new Date(),
): Promise<boolean> {
  const legs = itineraries.flatMap((itinerary) => {
    const services = itinerary.legs.filter((leg) => leg.transit);
    return services.map((leg, i) => {
      const sides: Side[] = [];
      if (scope === 'all' || i === 0) sides.push('dp');
      if (scope === 'all' || i === services.length - 1) sides.push('ar');
      return { leg, sides };
    });
  });
  await Promise.all(legs.map(({ leg, sides }) => estimateLeg(leg, sides, now).catch(quiet)));
  return legs.some(({ leg }) => leg.estimate);
}

/** The estimate for one end of a service while it holds: close to the time, DB knows better. */
export function currentEstimate(leg: Leg, end: 'from' | 'to', now: Date): DelayEstimate | null {
  return !leg.cancelled && inRange(leg[end].scheduled, now) ? (leg.estimate?.[end] ?? null) : null;
}

/**
 * Whether estimates for this journey are still to come: Deutsche Bahn has its next train of a
 * kind the model covers, but it is too far ahead. Which kind is only known for sure up close.
 */
export function estimateLater(itinerary: Itinerary, now: Date): boolean {
  const next = itinerary.legs.find((leg) => leg.transit && leg.from.scheduled! > now);
  return (
    !!next?.dbLive?.from &&
    !next.cancelled &&
    COVERED_MODES.has(next.mode) &&
    minutesBetween(now, next.from.scheduled!) > LEAD_RANGE[1]
  );
}

/** The last day of delays the model has learned from, `YYYY-MM-DD`, once it is loaded. */
export const learnedUntil = (): string | null => version;

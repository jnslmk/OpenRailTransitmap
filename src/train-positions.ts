import type { Mode } from '../shared/lnvg.ts';
import { approxMetres } from './itinerary.ts';
import { LiveDataError, request } from './live.ts';
import { decodePolyline } from './routing.ts';
import { refKey } from './search.ts';

type Coordinate = [number, number];
export type TrainBounds = [west: number, south: number, east: number, north: number];
export type TrainMode = Extract<Mode, 'regional' | 'suburban' | 'longdistance' | 'tram'>;
export const TRAIN_MODES: readonly TrainMode[] = ['regional', 'suburban', 'longdistance', 'tram'];

const FEED_MODES = new Map<string, TrainMode>([
  ['REGIONAL_RAIL', 'regional'],
  ['REGIONAL_FAST_RAIL', 'regional'],
  ['SUBURBAN', 'suburban'],
  ['LONG_DISTANCE', 'longdistance'],
  ['HIGHSPEED_RAIL', 'longdistance'],
  ['NIGHT_RAIL', 'longdistance'],
  ['TRAM', 'tram'],
  // Stadtbahn lines the map draws as trams. U-Bahn runs under this too, so only
  // a vehicle that matches a drawn tram line is shown (`subway` below).
  ['SUBWAY', 'tram'],
]);
const MINUTE = 60_000;
// A straight time-to-distance estimate becomes visibly misleading over long runs.
const MAX_POINT_INTERVAL = 20 * MINUTE;
const MAX_INTERCITY_INTERVAL = 60 * MINUTE;
const MAX_DWELL_INTERVAL = 5 * MINUTE;

export interface Stop {
  name: string;
  stopId?: string;
  parentId?: string;
  tz?: string;
  lat?: number;
  lon?: number;
}

function stopLocation({ stopId, lon, lat }: Stop): { stopId?: string; at?: Coordinate } {
  return { stopId, at: lon !== undefined && lat !== undefined ? [lon, lat] : undefined };
}

export interface FeedTrainSegment {
  trips: { tripId: string; displayName?: string; routeShortName?: string }[];
  mode: string;
  from: Stop;
  to: Stop;
  departure: string;
  arrival: string;
  realTime: boolean;
  scheduledDeparture?: string;
  scheduledArrival?: string;
  polyline: string;
}

export interface Segment {
  label: string;
  routeShortName?: string;
  mode: TrainMode;
  subway?: true;
  departure: number;
  arrival: number;
  from: Stop;
  to: Stop;
  realTime: boolean;
  scheduledDeparture: number;
  scheduledArrival: number;
  path: Coordinate[];
  distances: number[];
  bounds: TrainBounds;
  /** Set where the times come from VBN's delays, not from Transitous. */
  source?: 'vbn';
}

export type TrainRuns = Map<string, Segment[]>;

interface PositionDetails {
  id: string;
  label: string;
  routeShortName?: string;
  mode: TrainMode;
  /** The feed calls it subway: show it only as a tram line the map draws. */
  subway?: true;
  realTime: boolean;
  source?: 'vbn';
  fromStop: ReturnType<typeof stopLocation>;
  toStop: ReturnType<typeof stopLocation>;
  from: string;
  to: string;
  nextTime: number;
  /** `nextTime` by the timetable, which is how another source knows the train. */
  nextPlanned: number;
  /** The stop on the other side of `to`: behind a moving train, ahead of a waiting one. */
  beyond: string;
  timezone?: string;
}

export type TrainPosition = PositionDetails & { kind: 'point' | 'dwell'; at: Coordinate };

export async function fetchTrainRuns(
  [west, south, east, north]: TrainBounds,
  zoom: number,
  precision: number,
  now: number,
  signal: AbortSignal,
): Promise<TrainRuns> {
  const segments = await request<FeedTrainSegment[]>(
    '/map/trips',
    {
      min: `${south},${west}`,
      max: `${north},${east}`,
      zoom: String(zoom),
      startTime: new Date(now - MINUTE).toISOString(),
      endTime: new Date(now + 2 * MINUTE).toISOString(),
      precision: String(precision),
    },
    signal,
    'v6',
  );
  if (!Array.isArray(segments)) throw new LiveDataError('Invalid map trips response');
  return readTrainRuns(segments, precision);
}

/** Null for a path there is nothing to move along. */
export function measurePath(
  path: Coordinate[],
): Pick<Segment, 'path' | 'distances' | 'bounds'> | null {
  if (path.length < 2) return null;
  const distances = [0];
  const bounds: TrainBounds = [path[0][0], path[0][1], path[0][0], path[0][1]];
  for (let i = 1; i < path.length; i++) {
    distances.push(distances[i - 1] + approxMetres(path[i - 1], path[i]));
    const [lon, lat] = path[i];
    bounds[0] = Math.min(bounds[0], lon);
    bounds[1] = Math.min(bounds[1], lat);
    bounds[2] = Math.max(bounds[2], lon);
    bounds[3] = Math.max(bounds[3], lat);
  }
  return distances.at(-1) ? { path, distances, bounds } : null;
}

/** The order `trainPositions` expects a run's legs in: latest first. */
export function sortRun(run: Segment[]): Segment[] {
  return run.sort((a, b) => b.departure - a.departure || Number(b.realTime) - Number(a.realTime));
}

export function readTrainRuns(segments: FeedTrainSegment[], precision = 5): TrainRuns {
  const runs: TrainRuns = new Map();

  for (const raw of segments) {
    const mode = FEED_MODES.get(raw.mode);
    if (!mode || !raw.polyline || !raw.from || !raw.to) continue;
    const departure = Date.parse(raw.departure);
    const arrival = Date.parse(raw.arrival);
    if (!Number.isFinite(departure) || !Number.isFinite(arrival) || arrival <= departure) continue;
    const shape = measurePath(decodePolyline(raw.polyline, precision));
    if (!shape) continue;

    for (const trip of raw.trips ?? []) {
      if (!trip.tripId) continue;
      const segment = {
        label: trip.displayName || trip.routeShortName || (mode === 'tram' ? 'Tram' : 'Train'),
        routeShortName: trip.routeShortName,
        mode,
        ...(raw.mode === 'SUBWAY' ? { subway: true as const } : {}),
        departure,
        arrival,
        from: raw.from,
        to: raw.to,
        realTime: raw.realTime,
        scheduledDeparture: Date.parse(raw.scheduledDeparture ?? '') || departure,
        scheduledArrival: Date.parse(raw.scheduledArrival ?? '') || arrival,
        ...shape,
      };
      const run = runs.get(trip.tripId);
      if (run) run.push(segment);
      else runs.set(trip.tripId, [segment]);
    }
  }
  runs.forEach(sortRun);
  return runs;
}

function pointAlong({ path, distances }: Segment, progress: number): Coordinate {
  const target = progress * distances[distances.length - 1];
  let lo = 0;
  let hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (distances[mid] <= target) lo = mid;
    else hi = mid;
  }
  const length = distances[hi] - distances[lo];
  const fraction = length ? (target - distances[lo]) / length : 0;
  const [lon, lat] = path[lo];
  return [lon + (path[hi][0] - lon) * fraction, lat + (path[hi][1] - lat) * fraction];
}

function contains([west, south, east, north]: TrainBounds, [lon, lat]: Coordinate): boolean {
  return lon >= west && lon <= east && lat >= south && lat <= north;
}

function intersects(a: TrainBounds, b: TrainBounds): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function stationKey(stop: Stop): string | undefined {
  const id = stop.parentId || stop.stopId;
  // German IFOPT identifiers may have a feed prefix and platform suffix.
  const station = id?.match(/(?:^|_)(de:\d+:[^:_]+)/i)?.[1];
  return station ?? id?.replace(/(?:_G)+$/, '');
}

function sameStation(a: Stop, b: Stop): boolean {
  const key = stationKey(a);
  if (key && key === stationKey(b)) return true;
  const from = stopLocation(a).at;
  const to = stopLocation(b).at;
  return !!from && !!to && approxMetres(from, to) <= 250;
}

export function trainPositions(
  runs: TrainRuns,
  now: number,
  modes: ReadonlySet<Mode>,
  viewport: TrainBounds,
): TrainPosition[] {
  const services = new Map<string, { position: TrainPosition; leg: Segment }[]>();
  // Feed copies can have different trip IDs, labels and platforms. Require
  // both planned times and both stations before preferring a live copy.
  function add(position: TrainPosition, leg: Segment) {
    const key = JSON.stringify([
      leg.mode,
      refKey(leg.label.replace(/\s*\(\d+\)\s*$/, '')),
      Math.floor(leg.scheduledDeparture / MINUTE),
      Math.floor(leg.scheduledArrival / MINUTE),
    ]);
    const copies = services.get(key);
    if (!copies) {
      services.set(key, [{ position, leg }]);
      return;
    }
    const duplicate = copies.findIndex(
      (copy) => sameStation(copy.leg.from, leg.from) && sameStation(copy.leg.to, leg.to),
    );
    if (duplicate === -1) copies.push({ position, leg });
    else {
      // Transitous's own live times win over the ones worked out from VBN.
      const { leg: kept } = copies[duplicate];
      if (leg.realTime && (!kept.realTime || (kept.source && !leg.source)))
        copies[duplicate] = { position, leg };
    }
  }
  for (const [id, run] of runs) {
    const isActive = (leg: Segment) => leg.departure <= now && now < leg.arrival;
    const active = run.find((leg) => leg.realTime && isActive(leg)) ?? run.find(isActive);
    if (active) {
      const duration = active.arrival - active.departure;
      const limit = active.mode === 'longdistance' ? MAX_INTERCITY_INTERVAL : MAX_POINT_INTERVAL;
      if (!modes.has(active.mode) || duration > limit || !intersects(active.bounds, viewport))
        continue;
      const details = {
        id,
        label: active.label,
        routeShortName: active.routeShortName,
        mode: active.mode,
        ...(active.subway ? { subway: true as const } : {}),
        realTime: active.realTime,
        source: active.source,
        fromStop: stopLocation(active.from),
        toStop: stopLocation(active.to),
        from: active.from.name,
        to: active.to.name,
        nextTime: active.arrival,
        nextPlanned: active.scheduledArrival,
        beyond: active.from.name,
        timezone: active.to.tz,
      };
      const at = pointAlong(active, (now - active.departure) / duration);
      if (contains(viewport, at)) add({ ...details, kind: 'point', at }, active);
      continue;
    }

    const next = run.filter((leg) => leg.departure > now).at(-1);
    const previous = run.find((leg) => leg.arrival <= now);
    if (
      !next ||
      !previous ||
      next.realTime !== previous.realTime ||
      !modes.has(next.mode) ||
      !next.from.stopId ||
      previous.to.stopId !== next.from.stopId ||
      next.departure - previous.arrival > MAX_DWELL_INTERVAL
    )
      continue;

    const at = previous.path[previous.path.length - 1];
    if (contains(viewport, at))
      add(
        {
          id,
          label: next.label,
          routeShortName: next.routeShortName,
          mode: next.mode,
          ...(next.subway ? { subway: true as const } : {}),
          realTime: next.realTime,
          source: next.source,
          fromStop: stopLocation(next.from),
          toStop: stopLocation(next.to),
          kind: 'dwell',
          at,
          from: previous.from.name,
          to: next.from.name,
          nextTime: next.departure,
          nextPlanned: next.scheduledDeparture,
          beyond: next.to.name,
          timezone: next.from.tz,
        },
        next,
      );
  }
  return [...services.values()].flatMap((copies) => copies.map(({ position }) => position));
}

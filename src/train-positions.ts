import type { Mode } from '../shared/lnvg.ts';
import { approxMetres } from './itinerary.ts';
import { LiveDataError, request } from './live.ts';
import { decodePolyline } from './routing.ts';

type Coordinate = [number, number];
export type TrainBounds = [west: number, south: number, east: number, north: number];
export type TrainMode = Extract<Mode, 'regional' | 'suburban' | 'longdistance' | 'tram'>;
export const TRAIN_MODES: readonly TrainMode[] = ['regional', 'suburban', 'longdistance', 'tram'];

const FEED_MODES = new Map<string, TrainMode>([
  ['REGIONAL_RAIL', 'regional'],
  ['SUBURBAN', 'suburban'],
  ['LONG_DISTANCE', 'longdistance'],
  ['HIGHSPEED_RAIL', 'longdistance'],
  ['NIGHT_RAIL', 'longdistance'],
  ['TRAM', 'tram'],
]);
const MINUTE = 60_000;
// A straight time-to-distance estimate becomes visibly misleading over long runs.
const MAX_POINT_INTERVAL = 20 * MINUTE;
const MAX_DWELL_INTERVAL = 5 * MINUTE;
const PRECISION = 5;

interface Stop {
  name: string;
  stopId?: string;
  tz?: string;
  lat?: number;
  lon?: number;
}

function stopLocation({ stopId, lon, lat }: Stop): { stopId?: string; at?: Coordinate } {
  return { stopId, at: lon !== undefined && lat !== undefined ? [lon, lat] : undefined };
}

export interface FeedTrainSegment {
  trips: { tripId: string; displayName?: string }[];
  mode: string;
  from: Stop;
  to: Stop;
  departure: string;
  arrival: string;
  realTime: boolean;
  polyline: string;
}

interface Segment {
  label: string;
  mode: TrainMode;
  departure: number;
  arrival: number;
  from: Stop;
  to: Stop;
  realTime: boolean;
  path: Coordinate[];
  distances: number[];
  bounds: TrainBounds;
}

export type TrainRuns = Map<string, Segment[]>;

interface PositionDetails {
  id: string;
  label: string;
  mode: TrainMode;
  realTime: boolean;
  fromStop: ReturnType<typeof stopLocation>;
  toStop: ReturnType<typeof stopLocation>;
  from: string;
  to: string;
  nextTime: number;
  timezone?: string;
}

export type TrainPosition = PositionDetails & { kind: 'point' | 'dwell'; at: Coordinate };

export async function fetchTrainRuns(
  [west, south, east, north]: TrainBounds,
  zoom: number,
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
      precision: String(PRECISION),
    },
    signal,
    'v6',
  );
  if (!Array.isArray(segments)) throw new LiveDataError('Invalid map trips response');
  return readTrainRuns(segments);
}

export function readTrainRuns(segments: FeedTrainSegment[]): TrainRuns {
  const runs: TrainRuns = new Map();

  for (const raw of segments) {
    const mode = FEED_MODES.get(raw.mode);
    if (!mode || !raw.polyline || !raw.from || !raw.to) continue;
    const departure = Date.parse(raw.departure);
    const arrival = Date.parse(raw.arrival);
    if (!Number.isFinite(departure) || !Number.isFinite(arrival) || arrival <= departure) continue;
    const path = decodePolyline(raw.polyline, PRECISION);
    if (path.length < 2) continue;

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
    if (!distances.at(-1)) continue;

    for (const trip of raw.trips ?? []) {
      if (!trip.tripId) continue;
      const segment = {
        label: trip.displayName || (mode === 'tram' ? 'Tram' : 'Train'),
        mode,
        departure,
        arrival,
        from: raw.from,
        to: raw.to,
        realTime: raw.realTime,
        path,
        distances,
        bounds,
      };
      const run = runs.get(trip.tripId);
      if (run) run.push(segment);
      else runs.set(trip.tripId, [segment]);
    }
  }
  for (const run of runs.values()) {
    run.sort((a, b) => b.departure - a.departure || Number(b.realTime) - Number(a.realTime));
  }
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

export function trainPositions(
  runs: TrainRuns,
  now: number,
  modes: ReadonlySet<Mode>,
  viewport: TrainBounds,
): TrainPosition[] {
  const positions: TrainPosition[] = [];
  for (const [id, run] of runs) {
    const isActive = (leg: Segment) => leg.departure <= now && now < leg.arrival;
    const active = run.find((leg) => leg.realTime && isActive(leg)) ?? run.find(isActive);
    if (active) {
      const duration = active.arrival - active.departure;
      if (
        (!active.realTime && active.mode !== 'tram') ||
        !modes.has(active.mode) ||
        duration > MAX_POINT_INTERVAL ||
        !intersects(active.bounds, viewport)
      )
        continue;
      const details = {
        id,
        label: active.label,
        mode: active.mode,
        realTime: active.realTime,
        fromStop: stopLocation(active.from),
        toStop: stopLocation(active.to),
        from: active.from.name,
        to: active.to.name,
        nextTime: active.arrival,
        timezone: active.to.tz,
      };
      const at = pointAlong(active, (now - active.departure) / duration);
      if (contains(viewport, at)) positions.push({ ...details, kind: 'point', at });
      continue;
    }

    const next = run.filter((leg) => leg.departure > now).at(-1);
    const previous = run.find((leg) => leg.arrival <= now);
    if (
      !next ||
      !previous ||
      next.realTime !== previous.realTime ||
      (!next.realTime && next.mode !== 'tram') ||
      !modes.has(next.mode) ||
      !next.from.stopId ||
      previous.to.stopId !== next.from.stopId ||
      next.departure - previous.arrival > MAX_DWELL_INTERVAL
    )
      continue;

    const at = previous.path[previous.path.length - 1];
    if (contains(viewport, at))
      positions.push({
        id,
        label: next.label,
        mode: next.mode,
        realTime: next.realTime,
        fromStop: stopLocation(next.from),
        toStop: stopLocation(next.to),
        kind: 'dwell',
        at,
        from: previous.from.name,
        to: next.from.name,
        nextTime: next.departure,
        timezone: next.from.tz,
      });
  }
  return positions;
}

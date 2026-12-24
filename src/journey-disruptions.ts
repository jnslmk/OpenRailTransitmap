/**
 * Which of the disruptions on the network lie on a train's way.
 *
 * DB's register names sections of track, not trains, so all that can be said is
 * that the train is due to pass one while it lasts. Whether that is why it is
 * late, or whether it is affected at all, stays open, and the text says so.
 */
import type { Disruption, DisruptionMode } from '../shared/disruptions.ts';
import { dbTime } from './iris.ts';
import type { Leg } from './routing.ts';

type Point = [number, number];

const MODES: Record<string, DisruptionMode> = {
  HIGHSPEED_RAIL: 'long-distance',
  LONG_DISTANCE: 'long-distance',
  NIGHT_RAIL: 'long-distance',
  REGIONAL_FAST_RAIL: 'regional',
  REGIONAL_RAIL: 'regional',
  RAIL: 'regional',
  SUBURBAN: 'regional',
  METRO: 'regional',
};

/** The two sources draw one track this far apart at most. */
const SAME_TRACK_M = 80;
/** A station is marked at one point, and its tracks spread out from there. */
const AT_STATION_M = 250;
/** Shared for less than this, two lines may only cross. */
const SHARED_M = 500;
const STEP_M = 50;

const M_PER_DEGREE = 111_320;

/** The path in metres around `origin`, kept to what comes near the points asked about. */
function near(path: readonly Point[], points: readonly Point[], reach: number) {
  const [lon0, lat0] = points[0];
  const east = M_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180);
  const flat = ([lon, lat]: Point): Point => [(lon - lon0) * east, (lat - lat0) * M_PER_DEGREE];
  const wanted = points.map(flat);
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  // In degrees and before anything else: a path has thousands of points, and
  // most of the network's disruptions are nowhere near it.
  const [w, e] = [Math.min(...lons) - reach / east, Math.max(...lons) + reach / east];
  const [s, n] = [
    Math.min(...lats) - reach / M_PER_DEGREE,
    Math.max(...lats) + reach / M_PER_DEGREE,
  ];
  const segments: [Point, Point][] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (a[0] < w && b[0] < w) continue;
    if (a[0] > e && b[0] > e) continue;
    if (a[1] < s && b[1] < s) continue;
    if (a[1] > n && b[1] > n) continue;
    segments.push([flat(a), flat(b)]);
  }
  const within = ([x, y]: Point, [[ax, ay], [bx, by]]: [Point, Point]) => {
    const [dx, dy] = [bx - ax, by - ay];
    const length = dx * dx + dy * dy;
    const along = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    const [offX, offY] = [x - ax - along * dx, y - ay - along * dy];
    return offX * offX + offY * offY <= reach * reach;
  };
  // Points come in order, so the next is mostly near what the last one was.
  let last = 0;
  const isNear = (point: Point) => {
    if (within(point, segments[last])) return true;
    const found = segments.findIndex((segment) => within(point, segment));
    if (found >= 0) last = found;
    return found >= 0;
  };
  return { wanted, isNear: segments.length ? isNear : () => false };
}

/** Whether a path runs along a section of track, not merely across it. */
function runsAlong(path: readonly Point[], section: readonly Point[]): boolean {
  const { wanted, isNear } = near(path, section, SAME_TRACK_M);
  const lengths = wanted
    .slice(1)
    .map(([x, y], i) => Math.hypot(x - wanted[i][0], y - wanted[i][1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const enough = Math.min(SHARED_M, total / 2);
  let shared = 0;
  for (let i = 0; total && i < lengths.length; i++) {
    const [[ax, ay], [bx, by]] = [wanted[i], wanted[i + 1]];
    const steps = Math.max(1, Math.ceil(lengths[i] / STEP_M));
    for (let k = 0; k < steps; k++) {
      const at = (k + 0.5) / steps;
      if (isNear([ax + (bx - ax) * at, ay + (by - ay) * at])) shared += lengths[i] / steps;
    }
    if (shared >= enough) return true;
  }
  return false;
}

const passes = (path: readonly Point[], d: Disruption) =>
  d.geometry.some((g) =>
    g.type === 'Point'
      ? near(path, [g.coordinates], AT_STATION_M).isNear([0, 0])
      : g.coordinates.length > 1 && runsAlong(path, g.coordinates),
  );

// Tracks do not move: worked out once for a path and an answer of the feed,
// however often the times are looked at again.
const passed = new WeakMap<object, WeakMap<object, Disruption[]>>();

function alongPath(path: Point[], disruptions: Disruption[]): Disruption[] {
  let byFeed = passed.get(path);
  if (!byFeed) passed.set(path, (byFeed = new WeakMap()));
  let found = byFeed.get(disruptions);
  if (!found)
    byFeed.set(
      disruptions,
      (found = path.length > 1 ? disruptions.filter((d) => passes(path, d)) : []),
    );
  return found;
}

/** DB's `2026-12-23T19:18:31`, Berlin wall clock, as `dbTime` writes a time. */
const wallTime = (value: string) => value.slice(2).replace(/\D/g, '').slice(0, 10);

/** What a disruption does to trains of this mode; empty if it spares them. */
export const effectsOn = (d: Disruption, mode: string) =>
  d.effects.flatMap(({ effect, modes }) => (modes.includes(MODES[mode]) ? [effect] : []));

/** The disruptions a train is due to pass while they last, the worst and newest first. */
export function disruptionsOnLeg(leg: Leg, disruptions: Disruption[]): Disruption[] {
  if (!MODES[leg.mode] || leg.cancelled) return [];
  const leaves = leg.from.actual ?? leg.from.scheduled;
  const arrives = leg.to.actual ?? leg.to.scheduled;
  if (!leaves || !arrives) return [];
  const [from, to] = [dbTime(leaves), dbTime(arrives)];
  return alongPath(leg.path, disruptions)
    .filter(
      (d) =>
        effectsOn(d, leg.mode).length &&
        (!d.begin || wallTime(d.begin) <= to) &&
        (!d.end || wallTime(d.end) >= from),
    )
    .sort((a, b) => Number(b.severe) - Number(a.severe) || b.begin.localeCompare(a.begin));
}

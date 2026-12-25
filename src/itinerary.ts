import { textOn } from '../shared/lnvg.ts';
import { t } from './strings.ts';
import { platformMoved, sameTrack } from './iris.ts';
import { BIKE_MODES, type Itinerary, type Leg, type LegPlace } from './routing.ts';

// Okabe–Ito hues, with darker amber for contrast against the white route casing.
// Journey colours are independent of official route identities.
export const BIKE_LEG_COLOUR = '#3b5266';

export function resolvePlaceName(rawName: string, fallbackName?: string | null): string {
  const name = rawName.trim();
  if (!/^(start|end)$/i.test(name)) return name;
  const fallback = fallbackName?.trim();
  return fallback && !/^(start|end)$/i.test(fallback)
    ? fallback
    : /^start$/i.test(name)
      ? t().planOrigin
      : t().planDestination;
}

export function stationKey(name: string): string {
  return name
    .toLocaleLowerCase()
    .replace(/\bhbf\b/g, 'hauptbahnhof')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const JOURNEY_COLOURS = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#a66f00'];

export type JourneyFocus = { kind: 'leg' | 'change'; index: number } | null;

export interface JourneyLeg {
  leg: Leg;
  index: number;
  number: number | null;
  colour: string;
  textColour: string;
}

export interface Interchange {
  number: number;
  arrivalIndex: number;
  departureIndex: number;
  connectionIndices: number[];
  arrival: LegPlace;
  departure: LegPlace;
  walkingSeconds: number;
  /** Null where any part of the walk has no published length. */
  walkingMetres: number | null;
  /** Whether each side's time comes from a live feed rather than the timetable. */
  arrivalLive: boolean;
  departureLive: boolean;
  label: string;
  hasWalking: boolean;
  at: [number, number];
  path: [number, number][];
}

export interface TransferPlatforms {
  arrivalTrack: string | null;
  arrivalScheduledTrack: string | null;
  arrivalChanged: boolean;
  departureTrack: string | null;
  departureScheduledTrack: string | null;
  departureChanged: boolean;
  sameStation: boolean;
  samePlatform: boolean;
}

function normalizedTrack(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Platform metadata for a single transfer card. Never fabricates missing
 * platforms, and only flags same-platform transfers when both sides are at the
 * same station and publish matching non-empty tracks.
 */
export function transferPlatforms(change: Interchange): TransferPlatforms {
  const sameStation =
    stationKey(change.arrival.name) === stationKey(change.departure.name) ||
    (!!change.arrival.stopId && change.arrival.stopId === change.departure.stopId);
  const arrivalTrack = normalizedTrack(change.arrival.track);
  const arrivalScheduledTrack = normalizedTrack(change.arrival.scheduledTrack);
  const departureTrack = normalizedTrack(change.departure.track);
  const departureScheduledTrack = normalizedTrack(change.departure.scheduledTrack);
  const arrivalChanged =
    !!arrivalTrack && !!arrivalScheduledTrack && platformMoved(arrivalTrack, arrivalScheduledTrack);
  const departureChanged =
    !!departureTrack &&
    !!departureScheduledTrack &&
    platformMoved(departureTrack, departureScheduledTrack);
  // Another day's platform is no promise that the two trains will share one.
  const samePlatform =
    sameStation &&
    !change.arrival.trackUsual &&
    !change.departure.trackUsual &&
    !!arrivalTrack &&
    !!departureTrack &&
    sameTrack(arrivalTrack, departureTrack);
  return {
    arrivalTrack,
    arrivalScheduledTrack,
    arrivalChanged,
    departureTrack,
    departureScheduledTrack,
    departureChanged,
    sameStation,
    samePlatform,
  };
}

export function journeyView(itinerary: Itinerary): {
  legs: JourneyLeg[];
  interchanges: Interchange[];
} {
  let transitNumber = 0;
  const legs = itinerary.legs.map((leg, index) => {
    const number = leg.transit ? ++transitNumber : null;
    const colour = number
      ? JOURNEY_COLOURS[(number - 1) % JOURNEY_COLOURS.length]
      : BIKE_MODES.has(leg.mode)
        ? BIKE_LEG_COLOUR
        : '#1a1a1a';
    return {
      leg,
      index,
      number,
      colour,
      textColour: textOn(colour),
    };
  });
  const interchanges: Interchange[] = [];
  let previous: JourneyLeg | undefined;
  for (const next of legs) {
    if (!next.leg.transit) continue;
    if (previous) {
      const arrival = previous.leg.to;
      const departure = next.leg.from;
      const connections = legs.slice(previous.index + 1, next.index);
      const sameStation =
        stationKey(arrival.name) === stationKey(departure.name) ||
        (!!arrival.stopId && arrival.stopId === departure.stopId);
      const walkPath = connections
        .filter(({ leg }) => leg.mode === 'WALK')
        .flatMap(({ leg }) => leg.path);
      interchanges.push({
        number: interchanges.length + 1,
        arrivalIndex: previous.index,
        departureIndex: next.index,
        connectionIndices: connections.map(({ index }) => index),
        arrival,
        departure,
        walkingSeconds: connections.reduce(
          (seconds, { leg }) => seconds + (leg.mode === 'WALK' ? leg.seconds : 0),
          0,
        ),
        walkingMetres: connections.reduce<number | null>(
          (metres, { leg }) =>
            leg.mode !== 'WALK'
              ? metres
              : metres === null || leg.metres === null
                ? null
                : metres + leg.metres,
          0,
        ),
        arrivalLive: previous.leg.realTime,
        departureLive: next.leg.realTime,
        hasWalking: connections.some(({ leg }) => leg.mode === 'WALK'),
        label: sameStation ? arrival.name : `${arrival.name} → ${departure.name}`,
        at: (walkPath.length >= 2 && pathMidpoint(walkPath)) || [
          (arrival.lon + departure.lon) / 2,
          (arrival.lat + departure.lat) / 2,
        ],
        path: [
          [arrival.lon, arrival.lat],
          ...connections.flatMap(({ leg }) =>
            leg.path.length
              ? leg.path
              : [
                  [leg.from.lon, leg.from.lat] as [number, number],
                  [leg.to.lon, leg.to.lat] as [number, number],
                ],
          ),
          [departure.lon, departure.lat],
        ],
      });
    }
    previous = next;
  }
  return { legs, interchanges };
}

/** Approximate planar distance in metres between two [lon, lat] points. */
export function approxMetres(a: [number, number], b: [number, number]): number {
  const cos = Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  const dx = (b[0] - a[0]) * 111320 * cos;
  const dy = (b[1] - a[1]) * 111320;
  return Math.hypot(dx, dy);
}

/** Maximum gap (metres) across which adjacent leg ends snap to meet cleanly. */
const SNAP_GAP_M = 180;

/**
 * Return snapped LineString paths for every leg in `view` so consecutive legs
 * and zero-walk transfers meet cleanly without floating endpoint gaps.
 */
export function snappedLegPaths(view: {
  legs: JourneyLeg[];
  interchanges: Interchange[];
}): [number, number][][] {
  const paths = view.legs.map(({ leg }): [number, number][] =>
    leg.path.length >= 2
      ? leg.path.map(([lon, lat]) => [lon, lat])
      : [
          [leg.from.lon, leg.from.lat],
          [leg.to.lon, leg.to.lat],
        ],
  );

  // Snap consecutive legs whose endpoints sit within SNAP_GAP_M to their midpoint.
  for (let i = 0; i < paths.length - 1; i++) {
    const cur = paths[i];
    const next = paths[i + 1];
    if (cur.length < 2 || next.length < 2) continue;
    const end = cur[cur.length - 1];
    const start = next[0];
    const gap = approxMetres(end, start);
    if (gap > 0 && gap <= SNAP_GAP_M) {
      const mid: [number, number] = [(end[0] + start[0]) / 2, (end[1] + start[1]) / 2];
      cur[cur.length - 1] = mid;
      next[0] = mid;
    }
  }

  // For interchanges with no walking geometry (or zero-second platform changes),
  // snap both arriving and departing transit legs directly into change.at.
  for (const change of view.interchanges) {
    const hasWalkGeom = change.connectionIndices.some(
      (idx) => (view.legs[idx]?.leg.path.length ?? 0) >= 2 && view.legs[idx].leg.seconds > 0,
    );
    if (hasWalkGeom) continue;
    const arr = paths[change.arrivalIndex];
    const dep = paths[change.departureIndex];
    if (arr && arr.length >= 2 && approxMetres(arr[arr.length - 1], change.at) <= SNAP_GAP_M) {
      arr[arr.length - 1] = [...change.at];
    }
    if (dep && dep.length >= 2 && approxMetres(dep[0], change.at) <= SNAP_GAP_M) {
      dep[0] = [...change.at];
    }
  }

  return paths;
}

/**
 * Compute perpendicular offset ordinals for transit legs that share a corridor
 * (e.g. out-and-back or parallel S-Bahn + ICE segments) so neither hides the other.
 * Returns a map from leg index to centred offset (-0.5, +0.5, etc.); non-overlapping
 * legs get 0.
 */
export function legOverlapOffsets(
  legs: readonly JourneyLeg[],
  paths: readonly [number, number][][],
): Map<number, number> {
  const offsets = new Map<number, number>();
  const transitIndices = legs.filter((l) => l.leg.transit).map((l) => l.index);
  for (const idx of transitIndices) offsets.set(idx, 0);
  if (transitIndices.length < 2) return offsets;

  // Bucket coordinates at ~0.005 deg (~350-550m) to detect shared track corridors.
  const cellOf = ([lon, lat]: [number, number]) =>
    `${Math.round(lon * 200)},${Math.round(lat * 200)}`;
  const cellsByLeg = new Map<number, Set<string>>();
  for (const idx of transitIndices) {
    const cells = new Set<string>();
    for (const pt of paths[idx] ?? []) cells.add(cellOf(pt));
    cellsByLeg.set(idx, cells);
  }

  // Build connected components of transit legs sharing >= 2 corridor cells
  // (1 cell is just the transfer station itself).
  const adj = new Map<number, Set<number>>(transitIndices.map((i) => [i, new Set()]));
  for (let a = 0; a < transitIndices.length; a++) {
    for (let b = a + 1; b < transitIndices.length; b++) {
      const ia = transitIndices[a];
      const ib = transitIndices[b];
      const ca = cellsByLeg.get(ia)!;
      const cb = cellsByLeg.get(ib)!;
      let shared = 0;
      for (const c of ca) {
        if (cb.has(c) && ++shared >= 2) break;
      }
      if (shared >= 2) {
        adj.get(ia)!.add(ib);
        adj.get(ib)!.add(ia);
      }
    }
  }

  const visited = new Set<number>();
  for (const start of transitIndices) {
    if (visited.has(start)) continue;
    const comp: number[] = [];
    const stack = [start];
    const directions = new Map<number, number>([[start, 1]]);
    visited.add(start);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nxt of adj.get(cur)!) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          const shared = cellsByLeg.get(cur)!;
          const other = cellsByLeg.get(nxt)!;
          const currentCells = (paths[cur] ?? []).map(cellOf).filter((cell) => other.has(cell));
          const nextCells = (paths[nxt] ?? []).map(cellOf).filter((cell) => shared.has(cell));
          // If shared cells disappear, retain the current direction deterministically.
          const opposite =
            currentCells.length > 0 &&
            nextCells.length > 0 &&
            nextCells.indexOf(currentCells[0]) >
              nextCells.lastIndexOf(currentCells[currentCells.length - 1]);
          directions.set(nxt, directions.get(cur)! * (opposite ? -1 : 1));
          stack.push(nxt);
        }
      }
    }
    if (comp.length < 2) continue;
    comp.sort((x, y) => x - y);
    comp.forEach((legIdx, pos) => {
      offsets.set(legIdx, (pos - (comp.length - 1) / 2) * directions.get(legIdx)!);
    });
  }

  return offsets;
}

/** Approximate length in metres, independent of vertex density. */
export function pathLength(path: readonly [number, number][]): number {
  let length = 0;
  for (let i = 1; i < path.length; i++) length += approxMetres(path[i - 1], path[i]);
  return length;
}

/** Geographic midpoint along a polyline by cumulative distance. */
export function pathMidpoint(path: readonly [number, number][]): [number, number] | null {
  if (path.length === 0) return null;
  if (path.length === 1) return path[0];
  let total = 0;
  const segs: number[] = [];
  for (let i = 1; i < path.length; i++) {
    const d = approxMetres(path[i - 1], path[i]);
    segs.push(d);
    total += d;
  }
  if (total === 0) return path[0];
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= half) {
      const ratio = segs[i] === 0 ? 0 : (half - acc) / segs[i];
      const a = path[i];
      const b = path[i + 1];
      return [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio];
    }
    acc += segs[i];
  }
  return path[path.length - 1];
}

/** Midpoint of the longest portion of an alternative over 150 m from the main routes. */
export function divergingAltPoint(
  altPath: readonly [number, number][],
  mainPaths: readonly [number, number][][],
): [number, number] | null {
  return pathMidpoint(divergingAltPath(altPath, mainPaths));
}

/** The longest stretch of an alternative over 150 m from the main routes, or all of it. */
export function divergingAltPath(
  altPath: readonly [number, number][],
  mainPaths: readonly [number, number][][],
): readonly [number, number][] {
  return longestSeparatedStretch(altPath, mainPaths, 150, 0) ?? altPath;
}

/**
 * The longest contiguous stretch of an alternative that runs clearly apart from
 * `referencePaths`, or `null` when it stays on the same corridor (e.g. a later
 * departure of the same line or a parallel track). Used to show at most one map
 * callout per genuinely distinct geographic corridor.
 */
export function distinctCorridorStretch(
  altPath: readonly [number, number][],
  referencePaths: readonly [number, number][][],
  separationM = 500,
  minStretchM = 1000,
): readonly [number, number][] | null {
  const total = pathLength(altPath);
  if (total === 0) return null;
  const requiredM = Math.min(minStretchM, total * 0.25);
  return longestSeparatedStretch(altPath, referencePaths, separationM, requiredM);
}

function longestSeparatedStretch(
  altPath: readonly [number, number][],
  mainPaths: readonly [number, number][][],
  separationM: number,
  minLengthM: number,
): readonly [number, number][] | null {
  // Index segment bounding boxes so samples only test nearby geometry. Very
  // large segments stay in a separate list to bound index construction cost.
  type Segment = { a: [number, number]; b: [number, number] };
  const gridSize = 0.02;
  const grid = new Map<string, Segment[]>();
  const all: Segment[] = [];
  const large: Segment[] = [];
  const key = (x: number, y: number) => `${x},${y}`;
  for (const path of mainPaths) {
    for (let i = 0; i < path.length; i++) {
      const a = path[i];
      const b = path[i + 1] ?? a;
      const segment = { a, b };
      all.push(segment);
      const x0 = Math.floor(Math.min(a[0], b[0]) / gridSize);
      const x1 = Math.floor(Math.max(a[0], b[0]) / gridSize);
      const y0 = Math.floor(Math.min(a[1], b[1]) / gridSize);
      const y1 = Math.floor(Math.max(a[1], b[1]) / gridSize);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
        large.push(segment);
        continue;
      }
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const k = key(x, y);
          const bucket = grid.get(k) ?? [];
          bucket.push(segment);
          grid.set(k, bucket);
        }
      }
    }
  }
  const isNearMain = (point: [number, number]): boolean => {
    const scale = Math.abs(Math.cos((point[1] * Math.PI) / 180));
    const radiusLat = separationM / 111320;
    const radiusLon = scale > 1e-8 ? radiusLat / scale : Infinity;
    const x0 = Math.floor((point[0] - radiusLon) / gridSize);
    const x1 = Math.floor((point[0] + radiusLon) / gridSize);
    const y0 = Math.floor((point[1] - radiusLat) / gridSize);
    const y1 = Math.floor((point[1] + radiusLat) / gridSize);
    const candidates = new Set<Segment>(large);
    if (!Number.isFinite(x0) || (x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
      for (const segment of all) candidates.add(segment);
    } else {
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (const segment of grid.get(key(x, y)) ?? []) candidates.add(segment);
        }
      }
    }
    for (const { a, b } of candidates) {
      const ax = (a[0] - point[0]) * scale;
      const ay = a[1] - point[1];
      const dx = (b[0] - a[0]) * scale;
      const dy = b[1] - a[1];
      const length2 = dx * dx + dy * dy;
      const f = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
      if (Math.hypot(ax + f * dx, ay + f * dy) * 111320 <= separationM) return true;
    }
    return false;
  };
  let current: [number, number][] = [];
  let longest: [number, number][] = [];
  let length = 0;
  let bestLength = 0;
  for (let i = 1; i < altPath.length; i++) {
    const a = altPath[i - 1];
    const b = altPath[i];
    const n = Math.max(1, Math.ceil(approxMetres(a, b) / 75));
    for (let j = 0; j <= n; j++) {
      if (i > 1 && j === 0) continue;
      const point: [number, number] = [
        a[0] + ((b[0] - a[0]) * j) / n,
        a[1] + ((b[1] - a[1]) * j) / n,
      ];
      if (!isNearMain(point)) {
        if (current.length) length += approxMetres(current[current.length - 1], point);
        current.push(point);
        if (length > bestLength) {
          bestLength = length;
          longest = [...current];
        }
      } else {
        current = [];
        length = 0;
      }
    }
  }
  return longest.length && bestLength >= minLengthM ? longest : null;
}

import type { Itinerary, Leg, LegPlace } from './routing.ts';

// Okabe–Ito hues, with darker amber for contrast against the white route casing.
// Journey colours are independent of official route identities.
const JOURNEY_COLOURS = ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#a66f00'];

export type JourneyFocus = { kind: 'leg' | 'change'; index: number } | null;

export interface JourneyLeg {
  leg: Leg;
  index: number;
  number: number | null;
  colour: string;
}

export interface Interchange {
  number: number;
  arrivalIndex: number;
  departureIndex: number;
  connectionIndices: number[];
  arrival: LegPlace;
  departure: LegPlace;
  walkingSeconds: number;
  label: string;
  hasWalking: boolean;
  at: [number, number];
  path: [number, number][];
}

export function journeyView(itinerary: Itinerary): {
  legs: JourneyLeg[];
  interchanges: Interchange[];
} {
  let transitNumber = 0;
  const legs = itinerary.legs.map((leg, index) => {
    const number = leg.transit ? ++transitNumber : null;
    return {
      leg,
      index,
      number,
      colour: number ? JOURNEY_COLOURS[(number - 1) % JOURNEY_COLOURS.length] : '#1a1a1a',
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
        arrival.name === departure.name ||
        (!!arrival.stopId && arrival.stopId === departure.stopId);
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
        hasWalking: connections.some(({ leg }) => leg.mode === 'WALK'),
        label: sameStation ? arrival.name : `${arrival.name} → ${departure.name}`,
        at: [(arrival.lon + departure.lon) / 2, (arrival.lat + departure.lat) / 2],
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
function approxMetres(a: [number, number], b: [number, number]): number {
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
    visited.add(start);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nxt of adj.get(cur)!) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
    if (comp.length < 2) continue;
    comp.sort((x, y) => x - y);
    comp.forEach((legIdx, pos) => {
      offsets.set(legIdx, pos - (comp.length - 1) / 2);
    });
  }

  return offsets;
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

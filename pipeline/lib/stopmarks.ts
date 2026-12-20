/**
 * Where a station's mark goes, and how wide it is.
 *
 * The reference poster does not draw a stop where the station building stands.
 * It draws a bar laid across the bundle, covering exactly the lines that call
 * there and no others, so a glance answers the only question a stop symbol is
 * asked: *which of these lines can I board here?* Two lines through a station
 * with one bar between them share the stop; two lines with two bars do not.
 *
 * Reproducing that on a geographic map means the mark cannot sit on the station
 * node. The node is off to one side of the track - a building, a car park, the
 * middle of a platform group - and the bands are drawn on the alignment, so a
 * mark at the node is a mark that misses its own lines. So for every corridor a
 * station is served from, this module finds:
 *
 *   - the point on that corridor's *drawn* geometry nearest the station,
 *   - the direction the corridor runs there, so the bar can be laid across it,
 *   - the run of band ordinals belonging to the lines that actually stop.
 *
 * The band ordinals are the same offsets `build.ts` gives the route
 * features, so a mark measured in them lines up with the bands at every zoom
 * without anything having to agree about pixels.
 *
 * A station on a junction gets one mark per corridor, at different angles -
 * which is what the poster does too. A station where a corridor *changes*
 * composition, though - a line terminating, a branch peeling off - sits between
 * two bundles drawn on the same alignment, and two bars stacked on one another
 * is not a junction, it is a seam. Those are merged back together.
 */

import type { Coord } from './track.ts';
import { endpointKey, metres } from './track.ts';
import type { RouteFeature } from './line-bounds.ts';
import { chainLengthM, type ResolvedSmoothTaper } from './taper.ts';
import { STOP_TIER_BY_RANK } from '../../shared/lnvg.ts';

const M_PER_DEG = 111320;
const DEG = 180 / Math.PI;

/** One bundle as `build.ts` emits it: ordered lines, and the geometry drawn. */
export interface MarkBundle {
  /** Line ids in draw order, ascending by band ordinal. */
  lineIds: string[];
  /**
   * The band ordinal each line in `lineIds` actually sits at, same index.
   * Carried rather than derived: slots are assigned per corridor, not per
   * bundle, so a line absent from this stretch leaves its slot reserved and
   * the ordinals here can have gaps in them - `build.ts` is the only thing
   * that knows where they landed. See its corridor-wide slot block.
   */
  slots: number[];
  slotsC?: number[];
  /** The stitched corridor. Marks are anchored on these exact coordinates. */
  chains: Coord[][];
}

/** The station side of the join. `served` holds line ids, as `build.ts` has it. */
export interface MarkStation {
  id: string;
  coord: Coord;
  served: Set<string>;
  name?: string;
  rank?: number;
}

export interface StopMark {
  station: string;
  /** Anchor on the corridor alignment - where the bar is centred. */
  coord: Coord;
  /**
   * `icon-rotate` in degrees clockwise, already turned so the bar lies *across*
   * the corridor rather than along it.
   */
  bearing: number;
  /** Centre of the covered band run, in offset ordinals. */
  mid: number;
  /** How many band slots the bar covers. 1 is a plain dot. */
  span: number;
  /** Centre and span in the compact frame, equal to `mid`/`span` for this mark. */
  midC: number;
  spanC: number;
  /** 0 for the compact long-distance frame, 1 for the expanded frame. */
  frame: 0 | 1;
  /** The lines that stop here, in bundle order. */
  lines: string[];
}

export interface MarkOptions {
  tapers?: readonly ResolvedSmoothTaper[];
  onConsolidated?: (station: string, coord: Coord) => void;
  /**
   * How far a station may sit from the corridor drawn for it. Stop members are
   * already snapped to a station within 300 m (see `build.ts`), so a corridor
   * further off than that is not the one this station is served from.
   */
  maxM?: number;
  /**
   * Two marks on one station closer than this in heading are candidates for
   * being the same corridor seen twice - a bundle split at a terminus or a
   * junction. Wide enough to absorb the wobble of two stretches of one
   * alignment, narrow enough to leave a real fork as two marks.
   */
  mergeDeg?: number;
  /**
   * ...and they are only actually merged if their anchors are within this far
   * of each other *across* the corridor. Two stretches of one alignment differ
   * along the heading and sit on the same track; two alignments running side by
   * side - an S-Bahn beside its mainline - differ across it, and are two marks
   * however similar their heading, because they are drawn in two places.
   */
  mergeCrossM?: number;
  /**
   * Which band-order frame to build marks for. The compact frame orders lines
   * by their collapsed slots; the expanded frame keeps the ordinary slot order.
   */
  frame?: 'compact' | 'expanded';
}

/** Grid cell for the station index. ~1.1 km, comfortably wider than `maxM`. */
const CELL = 0.01;
const cellKey = (lon: number, lat: number) => `${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`;

/**
 * Distance from `p` to segment `a->b`, in metres, with the projected foot.
 *
 * Equirectangular, which over a single OSM way segment is exact to well under
 * the metre this is measuring in.
 */
function projectToSegment(a: Coord, b: Coord, p: Coord): { d: number; foot: Coord } {
  const kx = M_PER_DEG * Math.cos((p[1] * Math.PI) / 180);
  const ax = a[0] * kx,
    ay = a[1] * M_PER_DEG;
  const bx = b[0] * kx,
    by = b[1] * M_PER_DEG;
  const px = p[0] * kx,
    py = p[1] * M_PER_DEG;
  const vx = bx - ax,
    vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
  const fx = ax + vx * t,
    fy = ay + vy * t;
  return { d: Math.hypot(px - fx, py - fy), foot: [fx / kx, fy / M_PER_DEG] };
}

/**
 * A terminal platform can occupy only the near end of the last mapped way.
 * Clip dead ends to their own stop bar after measuring the bars, so the
 * alignment and slot of the approaching band stay the same.
 */
export function trimTerminalOverruns(
  routes: RouteFeature[],
  marks: ReadonlyMap<string, StopMark[]>,
): number {
  const anchors = new Map<string, StopMark[]>();
  for (const list of marks.values()) {
    for (const mark of list) {
      for (const line of mark.lines) {
        const points = anchors.get(line);
        if (points) points.push(mark);
        else anchors.set(line, [mark]);
      }
    }
  }

  const degree = new Map<string, number>();
  const key = (line: string, coord: Coord) => `${line}\0${endpointKey(coord)}`;
  const partsOf = (route: RouteFeature): Coord[][] =>
    (route.geometry.type === 'LineString'
      ? [route.geometry.coordinates]
      : route.geometry.coordinates) as Coord[][];
  for (const route of routes) {
    const { line, taperFallback } = route.properties;
    if (!anchors.has(line) || taperFallback === 1) continue;
    for (const part of partsOf(route)) {
      for (const end of [part[0], part[part.length - 1]]) {
        const id = key(line, end);
        degree.set(id, (degree.get(id) ?? 0) + 1);
      }
    }
  }
  for (const route of routes) {
    const { line, taper, taperFallback } = route.properties;
    if (!anchors.has(line) || taper === 1 || taperFallback === 1) continue;
    for (const part of partsOf(route)) {
      for (let i = 1; i < part.length - 1; i++) {
        const id = key(line, part[i]);
        if (degree.has(id)) degree.set(id, 2);
      }
    }
  }

  const featureCount = new Map<string, number>();
  for (const {
    properties: { line, taperFallback },
  } of routes) {
    if (taperFallback !== 1) featureCount.set(line, (featureCount.get(line) ?? 0) + 1);
  }
  const removed = new Set<RouteFeature>();
  let clipped = 0;
  for (const route of routes) {
    const { line, mode, taper, taperFallback } = route.properties;
    const stops = anchors.get(line);
    if (!stops || mode === 'coach' || taper === 1 || taperFallback === 1) continue;
    const reach = mode === 'tram' || mode === 'subway' ? 45 : 150;
    const trim = (part: Coord[]) => {
      for (const fromStart of [true, false]) {
        const path = fromStart ? part : [...part].reverse();
        if (degree.get(key(line, path[0])) !== 1) continue;
        const nearby = stops.filter((stop) => metres(stop.coord, path[0]) <= reach + 6);
        if (!nearby.length) continue;
        let best: { index: number; coord: Coord; distance: number } | undefined;
        for (const stop of nearby) {
          let closest = 6;
          let match: typeof best;
          let travelled = 0;
          for (let i = 1; i < path.length && travelled < reach; i++) {
            const a = path[i - 1];
            const b = path[i];
            const { d, foot } = projectToSegment(a, b, stop.coord);
            const angle = crossBearing(a, b) - stop.bearing;
            const aligned = Math.abs(Math.cos((angle * Math.PI) / 180)) >= Math.cos(Math.PI / 6);
            const distance = travelled + metres(a, foot);
            if (d < closest && distance <= reach && aligned) {
              closest = d;
              match = { index: i, coord: foot, distance };
            }
            travelled += metres(a, b);
            if (i < path.length - 1 && degree.has(key(line, b))) break;
          }
          // A mark already at the cap prevents trimming to a farther stop.
          if (match && (!best || match.distance < best.distance)) best = match;
        }
        if (!best || best.distance < 8) continue;
        const rest = path.slice(best.index);
        if (metres(best.coord, rest[0]) > 0.01) rest.unshift(best.coord);
        if (rest.length < 2) {
          if ((degree.get(key(line, path[path.length - 1])) ?? 0) > 1) return [];
          continue;
        }
        part = fromStart ? rest : rest.reverse();
        clipped++;
      }
      return part;
    };
    const originals = partsOf(route);
    const kept = originals.map(trim).filter((part) => part.length >= 2);
    const dropped = originals.length - kept.length;
    if (kept.length === 0) {
      const remaining = featureCount.get(line) ?? 0;
      if (remaining > 1) {
        featureCount.set(line, remaining - 1);
        removed.add(route);
        clipped += dropped;
      }
    } else if (dropped || kept.some((part, i) => part !== originals[i])) {
      clipped += dropped;
      if (route.geometry.type === 'LineString') route.geometry.coordinates = kept[0];
      else route.geometry.coordinates = kept;
      route.properties.lenM = Math.round(kept.reduce((sum, part) => sum + chainLengthM(part), 0));
    }
  }
  if (removed.size) {
    let count = 0;
    for (const route of routes) {
      if (!removed.has(route)) routes[count++] = route;
    }
    routes.length = count;
  }
  return clipped;
}

/**
 * The `icon-rotate` that lays a bar across a corridor running `a -> b`.
 *
 * MapLibre rotates an icon clockwise from screen-up, and the pill image runs
 * along its own +x, so a corridor at `theta` counter-clockwise from east needs
 * `90 - theta` to end up perpendicular to it. The result is deliberately *not*
 * folded into [0,180): the sign of the band ordinals is "right of the drawing
 * direction", the same convention `line-offset` uses, so reversing the heading
 * would silently mirror the bar onto the wrong lines.
 */
function crossBearing(a: Coord, b: Coord): number {
  const east = (b[0] - a[0]) * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  const north = b[1] - a[1];
  const theta = Math.atan2(north, east) * DEG;
  const deg = 90 - theta;
  return ((deg % 360) + 360) % 360;
}

/** Signed smallest angle between two headings, ignoring which way each points. */
function headingDelta(a: number, b: number): number {
  const d = Math.abs(((a - b) % 180) + 180) % 180;
  return Math.min(d, 180 - d);
}

/** Contiguous runs of `true` in a boolean array, as `[first, last]` index pairs. */
function runs(flags: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

/** A mark before merging, carried in ordinals rather than centre + span. */
interface Draft {
  station: string;
  /** Which bundle drew it: two runs of one bundle are a skip-stop, never a seam. */
  bundle: number;
  coord: Coord;
  bearing: number;
  lo: number;
  hi: number;
  lines: string[];
  d: number;
}

/**
 * Distance tolerance (metres) when choosing which corridor bundle a
 * `(station, line)` pair anchors to. Within this margin of the line's nearest
 * corridor, prefer the bundle carrying more lines that stop at the station so
 * a terminus or bundle-change seam stays unified on one bar. About as wide as a
 * corridor is merged (corridor.ts): past a station the pieces that close all
 * lie in one throat, and a bar on each of them crosses the others.
 */
const ANCHOR_TIE_M = 120;

/** How far `b` lies from `a` across a corridor running at `bearing`, in metres. */
function crossTrackM(a: Coord, b: Coord, bearing: number): number {
  const theta = ((90 - bearing) * Math.PI) / 180;
  const kx = M_PER_DEG * Math.cos((a[1] * Math.PI) / 180);
  const east = (b[0] - a[0]) * kx,
    north = (b[1] - a[1]) * M_PER_DEG;
  // The corridor runs along (cos, sin); its normal is (-sin, cos).
  return Math.abs(-east * Math.sin(theta) + north * Math.cos(theta));
}

/**
 * Lay one bar across each corridor each station is served from.
 *
 * Returns marks keyed by station id; a station whose corridors are all further
 * off than `maxM` - which happens where OSM's stop member and its track are
 * genuinely unrelated - simply gets none, and the caller falls back to drawing
 * it where the node is.
 */
export function buildStopMarks(
  bundles: MarkBundle[],
  stations: MarkStation[],
  opts: MarkOptions = {},
): Map<string, StopMark[]> {
  const maxM = opts.maxM ?? 300;
  const mergeDeg = opts.mergeDeg ?? 25;
  const mergeCrossM = opts.mergeCrossM ?? 12;
  const compact = opts.frame === 'compact';
  // Runs are contiguous in the band order of the frame being drawn. The
  // compact frame can order lines differently from the expanded one when
  // long-distance lines collapse into the middle of a bundle.
  if (compact) {
    bundles = bundles.map((bundle) => {
      if (!bundle.slotsC) return bundle;
      const ordered = bundle.lineIds
        .map((id, index) => ({ id, slot: bundle.slotsC![index] }))
        .sort((a, b) => a.slot - b.slot);
      return {
        ...bundle,
        lineIds: ordered.map((row) => row.id),
        slots: ordered.map((row) => row.slot),
        slotsC: undefined,
      };
    });
  }
  const tapersByLine = new Map<string, ResolvedSmoothTaper[]>();
  const taperBounds = new Map<ResolvedSmoothTaper, [number, number, number, number]>();
  for (const taper of opts.tapers ?? []) {
    const list = tapersByLine.get(taper.lineId) ?? [];
    list.push(taper);
    tapersByLine.set(taper.lineId, list);
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [x, y] of taper.path) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    taperBounds.set(taper, [minX, minY, maxX, maxY]);
  }

  const effectiveSlot = (
    id: string,
    anchor: Coord,
    bearing: number,
    fallback: number,
    rank: number,
  ): number => {
    let bestDistance = 3;
    let result = fallback;
    for (const taper of tapersByLine.get(id) ?? []) {
      // A single mark position is shared by all zooms. Prefer the static slot
      // if the bar is fully visible before this taper and its fallback stubs do.
      // Bars: rank 0 is full from z8, ranks 1-2 from z11, and tram stops only
      // from their own z12 mark tier.
      const barZoom = Math.max(rank === 0 ? 8 : 11, STOP_TIER_BY_RANK[rank]?.mark ?? 11);
      if (barZoom < taper.minzoom) continue;
      const [minX, minY, maxX, maxY] = taperBounds.get(taper)!;
      if (
        anchor[0] < minX - 0.0001 ||
        anchor[0] > maxX + 0.0001 ||
        anchor[1] < minY - 0.0001 ||
        anchor[1] > maxY + 0.0001
      )
        continue;
      const lengths = taper.path.slice(1).map((p, i) => metres(taper.path[i], p));
      const total = lengths.reduce((a, b) => a + b, 0);
      if (!total) continue;
      let walked = 0;
      for (let i = 0; i < lengths.length; i++) {
        const a = taper.path[i],
          b = taper.path[i + 1];
        const hit = projectToSegment(a, b, anchor);
        if (hit.d < bestDistance && headingDelta(crossBearing(a, b), bearing) < 30) {
          const t = (walked + metres(a, hit.foot)) / total;
          const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
          const up = compact ? taper.upC : taper.up;
          const down = compact ? taper.downC : taper.down;
          const raw = up + (down - up) * eased;
          const diff = Math.abs(((((crossBearing(a, b) - bearing) % 360) + 540) % 360) - 180);
          result = diff > 90 ? -raw : raw;
          bestDistance = hit.d;
        }
        walked += lengths[i];
      }
    }
    return result;
  };

  // Stations are smeared over their 3x3 cell neighbourhood, so a corridor
  // vertex only ever needs to look in the one cell it falls in. 20k stations
  // times nine entries is nothing; a nine-cell scan per vertex, over millions
  // of vertices, is not.
  const near = new Map<string, MarkStation[]>();
  const byLine = new Map<string, MarkStation[]>();
  for (const st of stations) {
    if (st.served.size === 0) continue;
    const ci = Math.floor(st.coord[0] / CELL),
      cj = Math.floor(st.coord[1] / CELL);
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        const k = `${i}:${j}`;
        const cell = near.get(k);
        if (cell) cell.push(st);
        else near.set(k, [st]);
      }
    }
    for (const id of st.served) {
      const list = byLine.get(id);
      if (list) list.push(st);
      else byLine.set(id, [st]);
    }
  }

  interface BundleHit {
    bundleIdx: number;
    d: number;
    coord: Coord;
    bearing: number;
    servedCount: number;
  }
  const hitsByStation = new Map<string, BundleHit[]>();

  for (let bi = 0; bi < bundles.length; bi++) {
    const bundle = bundles[bi];
    // Only stations one of this bundle's own lines calls at are candidates.
    // Without it every corridor would claim every station beside it, and a
    // through track past a terminus would grow a bar it has no stop on.
    const candidates = new Set<MarkStation>();
    for (const id of bundle.lineIds) {
      for (const st of byLine.get(id) ?? []) candidates.add(st);
    }
    if (candidates.size === 0) continue;

    // Nearest vertex per candidate, then refined onto the segments either side
    // of it. Vertices on OSM rail are tens of metres apart, so the vertex alone
    // would already be close; the refinement stops consecutive stations on one
    // corridor from stepping about between whichever vertex happened to win.
    const best = new Map<MarkStation, { d: number; ci: number; vi: number }>();
    for (let ci = 0; ci < bundle.chains.length; ci++) {
      const chain = bundle.chains[ci];
      for (let vi = 0; vi < chain.length; vi++) {
        const v = chain[vi];
        const cell = near.get(cellKey(v[0], v[1]));
        if (!cell) continue;
        for (const st of cell) {
          if (!candidates.has(st)) continue;
          const kx = M_PER_DEG * Math.cos((st.coord[1] * Math.PI) / 180);
          const d = Math.hypot((v[0] - st.coord[0]) * kx, (v[1] - st.coord[1]) * M_PER_DEG);
          if (d > maxM) continue;
          const prev = best.get(st);
          if (!prev || d < prev.d) best.set(st, { d, ci, vi });
        }
      }
    }

    for (const [st, hit] of best) {
      const chain = bundle.chains[hit.ci];
      let anchor: Coord = chain[hit.vi];
      let a = chain[Math.max(0, hit.vi - 1)];
      let b = chain[Math.min(chain.length - 1, hit.vi + 1)];
      let bestD = Infinity;
      let segmentIndex = Math.max(0, hit.vi - 1);
      for (const [p, q, index] of [
        [chain[hit.vi - 1], chain[hit.vi], hit.vi - 1],
        [chain[hit.vi], chain[hit.vi + 1], hit.vi],
      ] as [Coord | undefined, Coord | undefined, number][]) {
        if (!p || !q) continue;
        const { d, foot } = projectToSegment(p, q, st.coord);
        if (d < bestD) {
          bestD = d;
          anchor = foot;
          segmentIndex = index;
          a = p;
          b = q;
        }
      }
      if (bestD > maxM) continue;

      let servedCount = 0;
      for (const id of bundle.lineIds) if (st.served.has(id)) servedCount++;
      if (servedCount === 0) continue;

      // Measure the heading over 150 m around the snapped point: a bar is as
      // wide as its whole bundle, and one laid square to a kink or a single
      // switch segment points somewhere else than the corridor does.
      const walk = (direction: -1 | 1): Coord => {
        let point = anchor;
        let index = direction < 0 ? segmentIndex : segmentIndex + 1;
        let remaining = 75;
        while (index >= 0 && index < chain.length) {
          const next = chain[index];
          const kx = M_PER_DEG * Math.cos((point[1] * Math.PI) / 180);
          const distance = Math.hypot((next[0] - point[0]) * kx, (next[1] - point[1]) * M_PER_DEG);
          if (distance >= remaining && distance > 0) {
            const t = remaining / distance;
            return [point[0] + (next[0] - point[0]) * t, point[1] + (next[1] - point[1]) * t];
          }
          remaining -= distance;
          point = next;
          index += direction;
        }
        return point;
      };
      const localA = walk(-1);
      const localB = walk(1);
      const bearing = crossBearing(
        localA[0] === localB[0] && localA[1] === localB[1] ? a : localA,
        localA[0] === localB[0] && localA[1] === localB[1] ? b : localB,
      );
      const list = hitsByStation.get(st.id);
      const entry: BundleHit = { bundleIdx: bi, d: bestD, coord: anchor, bearing, servedCount };
      if (list) list.push(entry);
      else hitsByStation.set(st.id, [entry]);
    }
  }

  const stationById = new Map<string, MarkStation>();
  for (const st of stations) stationById.set(st.id, st);

  // Anchor each (station, line) to its single nearest corridor segment (with a
  // small tie window preferring the bundle carrying more stopping lines so a
  // seam right at the station stays unified). Without this, major interchanges
  // emit duplicate pills on every approach throat segment within 300 m.
  const drafts = new Map<string, Draft[]>();
  for (const [stId, hits] of hitsByStation) {
    const st = stationById.get(stId)!;
    const anchoredByBundle = new Map<number, Set<string>>();
    const hitByBundle = new Map<number, BundleHit>();
    for (const h of hits) hitByBundle.set(h.bundleIdx, h);

    for (const lineId of st.served) {
      let minD = Infinity;
      for (const h of hits) {
        if (bundles[h.bundleIdx].lineIds.includes(lineId) && h.d < minD) minD = h.d;
      }
      if (!Number.isFinite(minD)) continue;
      let chosen: BundleHit | null = null;
      for (const h of hits) {
        if (!bundles[h.bundleIdx].lineIds.includes(lineId)) continue;
        if (h.d > minD + ANCHOR_TIE_M) continue;
        if (
          !chosen ||
          h.servedCount > chosen.servedCount ||
          (h.servedCount === chosen.servedCount && h.d < chosen.d) ||
          (h.servedCount === chosen.servedCount &&
            h.d === chosen.d &&
            h.bundleIdx < chosen.bundleIdx)
        ) {
          chosen = h;
        }
      }
      if (!chosen) continue;
      let set = anchoredByBundle.get(chosen.bundleIdx);
      if (!set) anchoredByBundle.set(chosen.bundleIdx, (set = new Set()));
      set.add(lineId);
    }

    const list: Draft[] = [];
    for (const [bi, anchored] of anchoredByBundle) {
      const bundle = bundles[bi];
      const hit = hitByBundle.get(bi)!;
      const flags = bundle.lineIds.map((id) => anchored.has(id));
      for (const [first, last] of runs(flags)) {
        const slots = bundle.lineIds
          .slice(first, last + 1)
          .map((id, i) =>
            effectiveSlot(id, hit.coord, hit.bearing, bundle.slots[first + i], st.rank ?? 3),
          );
        list.push({
          station: stId,
          bundle: bi,
          coord: hit.coord,
          bearing: hit.bearing,
          lo: Math.min(...slots),
          hi: Math.max(...slots),
          lines: bundle.lineIds.slice(first, last + 1),
          d: hit.d,
        });
      }
    }
    if (list.length) drafts.set(stId, list);
  }

  // Consolidate duplicate station nodes only within the same slot frame.
  // Different bundle frames cannot safely have their ordinal spans unioned.
  const normalizeName = (s: string) => s.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  const sameName = (a: string, b: string) => {
    a = normalizeName(a);
    b = normalizeName(b);
    return (
      !!a &&
      !!b &&
      (a === b || (a.length >= 5 && b.endsWith(` ${a}`)) || (b.length >= 5 && a.endsWith(` ${b}`)))
    );
  };
  const byBundle = new Map<number, Draft[]>();
  const orderedStations = [...stations].sort(
    (a, b) =>
      (a.rank ?? 3) - (b.rank ?? 3) || b.served.size - a.served.size || a.id.localeCompare(b.id),
  );
  for (const st of orderedStations) {
    const list = drafts.get(st.id);
    if (!list || !st.name) continue;
    const remaining: Draft[] = [];
    for (const draft of list) {
      const candidates = byBundle.get(draft.bundle) ?? [];
      const host = candidates.find((candidate) => {
        if (candidate.station === st.id) return false;
        const owner = stationById.get(candidate.station)!;
        if (
          !owner.name ||
          !sameName(st.name!, owner.name) ||
          metres(draft.coord, candidate.coord) > 55
        )
          return false;
        const lines = new Set([...draft.lines, ...candidate.lines]);
        const ids = bundles[draft.bundle].lineIds;
        const indexes = ids.map((id, i) => (lines.has(id) ? i : -1)).filter((i) => i >= 0);
        return (
          indexes.length > 0 && indexes[indexes.length - 1] - indexes[0] + 1 === indexes.length
        );
      });
      if (host) {
        opts.onConsolidated?.(st.id, host.coord);
        host.lo = Math.min(host.lo, draft.lo);
        host.hi = Math.max(host.hi, draft.hi);
        for (const id of draft.lines) if (!host.lines.includes(id)) host.lines.push(id);
      } else {
        remaining.push(draft);
        candidates.push(draft);
        byBundle.set(draft.bundle, candidates);
      }
    }
    drafts.set(st.id, remaining);
  }

  // Nearby parallel bundles may describe the two tracks of the same stop.
  // Keep the host's slot frame; ordinals from another bundle cannot be unioned.
  const nearby = new Map<string, Draft[]>();
  const gridSize = 0.001;
  for (const st of orderedStations) {
    const remaining: Draft[] = [];
    for (const draft of drafts.get(st.id) ?? []) {
      const x = Math.floor(draft.coord[0] / gridSize);
      const y = Math.floor(draft.coord[1] / gridSize);
      let host: Draft | undefined;
      for (let dx = -1; dx <= 1 && !host; dx++) {
        for (let dy = -1; dy <= 1 && !host; dy++) {
          host = (nearby.get(`${x + dx}:${y + dy}`) ?? []).find((candidate) => {
            if (candidate.bundle === draft.bundle) return false;
            // Different bundle slot frames cannot describe each other's bands.
            if (draft.lines.some((id) => !candidate.lines.includes(id))) return false;
            const owner = stationById.get(candidate.station)!;
            if (
              candidate.station !== st.id &&
              (!st.name || !owner.name || !sameName(st.name, owner.name))
            )
              return false;
            const tram = [...draft.lines, ...candidate.lines].every((id) => id.startsWith('tram|'));
            if (!tram && !draft.lines.some((id) => candidate.lines.includes(id))) return false;
            return (
              metres(draft.coord, candidate.coord) <= (tram ? 25 : 45) &&
              headingDelta(draft.bearing, candidate.bearing) <= 25
            );
          });
        }
      }
      if (host) {
        for (const id of draft.lines) if (!host.lines.includes(id)) host.lines.push(id);
        if (st.id !== host.station) opts.onConsolidated?.(st.id, host.coord);
      } else {
        remaining.push(draft);
        const key = `${x}:${y}`;
        const cell = nearby.get(key) ?? [];
        cell.push(draft);
        nearby.set(key, cell);
      }
    }
    if (drafts.has(st.id)) drafts.set(st.id, remaining);
  }

  // Merge the seams: bars on one station lying along the same heading are one
  // corridor whose bundle changed composition, not two corridors. Keep the
  // host segment's own `[lo, hi]` rather than unioning slot coordinates across
  // different bundles, which would otherwise overspan non-stopping lines when
  // the two segments have incompatible slot layouts.
  const out = new Map<string, StopMark[]>();
  for (const [id, list] of drafts) {
    const groups: Draft[] = [];
    for (const d of [...list].sort(
      (x, y) => y.lines.length - x.lines.length || x.d - y.d || y.hi - y.lo - (x.hi - x.lo),
    )) {
      const host = groups.find(
        (g) =>
          g.bundle !== d.bundle &&
          headingDelta(g.bearing, d.bearing) <= mergeDeg &&
          crossTrackM(g.coord, d.coord, g.bearing) <= mergeCrossM,
      );
      if (!host) {
        groups.push({ ...d, lines: [...d.lines] });
        continue;
      }
      for (const line of d.lines) if (!host.lines.includes(line)) host.lines.push(line);
    }
    out.set(
      id,
      groups.map((g) => ({
        station: g.station,
        coord: g.coord,
        bearing: g.bearing,
        mid: (g.lo + g.hi) / 2,
        span: Math.round(g.hi - g.lo) + 1,
        midC: (g.lo + g.hi) / 2,
        spanC: Math.round(g.hi - g.lo) + 1,
        frame: compact ? 0 : 1,
        lines: g.lines,
      })),
    );
  }
  return out;
}

export interface LabelMark {
  coord: Coord;
  name: string;
  rank: number;
  lineCount: number;
  span: number;
  station: string;
  primary: number;
}

/**
 * Suppress duplicate `primary = 1` station labels for distinct OSM station
 * nodes sharing the same name within `radiusM` metres (default 200 m).
 * Keeps the highest-priority mark (lowest rank, most lines, widest span).
 */
export function dedupePrimaryLabels<T extends LabelMark>(marks: T[], radiusM = 200): number {
  const primaries = marks.filter((m) => m.primary === 1);
  primaries.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.lineCount - a.lineCount ||
      b.span - a.span ||
      a.station.localeCompare(b.station),
  );
  const keptByName = new Map<string, Coord[]>();
  let suppressed = 0;
  for (const m of primaries) {
    const key = m.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const seen = keptByName.get(key);
    if (seen) {
      const kx = M_PER_DEG * Math.cos((m.coord[1] * Math.PI) / 180);
      const dup = seen.some(
        (c) => Math.hypot((c[0] - m.coord[0]) * kx, (c[1] - m.coord[1]) * M_PER_DEG) <= radiusM,
      );
      if (dup) {
        m.primary = 0;
        suppressed++;
        continue;
      }
      seen.push(m.coord);
    } else {
      keptByName.set(key, [m.coord]);
    }
  }
  return suppressed;
}

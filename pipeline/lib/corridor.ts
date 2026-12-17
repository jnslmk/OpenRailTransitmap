/**
 * One alignment per corridor.
 *
 * OSM maps every track as its own way, and a route relation names the tracks a
 * line happens to use. Bundling by way id therefore gives one bundle per
 * *track*: through a station with a dozen of them that is a dozen bundles, each
 * centred on its own alignment, lying on top of one another on screen (a bundle
 * is many times wider than the track spacing at every zoom) and changing
 * membership every few metres at each switch. Every change is a slot jump, and
 * the curves drawn to smooth them stick out of the corridor as spikes.
 *
 * So the tracks are first conflated into one shared graph - the *spine* - that
 * holds each corridor once, and every line is mapped onto it. Lines that travel
 * together then share the same edges whichever track they were mapped on, and a
 * line's slot changes only where a line really joins or leaves.
 *
 * Three steps:
 *
 *  1. The spine is grown track by track, the busiest and longest first, walking
 *     on straight ahead. A stretch of track is added only where no spine
 *     alignment already runs alongside it within the class's tolerance.
 *  2. Every way is assigned to the spine edges beside it, and a line covers the
 *     union over its ways, joined up through the graph where it moves from one
 *     alignment to another. Platform loops and second sides of a loop go.
 *  3. The graph is tidied for drawing - paths running side by side are folded
 *     together, junctions a few hundred metres apart become one, and the jitter
 *     is smoothed out - and edges carried by the same set of lines are
 *     contracted into polylines, which stand in for the ways from here on.
 */
import { endpointKey, M_PER_DEG, type Coord } from './track.ts';

/** Heavy rail spreads far wider than street track, and is merged accordingly. */
export type CorridorClass = 'rail' | 'street';

export interface CorridorRule {
  /** Furthest a track may run beside the spine and still be the same corridor. */
  toleranceM: number;
  /** Longest dead end a line may keep where it branches: platform loops, sidings. */
  spurM: number;
  /** Furthest apart two paths of one line may run and still be drawn as one. */
  twinM: number;
  /** Stretches shorter than this between two changes are part of one junction. */
  junctionM: number;
  /** Furthest short of the end of a stub a line may stop and still be drawn to it. */
  terminusM: number;
  /**
   * Longest closed loop a line's own coverage may carry as a stray ring. Heavy
   * rail cannot turn in a loop this short; such a ring is a conflation cycle
   * (two parallel tracks joined at both ends), and drawn it reads as a hook.
   * Zero keeps every ring, because a tram does turn on a street loop.
   */
  ringM: number;
}

export const CORRIDOR_RULES: Record<CorridorClass, CorridorRule> = {
  // A station throat fans out to 100 m and more, which even at z14 is no wider
  // on screen than a bundle of five bands.
  rail: { toleranceM: 100, spurM: 200, twinM: 250, junctionM: 350, terminusM: 100, ringM: 500 },
  // Held tight on purpose, so that a pair of one-way streets a block apart
  // stays two streets.
  street: { toleranceM: 18, spurM: 60, twinM: 35, junctionM: 50, terminusM: 30, ringM: 0 },
};

/** Longest stretch of track assigned to the spine as one piece. */
const SAMPLE_M = 15;
/** A track is beside the spine only if it also runs within 30 degrees of it. */
const ALIGNED_COS = Math.cos((30 * Math.PI) / 180);
/** Shortest new alignment worth adding between two covered stretches of a way. */
const MIN_NEW_M = 45;
/** Perpendicular feet this far past a segment's end still count as beside it. */
const END_SLACK_M = 5;
const CELL_M = 100;
/** Widest gap between two pieces of one alignment that is simply closed. */
const GAP_M = 25;
/** How far smoothing may carry a node, and how many passes it takes to get there. */
const SMOOTH_MAX_M = 25;
const SMOOTH_PASSES = 40;
/** A leg takes this many times its junction's move to bend over to it. */
const BEND_REACH = 4;
/**
 * One projection for the whole country: metres east at 51 N. Distances north
 * and south of it are off by up to 6%, which no tolerance here can tell.
 */
const X_SCALE = M_PER_DEG * Math.cos((51 * Math.PI) / 180);

export interface Corridors {
  /** The spine as polylines, one per stretch carried by one set of lines. */
  geom: Map<string, Coord[]>;
  /** Line id -> the ids in `geom` it runs over. */
  lineWays: Map<string, string[]>;
}

class Graph {
  readonly lon: number[] = [];
  readonly lat: number[] = [];
  readonly x: number[] = [];
  readonly y: number[] = [];
  private readonly ids = new Map<string, number>();
  readonly from: number[] = [];
  readonly to: number[] = [];
  private readonly edgeIds = new Map<number, number>();
  readonly incident: number[][] = [];

  node(c: Coord): number {
    const key = endpointKey(c);
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.lon.length;
      this.ids.set(key, id);
      this.lon.push(c[0]);
      this.lat.push(c[1]);
      this.x.push(c[0] * X_SCALE);
      this.y.push(c[1] * M_PER_DEG);
      this.incident.push([]);
    }
    return id;
  }

  /** The node at a coordinate, if the spine has one there. */
  lookup(c: Coord): number | undefined {
    return this.ids.get(endpointKey(c));
  }

  /** One number per unordered pair, exact while there are under 2^26 nodes. */
  private static pair(a: number, b: number): number {
    return a < b ? a * 0x4000000 + b : b * 0x4000000 + a;
  }

  find(a: number, b: number): number | undefined {
    return this.edgeIds.get(Graph.pair(a, b));
  }

  add(a: number, b: number): number {
    let e = this.find(a, b);
    if (e === undefined) {
      e = this.from.length;
      this.edgeIds.set(Graph.pair(a, b), e);
      this.from.push(a);
      this.to.push(b);
      this.incident[a].push(e);
      this.incident[b].push(e);
    }
    return e;
  }

  other(e: number, n: number): number {
    return this.from[e] === n ? this.to[e] : this.from[e];
  }

  dist(a: number, b: number): number {
    return Math.hypot(this.x[a] - this.x[b], this.y[a] - this.y[b]);
  }

  length(e: number): number {
    return this.dist(this.from[e], this.to[e]);
  }
}

/** The spine edges of one class, findable by position. */
class Spine {
  private readonly cells = new Map<number, number[]>();
  constructor(private readonly g: Graph) {}

  private static key(cx: number, cy: number): number {
    return cx * 1_000_003 + cy;
  }

  add(e: number): void {
    const { g } = this;
    const a = g.from[e],
      b = g.to[e];
    const x1 = Math.floor(Math.max(g.x[a], g.x[b]) / CELL_M);
    const y1 = Math.floor(Math.max(g.y[a], g.y[b]) / CELL_M);
    for (let cx = Math.floor(Math.min(g.x[a], g.x[b]) / CELL_M); cx <= x1; cx++) {
      for (let cy = Math.floor(Math.min(g.y[a], g.y[b]) / CELL_M); cy <= y1; cy++) {
        const key = Spine.key(cx, cy);
        const cell = this.cells.get(key);
        if (cell) cell.push(e);
        else this.cells.set(key, [e]);
      }
    }
  }

  /**
   * The nearest edge within `tol` metres of (`px`, `py`) running within 30
   * degrees of the unit vector (`ux`, `uy`), in either direction.
   */
  nearest(
    px: number,
    py: number,
    ux: number,
    uy: number,
    tol: number,
    aligned = ALIGNED_COS,
  ): { edge: number; dist: number } | null {
    const { g } = this;
    const reach = Math.ceil(tol / CELL_M);
    const cx = Math.floor(px / CELL_M),
      cy = Math.floor(py / CELL_M);
    let edge = -1;
    let best = tol;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        for (const e of this.cells.get(Spine.key(cx + i, cy + j)) ?? []) {
          const a = g.from[e],
            b = g.to[e];
          const dx = g.x[b] - g.x[a],
            dy = g.y[b] - g.y[a];
          const len = Math.hypot(dx, dy);
          if (len === 0 || Math.abs(dx * ux + dy * uy) < aligned * len) continue;
          const along = ((px - g.x[a]) * dx + (py - g.y[a]) * dy) / len;
          if (along < -END_SLACK_M || along > len + END_SLACK_M) continue;
          const d = Math.abs((px - g.x[a]) * dy - (py - g.y[a]) * dx) / len;
          if (d < best || (d === best && (edge < 0 || e < edge))) {
            best = d;
            edge = e;
          }
        }
      }
    }
    return edge < 0 ? null : { edge, dist: best };
  }

  /**
   * The edge nearest to a node, ends included, running within 30 degrees of
   * (`ux`, `uy`) and not one of `not`: what a loose end should be joined to.
   */
  nearestTo(
    n: number,
    ux: number,
    uy: number,
    tol: number,
    not: ReadonlySet<number>,
  ): number | null {
    const { g } = this;
    const px = g.x[n],
      py = g.y[n];
    const reach = Math.ceil(tol / CELL_M);
    const cx = Math.floor(px / CELL_M),
      cy = Math.floor(py / CELL_M);
    let edge = -1;
    let best = tol;
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        for (const e of this.cells.get(Spine.key(cx + i, cy + j)) ?? []) {
          if (not.has(e)) continue;
          const a = g.from[e],
            b = g.to[e];
          const dx = g.x[b] - g.x[a],
            dy = g.y[b] - g.y[a];
          const len = Math.hypot(dx, dy);
          if (len === 0 || Math.abs(dx * ux + dy * uy) < ALIGNED_COS * len) continue;
          const t = Math.max(
            0,
            Math.min(1, ((px - g.x[a]) * dx + (py - g.y[a]) * dy) / (len * len)),
          );
          const d = Math.hypot(px - g.x[a] - t * dx, py - g.y[a] - t * dy);
          if (d < best || (d === best && (edge < 0 || e < edge))) {
            best = d;
            edge = e;
          }
        }
      }
    }
    return edge < 0 ? null : edge;
  }
}

/**
 * A way's vertices plus enough intermediate points that no step exceeds
 * `SAMPLE_M`. Made on demand and thrown away: only the spine gets nodes, or
 * the whole country's track would be held at once.
 */
function densify(coords: readonly Coord[]): Coord[] {
  const out = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1],
      b = coords[i];
    const len = Math.hypot((b[0] - a[0]) * X_SCALE, (b[1] - a[1]) * M_PER_DEG);
    const parts = Math.ceil(len / SAMPLE_M);
    for (let k = 1; k <= parts; k++) {
      const t = k / parts;
      out.push(k === parts ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Metres east and north from one coordinate to another, and their length. */
function step(a: Coord, b: Coord): [number, number, number] {
  const dx = (b[0] - a[0]) * X_SCALE,
    dy = (b[1] - a[1]) * M_PER_DEG;
  return [dx, dy, Math.hypot(dx, dy)];
}

/**
 * The order the spine is grown in: from the busiest, longest way, on through
 * whichever way carries most nearly straight ahead. That keeps the spine on one
 * track along a corridor instead of hopping between them.
 */
function walkOrder(paths: readonly Coord[][], weight: readonly number[]): number[] {
  const lengths = paths.map((p) => p.slice(1).reduce((sum, c, i) => sum + step(p[i], c)[2], 0));
  const starts = paths.map((p) => endpointKey(p[0]));
  const ends = paths.map((p) => endpointKey(p[p.length - 1]));
  const atEnd = new Map<string, number[]>();
  paths.forEach((_, i) => {
    for (const n of [starts[i], ends[i]]) {
      const list = atEnd.get(n);
      if (list) list.push(i);
      else atEnd.set(n, [i]);
    }
  });
  const unit = (a: Coord, b: Coord): [number, number] => {
    const [dx, dy, d] = step(a, b);
    return [dx / (d || 1), dy / (d || 1)];
  };
  const seeds = paths
    .map((_, i) => i)
    .sort((a, b) => weight[b] - weight[a] || lengths[b] - lengths[a] || a - b);
  const done = new Uint8Array(paths.length);
  const order: number[] = [];
  for (const seed of seeds) {
    const stack = [seed];
    while (stack.length) {
      const i = stack.pop()!;
      if (done[i]) continue;
      done[i] = 1;
      order.push(i);
      const p = paths[i];
      // Both ends' neighbours in one list: queued end by end, a branch off the
      // back would be walked before the track carries on ahead.
      const next: { j: number; straight: number }[] = [];
      for (const [node, at, prev] of [
        [ends[i], p[p.length - 1], p[p.length - 2]],
        [starts[i], p[0], p[1]],
      ] as const) {
        const [ux, uy] = unit(prev, at);
        for (const j of atEnd.get(node)!) {
          if (done[j]) continue;
          const q = paths[j];
          const [vx, vy] =
            starts[j] === node ? unit(q[0], q[1]) : unit(q[q.length - 1], q[q.length - 2]);
          next.push({ j, straight: ux * vx + uy * vy });
        }
      }
      // Straightest last, so it is popped first.
      for (const n of next.sort((a, b) => a.straight - b.straight)) stack.push(n.j);
    }
  }
  return order;
}

/**
 * Conflate the ways each line uses into shared corridors.
 *
 * `lineWays` maps a line to its OSM way ids, `geom` holds their coordinates and
 * `classOf` says which tolerance a way is merged at.
 */
export function conflateCorridors(
  lineWays: ReadonlyMap<string, readonly string[]>,
  geom: ReadonlyMap<string, Coord[]>,
  classOf: (wayId: string) => CorridorClass,
): Corridors {
  const graph = new Graph();
  const spines: Record<CorridorClass, Spine> = {
    rail: new Spine(graph),
    street: new Spine(graph),
  };

  const useCount = new Map<string, number>();
  for (const ids of lineWays.values()) {
    for (const id of new Set(ids)) useCount.set(id, (useCount.get(id) ?? 0) + 1);
  }
  const wayIds = [...useCount.keys()].filter((id) => (geom.get(id)?.length ?? 0) >= 2).sort();
  const coordsOf = wayIds.map((id) => geom.get(id)!);
  const wayIndex = new Map(wayIds.map((id, i) => [id, i]));
  const classes = wayIds.map(classOf);

  const probe = (spine: Spine, a: Coord, b: Coord, tol: number, aligned?: number) => {
    const [dx, dy, d] = step(a, b);
    return spine.nearest(
      ((a[0] + b[0]) / 2) * X_SCALE,
      ((a[1] + b[1]) / 2) * M_PER_DEG,
      dx / (d || 1),
      dy / (d || 1),
      tol,
      aligned,
    );
  };

  /**
   * Close the gap between a loose end of a new stretch and the alignment it
   * carries on from: the last covered sample leaves up to a sample's length
   * between the two, which would otherwise read as two unconnected pieces.
   * Only a short gap; where a track leaves the alignment sideways, the lines
   * that take it say where it has to be joined (`connect`, below).
   */
  const closeGap = (spine: Spine, end: number, outward: [number, number], own: Set<number>) => {
    if (graph.incident[end].some((e) => !own.has(e))) return;
    const found = spine.nearestTo(end, outward[0], outward[1], GAP_M, own);
    if (found === null) return;
    const [a, b] = [graph.from[found], graph.to[found]];
    const near = graph.dist(end, a) <= graph.dist(end, b) ? a : b;
    if (near !== end && graph.dist(end, near) <= GAP_M) spine.add(graph.add(end, near));
  };

  // --- 1. grow the spine ------------------------------------------------------
  const order = walkOrder(
    coordsOf,
    wayIds.map((id) => useCount.get(id)!),
  );
  for (const i of order) {
    const path = densify(coordsOf[i]);
    const spine = spines[classes[i]];
    const { toleranceM } = CORRIDOR_RULES[classes[i]];
    let run: [Coord, Coord][] = [];
    let runM = 0;
    let coveredBefore = false;
    let adding = false;
    const flush = (coveredAfter: boolean) => {
      // A short excursion that comes straight back is the same corridor.
      if (!(coveredBefore && coveredAfter && runM < MIN_NEW_M)) {
        const own = new Set<number>();
        const nodes: [number, number][] = [];
        for (const [from, to] of run) {
          const a = graph.node(from),
            b = graph.node(to);
          if (a === b) continue;
          own.add(graph.add(a, b));
          nodes.push([a, b]);
        }
        for (const e of own) spine.add(e);
        const unit = (a: number, b: number): [number, number] => {
          const d = graph.dist(a, b) || 1;
          return [(graph.x[b] - graph.x[a]) / d, (graph.y[b] - graph.y[a]) / d];
        };
        if (nodes.length) {
          const [head, second] = nodes[0];
          const [before, tail] = nodes[nodes.length - 1];
          closeGap(spine, head, unit(second, head), own);
          closeGap(spine, tail, unit(before, tail), own);
        }
      }
      run = [];
      runM = 0;
    };
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1],
        b = path[k];
      // Once a track has left the spine it must come well back to rejoin it, so
      // one running right at the tolerance is not cut into slivers.
      const beside = probe(spine, a, b, adding ? toleranceM / 2 : toleranceM);
      if (beside) {
        if (run.length) flush(true);
        coveredBefore = true;
        adding = false;
      } else {
        run.push([a, b]);
        runM += step(a, b)[2];
        adding = true;
      }
    }
    if (run.length) flush(false);
  }

  // --- 2. map lines onto it ----------------------------------------------------

  /** Shortest spine path between two edges, as the edges in between. */
  const route = (e1: number, e2: number, maxM: number): number[] | null => {
    const goal = new Set([graph.from[e2], graph.to[e2]]);
    const best = new Map<number, number>();
    const via = new Map<number, number>();
    const open: [number, number][] = [];
    for (const n of [graph.from[e1], graph.to[e1]]) {
      best.set(n, 0);
      open.push([0, n]);
    }
    while (open.length) {
      let at = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[at][0]) at = i;
      const [d, n] = open[at];
      open[at] = open[open.length - 1];
      open.pop();
      if (d > best.get(n)!) continue;
      if (goal.has(n)) {
        const edges: number[] = [];
        for (let m = n; via.has(m);) {
          const e = via.get(m)!;
          edges.push(e);
          m = graph.other(e, m);
        }
        return edges;
      }
      for (const e of graph.incident[n]) {
        const m = graph.other(e, n);
        const next = d + graph.length(e);
        if (next > maxM || next >= (best.get(m) ?? Infinity)) continue;
        best.set(m, next);
        via.set(m, e);
        open.push([next, m]);
      }
    }
    return null;
  };

  /**
   * Join two alignments where a track crosses from one to the other and the
   * spine does not: branch off behind the first at a shallow angle rather than
   * square across.
   */
  const connect = (e1: number, e2: number): number[] => {
    const ends1 = [graph.from[e1], graph.to[e1]];
    const ends2 = [graph.from[e2], graph.to[e2]];
    let near = ends1[0],
      join = ends2[0];
    for (const a of ends1) {
      for (const b of ends2) {
        if (graph.dist(a, b) < graph.dist(near, join)) [near, join] = [a, b];
      }
    }
    const ux0 = graph.x[graph.to[e1]] - graph.x[graph.from[e1]],
      uy0 = graph.y[graph.to[e1]] - graph.y[graph.from[e1]];
    const sideways =
      Math.abs((graph.x[join] - graph.x[near]) * uy0 - (graph.y[join] - graph.y[near]) * ux0) /
      (Math.hypot(ux0, uy0) || 1);
    // A join that runs on along the same alignment is simply made: walking back
    // first would lay it on top of the track it continues.
    if (sideways < GAP_M) return [graph.add(near, join)];
    const want = 2 * sideways;
    let prev = near;
    let at = graph.other(e1, near);
    let walked = graph.length(e1);
    // Returned with the join: the walk back need not be the way the line came.
    const behind = [e1];
    while (walked < want) {
      const ux = graph.x[at] - graph.x[prev],
        uy = graph.y[at] - graph.y[prev];
      let ahead = -1;
      let straight = ALIGNED_COS;
      let along = -1;
      for (const e of graph.incident[at]) {
        const m = graph.other(e, at);
        if (m === prev) continue;
        const d = Math.hypot(ux, uy) * graph.dist(at, m) || 1;
        const cos = (ux * (graph.x[m] - graph.x[at]) + uy * (graph.y[m] - graph.y[at])) / d;
        if (cos > straight) {
          straight = cos;
          ahead = m;
          along = e;
        }
      }
      if (ahead < 0) break;
      behind.push(along);
      walked += graph.dist(at, ahead);
      prev = at;
      at = ahead;
    }
    return [...behind, graph.add(at, join)];
  };

  const joins = new Map<string, number[]>();
  /** The edges that carry a line from `e1` on to `e2`, when they do not touch. */
  const between = (e1: number, e2: number, tol: number): number[] => {
    if (e1 === e2) return [];
    const shares =
      graph.from[e1] === graph.from[e2] ||
      graph.from[e1] === graph.to[e2] ||
      graph.to[e1] === graph.from[e2] ||
      graph.to[e1] === graph.to[e2];
    if (shares) return [];
    const key = e1 < e2 ? `${e1}:${e2}` : `${e2}:${e1}`;
    let edges = joins.get(key);
    if (!edges) {
      const gap = graph.dist(graph.from[e1], graph.from[e2]);
      edges = route(e1, e2, 2 * gap + 4 * tol) ?? connect(e1, e2);
      joins.set(key, edges);
    }
    return edges;
  };

  const assigned = wayIds.map((_, i) => {
    const path = densify(coordsOf[i]);
    const spine = spines[classes[i]];
    const { toleranceM } = CORRIDOR_RULES[classes[i]];
    const edges = new Set<number>();
    let first = -1;
    let last = -1;
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1],
        b = path[k];
      const from = graph.lookup(a),
        to = graph.lookup(b);
      const e =
        (from !== undefined && to !== undefined ? graph.find(from, to) : undefined) ??
        probe(spine, a, b, 1.25 * toleranceM)?.edge ??
        probe(spine, a, b, 1.5 * toleranceM, 0)?.edge;
      if (e === undefined) continue;
      if (first < 0) first = e;
      else for (const mid of between(last, e, toleranceM)) edges.add(mid);
      edges.add(e);
      last = e;
    }
    // An array, not the set: there are well over 100k of these.
    return { edges: [...edges], first, last };
  });

  const coverage = new Map<string, Set<number>>();
  const rules = new Map<string, CorridorRule>();
  for (const [lineId, ids] of lineWays) {
    const covered = new Set<number>();
    /** OSM node -> the spine edge each of the line's ways arrives there on. */
    const ends = new Map<string, { edge: number; tol: number }[]>();
    for (const id of new Set(ids)) {
      const i = wayIndex.get(id);
      if (i === undefined) continue;
      const { edges, first, last } = assigned[i];
      if (first < 0) continue;
      for (const e of edges) covered.add(e);
      const tol = CORRIDOR_RULES[classes[i]].toleranceM;
      const way = coordsOf[i];
      for (const [node, edge] of [
        [endpointKey(way[0]), first],
        [endpointKey(way[way.length - 1]), last],
      ] as const) {
        const list = ends.get(node);
        if (list) list.push({ edge, tol });
        else ends.set(node, [{ edge, tol }]);
      }
    }
    for (const [head, ...rest] of ends.values()) {
      for (const next of rest) {
        for (const e of between(head.edge, next.edge, Math.max(head.tol, next.tol))) covered.add(e);
      }
    }
    const rule = ids.some((id) => wayIndex.has(id) && classes[wayIndex.get(id)!] === 'rail')
      ? CORRIDOR_RULES.rail
      : CORRIDOR_RULES.street;
    pruneSpurs(graph, covered, rule.spurM);
    coverage.set(lineId, covered);
    rules.set(lineId, rule);
  }

  pruneLines(graph, coverage, rules);

  // --- 3. contract back into polylines ----------------------------------------
  mergeTwins(graph, coverage, rules);
  unshortcut(graph, coverage);
  consolidate(graph, coverage, rules);
  // Collapsing junctions brings the ends of paths together that were apart, so
  // a line can now run down both sides of a loop and leave one as a stub.
  pruneLines(graph, coverage, rules);
  trimHooks(graph, coverage, rules);
  levelEnds(graph, coverage, rules);
  smooth(graph, coverage);
  return contract(graph, coverage);
}

/** Take each line off the doubled paths and short dead ends it does not need. */
function pruneLines(
  graph: Graph,
  coverage: ReadonlyMap<string, Set<number>>,
  rules: ReadonlyMap<string, CorridorRule>,
): void {
  // How many lines take each edge, so that every line keeps the same side.
  const usage = new Uint16Array(graph.from.length);
  for (const edges of coverage.values()) for (const e of edges) usage[e]++;
  for (const [lineId, covered] of coverage) {
    const rule = rules.get(lineId)!;
    pruneTwins(graph, covered, usage, rule.twinM);
    pruneSpurs(graph, covered, rule.spurM);
    pruneRings(graph, covered, rule.ringM);
  }
}

/** A line's edges cut into runs from one junction or dead end to the next. */
function runsOf(graph: Graph, edges: ReadonlySet<number>) {
  const at = new Map<number, number[]>();
  for (const e of edges) {
    for (const n of [graph.from[e], graph.to[e]]) {
      const list = at.get(n);
      if (list) list.push(e);
      else at.set(n, [e]);
    }
  }
  const used = new Set<number>();
  const runs: { edges: number[]; nodes: number[] }[] = [];
  const walk = (start: number, first: number) => {
    const run = { edges: [] as number[], nodes: [start] };
    let n = start;
    let e: number | undefined = first;
    while (e !== undefined) {
      used.add(e);
      run.edges.push(e);
      n = graph.other(e, n);
      run.nodes.push(n);
      const here: number[] = at.get(n)!;
      e = here.length === 2 ? here.find((x) => !used.has(x)) : undefined;
    }
    runs.push(run);
  };
  for (const [n, list] of at) {
    if (list.length === 2) continue;
    for (const e of list) if (!used.has(e)) walk(n, e);
  }
  // What is left are closed rings.
  for (const e of edges) if (!used.has(e)) walk(graph.from[e], e);
  return { at, runs };
}

/** Longest run that can be the second side of a loop. */
const TWIN_MAX_M = 5000;

/**
 * Keep one of two paths a line takes side by side: the two directions of a
 * route often use tracks further apart than one corridor is wide, around a
 * station above all, and drawn both they take two slots and a pair of
 * junctions each. The quieter side goes, so lines sharing the loop agree.
 */
function pruneTwins(graph: Graph, covered: Set<number>, usage: Uint16Array, twinM: number): void {
  const { at, runs } = runsOf(graph, covered);
  const weighed = runs
    .map((run) => {
      let length = 0;
      let load = 0;
      for (const e of run.edges) {
        length += graph.length(e);
        load += usage[e] * graph.length(e);
      }
      return { ...run, length, load: length ? load / length : 0 };
    })
    .filter((run) => run.length < TWIN_MAX_M)
    .sort((a, b) => a.load - b.load || b.length - a.length || a.edges[0] - b.edges[0]);

  const degree = (n: number) => at.get(n)!.filter((e) => covered.has(e)).length;
  for (const run of weighed) {
    if (!run.edges.every((e) => covered.has(e))) continue;
    const own = new Set(run.edges);
    const u = run.nodes[0],
      v = run.nodes[run.nodes.length - 1];
    // The rest of the line's way round between the run's ends, searched no
    // further than a second side of the same loop could go.
    const limit = 1.5 * run.length + 2 * twinM;
    const best = new Map<number, number>([[u, 0]]);
    const via = new Map<number, number>();
    const open: [number, number][] = [[0, u]];
    const reached: number[] = [];
    while (open.length) {
      let i = 0;
      for (let k = 1; k < open.length; k++) if (open[k][0] < open[i][0]) i = k;
      const [d, n] = open[i];
      open[i] = open[open.length - 1];
      open.pop();
      if (d > best.get(n)!) continue;
      for (const e of at.get(n) ?? graph.incident[n]) {
        if (own.has(e) || !covered.has(e)) continue;
        reached.push(e);
        const m = graph.other(e, n);
        const next = d + graph.length(e);
        if (next > limit || next >= (best.get(m) ?? Infinity)) continue;
        best.set(m, next);
        via.set(m, e);
        open.push([next, m]);
      }
    }
    let beside: number[];
    if (u !== v && best.has(v)) {
      beside = [];
      for (let n = v; via.has(n);) {
        const e = via.get(n)!;
        beside.push(e);
        n = graph.other(e, n);
      }
    } else if (degree(u) === 1 || (u !== v && degree(v) === 1)) {
      // A dead end: redundant if the line's other tracks run beside all of it.
      if (u !== v && degree(v) === 1) {
        for (const e of at.get(v)!) if (!own.has(e)) reached.push(e);
      }
      beside = reached;
    } else continue;
    const near = run.nodes.every((n) => beside.some((e) => distanceToEdge(graph, n, e) <= twinM));
    if (near) for (const e of run.edges) covered.delete(e);
  }
}

function distanceToEdge(graph: Graph, n: number, e: number): number {
  const a = graph.from[e],
    b = graph.to[e];
  const dx = graph.x[b] - graph.x[a],
    dy = graph.y[b] - graph.y[a];
  const t = Math.max(
    0,
    Math.min(
      1,
      ((graph.x[n] - graph.x[a]) * dx + (graph.y[n] - graph.y[a]) * dy) / (dx * dx + dy * dy || 1),
    ),
  );
  return Math.hypot(graph.x[n] - graph.x[a] - t * dx, graph.y[n] - graph.y[a] - t * dy);
}

/**
 * Drop a small closed loop the line's coverage makes through two tracks that
 * were conflated as parallel paths and joined at both ends. It is a ring in
 * the coverage graph, so `pruneTwins` and `pruneSpurs` both miss it: neither
 * end is a leaf and the run starts and ends at the same junction. Heavy rail
 * cannot negotiate a loop under `ringM` metres, so such a ring is a spine
 * cycle rather than a route; deleting its edges leaves the through line intact.
 * A line that is nothing but that ring is left alone - removing it would hide
 * the line rather than its excursion.
 */
function pruneRings(graph: Graph, covered: Set<number>, ringM: number): void {
  if (ringM <= 0) return;
  for (const run of runsOf(graph, covered).runs) {
    const { edges, nodes } = run;
    if (nodes[0] !== nodes[nodes.length - 1] || edges.length === covered.size) continue;
    const length = edges.reduce((sum, e) => sum + graph.length(e), 0);
    if (length > ringM) continue;
    for (const e of edges) covered.delete(e);
  }
}

/** Drop dead ends shorter than `spurM` that hang off a junction of the line. */
function pruneSpurs(graph: Graph, covered: Set<number>, spurM: number): void {
  const degree = new Map<number, number[]>();
  for (const e of covered) {
    for (const n of [graph.from[e], graph.to[e]]) {
      const list = degree.get(n);
      if (list) list.push(e);
      else degree.set(n, [e]);
    }
  }
  const leaves = [...degree.keys()].filter((n) => degree.get(n)!.length === 1);
  for (const leaf of leaves) {
    const spur: number[] = [];
    let n = leaf;
    let e = degree.get(leaf)!.find((x) => covered.has(x));
    let length = 0;
    while (e !== undefined && length < spurM) {
      spur.push(e);
      length += graph.length(e);
      n = graph.other(e, n);
      const here = degree.get(n)!.filter((x) => covered.has(x));
      if (here.length !== 2) {
        // Only off a junction: a plain dead end is where the line terminates.
        if (here.length > 2 && length < spurM) for (const x of spur) covered.delete(x);
        break;
      }
      e = here.find((x) => x !== e);
    }
  }
}

/**
 * Fold an edge that only skips a vertex or two of another path into that path.
 * A join made across a gap can lie on top of track that was added to the spine
 * later, and lines split between the two would be bundled twice over, one
 * bundle on top of the other.
 */
function unshortcut(graph: Graph, coverage: ReadonlyMap<string, Set<number>>): void {
  const used = new Set<number>();
  for (const edges of coverage.values()) for (const e of edges) used.add(e);

  const detour = (e: number): number[] | null => {
    const goal = graph.to[e];
    const max = graph.length(e) + 1;
    const path: number[] = [];
    const walk = (n: number, length: number): boolean => {
      for (const next of graph.incident[n]) {
        if (next === e || !used.has(next) || path.includes(next)) continue;
        const m = graph.other(next, n);
        const total = length + graph.length(next);
        if (total > max || (m !== goal && distanceToEdge(graph, m, e) > 3)) continue;
        path.push(next);
        if (m === goal || walk(m, total)) return true;
        path.pop();
      }
      return false;
    };
    return walk(graph.from[e], 0) ? path : null;
  };

  const replaced = new Map<number, number[]>();
  // Longest first, so a shortcut over a shortcut unfolds all the way.
  for (const e of [...used].sort((a, b) => graph.length(b) - graph.length(a) || a - b)) {
    const path = detour(e);
    if (!path) continue;
    used.delete(e);
    replaced.set(e, path);
  }
  const expand = (e: number, into: Set<number>) => {
    const path = replaced.get(e);
    if (path) for (const next of path) expand(next, into);
    else into.add(e);
  };
  for (const edges of coverage.values()) {
    const old = [...edges];
    edges.clear();
    for (const e of old) expand(e, edges);
  }
}

/** The spine's edges grouped by the set of lines that take them. */
function byLineSet(coverage: ReadonlyMap<string, ReadonlySet<number>>) {
  const onEdge = new Map<number, string[]>();
  for (const [lineId, edges] of coverage) {
    for (const e of edges) {
      const list = onEdge.get(e);
      if (list) list.push(lineId);
      else onEdge.set(e, [lineId]);
    }
  }
  const groups = new Map<string, { lines: string[]; edges: Set<number> }>();
  for (const [e, lines] of onEdge) {
    const key = lines.sort().join('\u0000');
    const group = groups.get(key);
    if (group) group.edges.add(e);
    else groups.set(key, { lines, edges: new Set([e]) });
  }
  return groups;
}

/**
 * Fold a quieter path into a busier one that runs between the same two points
 * close by. `pruneTwins` does this within one line; here it is the spine that
 * has two sides, each with its own lines - a few on a track just beyond the
 * corridor's tolerance, the rest beside them. Drawn apart, the few leave the
 * bundle and cross the whole width of it to come back.
 */
function mergeTwins(
  graph: Graph,
  coverage: ReadonlyMap<string, Set<number>>,
  rules: ReadonlyMap<string, CorridorRule>,
): void {
  const onEdge = new Map<number, Set<string>>();
  for (const [lineId, edges] of coverage) {
    for (const e of edges) {
      const set = onEdge.get(e);
      if (set) set.add(lineId);
      else onEdge.set(e, new Set([lineId]));
    }
  }
  const at = new Map<number, number[]>();
  for (const e of onEdge.keys()) {
    for (const n of [graph.from[e], graph.to[e]]) {
      const list = at.get(n);
      if (list) list.push(e);
      else at.set(n, [e]);
    }
  }

  const runs = [...byLineSet(coverage).values()].flatMap(({ lines, edges }) =>
    runsOf(graph, edges).runs.map((run) => ({
      ...run,
      lines,
      length: run.edges.reduce((sum, e) => sum + graph.length(e), 0),
    })),
  );
  runs.sort(
    (a, b) => a.lines.length - b.lines.length || b.length - a.length || a.edges[0] - b.edges[0],
  );
  for (const run of runs) {
    const u = run.nodes[0],
      v = run.nodes[run.nodes.length - 1];
    if (u === v || run.length > TWIN_MAX_M) continue;
    const load = run.lines.length;
    // Changed by an earlier merge: it is no longer the run that was measured.
    if (run.edges.some((e) => onEdge.get(e)?.size !== load)) continue;
    const twinM = Math.min(...run.lines.map((id) => rules.get(id)!.twinM));
    const own = new Set(run.edges);
    const best = new Map<number, number>([[u, 0]]);
    const via = new Map<number, number>();
    const open: [number, number][] = [[0, u]];
    const limit = 1.3 * run.length + twinM;
    while (open.length) {
      let i = 0;
      for (let k = 1; k < open.length; k++) if (open[k][0] < open[i][0]) i = k;
      const [d, n] = open[i];
      open[i] = open[open.length - 1];
      open.pop();
      if (n === v) break;
      if (d > best.get(n)!) continue;
      for (const e of at.get(n)!) {
        if (own.has(e) || (onEdge.get(e)?.size ?? 0) < load) continue;
        const m = graph.other(e, n);
        const next = d + graph.length(e);
        if (next > limit || next >= (best.get(m) ?? Infinity)) continue;
        best.set(m, next);
        via.set(m, e);
        open.push([next, m]);
      }
    }
    if (!via.has(v)) continue;
    const path: number[] = [];
    for (let n = v; n !== u;) {
      const e = via.get(n)!;
      path.push(e);
      n = graph.other(e, n);
    }
    if (!run.nodes.every((n) => path.some((e) => distanceToEdge(graph, n, e) <= twinM))) continue;
    for (const id of run.lines) {
      const edges = coverage.get(id)!;
      for (const e of run.edges) {
        edges.delete(e);
        onEdge.get(e)!.delete(id);
      }
      for (const e of path) {
        edges.add(e);
        onEdge.get(e)!.add(id);
      }
    }
  }
}

/**
 * Make one junction out of several that follow on each other. Lines join and
 * leave a corridor a switch at a time, and every stretch in between is a
 * bundle of its own: the whole band steps over, and over again a few metres
 * on, faster than any curve can follow. A stretch too short to read as one is
 * collapsed to a point, which moves all those changes to the same place.
 */
function consolidate(
  graph: Graph,
  coverage: ReadonlyMap<string, Set<number>>,
  rules: ReadonlyMap<string, CorridorRule>,
): void {
  const short: { nodes: number[]; edges: number[]; length: number; reach: number }[] = [];
  // How many edges meet at each node, whichever lines take them.
  const meeting = new Map<number, number>();
  for (const e of new Set([...coverage.values()].flatMap((edges) => [...edges]))) {
    for (const n of [graph.from[e], graph.to[e]]) meeting.set(n, (meeting.get(n) ?? 0) + 1);
  }
  for (const { lines, edges } of byLineSet(coverage).values()) {
    const reach = Math.max(...lines.map((id) => rules.get(id)!.junctionM));
    for (const run of runsOf(graph, edges).runs) {
      const length = run.edges.reduce((sum, e) => sum + graph.length(e), 0);
      // Never a dead end: that is where its lines terminate.
      const open = [run.nodes[0], run.nodes[run.nodes.length - 1]].some(
        (n) => meeting.get(n) === 1,
      );
      if (length < reach && !open) short.push({ ...run, length, reach });
    }
  }
  short.sort((a, b) => a.length - b.length || a.edges[0] - b.edges[0]);

  const parent = new Map<number, number>();
  const find = (n: number): number => {
    let root = n;
    while (parent.has(root)) root = parent.get(root)!;
    while (n !== root) {
      const next = parent.get(n)!;
      parent.set(n, root);
      n = next;
    }
    return root;
  };
  /** Cluster root -> [west, south, east, north] of the nodes in it. */
  const boxes = new Map<number, [number, number, number, number]>();
  const box = (root: number): [number, number, number, number] =>
    boxes.get(root) ?? [graph.x[root], graph.y[root], graph.x[root], graph.y[root]];
  const gone = new Set<number>();
  for (const run of short) {
    const roots = [...new Set(run.nodes.map(find))];
    const [w, s, e, n] = roots
      .map(box)
      .reduce((a, b) => [
        Math.min(a[0], b[0]),
        Math.min(a[1], b[1]),
        Math.max(a[2], b[2]),
        Math.max(a[3], b[3]),
      ]);
    // Not so that a whole station's worth of switches runs together into one.
    if (Math.hypot(e - w, n - s) > 2 * run.reach) continue;
    for (const root of roots.slice(1)) parent.set(root, roots[0]);
    boxes.set(roots[0], [w, s, e, n]);
    for (const edge of run.edges) gone.add(edge);
  }

  /** Where each cluster ends up: the middle of the nodes in it. */
  const centre = new Map<number, [number, number]>();
  for (const [root, [w, s, e, n]] of boxes) {
    if (find(root) === root) centre.set(root, [(w + e) / 2, (s + n) / 2]);
  }
  /** Node at the far end of a moved leg, and how far the leg's end moves. */
  const bends: { node: number; along: number; dx: number; dy: number }[] = [];
  for (const edges of coverage.values()) {
    const old = [...edges];
    edges.clear();
    for (const e of old) {
      if (gone.has(e)) continue;
      const from = graph.from[e],
        to = graph.to[e];
      const a = find(from),
        b = find(to);
      if (a === b) continue;
      edges.add(a === from && b === to ? e : graph.add(a, b));
      for (const [end, root, far] of [
        [from, a, b],
        [to, b, a],
      ]) {
        const at = centre.get(root);
        if (!at || centre.has(far)) continue;
        const dx = at[0] - graph.x[end],
          dy = at[1] - graph.y[end];
        bends.push({ node: far, along: graph.length(e), dx, dy });
      }
    }
  }
  bendLegs(graph, coverage, bends, centre);
  for (const [root, [x, y]] of centre) {
    graph.x[root] = x;
    graph.y[root] = y;
  }
}

/**
 * Ease the legs of a collapsed junction over to where it now is. Moving the
 * junction alone would turn the last few metres of each leg into one straight
 * chord as long as the move; instead the move fades out along the leg.
 */
function bendLegs(
  graph: Graph,
  coverage: ReadonlyMap<string, ReadonlySet<number>>,
  bends: { node: number; along: number; dx: number; dy: number }[],
  fixed: ReadonlyMap<number, unknown>,
): void {
  const at = new Map<number, number[]>();
  for (const e of new Set([...coverage.values()].flatMap((edges) => [...edges]))) {
    for (const n of [graph.from[e], graph.to[e]]) {
      const list = at.get(n);
      if (list) list.push(e);
      else at.set(n, [e]);
    }
  }
  // One walk out along the legs for each distinct move.
  const moves = new Map<string, typeof bends>();
  for (const bend of bends) {
    const key = `${bend.dx} ${bend.dy}`;
    const list = moves.get(key);
    if (list) list.push(bend);
    else moves.set(key, [bend]);
  }
  /**
   * Node -> the moves that reach it, blended by how near each one's junction is.
   * Taking just the nearest would fold a leg where two junctions that move
   * apart take over from each other.
   */
  const blend = new Map<number, { x: number; y: number; weight: number; most: number }>();
  for (const open of moves.values()) {
    const { dx, dy } = open[0];
    const reach = BEND_REACH * Math.hypot(dx, dy);
    const done = new Set<number>();
    // Nearest to its junction first, so each node gets its shortest way there.
    open.sort((a, b) => b.along - a.along);
    while (open.length) {
      const { node, along } = open.pop()!;
      if (fixed.has(node) || done.has(node) || along >= reach) continue;
      done.add(node);
      // Ease in and out, so the leg leaves its own course without a corner.
      const share = (1 + Math.cos((Math.PI * along) / reach)) / 2;
      const weight = share / (along * along + 1);
      const sum = blend.get(node) ?? { x: 0, y: 0, weight: 0, most: 0 };
      sum.x += dx * weight;
      sum.y += dy * weight;
      sum.weight += weight;
      sum.most = Math.max(sum.most, share);
      blend.set(node, sum);
      for (const e of at.get(node) ?? []) {
        const next = { node: graph.other(e, node), along: along + graph.length(e), dx, dy };
        let i = open.length;
        while (i > 0 && open[i - 1].along < next.along) i--;
        open.splice(i, 0, next);
      }
    }
  }
  const shift = new Map<number, [number, number]>();
  for (const [node, { x, y, weight, most }] of blend) {
    if (weight > 0) shift.set(node, [(x / weight) * most, (y / weight) * most]);
  }
  for (const [node, [dx, dy]] of shift) {
    graph.x[node] += dx;
    graph.y[node] += dy;
  }
}

/** Whether edge `f` carries on from `e` through node `n` with barely a bend. */
function straightOn(graph: Graph, n: number, e: number, f: number): boolean {
  const a = graph.other(e, n),
    b = graph.other(f, n);
  const d = graph.dist(n, a) * graph.dist(n, b) || 1;
  const dot =
    (graph.x[a] - graph.x[n]) * (graph.x[b] - graph.x[n]) +
    (graph.y[a] - graph.y[n]) * (graph.y[b] - graph.y[n]);
  return dot / d < -ALIGNED_COS;
}

/**
 * Draw the lines that end at one terminus to the same point. Each stops where
 * its own platform track does, a few tens of metres apart, and the wide bundle
 * of a main station then ends in a comb.
 */
function levelEnds(
  graph: Graph,
  coverage: ReadonlyMap<string, Set<number>>,
  rules: ReadonlyMap<string, CorridorRule>,
): void {
  const at = new Map<number, number[]>();
  for (const e of new Set([...coverage.values()].flatMap((edges) => [...edges]))) {
    for (const n of [graph.from[e], graph.to[e]]) {
      const list = at.get(n);
      if (list) list.push(e);
      else at.set(n, [e]);
    }
  }
  for (const [end, first] of at) {
    if (first.length !== 1) continue;
    // Back from the dead end, as far as there is one way to go.
    const stub: { edge: number; inner: number }[] = [];
    let n = end;
    let e: number | undefined = first[0];
    let length = 0;
    while (e !== undefined && length < CORRIDOR_RULES.rail.terminusM) {
      n = graph.other(e, n);
      stub.push({ edge: e, inner: n });
      length += graph.length(e);
      const here: number[] = at.get(n)!;
      e = here.length === 2 ? here.find((x) => x !== e) : undefined;
    }
    // The junction the stub hangs off, and the way into it from the stub.
    const { edge: last, inner: junction } = stub[stub.length - 1];
    // Where other track leaves the junction too, the bundle re-centres on what
    // is left of it, and every line would jog sideways just short of its end.
    // End them all at the junction instead.
    if (at.get(junction)!.length > 2) {
      for (const [lineId, edges] of coverage) {
        const own = stub.filter(({ edge }) => edges.has(edge));
        if (own.length === 0 || own.length === edges.size) continue;
        if (length >= rules.get(lineId)!.terminusM) continue;
        for (const { edge } of own) edges.delete(edge);
      }
      continue;
    }
    for (const [lineId, edges] of coverage) {
      const reach = rules.get(lineId)!.terminusM;
      /** How far from the dead end the line would be carried. */
      const gain = (count: number) =>
        stub.slice(0, count).reduce((sum, { edge }) => sum + graph.length(edge), 0);
      let reached = stub.findIndex(({ edge }) => edges.has(edge));
      if (reached === 0) continue;
      // Only where the line stops there, not where it turns off.
      const node = reached < 0 ? junction : stub[reached - 1].inner;
      const here = at.get(node)!.filter((x) => edges.has(x));
      if (here.length !== 1) continue;
      if (reached < 0) {
        // Stopping just short of the stub, running straight at it.
        if (!straightOn(graph, junction, here[0], last)) continue;
        reached = stub.length;
      }
      // Less the last edge, which may overshoot the reach by its own length.
      if (gain(reached - 1) >= reach) continue;
      for (let i = 0; i < reached; i++) edges.add(stub[i].edge);
    }
  }
}

/**
 * Take the jitter out of the spine: the steps where it was joined up, and the
 * kinks a station throat leaves in whichever tracks it followed. A band is
 * drawn offset from the alignment by many times its own width, along the
 * normal at each vertex, so a few metres of wobble that nobody could see in
 * the track swings the outer bands of a wide bundle into hooks and spikes.
 *
 * Moves the nodes of the shared graph, so pieces that met still meet.
 */
function smooth(graph: Graph, coverage: ReadonlyMap<string, ReadonlySet<number>>): void {
  const used = new Uint8Array(graph.from.length);
  for (const edges of coverage.values()) for (const e of edges) used[e] = 1;

  // Each node is drawn towards the midpoint of the two neighbours it carries
  // straightest through. A dead end stays where it is. Typed arrays: there are
  // millions of nodes, and the passes must not allocate per node.
  const count = graph.x.length;
  const before = new Int32Array(count).fill(-1);
  const after = new Int32Array(count).fill(-1);
  for (let n = 0; n < count; n++) {
    const list: number[] = [];
    for (const e of graph.incident[n]) if (used[e]) list.push(graph.other(e, n));
    let opposed = Infinity;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i],
          b = list[j];
        const d = graph.dist(n, a) * graph.dist(n, b) || 1;
        const cos =
          ((graph.x[a] - graph.x[n]) * (graph.x[b] - graph.x[n]) +
            (graph.y[a] - graph.y[n]) * (graph.y[b] - graph.y[n])) /
          d;
        if (cos < opposed) {
          opposed = cos;
          before[n] = a;
          after[n] = b;
        }
      }
    }
  }
  const homeX = Float64Array.from(graph.x);
  const homeY = Float64Array.from(graph.y);
  const nextX = Float64Array.from(graph.x);
  const nextY = Float64Array.from(graph.y);
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    for (let n = 0; n < count; n++) {
      const a = before[n],
        b = after[n];
      if (a < 0) continue;
      // Weighted by the other side's length, so uneven spacing does not slide
      // nodes along the line.
      const da = graph.dist(n, a),
        db = graph.dist(n, b);
      const w = da + db ? da / (da + db) : 0.5;
      let x = (graph.x[n] + graph.x[a] + (graph.x[b] - graph.x[a]) * w) / 2;
      let y = (graph.y[n] + graph.y[a] + (graph.y[b] - graph.y[a]) * w) / 2;
      const moved = Math.hypot(x - homeX[n], y - homeY[n]);
      if (moved > SMOOTH_MAX_M) {
        x = homeX[n] + ((x - homeX[n]) * SMOOTH_MAX_M) / moved;
        y = homeY[n] + ((y - homeY[n]) * SMOOTH_MAX_M) / moved;
      }
      nextX[n] = x;
      nextY[n] = y;
    }
    for (let n = 0; n < count; n++) {
      graph.x[n] = nextX[n];
      graph.y[n] = nextY[n];
    }
  }
}

/**
 * Cut the tail off a line that ends by turning back on itself. Collapsing a
 * junction can carry it past where a line ends, and the hook that leaves shows
 * as a row of ticks across a wide bundle.
 */
function trimHooks(
  graph: Graph,
  coverage: ReadonlyMap<string, Set<number>>,
  rules: ReadonlyMap<string, CorridorRule>,
): void {
  for (const [lineId, covered] of coverage) {
    const { spurM } = rules.get(lineId)!;
    const at = new Map<number, number[]>();
    for (const e of covered) {
      for (const n of [graph.from[e], graph.to[e]]) {
        const list = at.get(n);
        if (list) list.push(e);
        else at.set(n, [e]);
      }
    }
    for (const [leaf, first] of at) {
      if (first.length !== 1 || !covered.has(first[0])) continue;
      const tail: number[] = [];
      let n = leaf;
      let e = first[0];
      let length = 0;
      while ((length += graph.length(e)) < spurM) {
        tail.push(e);
        const from = n;
        n = graph.other(e, n);
        const next = at.get(n)!.filter((x) => x !== e && covered.has(x));
        if (next.length !== 1) break;
        e = next[0];
        const to = graph.other(e, n);
        const dot =
          (graph.x[from] - graph.x[n]) * (graph.x[to] - graph.x[n]) +
          (graph.y[from] - graph.y[n]) * (graph.y[to] - graph.y[n]);
        // Leaving the node less than 60 degrees from the way the tail does.
        if (dot > (graph.dist(n, from) * graph.dist(n, to)) / 2) {
          for (const x of tail) covered.delete(x);
          break;
        }
      }
    }
  }
}

/** Merge runs of edges carrying the same lines into single polylines. */
function contract(graph: Graph, coverage: ReadonlyMap<string, ReadonlySet<number>>): Corridors {
  const geom = new Map<string, Coord[]>();
  const lineWays = new Map<string, string[]>([...coverage.keys()].map((id) => [id, []]));
  for (const { lines, edges } of byLineSet(coverage).values()) {
    for (const { nodes } of runsOf(graph, edges).runs) {
      const id = `c${geom.size}`;
      geom.set(id, thin(graph, nodes));
      for (const line of lines) lineWays.get(line)!.push(id);
    }
  }
  return { geom, lineWays };
}

/**
 * Coordinates of a node run, thinned to the vertices that shape it: nothing
 * further than 2 m off the line, and none further apart than 150 m, which the
 * station marks look for them within.
 */
function thin(graph: Graph, nodes: readonly number[]): Coord[] {
  const keep = new Set([0, nodes.length - 1]);
  const stack: [number, number][] = [[0, nodes.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop()!;
    if (to - from < 2) continue;
    const a = nodes[from],
      b = nodes[to];
    const dx = graph.x[b] - graph.x[a],
      dy = graph.y[b] - graph.y[a];
    const len = Math.hypot(dx, dy);
    let split = -1;
    let worst = 2;
    for (let i = from + 1; i < to; i++) {
      const n = nodes[i];
      const off = len
        ? Math.abs((graph.x[n] - graph.x[a]) * dy - (graph.y[n] - graph.y[a]) * dx) / len
        : graph.dist(a, n);
      if (off > worst) {
        worst = off;
        split = i;
      }
    }
    if (split < 0 && len > 150) split = (from + to) >> 1;
    if (split < 0) continue;
    keep.add(split);
    stack.push([from, split], [split, to]);
  }
  return [...keep]
    .sort((a, b) => a - b)
    .map((i) => [graph.x[nodes[i]] / X_SCALE, graph.y[nodes[i]] / M_PER_DEG]);
}

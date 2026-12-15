/**
 * Turning a line's set of OSM ways into the strokes we draw for it.
 *
 * Two problems live here. `chainWays` stitches ways back into as few continuous
 * linestrings as possible, because MapLibre offsets a line perpendicular to its
 * drawing direction and a corridor drawn as loose fragments would push its lines
 * to inconsistent sides. `collapseParallelTracks` throws away the second track of
 * a double-track corridor, because OSM maps each direction of travel as its own
 * way and a line that unions both directions would be drawn twice.
 */

export type Coord = [number, number];

/** A way end, rounded to OSM's coordinate precision so shared nodes compare equal. */
export const endpointKey = (c: Coord) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`;

export const M_PER_DEG = 111320;

/** Equirectangular approximation - accurate enough over a single way. */
export function metres(a: Coord, b: Coord): number {
  const dx = (a[0] - b[0]) * M_PER_DEG * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dx, (a[1] - b[1]) * M_PER_DEG);
}

/**
 * Chain a set of ways into as few continuous linestrings as possible, flipping
 * ways where needed. Consistent orientation matters: MapLibre's `line-offset`
 * is perpendicular to the drawing direction, so a reversed way in a corridor
 * would push its line to the wrong side of the bundle.
 *
 * `snapM` closes the seams the double-track collapse leaves behind. Where the
 * collapse changes track, the two kept stretches carry on in the same direction
 * but a track's width apart, sharing no node, and the line is drawn with a nick
 * in it. Chains whose ends sit within `snapM` of each other and still head the
 * same way are joined across that step; ends that meet at an angle are a real
 * junction and are left alone.
 */
export function chainWays(wayIds: string[], geom: Map<string, Coord[]>, snapM = 0): Coord[][] {
  const pending = new Map<string, Coord[]>();
  for (const id of wayIds) {
    const g = geom.get(id);
    if (g && g.length >= 2) pending.set(id, g);
  }
  if (pending.size === 0) return [];

  // Index way ends so we can walk the corridor instead of scanning repeatedly.
  const byEnd = new Map<string, string[]>();
  const index = (k: string, id: string) => {
    const list = byEnd.get(k);
    if (list) list.push(id);
    else byEnd.set(k, [id]);
  };
  for (const [id, g] of pending) {
    index(endpointKey(g[0]), id);
    index(endpointKey(g[g.length - 1]), id);
  }

  const take = (key: string): { id: string; coords: Coord[] } | null => {
    for (const id of byEnd.get(key) ?? []) {
      const g = pending.get(id);
      if (!g) continue;
      pending.delete(id);
      // Orient so the chain continues from `key`.
      return { id, coords: endpointKey(g[0]) === key ? g : [...g].reverse() };
    }
    return null;
  };

  const chains: Coord[][] = [];
  while (pending.size > 0) {
    const [seedId, seedGeom] = pending.entries().next().value as [string, Coord[]];
    pending.delete(seedId);
    let chain = [...seedGeom];

    // Extend forwards, then backwards from the seed.
    for (;;) {
      const next = take(endpointKey(chain[chain.length - 1]));
      if (!next) break;
      chain = chain.concat(next.coords.slice(1));
    }
    for (;;) {
      const prev = take(endpointKey(chain[0]));
      if (!prev) break;
      chain = [...prev.coords].reverse().slice(0, -1).concat(chain);
    }
    chains.push(chain);
  }
  return snapM > 0 ? stitchChains(chains, snapM) : chains;
}

/**
 * Drop a short bundle's chain where a wider bundle has stitched straight over
 * it: the wider one already draws every one of its lines on that stretch, and
 * the second copy sits in different slots, reading as a bar across the corridor.
 * The stitch stays, since it is the only way across for the lines not on the
 * short piece.
 */
export function dropStitchedOver<S extends { lineIds: string[]; chains: Coord[][] }>(
  segments: readonly S[],
): S[] {
  const pairKey = (a: Coord, b: Coord) => [endpointKey(a), endpointKey(b)].sort().join('|');
  const ends = (chain: Coord[]) => pairKey(chain[0], chain[chain.length - 1]);
  // Only edges that could cover a whole chain are indexed: all of them is
  // millions of entries.
  const owners = new Map<string, S[]>();
  for (const segment of segments) {
    for (const chain of segment.chains) owners.set(ends(chain), []);
  }
  for (const segment of segments) {
    for (const chain of segment.chains) {
      for (let i = 1; i < chain.length; i++) {
        owners.get(pairKey(chain[i - 1], chain[i]))?.push(segment);
      }
    }
  }

  return segments.flatMap((segment) => {
    const chains = segment.chains.filter(
      (chain) =>
        // Two points only: a longer chain bends away from the straight stitch.
        chain.length > 2 ||
        !owners
          .get(ends(chain))!
          .some(
            (other) =>
              other.lineIds.length > segment.lineIds.length &&
              segment.lineIds.every((id) => other.lineIds.includes(id)),
          ),
    );
    if (chains.length === segment.chains.length) return [segment];
    return chains.length ? [{ ...segment, chains }] : [];
  });
}

/** Widest angle between two chain ends that still counts as carrying straight on. */
const STITCH_TURN = (25 * Math.PI) / 180;

/** The direction a chain would continue in, taken at one of its ends. */
function outwardBearing(chain: Coord[], atStart: boolean): number {
  return atStart
    ? bearing(chain[Math.min(1, chain.length - 1)], chain[0])
    : bearing(chain[chain.length - 2], chain[chain.length - 1]);
}

function stitchChains(chains: Coord[][], snapM: number): Coord[][] {
  // Every candidate join, shortest first, so a chain end takes its nearest
  // partner rather than whichever it happens to be compared with first.
  const joins: { from: string; to: string; gap: number }[] = [];
  const endKey = (chain: number, atStart: boolean) => `${chain}:${atStart}`;
  for (let a = 0; a < chains.length; a++) {
    for (let b = a + 1; b < chains.length; b++) {
      for (const aStart of [true, false]) {
        for (const bStart of [true, false]) {
          const ea = aStart ? chains[a][0] : chains[a][chains[a].length - 1];
          const eb = bStart ? chains[b][0] : chains[b][chains[b].length - 1];
          const gap = metres(ea, eb);
          if (gap > snapM) continue;
          // Carrying straight on means one chain leaves where the other arrives:
          // their outward directions are opposite.
          let turn = Math.abs(
            outwardBearing(chains[a], aStart) - outwardBearing(chains[b], bStart) - Math.PI,
          );
          while (turn > Math.PI) turn = Math.abs(turn - 2 * Math.PI);
          if (turn > STITCH_TURN) continue;
          joins.push({ from: endKey(a, aStart), to: endKey(b, bStart), gap });
        }
      }
    }
  }
  if (joins.length === 0) return chains;
  joins.sort((x, y) => x.gap - y.gap);

  // A piece remembers which original chain end sits at each of its own ends, so
  // a later join still knows which way round to turn it.
  interface Piece {
    coords: Coord[];
    head: string;
    tail: string;
  }
  const pieces = new Map<string, Piece>(); // keyed by both of its end keys
  const all: Piece[] = chains.map((coords, i) => ({
    coords,
    head: endKey(i, true),
    tail: endKey(i, false),
  }));
  for (const piece of all) {
    pieces.set(piece.head, piece);
    pieces.set(piece.tail, piece);
  }

  const live = new Set(all);
  const used = new Set<string>(); // an end can only be joined onto once
  for (const { from, to } of joins) {
    if (used.has(from) || used.has(to)) continue;
    const a = pieces.get(from)!,
      b = pieces.get(to)!;
    if (a === b) continue; // already one chain: joining would close a ring

    if (a.head === from) {
      a.coords.reverse();
      [a.head, a.tail] = [a.tail, a.head];
    }
    if (b.tail === to) {
      b.coords.reverse();
      [b.head, b.tail] = [b.tail, b.head];
    }
    a.coords = a.coords.concat(b.coords);
    a.tail = b.tail;
    pieces.set(a.tail, a);
    live.delete(b);
    used.add(from);
    used.add(to);
  }
  return [...live].map((p) => p.coords);
}

// ---------------------------------------------------------------------------
// Double-track collapse
// ---------------------------------------------------------------------------

/** A grid of line segments, queried for "is this point within `tol` of any of them". */
class SegmentIndex {
  private readonly cells = new Map<string, [Coord, Coord, number][]>();

  /** One cell is ~100 m tall and ~60 m wide in Germany - wider than any tolerance here. */
  private static readonly CELL = 0.0009;

  add(g: Coord[], tag = -1): void {
    for (let i = 1; i < g.length; i++) {
      const seg: [Coord, Coord, number] = [g[i - 1], g[i], tag];
      const cx0 = Math.floor(Math.min(seg[0][0], seg[1][0]) / SegmentIndex.CELL);
      const cx1 = Math.floor(Math.max(seg[0][0], seg[1][0]) / SegmentIndex.CELL);
      const cy0 = Math.floor(Math.min(seg[0][1], seg[1][1]) / SegmentIndex.CELL);
      const cy1 = Math.floor(Math.max(seg[0][1], seg[1][1]) / SegmentIndex.CELL);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = `${cx}:${cy}`;
          const cell = this.cells.get(key);
          if (cell) cell.push(seg);
          else this.cells.set(key, [seg]);
        }
      }
    }
  }

  /** True when `p` lies within `tol` metres of an indexed segment (optionally excluding tags). */
  covers(p: Coord, tol: number, excluded?: ReadonlySet<number>): boolean {
    const cx = Math.floor(p[0] / SegmentIndex.CELL);
    const cy = Math.floor(p[1] / SegmentIndex.CELL);
    // Project to metres once, so the point-segment maths is plain Euclidean.
    const lonScale = M_PER_DEG * Math.cos((p[1] * Math.PI) / 180);
    const px = p[0] * lonScale,
      py = p[1] * M_PER_DEG;

    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const seg of this.cells.get(`${cx + i}:${cy + j}`) ?? []) {
          if (excluded?.has(seg[2])) continue;
          const ax = seg[0][0] * lonScale,
            ay = seg[0][1] * M_PER_DEG;
          const dx = seg[1][0] * lonScale - ax,
            dy = seg[1][1] * M_PER_DEG - ay;
          const len2 = dx * dx + dy * dy;
          const t =
            len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
          if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= tol) return true;
        }
      }
    }
    return false;
  }
}

/** Way vertices plus enough intermediate points that no gap exceeds `step` metres. */
function samplePoints(g: Coord[], step: number): Coord[] {
  const out: Coord[] = [g[0]];
  let carry = 0;
  for (let i = 1; i < g.length; i++) {
    const d = metres(g[i - 1], g[i]);
    for (let pos = step - carry; pos < d; pos += step) {
      const t = pos / d;
      out.push([
        g[i - 1][0] + (g[i][0] - g[i - 1][0]) * t,
        g[i - 1][1] + (g[i][1] - g[i - 1][1]) * t,
      ]);
    }
    carry = d === 0 ? carry : (carry + d) % step;
    out.push(g[i]);
  }
  return out;
}

/** Compass bearing of the step from `from` to `to`, in radians. */
function bearing(from: Coord, to: Coord): number {
  return Math.atan2(to[1] - from[1], (to[0] - from[0]) * Math.cos((to[1] * Math.PI) / 180));
}

/**
 * Drop the ways of a line that only retrace ground the line already covers.
 *
 * OSM maps a double-track corridor as two ways a few metres apart, one per
 * direction of travel, and the two directional route relations reference
 * disjoint ways. A line unions both relations, so without this it is drawn as
 * two parallel strokes along the same street. Deduplicating way ids cannot help:
 * the two tracks share no ways at all.
 *
 * A way is dropped when *every* point along it is within `toleranceM` of a way
 * already kept. Requiring full coverage is what makes this safe: a way that
 * merely converges at one end - a crossover, a turnout, the entry to a terminal
 * loop - runs away from the kept track along the rest of its length and stays.
 * Nothing is ever dropped that is not already drawn by something kept, so the
 * corridor cannot develop a hole.
 *
 * Ways are walked in the order the track runs, not in the order they arrive:
 * from each kept way we continue with the straightest way out of its ends, which
 * is how a train would travel. That keeps the collapse on one track for the
 * length of the corridor instead of hopping to whichever track happens to hold
 * the next longest way, which would leave both tracks half-drawn and the line
 * shattered into fragments that no longer meet.
 *
 * Where the collapse does have to change track - the kept one ends, or was never
 * mapped - the crossover between them is itself covered and goes, and the two
 * kept stretches are left a track's width apart with nothing joining them. A
 * final pass puts those short connector paths back, even when a path spans
 * several ways. Only paths linking separate kept stretches return; loops and
 * dead ends stay collapsed.
 *
 * `canonical` is how lines sharing a corridor end up on the *same* track. Run
 * over the whole network first, this returns one track per corridor; passed back
 * in per line, those ways are walked first (while still collapsing any parallel
 * canonical duplicates within `toleranceM`) and everything else is measured
 * against them. Without it each line picks its own track and two lines down one
 * street land a track's width apart, which loses the bundling that draws them as
 * neat parallel bands. A way of the line's that the canonical choice does not
 * cover - a corridor it rides in one direction only, a tram beside a railway the
 * network-wide pass collapsed - is still kept, so this can only align lines, not
 * take ground away from one.
 */
export interface CollapseOptions {
  /**
   * The network-wide choice of track, from a first pass over every way any line
   * uses. Ways in it are walked first (deduplicated per line within `toleranceM`)
   * and everything else is measured against them, which is what puts lines
   * sharing a corridor on the same ways.
   */
  canonical?: ReadonlySet<string>;
  /** How many lines run over a way; the busier track is the one worth keeping. */
  linesOn?: (wayId: string) => number;
}

/** Check local direction and longitudinal progress at five points of a way. */
function alignedMonotonic(g: Coord[], h: Coord[], toleranceM: number): boolean {
  const lengths = g.slice(1).map((p, i) => metres(g[i], p));
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!total) return false;
  const projections: number[] = [];
  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    let remaining = total * fraction;
    let i = 0;
    while (i < lengths.length - 1 && remaining > lengths[i]) remaining -= lengths[i++];
    const t = lengths[i] ? remaining / lengths[i] : 0;
    const p: Coord = [g[i][0] + t * (g[i + 1][0] - g[i][0]), g[i][1] + t * (g[i + 1][1] - g[i][1])];
    let bestDistance = Infinity,
      bestPosition = 0,
      travelled = 0,
      aligned = false;
    const scale = Math.cos((p[1] * Math.PI) / 180);
    for (let j = 1; j < h.length; j++) {
      const vx = (h[j][0] - h[j - 1][0]) * scale,
        vy = h[j][1] - h[j - 1][1];
      const len2 = vx * vx + vy * vy;
      const u = len2
        ? Math.max(
            0,
            Math.min(1, ((p[0] - h[j - 1][0]) * scale * vx + (p[1] - h[j - 1][1]) * vy) / len2),
          )
        : 0;
      const foot: Coord = [
        h[j - 1][0] + u * (h[j][0] - h[j - 1][0]),
        h[j - 1][1] + u * (h[j][1] - h[j - 1][1]),
      ];
      const d = metres(p, foot),
        length = metres(h[j - 1], h[j]);
      if (d < bestDistance) {
        bestDistance = d;
        bestPosition = travelled + u * length;
        aligned =
          Math.abs(Math.cos(bearing(g[i], g[i + 1]) - bearing(h[j - 1], h[j]))) >=
          Math.cos(Math.PI / 9);
      }
      travelled += length;
    }
    if (bestDistance > toleranceM || !aligned) return false;
    projections.push(bestPosition);
  }
  const direction = Math.sign(projections[projections.length - 1] - projections[0]);
  return (
    direction !== 0 && projections.slice(1).every((p, i) => direction * (p - projections[i]) >= -1)
  );
}

/** Split parallel heavy-rail ways at one another's endpoints before bundling. */
export function splitParallelWaySpans(
  wayIds: readonly string[],
  geom: Map<string, Coord[]>,
  toleranceM = 28,
): Map<string, string[]> {
  type Edge = { id: string; i: number; a: Coord; b: Coord };
  const cells = new Map<string, Edge[]>();
  const cellSize = 0.001;
  const cuts = new Map<string, Map<number, number[]>>();
  const vertices = new Map<string, Set<number>>();
  for (const id of wayIds) {
    const g = geom.get(id);
    if (!g) continue;
    for (let i = 1; i < g.length; i++) {
      const edge = { id, i, a: g[i - 1], b: g[i] };
      const x0 = Math.floor(Math.min(edge.a[0], edge.b[0]) / cellSize);
      const x1 = Math.floor(Math.max(edge.a[0], edge.b[0]) / cellSize);
      const y0 = Math.floor(Math.min(edge.a[1], edge.b[1]) / cellSize);
      const y1 = Math.floor(Math.max(edge.a[1], edge.b[1]) / cellSize);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const key = `${x}:${y}`;
          const list = cells.get(key) ?? [];
          list.push(edge);
          cells.set(key, list);
        }
    }
  }
  for (const id of wayIds) {
    const g = geom.get(id);
    if (!g || g.length < 2) continue;
    for (const [p, next] of [
      [g[0], g[1]],
      [g[g.length - 1], g[g.length - 2]],
    ]) {
      const x = Math.floor(p[0] / cellSize),
        y = Math.floor(p[1] / cellSize);
      const seen = new Set<Edge>();
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          for (const edge of cells.get(`${x + dx}:${y + dy}`) ?? []) {
            if (edge.id === id || seen.has(edge)) continue;
            seen.add(edge);
            if (
              Math.abs(Math.cos(bearing(p, next) - bearing(edge.a, edge.b))) < Math.cos(Math.PI / 9)
            )
              continue;
            const scale = Math.cos((p[1] * Math.PI) / 180);
            const vx = (edge.b[0] - edge.a[0]) * scale,
              vy = edge.b[1] - edge.a[1];
            const len2 = vx * vx + vy * vy;
            if (!len2) continue;
            const t = ((p[0] - edge.a[0]) * scale * vx + (p[1] - edge.a[1]) * vy) / len2;
            if (t < 0 || t > 1) continue;
            const foot: Coord = [
              edge.a[0] + t * (edge.b[0] - edge.a[0]),
              edge.a[1] + t * (edge.b[1] - edge.a[1]),
            ];
            if (metres(p, foot) > toleranceM) continue;
            const nearStart = metres(edge.a, foot) < 1;
            const nearEnd = metres(edge.b, foot) < 1;
            if (nearStart || nearEnd) {
              const vertex = nearStart ? edge.i - 1 : edge.i;
              if (vertex > 0 && vertex < geom.get(edge.id)!.length - 1) {
                const indices = vertices.get(edge.id) ?? new Set<number>();
                indices.add(vertex);
                vertices.set(edge.id, indices);
                if (!cuts.has(edge.id)) cuts.set(edge.id, new Map<number, number[]>());
              }
              continue;
            }
            let byEdge = cuts.get(edge.id);
            if (!byEdge) cuts.set(edge.id, (byEdge = new Map<number, number[]>()));
            const positions = byEdge.get(edge.i) ?? [];
            positions.push(t);
            byEdge.set(edge.i, positions);
          }
        }
    }
  }
  const replacements = new Map<string, string[]>();
  for (const [id, byEdge] of cuts) {
    const g = geom.get(id)!;
    const parts: Coord[][] = [];
    let part: Coord[] = [g[0]];
    for (let i = 1; i < g.length; i++) {
      let previous: Coord = g[i - 1];
      for (const t of (byEdge.get(i) ?? []).sort((a, b) => a - b)) {
        const p: Coord = [
          g[i - 1][0] + t * (g[i][0] - g[i - 1][0]),
          g[i - 1][1] + t * (g[i][1] - g[i - 1][1]),
        ];
        if (metres(previous, p) < 1 || metres(p, g[i]) < 1) continue;
        part.push(p);
        parts.push(part);
        part = [p];
        previous = p;
      }
      part.push(g[i]);
      if (vertices.get(id)?.has(i)) {
        parts.push(part);
        part = [g[i]];
      }
    }
    if (!parts.length) continue;
    parts.push(part);
    const ids = parts.map((coords, i) => {
      let newId = `${id}:span:${i}`;
      while (geom.has(newId)) newId += ':';
      geom.set(newId, coords);
      return newId;
    });
    replacements.set(id, ids);
  }
  return replacements;
}

/** Map fully overlapping heavy-rail ways to a common alignment before bundling. */
export function canonicalCorridorWays(
  wayIds: readonly string[],
  geom: Map<string, Coord[]>,
  linesOn: (id: string) => number,
  toleranceM = 30,
): Map<string, string> {
  const cells = new Map<string, string[]>();
  const result = new Map<string, string>();
  const cellSize = 0.001;
  const cell = (p: Coord) => [Math.floor(p[0] / cellSize), Math.floor(p[1] / cellSize)];
  const sorted = [...wayIds]
    .filter((id) => (geom.get(id)?.length ?? 0) >= 2)
    .sort(
      (a, b) =>
        linesOn(b) - linesOn(a) ||
        wayLength(geom.get(b)!) - wayLength(geom.get(a)!) ||
        a.localeCompare(b),
    );
  for (const id of sorted) {
    const g = geom.get(id)!;
    const [x, y] = cell(g[0]);
    let match: string | undefined;
    for (let dx = -1; dx <= 1 && !match; dx++)
      for (let dy = -1; dy <= 1 && !match; dy++) {
        for (const other of cells.get(`${x + dx}:${y + dy}`) ?? []) {
          const h = geom.get(other)!;
          const length = wayLength(g),
            otherLength = wayLength(h);
          if (Math.min(length, otherLength) < 50 || Math.abs(length - otherLength) > 2 * toleranceM)
            continue;
          const direct =
            metres(g[0], h[0]) <= toleranceM &&
            metres(g[g.length - 1], h[h.length - 1]) <= toleranceM;
          const reverse =
            metres(g[0], h[h.length - 1]) <= toleranceM &&
            metres(g[g.length - 1], h[0]) <= toleranceM;
          if (!direct && !reverse) continue;
          const diff = Math.abs(bearing(g[0], g[g.length - 1]) - bearing(h[0], h[h.length - 1]));
          if (Math.abs(Math.cos(diff)) < Math.cos((20 * Math.PI) / 180)) continue;
          if (!alignedMonotonic(g, h, toleranceM)) continue;
          const index = new SegmentIndex();
          index.add(h);
          if (!samplePoints(g, 15).every((p) => index.covers(p, toleranceM))) continue;
          match = other;
          break;
        }
      }
    result.set(id, match ?? id);
    if (!match)
      for (const p of [g[0], g[g.length - 1]]) {
        const [cx, cy] = cell(p),
          key = `${cx}:${cy}`;
        const list = cells.get(key) ?? [];
        list.push(id);
        cells.set(key, list);
      }
  }
  return result;
}

export function collapseParallelTracks(
  wayIds: string[],
  geom: Map<string, Coord[]>,
  toleranceM: number,
  options: CollapseOptions = {},
): string[] {
  const { canonical, linesOn = () => 0 } = options;
  const ways = wayIds.filter((id) => (geom.get(id)?.length ?? 0) >= 2);
  if (ways.length === 0) return [];

  const byEnd = new Map<string, string[]>();
  for (const id of ways) {
    const g = geom.get(id)!;
    for (const end of [g[0], g[g.length - 1]]) {
      const key = endpointKey(end);
      const list = byEnd.get(key);
      if (list) list.push(id);
      else byEnd.set(key, [id]);
    }
  }

  const index = new SegmentIndex();
  const kept: string[] = [];
  const dropped: string[] = [];
  const decided = new Set<string>();
  // Busiest track first, then longest: where the two tracks of a corridor are
  // not carried by the same lines, the one more lines actually have is the one
  // to keep, since every line without it has to go its own way.
  const bestFirst = [...ways].sort((a, b) => {
    const busier = linesOn(b) - linesOn(a);
    if (busier !== 0) return busier;
    const longer = wayLength(geom.get(b)!) - wayLength(geom.get(a)!);
    return longer !== 0 ? longer : a < b ? -1 : 1; // id break keeps rebuilds identical
  });

  const walk = (allowed: (id: string) => boolean) => {
    for (const seed of bestFirst) {
      if (decided.has(seed) || !allowed(seed)) continue;
      // Depth-first from the seed so we follow one track through the corridor.
      const stack = [seed];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (decided.has(id) || !allowed(id)) continue;
        decided.add(id);

        const g = geom.get(id)!;
        if (samplePoints(g, toleranceM).every((p) => index.covers(p, toleranceM))) {
          dropped.push(id);
          continue;
        }
        kept.push(id);
        index.add(g);

        // Push both ends' neighbours straightest-last, so the straightest pops first.
        const ends: [Coord, Coord][] = [
          [g[g.length - 1], g[g.length - 2]],
          [g[0], g[1]],
        ];
        for (const [node, inbound] of ends) {
          const arriving = bearing(inbound, node);
          const neighbours = (byEnd.get(endpointKey(node)) ?? [])
            .filter((n) => n !== id && !decided.has(n) && allowed(n))
            .map((n) => {
              const ng = geom.get(n)!;
              const leaving =
                endpointKey(ng[0]) === endpointKey(node)
                  ? bearing(ng[0], ng[1])
                  : bearing(ng[ng.length - 1], ng[ng.length - 2]);
              const turn = Math.abs(arriving - leaving);
              return { id: n, turn: turn > Math.PI ? 2 * Math.PI - turn : turn };
            })
            .sort((a, b) => b.turn - a.turn);
          for (const n of neighbours) stack.push(n.id);
        }
      }
    }
  };

  // Prefer the network-wide choice first so lines sharing a corridor land on
  // the same ways, while still collapsing parallel duplicates that both made it
  // into `canonical` (e.g. a multi-track corridor where adjacent tracks are
  // each canonical for different bundles).
  if (canonical) walk((id) => canonical.has(id));
  walk(() => true);

  // A short `canonical` stub kept in pass 1 can end up completely covered by a
  // longer non-canonical track kept in pass 2 (e.g. a 60 m main-trunk way 6 m
  // from a line's continuous 3 km S-Bahn track). Prune disconnected kept
  // components whose every point is covered by other kept components.
  if (canonical && kept.length > 1) {
    const pruned = pruneCoveredComponents(kept, geom, toleranceM);
    if (pruned.length > 0) {
      const prunedSet = new Set(pruned);
      const remaining = kept.filter((id) => !prunedSet.has(id));
      kept.length = 0;
      kept.push(...remaining);
      dropped.push(...pruned);
    }
  }

  return kept.concat(reconnectors(kept, dropped, geom, 2 * toleranceM));
}

/**
 * Return ways belonging to disconnected kept components that are 100% covered
 * within `toleranceM` by the *other* kept components, shortest components first.
 * Checking whole components (never individual links inside one component) keeps
 * every continuous track intact while dropping floating parallel islands.
 */
function pruneCoveredComponents(
  kept: readonly string[],
  geom: Map<string, Coord[]>,
  toleranceM: number,
): string[] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(id) !== root) {
      const next = parent.get(id)!;
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  const claimed = new Map<string, string>();
  for (const id of kept) {
    parent.set(id, id);
    const g = geom.get(id)!;
    for (const end of [g[0], g[g.length - 1]]) {
      const key = endpointKey(end);
      const owner = claimed.get(key);
      if (owner) {
        const a = find(id),
          b = find(owner);
        if (a !== b) parent.set(a, b);
      } else {
        claimed.set(key, id);
      }
    }
  }

  const groups = new Map<string, string[]>();
  for (const id of kept) {
    const root = find(id);
    const list = groups.get(root);
    if (list) list.push(id);
    else groups.set(root, [id]);
  }
  if (groups.size < 2) return [];

  const comps = [...groups.values()].map((ids, idx) => ({
    tag: idx,
    ids,
    len: ids.reduce((sum, id) => sum + wayLength(geom.get(id)!), 0),
    key: [...ids].sort()[0],
  }));
  comps.sort((a, b) => a.len - b.len || (a.key < b.key ? -1 : 1));

  const compIndex = new SegmentIndex();
  for (const c of comps) {
    for (const id of c.ids) compIndex.add(geom.get(id)!, c.tag);
  }

  const excluded = new Set<number>();
  const pruned: string[] = [];
  for (const c of comps) {
    excluded.add(c.tag);
    const covered = c.ids.every((id) =>
      samplePoints(geom.get(id)!, toleranceM).every((p) =>
        compIndex.covers(p, toleranceM, excluded),
      ),
    );
    if (covered) pruned.push(...c.ids);
    else excluded.delete(c.tag);
  }
  return pruned;
}

/**
 * Restore a forest of short dropped ways connecting separate kept stretches.
 * Joining shortest ways first avoids bringing back parallel alternatives;
 * pruning non-kept leaves removes dead ends. No coordinates are invented, so
 * a genuine hole in the source data stays a hole.
 */
function reconnectors(
  kept: string[],
  dropped: string[],
  geom: Map<string, Coord[]>,
  maxLengthM: number,
): string[] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(id) !== root) {
      const next = parent.get(id)!;
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  // One way per node end; joining a way to whoever already claimed its ends
  // merges the two into a single stretch.
  const claimed = new Map<string, string>();
  const join = (id: string) => {
    parent.set(id, id);
    const g = geom.get(id)!;
    for (const end of [g[0], g[g.length - 1]]) {
      const key = endpointKey(end);
      const owner = claimed.get(key);
      if (owner) {
        const a = find(id),
          b = find(owner);
        if (a !== b) parent.set(a, b);
      } else {
        claimed.set(key, id);
      }
    }
  };
  for (const id of kept) join(id);

  // Freeze kept components before unions below start merging them.
  const nodes = new Map([...claimed].map(([key, owner]) => [key, find(owner)]));
  const terminals = new Set(nodes.values());
  const edges = new Map<string, { from: string; to: string }>();
  const adjacent = new Map<string, Set<string>>();
  const attach = (node: string, id: string) => {
    let list = adjacent.get(node);
    if (!list) adjacent.set(node, (list = new Set()));
    list.add(id);
  };
  const candidates = dropped
    .filter((id) => wayLength(geom.get(id)!) <= maxLengthM)
    .sort((a, b) => wayLength(geom.get(a)!) - wayLength(geom.get(b)!));
  for (const id of candidates) {
    const g = geom.get(id)!;
    const ends = [g[0], g[g.length - 1]].map((end) => {
      const key = endpointKey(end);
      return nodes.get(key) ?? key;
    });
    const [from, to] = ends;
    for (const node of ends) if (!parent.has(node)) parent.set(node, node);
    const a = find(from),
      b = find(to);
    if (a === b) continue;
    parent.set(a, b);
    edges.set(id, { from, to });
    attach(from, id);
    attach(to, id);
  }

  // A tree is useful only between kept stretches, not beyond them.
  const leaves = [...adjacent.keys()].filter(
    (node) => !terminals.has(node) && adjacent.get(node)!.size === 1,
  );
  while (leaves.length > 0) {
    const node = leaves.pop()!;
    const list = adjacent.get(node)!;
    if (list.size !== 1) continue;
    const id = list.values().next().value!;
    const { from, to } = edges.get(id)!;
    const other = from === node ? to : from;
    list.delete(id);
    edges.delete(id);
    const remaining = adjacent.get(other)!;
    remaining.delete(id);
    if (!terminals.has(other) && remaining.size === 1) leaves.push(other);
  }
  return [...edges.keys()];
}

function wayLength(g: Coord[]): number {
  let sum = 0;
  for (let i = 1; i < g.length; i++) sum += metres(g[i - 1], g[i]);
  return sum;
}

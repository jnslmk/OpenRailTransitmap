/**
 * One physical band, one physical side.
 *
 * A slot is a signed ordinal and `line-offset` applies it perpendicular to a
 * feature's *own* direction of travel, so a slot only names a physical band
 * once the chain carrying it has a direction agreed with its neighbours.
 * `chainWays` gives it no such thing: it seeds each chain from whichever way
 * came first out of a map and walks outward, so two stretches of one corridor
 * are stitched in whichever directions their seeds happened to face.
 *
 * Where two consecutive stretches disagree, `+s` in the first is the band
 * opposite `+s` in the second, and the bundle mirrors at the seam: every line
 * in it steps sideways to the band on the far side, the outermost pair
 * swapping the width of the whole bundle. The taper machinery then reads that
 * as a real slot change and ramps each line across the bundle to meet it,
 * which draws the seam as a bundle-wide diagonal braid rather than closing it.
 * Station marks mirror with it - `crossBearing` keeps the sign of the heading
 * for exactly this reason - so a bar on a mirrored stretch covers the mirror
 * image of the lines that actually stop.
 *
 * The fix is upstream of all of that: agree the directions first, and a slot
 * means one side for as long as the geometry runs. Two chain ends that meet at
 * a point and carry on in the same direction constrain their chains to agree;
 * ends that meet head-on constrain them to disagree. That is a parity system
 * over the chains, and a union-find with a parity bit solves it in one pass.
 *
 * What it cannot solve, it leaves alone. Constraints are taken most-collinear
 * first, so a fork's straight-through pair is settled before its branch, and
 * one that contradicts what is already established - the odd cycle a balloon
 * loop makes, where a chain must disagree with itself - is dropped rather than
 * propagated. Ends meeting at more than `minAlign` apart are not a corridor
 * carrying on at all and are never constrained.
 */

import { endpointKey, metres, type Coord } from './track.ts';

export type { Coord };

/**
 * How straight two chain ends have to run into each other to count as one
 * corridor carrying on, as the dot product of their directions of travel.
 * 0.5 is 60 degrees: wide enough to hold a junction's diverging branch to the
 * same side as its trunk, tight enough that two alignments merely crossing at
 * a point never drag each other's bundles around.
 */
const MIN_ALIGN = 0.5;

/**
 * How much of a chain's end the direction is measured over, in metres. A
 * single vertex pair is whatever the last OSM node happened to be - often a
 * metre of platform edge or switch detail, pointing somewhere the corridor
 * does not go. Averaging over a short run of the end reads the alignment
 * instead of the noise, and 25 m is shorter than any junction spacing this
 * has to tell apart.
 */
const DIRECTION_SPAN_M = 25;

export interface CoorientOptions {
  minAlign?: number;
  directionSpanM?: number;
  /**
   * Optional per-chain line ids (same length as `chains`). When provided,
   * constraints are weighted by `sharedLineCount * align` so odd cycles break
   * on 1-line loops/branches instead of reversing a multi-line mainline.
   */
  lineIds?: readonly (readonly string[])[];
}

/**
 * Unit direction of travel along `chain` at one of its ends, measured over
 * `spanM` metres of it - pointing *forwards along the chain* at both ends, so
 * two ends agree exactly when their chains agree.
 *
 * Scaled to metres before normalising, so a direction at 52 degrees north is
 * not stretched by the 1.6:1 the raw degrees would give it.
 */
export function endDirection(
  chain: Coord[],
  atStart: boolean,
  spanM = DIRECTION_SPAN_M,
): [number, number] {
  const near = atStart ? chain[0] : chain[chain.length - 1];
  let far = atStart ? chain[1] : chain[chain.length - 2];
  let acc = 0;
  const step = atStart ? 1 : -1;
  let i = atStart ? 0 : chain.length - 1;
  while (i + step >= 0 && i + step < chain.length) {
    acc += metres(chain[i], chain[i + step]);
    far = chain[i + step];
    if (acc >= spanM) break;
    i += step;
  }

  const kx = Math.cos((near[1] * Math.PI) / 180);
  // Forwards along the chain: away from the start, towards the end.
  const dx = (far[0] - near[0]) * kx * (atStart ? 1 : -1);
  const dy = (far[1] - near[1]) * (atStart ? 1 : -1);
  const n = Math.hypot(dx, dy);
  return n === 0 ? [0, 0] : [dx / n, dy / n];
}

/** Total length of a chain in metres - what picks a component's anchor. */
function chainLength(chain: Coord[]): number {
  let sum = 0;
  for (let i = 1; i < chain.length; i++) sum += metres(chain[i - 1], chain[i]);
  return sum;
}

/**
 * Whether a chain runs the canonical way: eastwards, or northwards when it
 * runs too close to due north-south for east to decide.
 */
function runsCanonically(chain: Coord[]): boolean {
  const a = chain[0],
    b = chain[chain.length - 1];
  const east = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180);
  const north = b[1] - a[1];
  if (Math.abs(east) > Math.abs(north)) return east >= 0;
  return north >= 0;
}

/** Union-find over chain indices carrying a parity bit against the root. */
function parityUnion(n: number) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const parity = new Array<number>(n).fill(0); // parity of i relative to parent[i]
  const rank = new Array<number>(n).fill(0);

  const find = (i: number): [number, number] => {
    let root = i;
    let p = 0;
    while (parent[root] !== root) {
      p ^= parity[root];
      root = parent[root];
    }
    // Second walk compresses the path, rewriting each parity against the root.
    let node = i;
    let acc = p;
    while (parent[node] !== node) {
      const next = parent[node];
      const nextAcc = acc ^ parity[node];
      parent[node] = root;
      parity[node] = acc;
      node = next;
      acc = nextAcc;
    }
    return [root, p];
  };

  /**
   * Constrain `a` and `b` to differ by `want` (0 = agree, 1 = disagree).
   * Returns false when that contradicts what is already established, in which
   * case nothing is changed.
   */
  const union = (a: number, b: number, want: number): boolean => {
    const [ra, pa] = find(a);
    const [rb, pb] = find(b);
    if (ra === rb) return (pa ^ pb) === want;
    const rel = pa ^ pb ^ want;
    if (rank[ra] < rank[rb]) {
      parent[ra] = rb;
      parity[ra] = rel;
    } else {
      parent[rb] = ra;
      parity[rb] = rel;
      if (rank[ra] === rank[rb]) rank[ra]++;
    }
    return true;
  };

  return { find, union };
}

/**
 * Decide which of `chains` to reverse so that every pair of chain ends that
 * meet and carry on in the same direction ends up drawn the same way round.
 *
 * Returns one flag per input chain, `true` meaning "reverse this one". A chain
 * with fewer than two points is never reversed and never constrains anything.
 */
export function coorientChains(chains: readonly Coord[][], opts: CoorientOptions = {}): boolean[] {
  const { minAlign = MIN_ALIGN, directionSpanM = DIRECTION_SPAN_M, lineIds } = opts;
  const n = chains.length;
  const flips = new Array<boolean>(n).fill(false);
  if (n === 0) return flips;

  const lineSets = lineIds ? lineIds.map((ids) => new Set(ids)) : null;
  const lineRanks = lineIds
    ? lineIds.map((ids) => new Map(ids.map((id, index) => [id, index])))
    : null;
  /**
   * A shared line far out in either bundle swings further across the map when
   * one side mirrors than a line in the middle, so weight the correspondence
   * by each shared line's centred slot magnitude in both bundles rather than
   * counting heads. A 5-line class on the outer flanks outweighs a busier
   * seam of centre lines, which is what the eye sees and what a mirror flips.
   */
  const sharedWeight = (a: number, b: number): number => {
    if (!lineSets || !lineIds || !lineRanks) return 1;
    const sa = lineSets[a];
    const sb = lineSets[b];
    if (!sa || !sb || sa.size === 0 || sb.size === 0) return 0;
    const [small, big] = sa.size <= sb.size ? [a, b] : [b, a];
    const bigRanks = lineRanks[big];
    const smallIds = lineIds[small];
    const bigLen = lineIds[big].length;
    const midSmall = (smallIds.length - 1) / 2;
    const midBig = (bigLen - 1) / 2;
    let weight = 0;
    for (let i = 0; i < smallIds.length; i++) {
      const j = bigRanks.get(smallIds[i]);
      if (j === undefined) continue;
      weight += 1 + Math.abs(i - midSmall) + Math.abs(j - midBig);
    }
    return weight;
  };

  interface End {
    chain: number;
    atStart: boolean;
    coord: Coord;
    dir: [number, number];
  }
  const byPoint = new Map<string, End[]>();
  const allEnds: End[] = [];
  for (let i = 0; i < n; i++) {
    const chain = chains[i];
    if (chain.length < 2) continue;
    for (const atStart of [true, false]) {
      const dir = endDirection(chain, atStart, directionSpanM);
      if (dir[0] === 0 && dir[1] === 0) continue;
      const coord = atStart ? chain[0] : chain[chain.length - 1];
      const key = endpointKey(coord);
      const end: End = { chain: i, atStart, coord, dir };
      allEnds.push(end);
      const list = byPoint.get(key);
      if (list) list.push(end);
      else byPoint.set(key, [end]);
    }
  }

  // Every pair of ends that could be one corridor carrying on. `align` is the
  // dot product of the two directions of travel: positive means the chains
  // already agree, negative that one of them has to be turned round.
  const constraints: { a: number; b: number; want: number; align: number; weight: number }[] = [];
  const exactPairs = new Set<string>();
  for (const ends of byPoint.values()) {
    if (ends.length < 2) continue;
    const endCount = new Map<string, number>();
    if (lineIds) {
      for (const { chain } of ends) {
        for (const line of lineIds[chain]) endCount.set(line, (endCount.get(line) ?? 0) + 1);
      }
    }
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        if (ends[i].chain === ends[j].chain) continue; // a chain closing on itself
        const align = ends[i].dir[0] * ends[j].dir[0] + ends[i].dir[1] * ends[j].dir[1];
        const want = ends[i].atStart === ends[j].atStart ? 1 : 0;
        const through = want === 0 ? align : -align;
        const a = Math.min(ends[i].chain, ends[j].chain);
        const b = Math.max(ends[i].chain, ends[j].chain);
        // A tight bend can look like a reversal from its tangents. When
        // multiple lines have exactly these two ends here, their topology
        // identifies the shared continuation even on a sharp turn.
        const confirmed =
          through >= -0.5 &&
          through < minAlign &&
          lineIds &&
          lineIds[a].filter((line) => endCount.get(line) === 2 && lineSets![b].has(line)).length >=
            2;
        if (Math.abs(align) < minAlign && !confirmed) continue;
        exactPairs.add(`${a}:${b}`);
        const weight = sharedWeight(a, b) * (confirmed ? minAlign : Math.abs(align));
        if (weight <= 0) continue;
        constraints.push({
          a,
          b,
          want: confirmed ? want : align > 0 ? 0 : 1,
          align: Math.abs(align),
          weight,
        });
      }
    }
  }

  // Also constrain shared-line ends separated by a collapsed-track split
  // (up to 45 m) so two halves of a double-track corridor bridged by
  // resolveTapers' near-junction pass agree in orientation instead of
  // mirroring `+s -> -s` across the gap. Weighted at 0.5x so exact junctions
  // always settle first.
  if (lineSets) {
    const NEAR_M = 45;
    const CELL = 0.001; // ~111 m
    const grid = new Map<string, End[]>();
    for (const end of allEnds) {
      const k = `${Math.floor(end.coord[0] / CELL)}:${Math.floor(end.coord[1] / CELL)}`;
      const list = grid.get(k);
      if (list) list.push(end);
      else grid.set(k, [end]);
    }
    for (const endA of allEnds) {
      const ci = Math.floor(endA.coord[0] / CELL);
      const cj = Math.floor(endA.coord[1] / CELL);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          for (const endB of grid.get(`${ci + di}:${cj + dj}`) ?? []) {
            if (endB.chain <= endA.chain) continue;
            const pairKey = `${endA.chain}:${endB.chain}`;
            if (exactPairs.has(pairKey)) continue;
            const d = metres(endA.coord, endB.coord);
            if (d <= 0.5 || d > NEAR_M) continue;
            const shared = sharedWeight(endA.chain, endB.chain);
            if (shared === 0) continue;
            const align = endA.dir[0] * endB.dir[0] + endA.dir[1] * endB.dir[1];
            const absAlign = Math.abs(align);
            if (absAlign < minAlign) continue;
            constraints.push({
              a: endA.chain,
              b: endB.chain,
              want: align > 0 ? 0 : 1,
              align: absAlign,
              weight: shared * absAlign * 0.5,
            });
          }
        }
      }
    }
  }

  // Heaviest shared bundle first, then straightest, so odd cycles break on
  // 1-line branches/loops rather than flipping an entire multi-line trunk.
  // The index tiebreak keeps rebuilds identical.
  constraints.sort((x, y) => y.weight - x.weight || y.align - x.align || x.a - y.a || x.b - y.b);

  const uf = parityUnion(n);
  for (const c of constraints) uf.union(c.a, c.b, c.want);

  // The constraints only tie a component's chains to each other; which way the
  // component as a whole faces is still free, and something has to choose or
  // the answer depends on which chain the union-find happened to root. Choose
  // by length: leave the component the way round that has more of its own
  // metres running canonically. A single anchor chain would do as well on any
  // one build and far worse across builds - the longest chain in a component
  // spanning half a country changes with the data, and taking it with it would
  // mirror every bundle in that half. A majority of the metres does not move
  // for anything short of the corridor itself being redrawn.
  const chainLens = chains.map((c) => (c.length < 2 ? 0 : chainLength(c)));
  const canonical = chains.map((c, i) => chainLens[i] > 0 && runsCanonically(c));
  const canonicalM = new Map<number, number>(); // metres already running canonically
  const totalM = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (chainLens[i] === 0) continue;
    const [root, parity] = uf.find(i);
    // How this chain would run if the component were left alone (base flip
    // false): reversed exactly when its parity against the root says so.
    const canonicalIfKept = canonical[i] !== (parity === 1);
    totalM.set(root, (totalM.get(root) ?? 0) + chainLens[i]);
    if (canonicalIfKept) canonicalM.set(root, (canonicalM.get(root) ?? 0) + chainLens[i]);
  }

  for (let i = 0; i < n; i++) {
    if (chainLens[i] === 0) continue;
    const [root, parity] = uf.find(i);
    // Turn the whole component round only if that puts more of it canonical;
    // a tie keeps it as found, which is deterministic for a given input.
    const kept = canonicalM.get(root) ?? 0;
    const base = kept * 2 < (totalM.get(root) ?? 0);
    flips[i] = base !== (parity === 1);
  }

  // The union-find honours a maximum spanning forest and drops whatever edge
  // closes an odd cycle. At a station junction of several looped tracks one
  // dropped edge is enough to mirror a whole bundle across its neighbour, so
  // hill-climb from the forest and a few deterministic restarts to a local
  // optimum of satisfied constraint weight, keeping the canonical majority as
  // tie-break. The graph is tiny (thousands of chains), so this is linear
  // enough to run on every build.
  if (constraints.length > 0) {
    const adj: { other: number; want: number; weight: number }[][] = Array.from(
      { length: n },
      () => [],
    );
    for (const c of constraints) {
      adj[c.a].push({ other: c.b, want: c.want, weight: c.weight });
      adj[c.b].push({ other: c.a, want: c.want, weight: c.weight });
    }
    const localSearch = (start: boolean[]): { flips: boolean[]; weight: number } => {
      const f = start.slice();
      const delta = new Float64Array(n);
      const satisfied = (a: number, b: number, want: number) => (f[a] !== f[b] ? 1 : 0) === want;
      let weight = 0;
      for (const c of constraints) {
        const s = satisfied(c.a, c.b, c.want);
        if (s) weight += c.weight;
        const contrib = s ? -c.weight : c.weight;
        delta[c.a] += contrib;
        delta[c.b] += contrib;
      }
      for (let step = 0; step < n * 4; step++) {
        let pick = -1;
        let best = 1e-9;
        for (let i = 0; i < n; i++) {
          if (delta[i] > best) {
            best = delta[i];
            pick = i;
          }
        }
        if (pick < 0) break;
        const v = pick;
        weight += delta[v];
        const oldDelta = delta[v];
        for (const e of adj[v]) {
          const s = satisfied(v, e.other, e.want);
          const contrib = s ? -e.weight : e.weight;
          delta[e.other] -= 2 * contrib;
        }
        f[v] = !f[v];
        delta[v] = -oldDelta;
      }
      return { flips: f, weight };
    };
    const canonicalMetres = (f: boolean[]) => {
      let sum = 0;
      for (let i = 0; i < n; i++)
        if (chainLens[i] > 0 && canonical[i] !== f[i]) sum += chainLens[i];
      return sum;
    };
    let best = localSearch(flips);
    let bestCanon = canonicalMetres(best.flips);
    // Seeded LCG restarts: deterministic, and never replaces an equal-weight
    // answer unless it also leaves more metres running canonically.
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let r = 0; r < 6; r++) {
      const start = flips.map(() => rand() < 0.5);
      const got = localSearch(start);
      if (got.weight > best.weight + 1e-9) {
        best = got;
        bestCanon = canonicalMetres(got.flips);
      } else if (Math.abs(got.weight - best.weight) <= 1e-9) {
        const cm = canonicalMetres(got.flips);
        if (cm > bestCanon + 1e-9) {
          best = got;
          bestCanon = cm;
        }
      }
    }
    for (let i = 0; i < n; i++) flips[i] = best.flips[i];
  }
  return flips;
}

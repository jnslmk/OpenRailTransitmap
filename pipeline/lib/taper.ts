/**
 * Smoothing a slot change where two bundle segments meet.
 *
 * `offset` is assigned per bundle segment from local membership, so the same
 * logical line commonly lands on a different slot in the segment on each side
 * of a junction, and the two chains just butt together - the line appears to
 * jump sideways. MapLibre's `line-offset` is constant along a feature and the
 * rendered displacement is zoom-dependent (see `bandOffset` in src/style.ts),
 * so the jump cannot be smoothed by baking a diagonal into the coordinates:
 * geometry baked at one zoom would sit at the wrong place at every other zoom.
 * Instead the jump is approximated as a STAIRCASE of short sub-features, each
 * an ordinary constant-`offset` feature, stepping from the upstream slot to
 * the downstream slot. Every sub-feature scales through the same zoom
 * expression as everything else, so the staircase stays correct at all zooms.
 *
 * `slotOffset` also lives here, rather than inline in build.ts, because the
 * taper has to interpolate between the same slot values it produces.
 */

import type { Mode } from '../../shared/lnvg.ts';
import { endDirection } from './orient.ts';
import { endpointKey, metres, type Coord } from './track.ts';

export type { Coord };

/** Total length of a chain, in metres. */
export function chainLengthM(chain: Coord[]): number {
  let sum = 0;
  for (let i = 1; i < chain.length; i++) sum += metres(chain[i - 1], chain[i]);
  return sum;
}

/**
 * Perpendicular slot ordinal for band `i` of an `n`-line bundle, centred so
 * the bundle straddles the true alignment. Even-sized bundles therefore sit on
 * half-pitch values.
 *
 * Centred rather than floored onto whole numbers, and the symmetry is the
 * point rather than a preference. `line-offset` is signed relative to a
 * feature's own direction of travel, so one physical band is `+s` read one way
 * and `-s` read the other. Only a lattice closed under negation renders the
 * same either way: a floored one is not - a two-line bundle is {0, 1} forward
 * and {0, -1} reversed - so a stretch read backwards steps a whole band
 * sideways, and a station mark laid across it spans three bands where it
 * should span two.
 *
 * Directions are agreed before slots are assigned now (lib/orient.ts), so that
 * is a backstop rather than the daily case: it covers the chains no set of
 * junction constraints could reconcile, where a stretch still ends up read
 * against its neighbours.
 *
 * Centring does tie a slot to the size of the bundle it centres, so a line
 * joining or leaving flips the parity and slides every band half a pitch -
 * the slide the lattice was once floored onto whole numbers to avoid. That
 * floor is not the answer: it broke the negation invariant above, which is
 * wrong at every seam rather than merely fussy, and it bought its stability
 * with the same trick corridor-wide ranking later did - moving the problem
 * rather than drawing it. Half a pitch is the smallest move the taper below
 * ever ramps, and it ramps it like any other.
 */
export function slotOffset(i: number, n: number): number {
  return i - (n - 1) / 2;
}

/**
 * How much of a line's chain is sacrificed to the taper on each side of a
 * slot-changing junction - the staircase spans `L` metres in total, half from
 * each side. Trams run tight, low-speed corridors where junctions come every
 * block, so a wide taper would visibly eat into the next one; every other
 * mode moves fast enough, and its junctions sit far enough apart, to afford
 * double the room.
 *
 * These are the length of a *one pitch* ramp. Slots are compacted per bundle
 * segment, so a line whose inboard neighbours leave together moves several
 * bands at once, and a fixed length would ramp a four-band move over the same
 * ground as a one-band move - the wider the move, the steeper the diagonal,
 * until it reads as the hard step the taper exists to remove. Length scales
 * with the move so the ramp holds roughly one angle whatever it spans.
 */
const TRAM_TAPER_M = 80;
const OTHER_TAPER_M = 220;

/**
 * Ceiling on that scaling, in pitches. A wide move is nearly always a line
 * merging into or out of a busy corridor, which is exactly where junctions
 * come thickest: past three pitches the ramp is long enough to reach the next
 * junction, and `fitTaperLength` would only claw it back again. Better to
 * accept a slightly steeper diagonal on the rare very wide move than to ask
 * for room that is not there.
 */
const MAX_TAPER_PITCHES = 3;

export function taperLengthM(mode: Mode, slotDelta = 1): number {
  const perPitch = mode === 'tram' ? TRAM_TAPER_M : OTHER_TAPER_M;
  const pitches = Math.min(Math.max(Math.abs(slotDelta), 1), MAX_TAPER_PITCHES);
  return perPitch * pitches;
}

/**
 * The most of its own chain either side may spend on its half of one taper.
 *
 * A chain has two ends and can be tapered at both, so anything above a half
 * lets two junctions ask for more than the chain has between them - which is
 * what the trim-collision check in `resolveTapers` exists to catch. At 0.4 the
 * two halves come to at most 0.8 of the chain, so the collision is impossible by
 * construction rather than caught afterwards, and what is left in the middle
 * is still the majority of the chain, drawn at its own slot.
 */
const MAX_CHAIN_SHARE = 0.4;

/**
 * Shortest ramp worth trimming parent chains for. Lowered to 4 m so short
 * station-throat switch stubs still get a smooth S-curve instead of a hard step.
 */
const MIN_TAPER_M = 4;

/**
 * The ramp length a junction can actually afford: what it asked for, or as
 * much of it as the shorter of the two chains can give up, whichever is less.
 * Returns 0 when even that is too short to draw, and the caller should leave
 * the hard step alone.
 *
 * Fitting rather than refusing is the point. `buildTaper` used to want both
 * chains at least a full `L` long and gave up otherwise, which cost a ramp at
 * thousands of junctions - and a skipped ramp is precisely the sideways jump
 * this module exists to remove. A short chain does not need the full 80 m to
 * read as a diagonal; it needs a diagonal that fits.
 */
export function fitTaperLength(upM: number, downM: number, wantM: number): number {
  const afford = 2 * MAX_CHAIN_SHARE * Math.min(upM, downM);
  const fitted = Math.min(wantM, afford);
  return fitted >= MIN_TAPER_M ? fitted : 0;
}

/** Minimum trim length on a single side; below this, keep that side untrimmed (zero-trim). */
const MIN_SIDE_TRIM_M = 2;

/** Minimum total ramp length for an asymmetric or tiny-stub exact-junction taper. */
const MIN_ASYMMETRIC_TAPER_M = 1;

/**
 * Fit a possibly asymmetric taper across `upM` and `downM` metres.
 *
 * When both chains can afford a symmetric ramp (`fitTaperLength > 0`), uses it
 * verbatim. Otherwise, lets the longer chain absorb the ramp while the short
 * switch stub takes at most `MAX_CHAIN_SHARE * len` (or 0 if `< MIN_SIDE_TRIM_M`),
 * eliminating hard untapered steps at short station-throat stubs.
 */
export function fitAsymmetricTaper(
  upM: number,
  downM: number,
  wantM: number,
): { upHalf: number; downHalf: number } | null {
  const sym = fitTaperLength(upM, downM, wantM);
  if (sym > 0) return { upHalf: sym / 2, downHalf: sym / 2 };

  const maxUp = MAX_CHAIN_SHARE * upM;
  const maxDown = MAX_CHAIN_SHARE * downM;
  if (maxUp + maxDown < MIN_ASYMMETRIC_TAPER_M) return null;

  const sideCap = wantM * 0.75;
  let upHalf = maxUp >= MIN_SIDE_TRIM_M ? Math.min(wantM / 2, maxUp) : 0;
  let downHalf = maxDown >= MIN_SIDE_TRIM_M ? Math.min(wantM / 2, maxDown) : 0;

  if (upHalf === 0 && downHalf > 0) {
    downHalf = Math.min(sideCap, maxDown);
  } else if (downHalf === 0 && upHalf > 0) {
    upHalf = Math.min(sideCap, maxUp);
  } else if (upHalf === 0 && downHalf === 0) {
    // Both chains are very short (< 5 m); spend their safe share so the ramp
    // still eases across the junction instead of leaving a hard step.
    upHalf = Math.min(wantM / 2, maxUp);
    downHalf = Math.min(wantM / 2, maxDown);
  }

  return upHalf + downHalf >= MIN_ASYMMETRIC_TAPER_M ? { upHalf, downHalf } : null;
}

/**
 * The zoom below which a taper of `lengthM` metres is sub-pixel, so both the
 * ramp and the gap it would leave if tippecanoe dropped it are themselves
 * invisible - there is nothing lost by not shipping it to that zoom, and it
 * is one less feature competing for room in the tiles that are already
 * densest. Web Mercator resolution is `156543.03392 * cos(lat) / 2^z` m/px;
 * solved for the zoom at which `lengthM` crosses one pixel, at Germany's
 * roughly 51 degrees of latitude. Rounded up, so the taper only ships once
 * it is unambiguously above a pixel rather than right on the edge.
 */
const MERCATOR_M_PER_PX_AT_EQUATOR_Z0 = 156543.03392;
const REFERENCE_LAT_DEG = 51;
/** Bundles begin visibly fanning out at z8; tapers ship up to tiles.sh's maxzoom (z13). */
const MIN_TAPER_ZOOM = 8;
const MAX_TAPER_ZOOM = 13;
/** Lead-in zooms below the 1px along-track threshold so lateral jumps smooth out at z8–z10. */
const TAPER_ZOOM_LEAD = 3;

export function taperMinzoom(lengthM: number): number {
  const mPerPxAtZ0 =
    MERCATOR_M_PER_PX_AT_EQUATOR_Z0 * Math.cos((REFERENCE_LAT_DEG * Math.PI) / 180);
  return Math.min(
    MAX_TAPER_ZOOM,
    Math.max(MIN_TAPER_ZOOM, Math.ceil(Math.log2(mPerPxAtZ0 / lengthM)) - TAPER_ZOOM_LEAD),
  );
}

/**
 * Minimum steps per taper ramp. Six steps with round caps keep every riser
 * well under a quarter of a band width on 1-pitch moves so consecutive round
 * caps overlap cleanly into a smooth diagonal even at z14.
 */
export const TAPER_STEPS = 6;

/**
 * Widest sideways move one step may make, in pitches.
 * At <= 0.25 pitch per step, consecutive round-capped segments overlap by
 * ~75% of their width instead of reading as discrete stair-step teeth.
 */
const MAX_STEP_PITCH = 0.25;

/**
 * Hard cap on the step count to keep vector tile sizes bounded on wide merges.
 */
const MAX_TAPER_STEPS = 16;

/** How many steps a `slotDelta`-pitch move gets. */
export function taperSteps(slotDelta: number): number {
  const wanted = Math.ceil(Math.abs(slotDelta) / MAX_STEP_PITCH);
  return Math.min(MAX_TAPER_STEPS, Math.max(TAPER_STEPS, wanted));
}

export interface Trim {
  /** The chain with the cut stretch removed, in the original vertex order. */
  kept: Coord[];
  /** The removed stretch, in the original vertex order. */
  cut: Coord[];
}

/**
 * Cut `m` metres off one end of a chain. `fromStart` selects which end: the
 * removed stretch always keeps the chain's own vertex order, so `cut` runs
 * away from the cut chain's start when `fromStart` is true, and towards the
 * cut chain's end when it is false - in both cases, from the middle of the
 * original chain out towards whichever end was trimmed.
 *
 * Returns null when the chain has fewer than 2 points or is shorter than `m`
 * - there is nothing sensible to cut, and the caller is expected to leave the
 * chain untouched rather than emit broken geometry.
 */
export function trimEnd(chain: Coord[], m: number, fromStart: boolean): Trim | null {
  if (chain.length < 2) return null;
  // Walking from the end we are cutting turns both directions into the same
  // "cut off the front" problem; the result is flipped back at the end.
  const ordered = fromStart ? chain : [...chain].reverse();

  let acc = 0;
  let cutPoint: Coord | null = null;
  let cutIdx = -1;
  for (let i = 1; i < ordered.length; i++) {
    const d = metres(ordered[i - 1], ordered[i]);
    if (acc + d >= m) {
      const t = d === 0 ? 0 : (m - acc) / d;
      cutPoint = [
        ordered[i - 1][0] + (ordered[i][0] - ordered[i - 1][0]) * t,
        ordered[i - 1][1] + (ordered[i][1] - ordered[i - 1][1]) * t,
      ];
      cutIdx = i;
      break;
    }
    acc += d;
  }
  if (!cutPoint) return null; // chain shorter than m

  const removed = [...ordered.slice(0, cutIdx), cutPoint];
  const remainder = [cutPoint, ...ordered.slice(cutIdx)];

  return fromStart
    ? { cut: removed, kept: remainder }
    : { cut: [...removed].reverse(), kept: [...remainder].reverse() };
}

/**
 * Split a path into `parts` pieces of roughly equal length, cutting new
 * vertices in where a split falls mid-segment so consecutive pieces still
 * share an endpoint and the staircase has no visible gap.
 */
export function splitByLength(path: Coord[], parts: number): Coord[][] {
  if (parts <= 1 || path.length < 2) return [path];
  const target = chainLengthM(path) / parts;

  const out: Coord[][] = [];
  let current: Coord[] = [path[0]];
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1];
    const b = path[i];
    let segLen = metres(a, b);
    // A single long segment can cross several split points at once.
    while (out.length < parts - 1 && acc + segLen >= target) {
      const t = segLen === 0 ? 0 : (target - acc) / segLen;
      const cut: Coord = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      current.push(cut);
      out.push(current);
      current = [cut];
      a = cut;
      segLen = metres(a, b);
      acc = 0;
    }
    current.push(b);
    acc += segLen;
  }
  out.push(current);
  return out;
}

export interface TaperStep {
  coords: Coord[];
  offset: number;
}

/**
 * How far a step is pushed off an occupied slot, in pitches.
 *
 * Fixed in pitches rather than as a fraction of one step, which is what makes
 * it safe: a whole number of pitches is exactly what "occupied" means, and the
 * two lattices in play are one pitch apart and offset from each other by 0 or
 * half a pitch, so 0.2 can never itself land on either. A fraction of a step
 * could - with three steps and a fifteen-slot jump, a fifth of a step is
 * exactly one pitch, and the nudge would move the step onto the next occupied
 * slot instead of off one.
 */
const NUDGE_PITCH = 0.08;

/**
 * Whether `v` sits exactly on a slot another line rests at, strictly between
 * the two ends of the ramp.
 *
 * A bundle's slots are its line ranking centred, so they lie one pitch apart
 * and every one of them shares the fractional part of any other. That makes
 * "is this an occupied slot" a question about the distance to an endpoint
 * being a whole number, not about the value being a whole number - the two
 * only coincide when the lattice happens to be integral. Both ends are
 * checked because a taper fires precisely where two segments disagree, and
 * two bundles of different size sit on lattices half a pitch apart: the
 * everyday case now that slots are compacted per segment, since a line
 * joining or leaving changes the count the lattice is centred on.
 */
export function onOccupiedSlot(v: number, slotUp: number, slotDown: number): boolean {
  const lo = Math.min(slotUp, slotDown);
  const hi = Math.max(slotUp, slotDown);
  if (!(v > lo && v < hi)) return false;
  const onLattice = (anchorSlot: number) => {
    const d = v - anchorSlot;
    return Math.abs(d - Math.round(d)) < 1e-9;
  };
  return onLattice(slotUp) || onLattice(slotDown);
}

/**
 * Build the staircase that replaces a hard slot jump at a junction.
 *
 * `upChain` must end at the junction and `downChain` must start there - i.e.
 * the caller has already worked out which segment is upstream, rather than
 * this function guessing from geometry. `slotUp`/`slotDown` are that line's
 * `slotOffset` in each segment.
 *
 * `lengthM` is expected to have been through `fitTaperLength` already, which
 * is what decides how much of these two chains the ramp may spend. The check
 * below is a backstop for a caller that did not: it returns null - leave the
 * hard jump alone - when either chain is shorter than `lengthM`, since there
 * is then not enough of the line's own chain to trim without eating into
 * whatever lies beyond it, e.g. another junction close by. A fitted length
 * clears it with room to spare, by construction.
 */
export function buildTaper(
  upChain: Coord[],
  downChain: Coord[],
  slotUp: number,
  slotDown: number,
  lengthM: number,
  steps: number = TAPER_STEPS,
): TaperStep[] | null {
  if (chainLengthM(upChain) < lengthM || chainLengthM(downChain) < lengthM) return null;
  const half = lengthM / 2;
  return buildTaperAsymmetric(upChain, downChain, slotUp, slotDown, half, half, steps);
}

/**
 * Build a taper staircase with independent upstream (`upHalf`) and downstream
 * (`downHalf`) trim lengths. Either side may be `0` (zero-trim bridge on that
 * side) as long as `upHalf + downHalf > 0`.
 */
export function buildTaperAsymmetric(
  upChain: Coord[],
  downChain: Coord[],
  slotUp: number,
  slotDown: number,
  upHalf: number,
  downHalf: number,
  steps: number = TAPER_STEPS,
): TaperStep[] | null {
  if (upChain.length < 2 || downChain.length < 2 || upHalf + downHalf <= 0) return null;

  let upPart: Coord[];
  if (upHalf > 0) {
    const cutUp = trimEnd(upChain, upHalf, false);
    if (!cutUp) return null;
    upPart = cutUp.cut;
  } else {
    upPart = [upChain[upChain.length - 1]];
  }

  let downPart: Coord[];
  if (downHalf > 0) {
    const cutDown = trimEnd(downChain, downHalf, true);
    if (!cutDown) return null;
    downPart = cutDown.cut;
  } else {
    downPart = [downChain[0]];
  }

  const upEnd = upPart[upPart.length - 1];
  const downStart = downPart[0];
  const sameJunction = metres(upEnd, downStart) < 0.5;
  const path = sameJunction ? upPart.concat(downPart.slice(1)) : upPart.concat(downPart);
  if (path.length < 2 || hasSharpTurn(path)) return null;
  const pieces = splitByLength(path, steps);

  const step = (slotDown - slotUp) / pieces.length; // one step's span, signed

  return pieces.map((coords, k) => {
    // Midpoint of each step's span, so the staircase is centred on the
    // straight-line ramp from slotUp to slotDown rather than trailing it.
    let offset = slotUp + step * (k + 0.5);

    if (onOccupiedSlot(offset, slotUp, slotDown)) offset += NUDGE_PITCH * Math.sign(step);

    return { coords, offset };
  });
}

/** A reversal cannot carry a consistent offset normal through the junction. */
function hasSharpTurn(path: readonly Coord[]): boolean {
  for (let i = 1; i + 1 < path.length; i++) {
    const scale = Math.cos((path[i][1] * Math.PI) / 180);
    const ax = (path[i][0] - path[i - 1][0]) * scale;
    const ay = path[i][1] - path[i - 1][1];
    const bx = (path[i + 1][0] - path[i][0]) * scale;
    const by = path[i + 1][1] - path[i][1];
    const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (lengths > 0 && (ax * bx + ay * by) / lengths < -0.5) return true;
  }
  return false;
}

/** Geometry and per-line slots already gathered for one bundle segment. */
export interface TaperSegment {
  lineIds: readonly string[];
  chains: Coord[][];
  slots: ReadonlyMap<string, number>;
  slotsC?: ReadonlyMap<string, number>;
}

/** Match each output chain to its original bundle, including split chains. */
export function dampedSegmentFlags(
  original: readonly TaperSegment[],
  output: readonly TaperSegment[],
): boolean[] {
  const key = (segment: TaperSegment) => [...segment.lineIds].sort().join('\u0000');
  const slotsByBundle = new Map(original.map((segment) => [key(segment), segment.slots]));
  return output.map((segment) => {
    const originalSlots = slotsByBundle.get(key(segment));
    if (!originalSlots) throw new Error('Damped segment has no original bundle');
    return segment.lineIds.some(
      (id) => Math.abs((segment.slots.get(id) ?? 0) - (originalSlots.get(id) ?? 0)) > 1e-9,
    );
  });
}

export interface ResolvedTaperStep {
  lineId: string;
  bundle: number;
  minzoom: number;
  step: TaperStep;
}

export interface ResolvedSmoothTaper {
  lineId: string;
  bundle: number;
  minzoom: number;
  path: Coord[];
  up: number;
  down: number;
  upC: number;
  downC: number;
  /** Long-distance corridor count when either endpoint collapses. */
  ldCount?: number;
}

export interface TaperTrim {
  startM: number;
  endM: number;
  startMinzoom?: number;
  endMinzoom?: number;
}

export interface TaperDiagnostics {
  tapered: number;
  skippedAmbiguous: number;
  skippedShort: number;
  skippedSharp: number;
  skippedCollision: number;
  shortened: number;
  occupiedLanding: number;
}

export interface TaperResolution {
  staircases: ResolvedTaperStep[];
  curves: ResolvedSmoothTaper[];
  trims: Map<number, Map<number, Map<string, TaperTrim>>>;
  diagnostics: TaperDiagnostics;
}

export interface EndRef {
  segIdx: number;
  chainIdx: number;
  atStart: boolean;
}

export interface JunctionDecision {
  lineId: string;
  kind: 'exact' | 'near';
  degree: number;
  a: EndRef;
  b: EndRef;
  outcome:
    | 'unselected'
    | 'same-slot'
    | 'mirror-flip'
    | 'short'
    | 'sharp'
    | 'collision'
    | 'taper'
    | 'zero-trim';
}

interface Candidate {
  lineId: string;
  decision?: JunctionDecision;
  bundle: number;
  steps: TaperStep[];
  path: Coord[];
  minzoom: number;
  up: number;
  down: number;
  aIdx: number;
  aChainIdx: number;
  aFromStart: boolean;
  aHalf: number;
  /** End `a` is a through curve's: already trimmed, so trim nothing more there. */
  shared?: boolean;
  bIdx: number;
  bChainIdx: number;
  bFromStart: boolean;
  bHalf: number;
}

const trimKey = (segIdx: number, chainIdx: number, lineId: string) =>
  `${segIdx}:${chainIdx}:${lineId}`;

/** Minimum collinearity (cos ~45°) for pairing the straight-through trunk at a deg >= 3 junction. */
const THROUGH_JUNCTION_ALIGN = 0.7;
/**
 * Minimum margin by which the best collinear pair must beat any competing pair
 * sharing an end. Railway turnouts diverge at 3°–6° (cos ~0.994 vs 1.000), so
 * a small positive margin separates real straight-through tracks while still
 * treating symmetric forks (margin = 0) as ambiguous.
 */
const THROUGH_JUNCTION_MARGIN = 0.002;

/**
 * At a `deg >= 3` junction for one line, greedily pair the best collinear
 * through-continuations (outward directions opposite -> `throughScore` close
 * to +1) whenever a pair clears `THROUGH_JUNCTION_ALIGN` and beats any
 * competing pair sharing either end by `THROUGH_JUNCTION_MARGIN`.
 */
function pickThroughPairs(
  segments: readonly TaperSegment[],
  refs: readonly EndRef[],
): [EndRef, EndRef][] {
  if (refs.length < 3) return [];
  const dirs = refs.map((ref) => {
    const d = endDirection(segments[ref.segIdx].chains[ref.chainIdx], ref.atStart);
    // Outward unit vector pointing away from the junction along this chain.
    return ref.atStart ? d : ([-d[0], -d[1]] as [number, number]);
  });

  const pairs: { i: number; j: number; score: number }[] = [];
  for (let i = 0; i < refs.length; i++) {
    for (let j = i + 1; j < refs.length; j++) {
      if (refs[i].segIdx === refs[j].segIdx && refs[i].chainIdx === refs[j].chainIdx) continue;
      const score = -(dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1]);
      pairs.push({ i, j, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score);

  const used = new Set<number>();
  const chosen: [EndRef, EndRef][] = [];
  for (const cand of pairs) {
    if (cand.score < THROUGH_JUNCTION_ALIGN) break;
    if (used.has(cand.i) || used.has(cand.j)) continue;
    // Check margin against the best remaining competing pair that shares either end.
    const rival = pairs.find(
      (p) =>
        p !== cand &&
        !used.has(p.i) &&
        !used.has(p.j) &&
        (p.i === cand.i || p.j === cand.i || p.i === cand.j || p.j === cand.j),
    );
    if (rival && cand.score - rival.score < THROUGH_JUNCTION_MARGIN) continue;
    used.add(cand.i);
    used.add(cand.j);
    chosen.push([refs[cand.i], refs[cand.j]]);
  }
  return chosen;
}

/** Mode-aware maximum distance (metres) for bridging a collapsed-track split. */
export function nearJunctionM(mode: Mode): number {
  if (mode === 'tram') return 45;
  if (mode === 'subway') return 65;
  return 110;
}

/**
 * Minimum through-alignment for near-junction bridging: tighter junctions
 * (<= 45 m) allow curved switches up to ~81 deg (0.15); wider station-throat
 * bridges (45-110 m) require straighter alignment (0.35) to avoid false bridges
 * across parallel loops.
 */
const NEAR_JUNCTION_ALIGN_CLOSE = 0.15;
const NEAR_JUNCTION_ALIGN_WIDE = 0.35;

/**
 * Maximum length of a transient A -> B -> A bundle bump whose slot shift is
 * damped so the continuing trunk does not jog out and immediately back in.
 * Trams use a tighter cap because real tram junctions sit a block apart.
 */
const MAX_TRANSIENT_BUMP_RAIL_M = 150;
const MAX_TRANSIENT_BUMP_RAIL_WALK_M = 600;
const MAX_TRANSIENT_BUMP_TRAM_M = 60;

/** Minimum straight-through collinearity (cos ~60 deg) at both ends of a bump. */
const TRANSIENT_BUMP_ALIGN = 0.5;

export interface DampResult {
  segments: TaperSegment[];
  damped: number;
}

/** Maximum number of consecutive short stubs walked when damping multi-hop bumps. */
const MAX_BUMP_HOPS = 12;

/** Minimum total excursion reduction (in pitches) required to shift an asymmetric `A -> B -> C` stub. */
const MIN_ASYMMETRIC_EXCURSION_GAIN = 1.0;

/**
 * Damp short transient bundle bumps before taper resolution:
 *
 * 1. Identical flanks (`A -> B1..Bk -> A`, total length <= `maxM`): when one
 *    or more short throat stubs sit straight between two chains of the same
 *    flanking bundle `A`, keep `A`'s lines on their flanking slots across each
 *    stub and place extra lines outboard of `A`.
 * 2. Asymmetric flanks (`A -> B1..Bk -> C`, total length <= `maxM`, `A !== C`):
 *    when a short throat stub sits between two longer corridors `A` and `C`
 *    and its local compacted lattice overshoots the `[slotA, slotC]` transition
 *    (hairpin spike / zigzag), rigidly shift the stub's slot lattice by a
 *    half-pitch-quantised constant toward the interpolated `A -> C` trajectory
 *    whenever that strictly reduces total slot excursion without introducing
 *    overlaps or crossings.
 */
export function dampTransientBumps(
  segments: readonly TaperSegment[],
  modes: ReadonlyMap<string, Mode>,
): DampResult {
  const byEnd = new Map<string, EndRef[]>();
  // One cell must exceed the widest `nearJunctionM` east-west too, where a degree
  // shrinks to 64 km at 55 N: 0.0018 deg is at least 115 m.
  const NEAR_CELL_DEG = 0.0018;
  const endGrid = new Map<string, { ref: EndRef; coord: Coord }[]>();
  const chainLens: number[][] = segments.map((segment) =>
    segment.chains.map((chain) => (chain.length >= 2 ? chainLengthM(chain) : 0)),
  );
  segments.forEach((segment, segIdx) => {
    segment.chains.forEach((chain, chainIdx) => {
      if (chain.length < 2) return;
      for (const atStart of [true, false]) {
        const coord = atStart ? chain[0] : chain[chain.length - 1];
        const key = endpointKey(coord);
        const list = byEnd.get(key);
        const ref: EndRef = { segIdx, chainIdx, atStart };
        if (list) list.push(ref);
        else byEnd.set(key, [ref]);

        const cx = Math.floor(coord[0] / NEAR_CELL_DEG);
        const cy = Math.floor(coord[1] / NEAR_CELL_DEG);
        const cellKey = `${cx}:${cy}`;
        const cell = endGrid.get(cellKey);
        if (cell) cell.push({ ref, coord });
        else endGrid.set(cellKey, [{ ref, coord }]);
      }
    });
  });

  const inwardDir = (c: Coord[], atStart: boolean): [number, number] => {
    const d = endDirection(c, atStart);
    return atStart ? d : [-d[0], -d[1]];
  };

  interface FlankHit {
    segIdx: number;
    chainIdx: number;
    /** +1 when the flank chain runs in the same direction as the seed chain, -1 when opposed. */
    sign: 1 | -1;
    /** Metres walked across intermediate short stubs before reaching this flank. */
    walkedM: number;
  }

  /**
   * Walk straight-through from one end of a seed chain across up to
   * `MAX_BUMP_HOPS - 1` short stubs (total <= `maxM`) until reaching a longer
   * flanking chain (> `maxM`) or a direct 1-hop neighbour of a given target.
   */
  const walkToFlank = (
    seedSeg: number,
    seedChain: number,
    fromStart: boolean,
    maxM: number,
    maxWalkM: number,
  ): FlankHit | null => {
    let curSeg = seedSeg;
    let curChain = seedChain;
    let curAtStart = fromStart;
    // Relative sign of `curChain` compared to `seedChain`.
    let relSign: 1 | -1 = 1;
    let walkedM = 0;
    const visited = new Set<string>([`${seedSeg}:${seedChain}`]);
    const nearMaxM = segments[seedSeg].lineIds.reduce(
      (min, id) => Math.min(min, nearJunctionM(modes.get(id) ?? 'regional')),
      110,
    );

    for (let hop = 0; hop < MAX_BUMP_HOPS; hop++) {
      const chain = segments[curSeg].chains[curChain];
      const pt = curAtStart ? chain[0] : chain[chain.length - 1];
      const dCur = inwardDir(chain, curAtStart);
      const refs = byEnd.get(endpointKey(pt)) ?? [];

      let bestRef: EndRef | null = null;
      let bestScore = -Infinity;
      for (const ref of refs) {
        if (ref.segIdx === curSeg && ref.chainIdx === curChain) continue;
        if (visited.has(`${ref.segIdx}:${ref.chainIdx}`)) continue;
        const cand = segments[ref.segIdx].chains[ref.chainIdx];
        if (cand.length < 2) continue;
        const dCand = inwardDir(cand, ref.atStart);
        const throughScore = -(dCur[0] * dCand[0] + dCur[1] * dCand[1]);
        if (throughScore < TRANSIENT_BUMP_ALIGN) continue;
        // Prefer straighter continuation, breaking ties by shared line count.
        const shared = segments[ref.segIdx].lineIds.filter((id) =>
          segments[seedSeg].slots.has(id),
        ).length;
        if (shared === 0) continue;
        const score = throughScore + shared * 0.01;
        if (score > bestScore) {
          bestScore = score;
          bestRef = ref;
        }
      }

      // Near-junction fallback: when a short parallel bridge way (e.g. a 33 m
      // S-Bahn bridge 6 m north of a 13-line trunk) shares no exact OSM node
      // with its flanking trunk, bridge across the collapsed-track split using
      // the same geometry criteria as `resolveTapers`.
      if (!bestRef) {
        const cx = Math.floor(pt[0] / NEAR_CELL_DEG);
        const cy = Math.floor(pt[1] / NEAR_CELL_DEG);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (const entry of endGrid.get(`${cx + dx}:${cy + dy}`) ?? []) {
              const { ref, coord } = entry;
              if (ref.segIdx === curSeg && ref.chainIdx === curChain) continue;
              if (visited.has(`${ref.segIdx}:${ref.chainIdx}`)) continue;
              const dist = metres(pt, coord);
              if (dist <= 0.5 || dist > nearMaxM) continue;
              const cand = segments[ref.segIdx].chains[ref.chainIdx];
              if (cand.length < 2) continue;
              const dCand = inwardDir(cand, ref.atStart);
              const throughScore = -(dCur[0] * dCand[0] + dCur[1] * dCand[1]);
              if (throughScore < TRANSIENT_BUMP_ALIGN) continue;

              const cosLat = Math.cos((((pt[1] + coord[1]) / 2) * Math.PI) / 180);
              const gx = (coord[0] - pt[0]) * 111320 * cosLat;
              const gy = (coord[1] - pt[1]) * 111320;
              const gLen = Math.hypot(gx, gy) || 1;
              const ux = gx / gLen;
              const uy = gy / gLen;
              const exitTowardCand = -(dCur[0] * ux + dCur[1] * uy);
              const exitTowardCur = dCand[0] * ux + dCand[1] * uy;
              if (dist > 25 && (exitTowardCand < -0.25 || exitTowardCur < -0.25)) continue;

              const shared = segments[ref.segIdx].lineIds.filter((id) =>
                segments[seedSeg].slots.has(id),
              ).length;
              if (shared === 0) continue;
              const score = throughScore + shared * 0.05 - dist * 0.005;
              if (score > bestScore) {
                bestScore = score;
                bestRef = ref;
              }
            }
          }
        }
      }

      if (!bestRef) return null;
      // If we exit `curChain` from `curAtStart` (true = start, false = end) and
      // enter `bestRef` at `bestRef.atStart`:
      // - exit start + enter end (true, false) => same direction (+1)
      // - exit end + enter start (false, true) => same direction (+1)
      // - exit start + enter start / exit end + enter end => opposite (-1)
      const stepSign: 1 | -1 = curAtStart !== bestRef.atStart ? 1 : -1;
      const nextSign: 1 | -1 = (relSign * stepSign) as 1 | -1;
      const candLen = chainLens[bestRef.segIdx][bestRef.chainIdx];

      if (candLen > maxM) {
        return {
          segIdx: bestRef.segIdx,
          chainIdx: bestRef.chainIdx,
          sign: nextSign,
          walkedM,
        };
      }

      walkedM += candLen;
      if (walkedM > maxWalkM) return null;
      visited.add(`${bestRef.segIdx}:${bestRef.chainIdx}`);
      curSeg = bestRef.segIdx;
      curChain = bestRef.chainIdx;
      curAtStart = !bestRef.atStart;
      relSign = nextSign;
    }
    return null;
  };

  const out: TaperSegment[] = [];
  let damped = 0;

  segments.forEach((seg, segIdx) => {
    const isTramOnly =
      seg.lineIds.length > 0 && seg.lineIds.every((id) => modes.get(id) === 'tram');
    const maxM = isTramOnly ? MAX_TRANSIENT_BUMP_TRAM_M : MAX_TRANSIENT_BUMP_RAIL_M;
    const maxWalkM = isTramOnly ? maxM : MAX_TRANSIENT_BUMP_RAIL_WALK_M;
    const keptChains: Coord[][] = [];

    seg.chains.forEach((chain, chainIdx) => {
      const len = chainLens[segIdx][chainIdx];
      if (chain.length < 2 || len > maxM) {
        keptChains.push(chain);
        return;
      }

      // 1) Try direct 1-hop identical-flank match first (preserves exact
      // behaviour for alternating stubs like A -> B -> A -> B -> A where one
      // flank is long and the other is short).
      const startRefs = byEnd.get(endpointKey(chain[0])) ?? [];
      const endRefs = byEnd.get(endpointKey(chain[chain.length - 1])) ?? [];
      const dStart = inwardDir(chain, true);
      const dEnd = inwardDir(chain, false);

      let sameFlank: { flankIdx: number; sign: 1 | -1 } | null = null;
      for (const sRef of startRefs) {
        if (sRef.segIdx === segIdx) continue;
        const flank = segments[sRef.segIdx];
        if (flank.lineIds.length === seg.lineIds.length) continue;
        const flankIsSubset = flank.lineIds.every((id) => seg.slots.has(id));
        const segIsSubset = seg.lineIds.every((id) => flank.slots.has(id));
        if (!flankIsSubset && !segIsSubset) continue;

        const dFlankS = inwardDir(flank.chains[sRef.chainIdx], sRef.atStart);
        if (dStart[0] * dFlankS[0] + dStart[1] * dFlankS[1] > -TRANSIENT_BUMP_ALIGN) continue;
        const signStart: 1 | -1 = sRef.atStart ? -1 : 1;

        for (const eRef of endRefs) {
          if (eRef.segIdx !== sRef.segIdx || eRef.chainIdx === sRef.chainIdx) continue;
          const dFlankE = inwardDir(flank.chains[eRef.chainIdx], eRef.atStart);
          if (dEnd[0] * dFlankE[0] + dEnd[1] * dFlankE[1] > -TRANSIENT_BUMP_ALIGN) continue;
          const signEnd: 1 | -1 = eRef.atStart ? 1 : -1;
          if (signEnd !== signStart) continue;
          if (
            chainLens[sRef.segIdx][sRef.chainIdx] <= maxM &&
            chainLens[eRef.segIdx][eRef.chainIdx] <= maxM
          ) {
            continue;
          }

          if (!sameFlank || flank.lineIds.length > segments[sameFlank.flankIdx].lineIds.length) {
            sameFlank = { flankIdx: sRef.segIdx, sign: signStart };
          }
        }
      }

      // 2) If no direct 1-hop identical flank, walk multi-hop to long flanks on
      // both ends (handles both multi-hop A -> B1 -> B2 -> A and asymmetric
      // A -> B -> C throat zigzags).
      let leftFlank: FlankHit | null = null;
      let rightFlank: FlankHit | null = null;
      if (!sameFlank) {
        leftFlank = walkToFlank(segIdx, chainIdx, true, maxM, maxWalkM);
        rightFlank = walkToFlank(segIdx, chainIdx, false, maxM, maxWalkM);
        if (
          leftFlank &&
          rightFlank &&
          leftFlank.walkedM + len + rightFlank.walkedM <= maxWalkM &&
          leftFlank.segIdx === rightFlank.segIdx &&
          leftFlank.segIdx !== segIdx &&
          leftFlank.sign === rightFlank.sign
        ) {
          const flank = segments[leftFlank.segIdx];
          const flankIsSubset = flank.lineIds.every((id) => seg.slots.has(id));
          const segIsSubset = seg.lineIds.every((id) => flank.slots.has(id));
          if (flankIsSubset || segIsSubset) {
            sameFlank = { flankIdx: leftFlank.segIdx, sign: leftFlank.sign };
          }
        }
      }

      if (sameFlank) {
        const flank = segments[sameFlank.flankIdx];
        const { sign } = sameFlank;
        const dampedSlots = new Map<string, number>();
        let flankMin = Infinity;
        let flankMax = -Infinity;
        for (const id of flank.lineIds) {
          const raw = sign * flank.slots.get(id)!;
          const s = raw === 0 ? 0 : raw;
          if (s < flankMin) flankMin = s;
          if (s > flankMax) flankMax = s;
          if (seg.slots.has(id)) dampedSlots.set(id, s);
        }

        const mid = (flankMin + flankMax) / 2;
        const lowExtras: string[] = [];
        const highExtras: string[] = [];
        seg.lineIds.forEach((id, idx) => {
          if (dampedSlots.has(id)) return;
          const natural = sign * slotOffset(idx, seg.lineIds.length);
          if (natural < mid) lowExtras.push(id);
          else highExtras.push(id);
        });
        if (sign === -1) {
          lowExtras.reverse();
          highExtras.reverse();
        }
        lowExtras.forEach((id, i) => dampedSlots.set(id, flankMin - lowExtras.length + i));
        highExtras.forEach((id, i) => dampedSlots.set(id, flankMax + 1 + i));

        // A damped stub may keep holes in the lattice, but an extra line
        // must not jump over a continuing line just to fill an outside slot.
        const crosses = seg.lineIds.some(
          (id, i) =>
            i > 0 && sign * (dampedSlots.get(id)! - dampedSlots.get(seg.lineIds[i - 1])!) <= 0,
        );
        if (crosses) {
          keptChains.push(chain);
          return;
        }

        const changed = seg.lineIds.some((id) => dampedSlots.get(id) !== seg.slots.get(id));
        if (!changed) {
          keptChains.push(chain);
          return;
        }

        const orderedLineIds = [...seg.lineIds].sort(
          (a, b) => dampedSlots.get(a)! - dampedSlots.get(b)!,
        );
        out.push({ lineIds: orderedLineIds, chains: [chain], slots: dampedSlots });
        damped++;
        return;
      }

      // 3) Asymmetric flanks A -> B1..Bk -> C: rigidly shift this short stub's
      // slot lattice toward the interpolated A -> C trajectory if that strictly
      // damps a slot overshoot/zigzag for continuing lines.
      if (
        leftFlank &&
        rightFlank &&
        leftFlank.walkedM + len + rightFlank.walkedM <= maxM &&
        (leftFlank.segIdx !== rightFlank.segIdx || leftFlank.sign === rightFlank.sign)
      ) {
        const flankA = segments[leftFlank.segIdx];
        const flankC = segments[rightFlank.segIdx];
        const totalRun = leftFlank.walkedM + len + rightFlank.walkedM;
        const t = totalRun > 0 ? (leftFlank.walkedM + len / 2) / totalRun : 0.5;

        const diffs: number[] = [];
        const continuing: { id: string; a: number; c: number; cur: number }[] = [];
        for (const id of seg.lineIds) {
          if (!flankA.slots.has(id) || !flankC.slots.has(id)) continue;
          const a = leftFlank.sign * flankA.slots.get(id)!;
          const c = rightFlank.sign * flankC.slots.get(id)!;
          const cur = seg.slots.get(id)!;
          const target = (1 - t) * a + t * c;
          diffs.push(target - cur);
          continuing.push({ id, a, c, cur });
        }

        if (continuing.length > 0) {
          diffs.sort((x, y) => x - y);
          const median = diffs[Math.floor(diffs.length / 2)];
          const shift = Math.round(median * 2) / 2;
          if (Math.abs(shift) >= 0.5) {
            let oldExcursion = 0;
            let newExcursion = 0;
            let oldPeak = 0;
            let newPeak = 0;
            for (const item of continuing) {
              oldExcursion += Math.abs(item.a - item.cur) + Math.abs(item.cur - item.c);
              const next = item.cur + shift;
              newExcursion += Math.abs(item.a - next) + Math.abs(next - item.c);
              oldPeak = Math.max(oldPeak, Math.abs(item.a - item.cur), Math.abs(item.cur - item.c));
              newPeak = Math.max(newPeak, Math.abs(item.a - next), Math.abs(next - item.c));
            }
            if (
              oldExcursion - newExcursion >= MIN_ASYMMETRIC_EXCURSION_GAIN ||
              (len < 25 && oldPeak >= 4 && newPeak < oldPeak && newExcursion <= oldExcursion + 1e-9)
            ) {
              const shiftedSlots = new Map<string, number>();
              for (const id of seg.lineIds) {
                const s = seg.slots.get(id)! + shift;
                shiftedSlots.set(id, s === 0 ? 0 : s);
              }
              out.push({ lineIds: [...seg.lineIds], chains: [chain], slots: shiftedSlots });
              damped++;
              return;
            }
          }
        }
      }

      keptChains.push(chain);
    });

    if (keptChains.length > 0) {
      out.push({ lineIds: seg.lineIds, chains: keptChains, slots: seg.slots });
    }
  });

  return { segments: out, damped };
}

/**
 * Resolve the slot changes between already-gathered bundle segments.
 *
 * Pairing and ambiguity are per line, so an unrelated branch at the same
 * coordinate cannot suppress a clean continuation. Geometry is reversed only
 * for a real slot change; the large source chains otherwise stay untouched.
 */
export function resolveTapers(
  segments: readonly TaperSegment[],
  modes: ReadonlyMap<string, Mode>,
  decisions?: JunctionDecision[],
): TaperResolution {
  const byEnd = new Map<string, EndRef[]>();
  segments.forEach((segment, segIdx) => {
    segment.chains.forEach((chain, chainIdx) => {
      for (const atStart of [true, false]) {
        const key = endpointKey(atStart ? chain[0] : chain[chain.length - 1]);
        const ref = { segIdx, chainIdx, atStart };
        const refs = byEnd.get(key);
        if (refs) refs.push(ref);
        else byEnd.set(key, [ref]);
      }
    });
  });

  const candidates: Candidate[] = [];
  /** Metres a line's curve takes off each end, for a branch that shares it. */
  const halfAt = new Map<string, number>();
  const pairedEnds = new Set<string>();
  const connectedChainPairs = new Set<string>();
  const chainKey = (ref: EndRef) => `${ref.segIdx}:${ref.chainIdx}`;
  const chainPairTag = (lineId: string, a: EndRef, b: EndRef) => {
    const ka = chainKey(a);
    const kb = chainKey(b);
    return ka < kb ? `${lineId}:${ka}|${kb}` : `${lineId}:${kb}|${ka}`;
  };
  const endTag = (lineId: string, ref: EndRef) =>
    `${lineId}:${ref.segIdx}:${ref.chainIdx}:${ref.atStart ? 0 : 1}`;
  let skippedAmbiguous = 0;
  let skippedShort = 0;
  let skippedSharp = 0;
  let shortened = 0;

  const isBundleMirrorFlip = (refA: EndRef, refB: EndRef): boolean => {
    const segA = segments[refA.segIdx];
    const segB = segments[refB.segIdx];
    let shared = 0;
    let maxDelta = 0;
    for (const id of segA.lineIds) {
      const slotB = segB.slots.get(id);
      if (slotB === undefined) continue;
      shared++;
      const slotA = segA.slots.get(id)!;
      const up = refA.atStart ? -slotA : slotA;
      const down = refB.atStart ? slotB : -slotB;
      if (Math.abs(up + down) > 1e-9) return false;
      maxDelta = Math.max(maxDelta, Math.abs(down - up));
    }
    return shared >= 3 && maxDelta >= 2;
  };

  const tryAddCandidate = (
    lineId: string,
    refA: EndRef,
    refB: EndRef,
    allowSameSlot: boolean,
    decision?: JunctionDecision,
    /** `refA` is the trunk end of a through curve, which this one branches off. */
    branch = false,
  ) => {
    if (isBundleMirrorFlip(refA, refB)) {
      if (decision) decision.outcome = 'mirror-flip';
      return;
    }
    const segmentA = segments[refA.segIdx];
    const segmentB = segments[refB.segIdx];
    const slotA = segmentA.slots.get(lineId)!;
    const slotB = segmentB.slots.get(lineId)!;
    const upSlot = refA.atStart ? -slotA : slotA;
    const downSlot = refB.atStart ? slotB : -slotB;
    const slotAC = (segmentA.slotsC ?? segmentA.slots).get(lineId)!;
    const slotBC = (segmentB.slotsC ?? segmentB.slots).get(lineId)!;
    const upC = refA.atStart ? -slotAC : slotAC;
    const downC = refB.atStart ? slotBC : -slotBC;
    if (!allowSameSlot && upSlot === downSlot && upC === downC) {
      if (decision) decision.outcome = 'same-slot';
      return;
    }

    const chainA = segmentA.chains[refA.chainIdx];
    const chainB = segmentB.chains[refB.chainIdx];
    const upChain = refA.atStart ? [...chainA].reverse() : chainA;
    const downChain = refB.atStart ? chainB : [...chainB].reverse();
    const delta = downSlot - upSlot;
    const mode = modes.get(lineId)!;
    const wantM = taperLengthM(mode, Math.max(Math.abs(delta), Math.abs(downC - upC)));
    const upLen = chainLengthM(upChain);
    const downLen = chainLengthM(downChain);
    const symLengthM = fitTaperLength(upLen, downLen, wantM);
    // Where the trunk now ends for this line. A branch starts there too, or it
    // would end in mid-air at the junction, its own band's width out.
    const stemM = branch ? (halfAt.get(endTag(lineId, refA)) ?? 0) : 0;
    if (branch && stemM === 0 && upSlot === downSlot && upC === downC) return;

    // When a near-junction seam involves a very short switch stub (< MIN_TAPER_M)
    // that cannot be trimmed symmetrically, emit a zero-trim direct bridge curve
    // with tiny tangent-aligned lead-in/lead-out points so endpoint normals stay
    // perpendicular to the parent tracks instead of skewing along the gap chord.
    if (symLengthM === 0 && allowSameSlot && !branch) {
      const upEnd = upChain[upChain.length - 1];
      const downStart = downChain[0];
      const gapM = metres(upEnd, downStart);
      if (gapM > 0.5) {
        const upDir = endDirection(upChain, false);
        const downDir = endDirection(downChain, true);
        const stubM = Math.min(1, gapM * 0.2);
        const cosUp = Math.cos((upEnd[1] * Math.PI) / 180) || 1;
        const cosDown = Math.cos((downStart[1] * Math.PI) / 180) || 1;
        const leadIn: Coord = [
          upEnd[0] + (upDir[0] * stubM) / (111320 * cosUp),
          upEnd[1] + (upDir[1] * stubM) / 111320,
        ];
        const leadOut: Coord = [
          downStart[0] - (downDir[0] * stubM) / (111320 * cosDown),
          downStart[1] - (downDir[1] * stubM) / 111320,
        ];
        const directPath: Coord[] = [upEnd, leadIn, leadOut, downStart];
        if (hasSharpTurn(directPath)) {
          skippedSharp++;
          if (decision) decision.outcome = 'sharp';
          return;
        }
        candidates.push({
          lineId,
          decision,
          bundle: segmentA.lineIds.length,
          steps: [{ coords: directPath, offset: (upSlot + downSlot) / 2 }],
          path: directPath,
          minzoom: taperMinzoom(chainLengthM(directPath)),
          up: upSlot,
          down: downSlot,
          aIdx: refA.segIdx,
          aChainIdx: refA.chainIdx,
          aFromStart: refA.atStart,
          aHalf: 0,
          bIdx: refB.segIdx,
          bChainIdx: refB.chainIdx,
          bFromStart: refB.atStart,
          bHalf: 0,
        });
        return;
      }
    }

    const legM = Math.min(wantM / 2, MAX_CHAIN_SHARE * downLen);
    const fit = branch
      ? stemM + legM >= MIN_ASYMMETRIC_TAPER_M
        ? { upHalf: stemM, downHalf: legM >= MIN_SIDE_TRIM_M ? legM : 0 }
        : null
      : symLengthM > 0
        ? { upHalf: symLengthM / 2, downHalf: symLengthM / 2 }
        : fitAsymmetricTaper(upLen, downLen, wantM);
    if (!fit) {
      skippedShort++;
      if (decision) decision.outcome = 'short';
      return;
    }

    const totalLen = fit.upHalf + fit.downHalf;
    if (totalLen < wantM) shortened++;
    const steps = buildTaperAsymmetric(
      upChain,
      downChain,
      upSlot,
      downSlot,
      fit.upHalf,
      fit.downHalf,
      taperSteps(delta),
    );
    if (!steps) {
      const upCut = fit.upHalf
        ? trimEnd(upChain, fit.upHalf, false)?.cut
        : [upChain[upChain.length - 1]];
      const downCut = fit.downHalf ? trimEnd(downChain, fit.downHalf, true)?.cut : [downChain[0]];
      if (
        upChain.length >= 2 &&
        downChain.length >= 2 &&
        upCut &&
        downCut &&
        hasSharpTurn([
          ...upCut,
          ...downCut.slice(metres(upCut[upCut.length - 1], downCut[0]) < 0.5 ? 1 : 0),
        ])
      ) {
        skippedSharp++;
        if (decision) decision.outcome = 'sharp';
      } else {
        skippedShort++;
        if (decision) decision.outcome = 'short';
      }
      return;
    }
    const path: Coord[] = [...steps[0].coords];
    for (let k = 1; k < steps.length; k++) {
      path.push(...steps[k].coords.slice(1));
    }

    if (!branch) {
      halfAt.set(endTag(lineId, refA), fit.upHalf);
      halfAt.set(endTag(lineId, refB), fit.downHalf);
    }
    candidates.push({
      lineId,
      decision,
      bundle: segmentA.lineIds.length,
      steps,
      path,
      minzoom: taperMinzoom(chainLengthM(path)),
      up: upSlot,
      down: downSlot,
      aIdx: refA.segIdx,
      aChainIdx: refA.chainIdx,
      aFromStart: refA.atStart,
      aHalf: fit.upHalf,
      shared: branch,
      bIdx: refB.segIdx,
      bChainIdx: refB.chainIdx,
      bFromStart: refB.atStart,
      bHalf: fit.downHalf,
    });
  };

  for (const refs of byEnd.values()) {
    const bySeg = new Map<number, EndRef[]>();
    for (const ref of refs) {
      const segmentRefs = bySeg.get(ref.segIdx);
      if (segmentRefs) segmentRefs.push(ref);
      else bySeg.set(ref.segIdx, [ref]);
    }
    if (bySeg.size < 2) continue;

    const segIdxs = [...bySeg.keys()];
    const linesHere = new Set<string>();
    for (const segIdx of segIdxs) {
      for (const lineId of segments[segIdx].lineIds) linesHere.add(lineId);
    }

    for (const lineId of linesHere) {
      const relevant = segIdxs.filter((segIdx) => segments[segIdx].lineIds.includes(lineId));
      if (relevant.length < 2) continue;

      const lineRefs: EndRef[] = [];
      for (const segIdx of relevant) {
        for (const ref of bySeg.get(segIdx)!) lineRefs.push(ref);
      }

      const traced = new Map<string, JunctionDecision>();
      const traceKey = (a: EndRef, b: EndRef) =>
        [endTag(lineId, a), endTag(lineId, b)].sort().join('|');
      if (decisions) {
        for (let i = 0; i < lineRefs.length; i++) {
          for (let j = i + 1; j < lineRefs.length; j++) {
            const decision: JunctionDecision = {
              lineId,
              kind: 'exact',
              degree: refs.length,
              a: lineRefs[i],
              b: lineRefs[j],
              outcome: 'unselected',
            };
            decisions.push(decision);
            traced.set(traceKey(decision.a, decision.b), decision);
          }
        }
      }
      let pairs: [EndRef, EndRef][];
      if (lineRefs.length === 2) {
        pairs = [[lineRefs[0], lineRefs[1]]];
      } else {
        pairs = pickThroughPairs(segments, lineRefs);
        if (pairs.length === 0) {
          for (const ref of lineRefs) pairedEnds.add(endTag(lineId, ref));
          skippedAmbiguous++;
          continue;
        }
      }

      // Mark all ends of this line at the junction as handled so a 3rd branch
      // at a resolved T-junction cannot leak into the near-junction pass.
      for (const ref of lineRefs) pairedEnds.add(endTag(lineId, ref));
      for (const [refA, refB] of pairs) {
        connectedChainPairs.add(chainPairTag(lineId, refA, refB));
        tryAddCandidate(lineId, refA, refB, false, traced.get(traceKey(refA, refB)));
      }
      // A third leg of the same line - a route that runs in and out of a
      // terminus, or has variants - branches off whichever trunk end it carries
      // on from most nearly. Once the straight-through pair is paired, this leg
      // has no other way to meet the line at the junction: refusing it because
      // the turn is wider than a switch angle leaves its band ending in a round
      // cap beside the trunk. `buildTaperAsymmetric` / `hasSharpTurn` still
      // reject a reversing hook outright.
      const outward = (ref: EndRef): [number, number] => {
        const d = endDirection(segments[ref.segIdx].chains[ref.chainIdx], ref.atStart);
        return ref.atStart ? d : [-d[0], -d[1]];
      };
      const paired = pairs.flat();
      for (const leg of lineRefs) {
        if (paired.includes(leg)) continue;
        const [x, y] = outward(leg);
        let stem: EndRef | undefined;
        let align = -Infinity;
        for (const end of paired) {
          const [u, v] = outward(end);
          const score = -(x * u + y * v);
          if (score > align) [stem, align] = [end, score];
        }
        if (stem) {
          tryAddCandidate(lineId, stem, leg, true, traced.get(traceKey(stem, leg)), true);
        }
      }
    }
  }

  // Second pass: pair remaining unpaired ends of the same line that sit across
  // a small collapsed-track split (e.g. a 2-track regional line splitting off a
  // 4-track trunk 15-30 m away) so lines don't visually end in mid-air.
  const unpairedByLine = new Map<
    string,
    { ref: EndRef; coord: Coord; outDir: [number, number] }[]
  >();
  segments.forEach((segment, segIdx) => {
    segment.chains.forEach((chain, chainIdx) => {
      for (const atStart of [true, false]) {
        const ref: EndRef = { segIdx, chainIdx, atStart };
        const coord = atStart ? chain[0] : chain[chain.length - 1];
        const d = endDirection(chain, atStart);
        const outDir: [number, number] = atStart ? d : [-d[0], -d[1]];
        for (const lineId of segment.lineIds) {
          if (pairedEnds.has(endTag(lineId, ref))) continue;
          const list = unpairedByLine.get(lineId);
          if (list) list.push({ ref, coord, outDir });
          else unpairedByLine.set(lineId, [{ ref, coord, outDir }]);
        }
      }
    });
  });

  for (const [lineId, ends] of unpairedByLine) {
    if (ends.length < 2) continue;
    const maxDist = nearJunctionM(modes.get(lineId) ?? 'regional');
    const nearPairs: { i: number; j: number; dist: number }[] = [];
    for (let i = 0; i < ends.length; i++) {
      for (let j = i + 1; j < ends.length; j++) {
        if (
          ends[i].ref.segIdx === ends[j].ref.segIdx &&
          ends[i].ref.chainIdx === ends[j].ref.chainIdx
        ) {
          continue;
        }
        if (connectedChainPairs.has(chainPairTag(lineId, ends[i].ref, ends[j].ref))) {
          continue;
        }
        const dist = metres(ends[i].coord, ends[j].coord);
        if (dist <= 0.5 || dist > maxDist) continue;
        const throughScore = -(
          ends[i].outDir[0] * ends[j].outDir[0] +
          ends[i].outDir[1] * ends[j].outDir[1]
        );
        const minAlign = dist <= 45 ? NEAR_JUNCTION_ALIGN_CLOSE : NEAR_JUNCTION_ALIGN_WIDE;
        if (throughScore < minAlign) continue;

        // Ensure the two ends are facing toward each other (or nearly abreast
        // on a parallel track split), never two outer termini pointing away
        // from each other across a short intermediate segment.
        const cosLat = Math.cos((((ends[i].coord[1] + ends[j].coord[1]) / 2) * Math.PI) / 180);
        const gx = (ends[j].coord[0] - ends[i].coord[0]) * 111320 * cosLat;
        const gy = (ends[j].coord[1] - ends[i].coord[1]) * 111320;
        const gLen = Math.hypot(gx, gy) || 1;
        const ux = gx / gLen;
        const uy = gy / gLen;
        // Exit tangent leaving end i is -outDir[i]; leaving end j is -outDir[j].
        const exitTowardJ = -(ends[i].outDir[0] * ux + ends[i].outDir[1] * uy);
        const exitTowardI = ends[j].outDir[0] * ux + ends[j].outDir[1] * uy;
        if (dist > 25 && (exitTowardJ < -0.25 || exitTowardI < -0.25)) continue;

        nearPairs.push({ i, j, dist });
      }
    }
    nearPairs.sort((a, b) => a.dist - b.dist);
    const used = new Set<number>();
    for (const { i, j } of nearPairs) {
      if (used.has(i) || used.has(j)) continue;
      used.add(i);
      used.add(j);
      const decision: JunctionDecision | undefined = decisions && {
        lineId,
        kind: 'near',
        degree: 0,
        a: ends[i].ref,
        b: ends[j].ref,
        outcome: 'unselected',
      };
      if (decision) decisions!.push(decision);
      tryAddCandidate(lineId, ends[i].ref, ends[j].ref, true, decision);
    }
  }

  const trimTotal = new Map<string, number>();
  const bump = (segIdx: number, chainIdx: number, lineId: string, metres: number) => {
    const key = trimKey(segIdx, chainIdx, lineId);
    trimTotal.set(key, (trimTotal.get(key) ?? 0) + metres);
  };
  for (const candidate of candidates) {
    if (!candidate.shared) {
      bump(candidate.aIdx, candidate.aChainIdx, candidate.lineId, candidate.aHalf);
    }
    bump(candidate.bIdx, candidate.bChainIdx, candidate.lineId, candidate.bHalf);
  }
  const collides = (segIdx: number, chainIdx: number, lineId: string) =>
    (trimTotal.get(trimKey(segIdx, chainIdx, lineId)) ?? 0) >=
    chainLengthM(segments[segIdx].chains[chainIdx]);

  const trims = new Map<number, Map<number, Map<string, TaperTrim>>>();
  const addTrim = (
    segIdx: number,
    chainIdx: number,
    lineId: string,
    fromStart: boolean,
    metres: number,
    minzoom: number,
  ) => {
    let byChain = trims.get(segIdx);
    if (!byChain) trims.set(segIdx, (byChain = new Map<number, Map<string, TaperTrim>>()));
    let byLine = byChain.get(chainIdx);
    if (!byLine) byChain.set(chainIdx, (byLine = new Map<string, TaperTrim>()));
    const trim = byLine.get(lineId) ?? { startM: 0, endM: 0 };
    if (fromStart) {
      trim.startM += metres;
      if (metres > 0) trim.startMinzoom = Math.max(trim.startMinzoom ?? minzoom, minzoom);
    } else {
      trim.endM += metres;
      if (metres > 0) trim.endMinzoom = Math.max(trim.endMinzoom ?? minzoom, minzoom);
    }
    byLine.set(lineId, trim);
  };

  const staircases: ResolvedTaperStep[] = [];
  const curves: ResolvedSmoothTaper[] = [];
  let tapered = 0;
  let skippedCollision = 0;
  let occupiedLanding = 0;
  for (const candidate of candidates) {
    if (
      collides(candidate.aIdx, candidate.aChainIdx, candidate.lineId) ||
      collides(candidate.bIdx, candidate.bChainIdx, candidate.lineId)
    ) {
      skippedCollision++;
      if (candidate.decision) candidate.decision.outcome = 'collision';
      continue;
    }
    if (candidate.decision)
      candidate.decision.outcome =
        candidate.aHalf === 0 && candidate.bHalf === 0 ? 'zero-trim' : 'taper';
    if (!candidate.shared) {
      addTrim(
        candidate.aIdx,
        candidate.aChainIdx,
        candidate.lineId,
        candidate.aFromStart,
        candidate.aHalf,
        candidate.minzoom,
      );
    }
    addTrim(
      candidate.bIdx,
      candidate.bChainIdx,
      candidate.lineId,
      candidate.bFromStart,
      candidate.bHalf,
      candidate.minzoom,
    );
    const ldCountAt = (idx: number) =>
      segments[idx].lineIds.filter((id) => modes.get(id) === 'longdistance').length;
    const ldCount = Math.max(ldCountAt(candidate.aIdx), ldCountAt(candidate.bIdx));
    curves.push({
      lineId: candidate.lineId,
      bundle: candidate.bundle,
      minzoom: candidate.minzoom,
      path: candidate.path,
      up: candidate.up,
      down: candidate.down,
      upC:
        (candidate.aFromStart ? -1 : 1) *
        (segments[candidate.aIdx].slotsC ?? segments[candidate.aIdx].slots).get(candidate.lineId)!,
      downC:
        (candidate.bFromStart ? 1 : -1) *
        (segments[candidate.bIdx].slotsC ?? segments[candidate.bIdx].slots).get(candidate.lineId)!,
      ...(modes.get(candidate.lineId) === 'longdistance' && ldCount >= 3 ? { ldCount } : {}),
    });
    for (const step of candidate.steps) {
      if (onOccupiedSlot(step.offset, candidate.up, candidate.down)) occupiedLanding++;
      staircases.push({
        lineId: candidate.lineId,
        bundle: candidate.bundle,
        minzoom: candidate.minzoom,
        step,
      });
    }
    tapered++;
  }

  return {
    staircases,
    curves,
    trims,
    diagnostics: {
      tapered,
      skippedAmbiguous,
      skippedShort,
      skippedSharp,
      skippedCollision,
      shortened,
      occupiedLanding,
    },
  };
}

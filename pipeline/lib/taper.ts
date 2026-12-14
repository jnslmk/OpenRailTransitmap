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
/** Bundles begin visibly fanning out at z8; tapers ship from there onward. */
const MIN_TAPER_ZOOM = 8;
/** Lead-in zooms below the 1px along-track threshold so lateral jumps smooth out at z8–z10. */
const TAPER_ZOOM_LEAD = 3;

export function taperMinzoom(lengthM: number): number {
  const mPerPxAtZ0 =
    MERCATOR_M_PER_PX_AT_EQUATOR_Z0 * Math.cos((REFERENCE_LAT_DEG * Math.PI) / 180);
  return Math.max(MIN_TAPER_ZOOM, Math.ceil(Math.log2(mPerPxAtZ0 / lengthM)) - TAPER_ZOOM_LEAD);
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
  const cutUp = trimEnd(upChain, half, false);
  const cutDown = trimEnd(downChain, half, true);
  if (!cutUp || !cutDown) return null; // defensive: the length check above should prevent this

  // cutUp.cut runs up to the upstream end; cutDown.cut runs on from the
  // downstream start. Drop the duplicate vertex when they coincide, or keep
  // both when bridging a small collapsed-track offset seam.
  const upEnd = cutUp.cut[cutUp.cut.length - 1];
  const downStart = cutDown.cut[0];
  const sameJunction = metres(upEnd, downStart) < 0.5;
  const path = sameJunction
    ? cutUp.cut.concat(cutDown.cut.slice(1))
    : cutUp.cut.concat(cutDown.cut);
  const pieces = splitByLength(path, steps);

  const step = (slotDown - slotUp) / pieces.length; // one step's span, signed

  return pieces.map((coords, k) => {
    // Midpoint of each step's span, so the staircase is centred on the
    // straight-line ramp from slotUp to slotDown rather than trailing it.
    let offset = slotUp + step * (k + 0.5);

    // With an odd step count, a step can land exactly on an occupied slot
    // strictly between slotUp and slotDown - most commonly the middle step,
    // at exactly the halfway mark, whenever the jump spans an even number of
    // pitches. That slot is, by construction, one some other line in this
    // bundle rests at for the length of the taper; an un-nudged step would
    // then run pixel-exact collinear with that line's own band. Measured on
    // a national rebuild: low thousands of steps a build, not a theoretical
    // case (see the counter in build.ts).
    //
    // Nudge a fifth of a pitch further along the ramp direction. That
    // guarantees only that no step's offset can still equal an occupied
    // slot afterwards - pixel-exact coincidence, the actual
    // pathology this exists to stop. It is NOT enough to buy visible
    // separation - for the common |slotDown - slotUp| = 2 case the nudge is
    // roughly 13-14% of a band's width on screen, so the step still passes
    // close beside the occupied band rather than clearing it by an
    // eye-catching margin. That residual near-overlap is expected, not a
    // defect to chase with a bigger nudge: a ramp spanning a bundle
    // necessarily crosses every intermediate line's band on the way from
    // slotUp to slotDown - that crossing *is* what a merge looks like - and
    // its extent is bounded by one step's length, a fraction of a pixel at
    // the zooms this taper is even drawn at. A larger nudge would distort
    // the ramp to chase that instead of just clearing the exact-coincidence
    // case.
    //
    // Small enough that it can never push a step's offset past its
    // neighbour's: adjacent steps sit |step| >= 1/3 of a pitch apart at the
    // tightest (a one-pitch jump over three steps), so shifting one by 0.2
    // of a pitch leaves the gap positive and keeps the sign of `step`, and
    // the ramp stays monotonic. slotUp and slotDown themselves are never touched here -
    // they belong to the trimmed parent features, not to any step - so the
    // endpoints stay exact.
    if (onOccupiedSlot(offset, slotUp, slotDown)) offset += NUDGE_PITCH * Math.sign(step);

    return { coords, offset };
  });
}

/** Geometry and per-line slots already gathered for one bundle segment. */
export interface TaperSegment {
  lineIds: readonly string[];
  chains: Coord[][];
  slots: ReadonlyMap<string, number>;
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
}

export interface TaperTrim {
  startM: number;
  endM: number;
}

export interface TaperDiagnostics {
  tapered: number;
  skippedAmbiguous: number;
  skippedShort: number;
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

interface EndRef {
  segIdx: number;
  chainIdx: number;
  atStart: boolean;
}

interface Candidate {
  lineId: string;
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
  bIdx: number;
  bChainIdx: number;
  bFromStart: boolean;
  bHalf: number;
}

const trimKey = (segIdx: number, chainIdx: number, lineId: string) =>
  `${segIdx}:${chainIdx}:${lineId}`;

/** Minimum collinearity (cos ~35°) for pairing the straight-through trunk at a 3-way junction. */
const THROUGH_JUNCTION_ALIGN = 0.82;
/** Minimum margin by which the straight-through pair must beat the next-best pair. */
const THROUGH_JUNCTION_MARGIN = 0.25;

/**
 * At a 3-way junction for one line, pick the unambiguous straight-through pair
 * (highest collinearity passing through the junction) if one clearly dominates.
 */
function pickThroughPair(
  segments: readonly TaperSegment[],
  bySeg: ReadonlyMap<number, EndRef[]>,
  relevant: readonly number[],
): [number, number] | null {
  if (relevant.length !== 3) return null;
  const dirs = relevant.map((segIdx) => {
    const [ref] = bySeg.get(segIdx)!;
    const d = endDirection(segments[segIdx].chains[ref.chainIdx], ref.atStart);
    // Outward unit vector pointing away from the junction along this segment.
    return ref.atStart ? d : ([-d[0], -d[1]] as [number, number]);
  });

  // Two segments continue straight through a junction when their outward
  // directions are opposite (dot product close to -1 -> throughScore close to +1).
  const pairs: { a: number; b: number; score: number }[] = [];
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const score = -(dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1]);
      pairs.push({ a: relevant[i], b: relevant[j], score });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  if (
    pairs[0].score >= THROUGH_JUNCTION_ALIGN &&
    pairs[0].score - pairs[1].score >= THROUGH_JUNCTION_MARGIN
  ) {
    return [pairs[0].a, pairs[0].b];
  }
  return null;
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
const MAX_TRANSIENT_BUMP_TRAM_M = 60;

/** Minimum straight-through collinearity (cos ~60 deg) at both ends of a bump. */
const TRANSIENT_BUMP_ALIGN = 0.5;

export interface DampResult {
  segments: TaperSegment[];
  damped: number;
}

/**
 * Damp short transient `A -> B -> A` bundle bumps before taper resolution.
 *
 * When a short chain (`<= 150 m` rail / `<= 60 m` tram) sits straight between
 * two chains of the exact same flanking bundle `A` — either because an extra
 * line briefly shares a switch way (`A -> A ∪ X -> A`) or because one line
 * briefly diverges onto a passing track (`A -> A \ X -> A`) — compacting `B`
 * to its own size forces every continuing line in `A` to taper out and right
 * back in. Keeping `A`'s lines on their flanking slots across `B` (and placing
 * any extra lines `X` outboard of `A`) eliminates the visual pinch without
 * dropping any geometry or overlapping any two lines on the same slot.
 */
export function dampTransientBumps(
  segments: readonly TaperSegment[],
  modes: ReadonlyMap<string, Mode>,
): DampResult {
  const byEnd = new Map<string, EndRef[]>();
  segments.forEach((segment, segIdx) => {
    segment.chains.forEach((chain, chainIdx) => {
      if (chain.length < 2) return;
      for (const atStart of [true, false]) {
        const key = endpointKey(atStart ? chain[0] : chain[chain.length - 1]);
        const list = byEnd.get(key);
        const ref: EndRef = { segIdx, chainIdx, atStart };
        if (list) list.push(ref);
        else byEnd.set(key, [ref]);
      }
    });
  });

  const out: TaperSegment[] = [];
  let damped = 0;

  segments.forEach((seg, segIdx) => {
    const isTramOnly =
      seg.lineIds.length > 0 && seg.lineIds.every((id) => modes.get(id) === 'tram');
    const maxM = isTramOnly ? MAX_TRANSIENT_BUMP_TRAM_M : MAX_TRANSIENT_BUMP_RAIL_M;
    const keptChains: Coord[][] = [];

    seg.chains.forEach((chain) => {
      if (chain.length < 2 || chainLengthM(chain) > maxM) {
        keptChains.push(chain);
        return;
      }

      const startRefs = byEnd.get(endpointKey(chain[0])) ?? [];
      const endRefs = byEnd.get(endpointKey(chain[chain.length - 1])) ?? [];
      const inwardDir = (c: Coord[], atStart: boolean): [number, number] => {
        const d = endDirection(c, atStart);
        return atStart ? d : [-d[0], -d[1]];
      };
      const dStart = inwardDir(chain, true);
      const dEnd = inwardDir(chain, false);

      let best: { flankIdx: number; sign: 1 | -1 } | null = null;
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
          // At least one flanking chain must itself exceed `maxM` so alternating
          // short stubs (A -> B -> A -> B -> A) cannot cross-damp against each other.
          if (
            chainLengthM(flank.chains[sRef.chainIdx]) <= maxM &&
            chainLengthM(flank.chains[eRef.chainIdx]) <= maxM
          ) {
            continue;
          }

          if (!best || flank.lineIds.length > segments[best.flankIdx].lineIds.length) {
            best = { flankIdx: sRef.segIdx, sign: signStart };
          }
        }
      }

      if (!best) {
        keptChains.push(chain);
        return;
      }

      const flank = segments[best.flankIdx];
      const { sign } = best;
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

      const changed = seg.lineIds.some((id) => dampedSlots.get(id) !== seg.slots.get(id));
      if (!changed) {
        keptChains.push(chain);
        return;
      }

      // Keep `lineIds` ordered by ascending slot so downstream consumers such
      // as `buildStopMarks` can assume monotonic band order.
      const orderedLineIds = [...seg.lineIds].sort(
        (a, b) => dampedSlots.get(a)! - dampedSlots.get(b)!,
      );
      out.push({ lineIds: orderedLineIds, chains: [chain], slots: dampedSlots });
      damped++;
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
  let shortened = 0;

  const tryAddCandidate = (lineId: string, refA: EndRef, refB: EndRef, allowSameSlot: boolean) => {
    const segmentA = segments[refA.segIdx];
    const segmentB = segments[refB.segIdx];
    const slotA = segmentA.slots.get(lineId)!;
    const slotB = segmentB.slots.get(lineId)!;
    const upSlot = refA.atStart ? -slotA : slotA;
    const downSlot = refB.atStart ? slotB : -slotB;
    if (!allowSameSlot && upSlot === downSlot) return;

    const chainA = segmentA.chains[refA.chainIdx];
    const chainB = segmentB.chains[refB.chainIdx];
    const upChain = refA.atStart ? [...chainA].reverse() : chainA;
    const downChain = refB.atStart ? chainB : [...chainB].reverse();
    const delta = downSlot - upSlot;
    const mode = modes.get(lineId)!;
    const wantM = taperLengthM(mode, delta);
    const lengthM = fitTaperLength(chainLengthM(upChain), chainLengthM(downChain), wantM);

    // When a near-junction seam involves a very short switch stub (< MIN_TAPER_M)
    // that cannot be trimmed, emit a zero-trim direct bridge curve with tiny
    // tangent-aligned lead-in/lead-out points so endpoint normals stay
    // perpendicular to the parent tracks instead of skewing along the gap chord.
    if (lengthM === 0) {
      if (allowSameSlot) {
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
          candidates.push({
            lineId,
            bundle: segmentA.lineIds.length,
            steps: [{ coords: directPath, offset: (upSlot + downSlot) / 2 }],
            path: directPath,
            minzoom: taperMinzoom(Math.max(gapM, 40)),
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
      skippedShort++;
      return;
    }
    if (lengthM < wantM) shortened++;
    const steps = buildTaper(upChain, downChain, upSlot, downSlot, lengthM, taperSteps(delta));
    if (!steps) {
      skippedShort++;
      return;
    }
    const path: Coord[] = [...steps[0].coords];
    for (let k = 1; k < steps.length; k++) {
      path.push(...steps[k].coords.slice(1));
    }

    candidates.push({
      lineId,
      bundle: segmentA.lineIds.length,
      steps,
      path,
      minzoom: taperMinzoom(lengthM),
      up: upSlot,
      down: downSlot,
      aIdx: refA.segIdx,
      aChainIdx: refA.chainIdx,
      aFromStart: refA.atStart,
      aHalf: lengthM / 2,
      bIdx: refB.segIdx,
      bChainIdx: refB.chainIdx,
      bFromStart: refB.atStart,
      bHalf: lengthM / 2,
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
      if (relevant.some((segIdx) => bySeg.get(segIdx)!.length > 1)) {
        for (const segIdx of relevant) {
          for (const ref of bySeg.get(segIdx)!) pairedEnds.add(endTag(lineId, ref));
        }
        skippedAmbiguous++;
        continue;
      }

      let pair: [number, number];
      if (relevant.length === 2) {
        pair = [relevant[0], relevant[1]];
      } else {
        const through = pickThroughPair(segments, bySeg, relevant);
        if (!through) {
          for (const segIdx of relevant) {
            for (const ref of bySeg.get(segIdx)!) pairedEnds.add(endTag(lineId, ref));
          }
          skippedAmbiguous++;
          continue;
        }
        pair = through;
      }

      const [refA] = bySeg.get(pair[0])!;
      const [refB] = bySeg.get(pair[1])!;
      // Mark all ends of this line at the junction as handled so a 3rd branch
      // at a resolved T-junction cannot leak into the near-junction pass.
      for (const segIdx of relevant) {
        for (const ref of bySeg.get(segIdx)!) pairedEnds.add(endTag(lineId, ref));
      }
      connectedChainPairs.add(chainPairTag(lineId, refA, refB));
      tryAddCandidate(lineId, refA, refB, false);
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
      tryAddCandidate(lineId, ends[i].ref, ends[j].ref, true);
    }
  }

  const trimTotal = new Map<string, number>();
  const bump = (segIdx: number, chainIdx: number, lineId: string, metres: number) => {
    const key = trimKey(segIdx, chainIdx, lineId);
    trimTotal.set(key, (trimTotal.get(key) ?? 0) + metres);
  };
  for (const candidate of candidates) {
    bump(candidate.aIdx, candidate.aChainIdx, candidate.lineId, candidate.aHalf);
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
  ) => {
    let byChain = trims.get(segIdx);
    if (!byChain) trims.set(segIdx, (byChain = new Map<number, Map<string, TaperTrim>>()));
    let byLine = byChain.get(chainIdx);
    if (!byLine) byChain.set(chainIdx, (byLine = new Map<string, TaperTrim>()));
    const trim = byLine.get(lineId) ?? { startM: 0, endM: 0 };
    if (fromStart) trim.startM += metres;
    else trim.endM += metres;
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
      continue;
    }
    addTrim(
      candidate.aIdx,
      candidate.aChainIdx,
      candidate.lineId,
      candidate.aFromStart,
      candidate.aHalf,
    );
    addTrim(
      candidate.bIdx,
      candidate.bChainIdx,
      candidate.lineId,
      candidate.bFromStart,
      candidate.bHalf,
    );
    curves.push({
      lineId: candidate.lineId,
      bundle: candidate.bundle,
      minzoom: candidate.minzoom,
      path: candidate.path,
      up: candidate.up,
      down: candidate.down,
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
      skippedCollision,
      shortened,
      occupiedLanding,
    },
  };
}

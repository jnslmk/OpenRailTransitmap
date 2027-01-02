/**
 * Smooth screen-space S-curve renderer for corridor slot tapers.
 *
 * Vector tiles carry one centerline feature per slot-changing junction
 * (`taper: 1`, `offsetUp`, `offsetDown`, plus the full untrimmed endpoints
 * `ax, ay, bx, by`). At render time, each visible taper is resampled and
 * displaced in MapLibre's 512px Web Mercator pixel space using a C1 cosine
 * S-curve whose derivative is zero at both ends — entering and leaving the
 * upstream and downstream bands tangentially with zero stair-steps.
 */

import {
  BUNDLE_PITCH_PX,
  LD_COLLAPSE_END,
  MODE_SPECS,
  spreadAt,
  type Mode,
} from '../shared/lnvg.ts';

export type LngLat = [number, number];

const WORLD_PX_Z0 = 512;
const SAMPLES = 14;
/** Fewest segments a curve is cut into, and the longest one worth keeping. */
const MIN_SAMPLES = 4;
/** From here in, curves are large enough on screen to keep every segment. */
const FULL_SAMPLES_ZOOM = 12;
const SAMPLE_SPACING_PX = 4;

/**
 * MapLibre evaluates data-driven line offsets at the two whole zoom levels
 * surrounding the camera, then interpolates the pixel displacements. Return
 * the equivalent slot for the taper builder's continuous pitch at this zoom.
 */
export function taperOffsetAtZoom(
  compact: number,
  expanded: number,
  zoom: number,
  frame: 'blend' | 'compact' | 'expanded',
): number {
  const lower = Math.floor(zoom);
  const fraction = zoom - lower;
  const displacement = (z: number) =>
    (frame === 'expanded' || (frame === 'blend' && z >= LD_COLLAPSE_END) ? expanded : compact) *
    spreadAt(z);
  const spread = spreadAt(zoom);
  if (spread === 0) return 0;
  return (displacement(lower) * (1 - fraction) + displacement(lower + 1) * fraction) / spread;
}

/** Convert [lon, lat] to MapLibre 512px Web Mercator pixel space at `zoom`. */
export function toMercatorPx([lon, lat]: LngLat, zoom: number): [number, number] {
  const world = WORLD_PX_Z0 * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * world;
  const sin = Math.sin((lat * Math.PI) / 180);
  const clamped = Math.max(-0.9999, Math.min(0.9999, sin));
  const y = (0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI)) * world;
  return [x, y];
}

/** Convert MapLibre 512px Web Mercator pixel space back to [lon, lat]. */
export function fromMercatorPx([x, y]: [number, number], zoom: number): LngLat {
  const world = WORLD_PX_Z0 * Math.pow(2, zoom);
  const lon = (x / world) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / world;
  const lat = (Math.atan(Math.sinh(n)) * 180) / Math.PI;
  return [lon, lat];
}

/** Resample a 2D polyline into `samples + 1` evenly spaced points along arc length. */
export function resamplePx(pts: readonly [number, number][], samples: number): [number, number][] {
  if (pts.length < 2) return [...pts];
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = cum[cum.length - 1];
  if (total === 0) return [pts[0], pts[pts.length - 1]];

  const out: [number, number][] = [];
  let seg = 0;
  for (let k = 0; k <= samples; k++) {
    const dist = (total * k) / samples;
    while (seg < cum.length - 2 && cum[seg + 1] < dist) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const r = segLen === 0 ? 0 : (dist - cum[seg]) / segLen;
    out.push([
      pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * r,
      pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * r,
    ]);
  }
  return out;
}

/** C1-continuous cosine S-curve easing: 0 at t=0, 1 at t=1, zero slope at both ends. */
export function cosineEase(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 0.5 - 0.5 * Math.cos(Math.PI * u);
}

/** Evaluate a Cubic Hermite spline between P0 (tangent M0) and P1 (tangent M1). */
function evalHermite(
  p0: [number, number],
  m0: [number, number],
  p1: [number, number],
  m1: [number, number],
  samples: number,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    out.push([
      h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
      h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
    ]);
  }
  return out;
}

/** Cosine of the sharpest interior turn (20 deg) allowed before switching to Hermite. */
const SHARP_TURN_COS = Math.cos((20 * Math.PI) / 180);

/** Furthest a track may run from its own chord and still be replaced by a curve between its ends. */
const HERMITE_MAX_STRAY_M = 8;

/** Furthest any vertex of `coords` lies from the straight line between its ends, in metres. */
function strayFromChordM(coords: readonly LngLat[]): number {
  const [lon0, lat0] = coords[0];
  const k = Math.cos((lat0 * Math.PI) / 180);
  const local = (c: LngLat) => [(c[0] - lon0) * 111320 * k, (c[1] - lat0) * 111320];
  const [bx, by] = local(coords[coords.length - 1]);
  const len2 = bx * bx + by * by;
  return coords.reduce((max, c) => {
    const [x, y] = local(c);
    const t = len2 ? Math.max(0, Math.min(1, (x * bx + y * by) / len2)) : 0;
    return Math.max(max, Math.hypot(x - t * bx, y - t * by));
  }, 0);
}

/** Build a C1-tangential Hermite curve between two displaced endpoints. */
function hermiteBetween(
  p0: [number, number],
  t0: [number, number],
  p1: [number, number],
  t1: [number, number],
  samples: number,
): [number, number][] {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const chord = Math.hypot(dx, dy);
  if (chord <= 1e-6) return [p0, p1];

  const midTx = t0[0] + t1[0];
  const midTy = t0[1] + t1[1];
  const midLen = Math.hypot(midTx, midTy);
  const along = midLen > 1e-6 ? (dx * midTx + dy * midTy) / midLen : 0;
  // Projecting onto the average tangent keeps straight S-curves strictly
  // monotonic along the track (zero overshoot even when lateral shift >> span)
  // while matching circular arcs closely when T0 and T1 diverge.
  const s = along <= 0 ? 0 : Math.min(chord, along);
  return evalHermite(p0, [t0[0] * s, t0[1] * s], p1, [t1[0] * s, t1[1] * s], samples);
}

/**
 * Merge tile-clipped pieces of one taper into one polyline. Projection onto
 * the anchor chord is used only to orient and order pieces; each piece's own
 * vertices are kept verbatim, and only the overlapping prefix of a following
 * piece is dropped. Curved or hairpin tapers whose projection reverses along
 * the path must not lose vertices to the chord filter.
 * `tileGrid` is the coarsest source tile cell as a fraction of the Mercator world.
 */
export function mergeTaperPieces(
  pieces: readonly LngLat[][],
  anchorA?: LngLat,
  anchorB?: LngLat,
  tileGrid = 0,
): LngLat[] {
  const nonEmpty = pieces
    .map((piece) =>
      piece.filter(
        (point, i) => i === 0 || point[0] !== piece[i - 1][0] || point[1] !== piece[i - 1][1],
      ),
    )
    .filter((piece) => piece.length > 0);
  if (!nonEmpty.length) return [];
  if (!anchorA || !anchorB) {
    const length = (piece: LngLat[]) =>
      piece
        .slice(1)
        .reduce(
          (total, point, i) => total + Math.hypot(point[0] - piece[i][0], point[1] - piece[i][1]),
          0,
        );
    return [
      ...nonEmpty.reduce((longest, piece) => (length(piece) > length(longest) ? piece : longest)),
    ];
  }
  const [ax, ay] = anchorA;
  const [bx, by] = anchorB;
  const projection = (c: LngLat) => (c[0] - ax) * (bx - ax) + (c[1] - ay) * (by - ay);
  const oriented = nonEmpty.map((piece) =>
    projection(piece[0]) > projection(piece[piece.length - 1]) ? [...piece].reverse() : piece,
  );
  const sorted = oriented.sort((a, b) => projection(a[0]) - projection(b[0]));
  const coords: LngLat[] = [];
  const coordKey = (p: LngLat) => `${p[0].toFixed(9)},${p[1].toFixed(9)}`;
  const latestIndex = new Map<string, number>();
  const append = (pts: readonly LngLat[]) => {
    for (const point of pts) {
      const last = coords[coords.length - 1];
      if (last && last[0] === point[0] && last[1] === point[1]) continue;
      latestIndex.set(coordKey(point), coords.length);
      coords.push(point);
    }
  };
  const onMergedPath = (point: LngLat) => {
    // Keep the overlap tolerance for the interior of clipped pieces.
    const tolerance2 = 2.5e-5 ** 2;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1];
      const b = coords[i];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t =
        len2 === 0
          ? 0
          : Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len2));
      const qx = a[0] + t * dx;
      const qy = a[1] + t * dy;
      if ((point[0] - qx) ** 2 + (point[1] - qy) ** 2 <= tolerance2) return true;
    }
    return false;
  };
  const endTolerance = WORLD_PX_Z0 * (Math.SQRT2 * tileGrid + Number.EPSILON);
  const anchorPx = toMercatorPx(anchorB, 0);
  const isDuplicateEnd = (piece: LngLat[]) => {
    if (tileGrid === 0) return false;
    const point = piece[piece.length - 1];
    const [x, y] = toMercatorPx(point, 0);
    if (Math.hypot(x - anchorPx[0], y - anchorPx[1]) > endTolerance) return false;
    const [endX, endY] = toMercatorPx(coords[coords.length - 1], 0);
    const [startX, startY] = toMercatorPx(piece[0], 0);
    // A tile-grid diagonal covers quantisation on both axes. Both points
    // must represent the full endpoint. The incoming piece must also reach
    // back beyond that neighbourhood, so a short clipped tail can still join.
    return (
      Math.hypot(endX - anchorPx[0], endY - anchorPx[1]) <= endTolerance &&
      Math.hypot(endX - x, endY - y) <= endTolerance &&
      Math.hypot(endX - startX, endY - startY) > endTolerance
    );
  };
  const overlaps = (piece: LngLat[], index: number, checkDuplicateEnd = true) =>
    onMergedPath(piece[index]) ||
    (checkDuplicateEnd && index === piece.length - 1 && isDuplicateEnd(piece));
  for (const piece of sorted) {
    if (!coords.length) {
      append(piece);
      continue;
    }
    // Match shared vertices against the already-merged path. Identical tile
    // duplicates and clipped overlaps share original vertices, so this keeps
    // curved tails verbatim without retracing an overlapping suffix/prefix.
    let lastPathIndex = -1;
    let lastPieceIndex = -1;
    for (let i = 0; i < piece.length; i++) {
      const hit = latestIndex.get(coordKey(piece[i]));
      if (hit !== undefined && hit >= lastPathIndex) {
        lastPathIndex = hit;
        lastPieceIndex = i;
      }
    }
    if (lastPieceIndex >= 0) {
      const rest = piece.slice(lastPieceIndex + 1);
      if (rest.length) {
        const joinsAtClippedEnd = lastPathIndex === coords.length - 1;
        const furthest = coords.reduce((max, p) => Math.max(max, projection(p)), -Infinity);
        const extendsBeyond =
          joinsAtClippedEnd ||
          rest.some((p) => projection(p) > furthest + 1e-12) ||
          !onMergedPath(rest[rest.length - 1]);
        if (extendsBeyond) {
          // Drop a quantised-overlap prefix inside the remainder before the
          // genuine extension beyond the current merged path.
          let skip = 0;
          while (
            skip < rest.length &&
            overlaps(piece, lastPieceIndex + 1 + skip, !joinsAtClippedEnd)
          ) {
            skip++;
          }
          if (skip < rest.length) append(rest.slice(skip));
        }
      }
      continue;
    }
    // Different tile grids can shift every vertex of the same piece. A shifted
    // endpoint can project ahead of the path by a fraction of a tile unit.
    // Skip those overlapping points too, or the tiny extra segment controls
    // the end normal and pulls the displaced curve away from its parent band.
    const furthest = coords.reduce((max, p) => Math.max(max, projection(p)), -Infinity);
    let start = 0;
    while (
      start < piece.length &&
      (projection(piece[start]) <= furthest + 1e-12 || overlaps(piece, start))
    ) {
      start++;
    }
    if (start < piece.length) append(piece.slice(start));
  }
  return coords;
}

/** Crossing point of two open segments, when they properly cross. */
function segmentCross(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): [number, number] | null {
  const rx = b[0] - a[0],
    ry = b[1] - a[1];
  const sx = d[0] - c[0],
    sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = c[0] - a[0],
    qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  if (t <= 1e-4 || t >= 1 - 1e-4 || u <= 1e-4 || u >= 1 - 1e-4) return null;
  return [a[0] + rx * t, a[1] + ry * t];
}

/**
 * Cut the loops a displaced band folds into on the inside of a sharp bend or
 * Z-jog. Where the corridor turns tighter than the band's offset, the offset
 * curve crosses itself; left in, the crossing draws as a hook. Splicing the
 * path at the crossing keeps the rest of the bend and replaces the loop with
 * the bevel the two offset legs meet at.
 */
function cutLoops(pts: readonly [number, number][]): [number, number][] {
  let out = [...pts];
  for (let guard = 0; guard < 16; guard++) {
    let hit: { i: number; j: number; p: [number, number] } | null = null;
    for (let i = 0; i < out.length - 1 && !hit; i++) {
      for (let j = i + 2; j < out.length - 1; j++) {
        const p = segmentCross(out[i], out[i + 1], out[j], out[j + 1]);
        if (p) {
          hit = { i, j, p };
          break;
        }
      }
    }
    if (!hit) break;
    const next: [number, number][] = [...out.slice(0, hit.i + 1), hit.p];
    for (const q of out.slice(hit.j + 1)) {
      const last = next[next.length - 1];
      if (Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-9) next.push(q);
    }
    out = next;
  }
  return out;
}

/** Whether a displaced path still doubles back on itself (a cusp or retrace). */
function foldsBack(pts: readonly [number, number][]): boolean {
  let prev: [number, number] | undefined;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const dir: [number, number] = [dx / len, dy / len];
    if (prev && dir[0] * prev[0] + dir[1] * prev[1] < -0.5) return true;
    prev = dir;
  }
  return false;
}

/**
 * Build a smooth displaced [lon, lat][] curve for one taper feature at `zoom`.
 * `anchorA` and `anchorB` are the full unclipped endpoints (`ax, ay, bx, by`)
 * so a feature clipped at a vector-tile boundary still evaluates its true
 * global parameter `t in [0, 1]`.
 */
export function buildSmoothTaperCurve(
  coords: readonly LngLat[],
  offsetUp: number,
  offsetDown: number,
  zoom: number,
  anchorA?: LngLat,
  anchorB?: LngLat,
  startBand?: LngLat,
  endBand?: LngLat,
): LngLat[] {
  if (coords.length < 2) return [];
  const pxPts = coords.map((c) => toMercatorPx(c, zoom));
  const spread = BUNDLE_PITCH_PX * spreadAt(zoom);

  const aPx = anchorA ? toMercatorPx(anchorA, zoom) : pxPts[0];
  const bPx = anchorB ? toMercatorPx(anchorB, zoom) : pxPts[pxPts.length - 1];
  // The missing pieces are only known by their endpoints. Approximate their
  // lengths by straight distances, retaining the visible piece's arc length.
  const startDistance = Math.hypot(pxPts[0][0] - aPx[0], pxPts[0][1] - aPx[1]);
  const last = pxPts[pxPts.length - 1];
  const endDistance = Math.hypot(last[0] - bPx[0], last[1] - bPx[1]);
  // Piece length and sharpest interior bend, in pixels.
  let pieceLength = 0;
  let minDot = 1;
  let prevDir: [number, number] | undefined;
  for (let i = 1; i < pxPts.length; i++) {
    const dx = pxPts[i][0] - pxPts[i - 1][0];
    const dy = pxPts[i][1] - pxPts[i - 1][1];
    const len = Math.hypot(dx, dy);
    pieceLength += len;
    if (len <= 1e-9) continue;
    const dir: [number, number] = [dx / len, dy / len];
    if (prevDir) minDot = Math.min(minDot, dir[0] * prevDir[0] + dir[1] * prevDir[1]);
    prevDir = dir;
  }
  if (pieceLength <= 1e-9) return [];
  const total = startDistance + pieceLength + endDistance;
  // A curve a dozen pixels long does not need fourteen segments; below the
  // zoom where bundles have fanned out most of them are exactly that, and every
  // point is paid for in serialising, tiling and drawing the whole set.
  const samples =
    zoom >= FULL_SAMPLES_ZOOM
      ? SAMPLES
      : Math.max(MIN_SAMPLES, Math.min(SAMPLES, Math.ceil(pieceLength / SAMPLE_SPACING_PX)));
  const startT = total > 0 ? startDistance / total : 0;
  const endT = total > 0 ? (startDistance + pieceLength) / total : 1;

  // The bands and the connector are simplified separately in the tiles.
  // At a known join, use the band's own tangent to match its painted offset.
  const [sx, sy] = startBand ? toMercatorPx(startBand, zoom) : pxPts[1];
  const [ex, ey] = endBand ? toMercatorPx(endBand, zoom) : pxPts[pxPts.length - 2];
  const rawStartDx = startBand ? pxPts[0][0] - sx : sx - pxPts[0][0];
  const rawStartDy = startBand ? pxPts[0][1] - sy : sy - pxPts[0][1];
  const rawEndDx = endBand ? ex - last[0] : last[0] - ex;
  const rawEndDy = endBand ? ey - last[1] : last[1] - ey;

  const chordDx = last[0] - pxPts[0][0];
  const chordDy = last[1] - pxPts[0][1];
  const chordLen = Math.hypot(chordDx, chordDy) || 1;
  const unit = (dx: number, dy: number): [number, number] => {
    const len = Math.hypot(dx, dy);
    return len > 1e-9 ? [dx / len, dy / len] : [chordDx / chordLen, chordDy / chordLen];
  };
  const t0 = unit(rawStartDx, rawStartDy);
  const t1 = unit(rawEndDx, rawEndDy);
  const dispAt = (t: number) => (offsetUp + (offsetDown - offsetUp) * cosineEase(t)) * spread;
  const disp0 = dispAt(startT);
  const disp1 = dispAt(endT);

  // Displacing along local normals loops or hooks across a Z-jog (sharp
  // interior turn), on a span shorter than twice the shift, or on a fold. A
  // Hermite spline between the two displaced endpoints cannot, but it ignores
  // every vertex between them, so a longer bend keeps following its track. A
  // path that doubles back keeps the normals: its end normals point opposite ways.
  const reverses = minDot < -0.5;
  const nearChord = strayFromChordM(coords) <= HERMITE_MAX_STRAY_M;
  const rawHermite = (): [number, number][] =>
    hermiteBetween(
      [pxPts[0][0] - t0[1] * disp0, pxPts[0][1] + t0[0] * disp0],
      t0,
      [last[0] - t1[1] * disp1, last[1] + t1[0] * disp1],
      t1,
      samples,
    );
  const hermite = () =>
    (reverses ? rawHermite() : cutLoops(rawHermite())).map((p) => fromMercatorPx(p, zoom));
  if (
    !reverses &&
    (pxPts.length <= 2 ||
      (nearChord && minDot < SHARP_TURN_COS) ||
      Math.max(Math.abs(disp0), Math.abs(disp1)) > total * 0.5)
  ) {
    return hermite();
  }

  const sampled = resamplePx(pxPts, samples);
  const displaced: [number, number][] = [];
  let previousNormal: [number, number] | undefined;
  for (let i = 0; i < sampled.length; i++) {
    const p = sampled[i];
    let dx: number;
    let dy: number;
    if (i === 0 && Math.hypot(rawStartDx, rawStartDy) > 1e-9) {
      dx = rawStartDx;
      dy = rawStartDy;
    } else if (i === sampled.length - 1 && Math.hypot(rawEndDx, rawEndDy) > 1e-9) {
      dx = rawEndDx;
      dy = rawEndDy;
    } else {
      const prev = sampled[Math.max(0, i - 1)];
      const next = sampled[Math.min(sampled.length - 1, i + 1)];
      dx = next[0] - prev[0];
      dy = next[1] - prev[1];
    }
    const len = Math.hypot(dx, dy);

    const t = startT + (endT - startT) * (i / (sampled.length - 1));

    const slot = offsetUp + (offsetDown - offsetUp) * cosineEase(t);
    const disp = slot * spread;

    // Right-hand unit normal in screen/Mercator space (+x east, +y south):
    // travelling east (1, 0) -> right is south (0, +1) = (-dy, dx).
    let nx = len > 1e-9 ? -dy / len : (previousNormal?.[0] ?? 0);
    let ny = len > 1e-9 ? dx / len : (previousNormal?.[1] ?? 0);
    if (
      previousNormal &&
      !(endBand && i === sampled.length - 1) &&
      nx * previousNormal[0] + ny * previousNormal[1] < -0.5
    ) {
      [nx, ny] = previousNormal;
    }
    previousNormal = [nx, ny];

    displaced.push([p[0] + nx * disp, p[1] + ny * disp]);
  }

  // A curve tighter than the shift folds the displaced path back on itself:
  // cut the folded loops rather than letting them draw as hooks. Where the
  // normal path retraces an edge collinearly (cutLoops only sees proper
  // crossings), fall back to the Hermite chord if that stays loop-free.
  const cleaned = reverses ? displaced : cutLoops(displaced);
  if (!reverses && foldsBack(cleaned)) {
    const spline = cutLoops(rawHermite());
    if (!foldsBack(spline)) return spline.map((p) => fromMercatorPx(p, zoom));
  }
  return cleaned.map((p) => fromMercatorPx(p, zoom));
}

export type TaperPath = {
  coords: LngLat[];
  anchorA: LngLat | undefined;
  anchorB: LngLat | undefined;
  /** Adjacent vertex on the route band, pointing away from the join. */
  startBand?: LngLat;
  endBand?: LngLat;
  properties: Record<string, unknown>;
  offsets: [number, number, number, number];
};

export function drawTaper(
  { coords, anchorA, anchorB, startBand, endBand, properties, offsets }: TaperPath,
  zoom: number,
): GeoJSON.Feature<GeoJSON.LineString>[] {
  const mode = properties.mode as Mode;
  if (MODE_SPECS[mode] && zoom < MODE_SPECS[mode].minzoom) return [];
  const draw = (
    up: number,
    down: number,
    frame: 'compact' | 'expanded' | 'both',
  ): GeoJSON.Feature<GeoJSON.LineString>[] => {
    const smooth = buildSmoothTaperCurve(
      coords,
      up,
      down,
      zoom,
      anchorA,
      anchorB,
      startBand,
      endBand,
    );
    if (smooth.length < 2) return [];
    return [
      {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: smooth },
        properties: { ...properties, frame, taperId: `${String(properties.taperId)}:${frame}` },
      },
    ];
  };
  const [expandedUp, expandedDown, compactUp, compactDown] = offsets;
  const drawFrame = (
    frame: 'compact' | 'expanded',
    layer: 'compact' | 'expanded' | 'both' = frame,
  ) =>
    draw(
      taperOffsetAtZoom(compactUp, expandedUp, zoom, frame),
      taperOffsetAtZoom(compactDown, expandedDown, zoom, frame),
      layer,
    );
  if (compactUp === expandedUp && compactDown === expandedDown) {
    return drawFrame('compact', 'both');
  }
  // Keep both frames near the crossover. MapLibre swaps the parent layers
  // immediately on zoom, before the next GeoJSON worker update can land.
  const prewarm = zoom >= LD_COLLAPSE_END - 1 && zoom <= LD_COLLAPSE_END + 1;
  return [
    ...(zoom < LD_COLLAPSE_END || prewarm ? drawFrame('compact') : []),
    ...(zoom >= LD_COLLAPSE_END || prewarm ? drawFrame('expanded') : []),
  ];
}

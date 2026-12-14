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

import { BUNDLE_PITCH_PX, spreadAt } from '../shared/lnvg.ts';

export type LngLat = [number, number];

const WORLD_PX_Z0 = 512;
const SAMPLES = 14;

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
function resamplePx(pts: readonly [number, number][], samples: number): [number, number][] {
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

/**
 * Merge tile-clipped pieces of one taper into one polyline. Projection onto
 * the anchor chord is used only to orient and order pieces; each piece's own
 * vertices are kept verbatim, and only the overlapping prefix of a following
 * piece is dropped. Curved or hairpin tapers whose projection reverses along
 * the path must not lose vertices to the chord filter.
 */
export function mergeTaperPieces(
  pieces: readonly LngLat[][],
  anchorA?: LngLat,
  anchorB?: LngLat,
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
    // Vector-tile clipping quantises boundary points to the tile grid (about
    // 0.6 m at z14), so containment tolerates a few metres.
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
        const furthest = coords.reduce((max, p) => Math.max(max, projection(p)), -Infinity);
        const extendsBeyond =
          lastPathIndex === coords.length - 1 ||
          rest.some((p) => projection(p) > furthest + 1e-12) ||
          !onMergedPath(rest[rest.length - 1]);
        if (extendsBeyond) {
          // Drop a quantised-overlap prefix inside the remainder before the
          // genuine extension beyond the current merged path.
          let skip = 0;
          while (skip < rest.length && onMergedPath(rest[skip])) skip++;
          if (skip < rest.length) append(rest.slice(skip));
        }
      }
      continue;
    }
    // No shared original vertex (e.g. only clipping-boundary points overlap):
    // fall back to advancing past the furthest chord projection already drawn.
    const furthest = coords.reduce((max, p) => Math.max(max, projection(p)), -Infinity);
    let start = 0;
    while (start < piece.length && projection(piece[start]) <= furthest + 1e-12) start++;
    if (start < piece.length) append(piece.slice(start));
  }
  return coords;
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
): LngLat[] {
  if (coords.length < 2) return [];
  const pxPts = coords.map((c) => toMercatorPx(c, zoom));
  const sampled = resamplePx(pxPts, SAMPLES);
  const spread = BUNDLE_PITCH_PX * spreadAt(zoom);

  const aPx = anchorA ? toMercatorPx(anchorA, zoom) : sampled[0];
  const bPx = anchorB ? toMercatorPx(anchorB, zoom) : sampled[sampled.length - 1];
  // The missing pieces are only known by their endpoints. Approximate their
  // lengths by straight distances, retaining the visible piece's arc length.
  const startDistance = Math.hypot(pxPts[0][0] - aPx[0], pxPts[0][1] - aPx[1]);
  const last = pxPts[pxPts.length - 1];
  const endDistance = Math.hypot(last[0] - bPx[0], last[1] - bPx[1]);
  let pieceLength = 0;
  for (let i = 1; i < pxPts.length; i++) {
    pieceLength += Math.hypot(pxPts[i][0] - pxPts[i - 1][0], pxPts[i][1] - pxPts[i - 1][1]);
  }
  const total = startDistance + pieceLength + endDistance;
  const startT = total > 0 ? startDistance / total : 0;
  const endT = total > 0 ? (startDistance + pieceLength) / total : 1;

  // Raw unresampled endpoint tangents keep end normals strictly perpendicular
  // to the upstream/downstream parent bands even on short-trim bridges.
  const rawStartDx = pxPts[1][0] - pxPts[0][0];
  const rawStartDy = pxPts[1][1] - pxPts[0][1];
  const rawEndDx = pxPts[pxPts.length - 1][0] - pxPts[pxPts.length - 2][0];
  const rawEndDy = pxPts[pxPts.length - 1][1] - pxPts[pxPts.length - 2][1];

  const out: LngLat[] = [];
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
    if (previousNormal && nx * previousNormal[0] + ny * previousNormal[1] < -0.5) {
      [nx, ny] = previousNormal;
    }
    previousNormal = [nx, ny];

    out.push(fromMercatorPx([p[0] + nx * disp, p[1] + ny * disp], zoom));
  }
  return out;
}

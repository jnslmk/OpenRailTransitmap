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
  const abx = bPx[0] - aPx[0];
  const aby = bPx[1] - aPx[1];
  const abLen2 = abx * abx + aby * aby;

  // Use arc-length parameter directly when the feature is unclipped (matching
  // its full anchors within tile-quantization tolerance) so curved 90°-180°
  // turns stay strictly monotonic. Fall back to chord projection only when
  // clipped at a vector-tile boundary.
  const unclippedTolPx = 4;
  const isUnclipped =
    !anchorA ||
    !anchorB ||
    (Math.hypot(sampled[0][0] - aPx[0], sampled[0][1] - aPx[1]) <= unclippedTolPx &&
      Math.hypot(
        sampled[sampled.length - 1][0] - bPx[0],
        sampled[sampled.length - 1][1] - bPx[1],
      ) <= unclippedTolPx);

  // Clipped tiles retain only part of the path. Estimate the two endpoint
  // parameters from the full chord, then advance monotonically by arc length
  // along the visible path instead of projecting every curved sample backward.
  const project = (p: [number, number]) =>
    abLen2 <= 1e-9
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - aPx[0]) * abx + (p[1] - aPx[1]) * aby) / abLen2));
  const startT = isUnclipped ? 0 : project(sampled[0]);
  const endT = isUnclipped ? 1 : Math.max(startT, project(sampled[sampled.length - 1]));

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

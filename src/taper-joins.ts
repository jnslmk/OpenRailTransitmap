import { toMercatorPx, type LngLat, type TaperPath } from './tapers.ts';

interface BandEnd {
  point: LngLat;
  next: LngLat;
  px: LngLat;
  expanded: number;
  compact: number;
}

/** Index the same decoded route ends MapLibre offsets when painting the bands. */
export async function indexTaperBandEnds(
  routes: readonly GeoJSON.Feature[],
  lines: ReadonlySet<unknown>,
  stillWanted: () => boolean | Promise<boolean>,
) {
  const byLine = new Map<unknown, BandEnd[]>();
  let scanned = 0;
  for (const route of routes) {
    if (++scanned % 64 === 0 && !(await stillWanted())) return;
    const p = route.properties;
    if (!p || !lines.has(p.line)) continue;
    const geometry = route.geometry;
    if (!geometry) continue;
    if (geometry.type !== 'LineString' && geometry.type !== 'MultiLineString') continue;
    const expanded = Number(p.offset);
    const compact = Number(p.offsetC ?? p.offset);
    if (!Number.isFinite(expanded) || !Number.isFinite(compact)) continue;
    const ends = byLine.get(p.line) ?? [];
    for (const part of geometry.type === 'LineString'
      ? [geometry.coordinates]
      : geometry.coordinates) {
      if (part.length < 2) continue;
      for (const step of [1, -1]) {
        const i = step === 1 ? 0 : part.length - 1;
        const point = part[i] as LngLat;
        const next = part[i + step] as LngLat;
        if (point[0] === next[0] && point[1] === next[1]) continue;
        ends.push({
          point,
          next,
          px: toMercatorPx(point, 0),
          expanded: step * expanded,
          compact: step * compact,
        });
      }
    }
    byLine.set(p.line, ends);
  }
  return byLine;
}

export function joinTaperToBands(
  path: TaperPath,
  bands: ReadonlyMap<unknown, BandEnd[]>,
  tileGrid: number,
): TaperPath {
  const ends = bands.get(path.properties.line);
  if (!ends?.length || path.coords.length < 2) return path;
  const { coords, anchorA, anchorB, offsets } = path;
  const [up, down, upC, downC] = offsets;
  // Allow for rounding on both tile axes, including buffered copies. A clipped
  // piece that does not reach the full endpoint keeps its original tangent.
  const tolerance = 512 * Math.SQRT2 * tileGrid;
  const find = (anchor: LngLat | undefined, point: LngLat, expanded: number, compact: number) => {
    if (!anchor) return undefined;
    const [x, y] = toMercatorPx(anchor, 0);
    const [px, py] = toMercatorPx(point, 0);
    if (Math.hypot(x - px, y - py) > tolerance) return undefined;
    let best: BandEnd | undefined;
    let closest = tolerance;
    for (const end of ends) {
      if (end.expanded !== expanded || end.compact !== compact) continue;
      const distance = Math.hypot(end.px[0] - x, end.px[1] - y);
      if (distance >= closest) continue;
      closest = distance;
      best = end;
    }
    return best;
  };
  // The band index points out of the junction. At the start of the connector
  // this reverses the direction and the sign of the band offset.
  const start = find(anchorA, coords[0], -up, -upC);
  const end = find(anchorB, coords[coords.length - 1], down, downC);
  if (!start && !end) return path;
  const aligned = [...coords];
  if (start) aligned[0] = start.point;
  if (end) aligned[aligned.length - 1] = end.point;
  return {
    ...path,
    coords: aligned,
    anchorA: start?.point ?? anchorA,
    anchorB: end?.point ?? anchorB,
    startBand: start?.next,
    endBand: end?.next,
  };
}

import type { Map, QueryRenderedFeaturesOptions } from 'maplibre-gl';
import { BUNDLE_PITCH_PX, LD_COLLAPSE_END, paintedSpreadAt, type Mode } from '../shared/lnvg.ts';

/**
 * Painted pixel offset for a route band at `zoom`, matching MapLibre's
 * composite `line-offset` evaluation at `floor(zoom)` and `floor(zoom) + 1`.
 */
export function trainLaneOffsetPx(compact: number, full: number, zoom: number): number {
  const slots = zoom >= LD_COLLAPSE_END ? full : compact;
  return slots * BUNDLE_PITCH_PX * paintedSpreadAt(zoom);
}

function paintedPath(map: Map, path: GeoJSON.Position[], offset: number) {
  const points = path
    .map(([lon, lat]) => map.project([lon, lat]))
    .filter((point, i, all) => i === 0 || !point.equals(all[i - 1]));
  if (!offset || points.length < 2) return points;

  const normals = points.slice(1).map((next, i) => next.sub(points[i]).unit().perp());
  return points.map((point, i) => {
    const before = normals[i - 1] ?? normals[i];
    const after = normals[i] ?? before;
    // The painted band uses a miter at bends. Offset the join once for
    // both segments so snapping cannot land in the gap between them.
    const dot = before.x * after.x + before.y * after.y;
    const miter = dot > -0.99 ? before.add(after).mult(offset / (1 + dot)) : after.mult(offset);
    return point.add(miter);
  });
}

/** Anchor to a nearby visible band. Only a confirmed line match can identify the service. */
export function trainLanePoint(
  map: Map,
  at: [number, number],
  mode: Mode,
  lineId?: string,
): [number, number] | undefined {
  const zoom = map.getZoom();
  const expanded = zoom >= LD_COLLAPSE_END;
  const layers = [
    `route-${mode}${expanded ? '-x' : ''}`,
    `taper-${mode}${expanded ? '-x' : ''}`,
  ].filter((id) => map.getLayer(id));
  if (!layers.length) return;
  const target = map.project(at);
  // A fixed screen radius at national zoom could put a train on a track
  // many kilometres from its feed position.
  const longitudeDelta = 1.5 / (111.32 * Math.cos((at[1] * Math.PI) / 180));
  const localLimit = map.project([at[0] + longitudeDelta, at[1]]).dist(target);
  const radius = Math.min(24, localLimit);
  const query: QueryRenderedFeaturesOptions = {
    layers,
    ...(lineId ? { filter: ['==', ['get', 'line'], lineId] } : {}),
  };
  const features = map.queryRenderedFeatures(
    [
      [target.x - radius, target.y - radius],
      [target.x + radius, target.y + radius],
    ],
    query,
  );
  let best: [number, number] | undefined;
  let bestDistance = radius;
  for (const { geometry, layer, properties } of features) {
    const paths =
      geometry.type === 'LineString'
        ? [geometry.coordinates]
        : geometry.type === 'MultiLineString'
          ? geometry.coordinates
          : [];
    const compact = Number(properties.offsetC ?? properties.offset ?? 0);
    const full = Number(properties.offset ?? 0);
    const offset = layer.id.startsWith('taper-') ? 0 : trainLaneOffsetPx(compact, full, zoom);
    for (const path of paths) {
      const painted = paintedPath(map, path, offset);
      for (let i = 1; i < painted.length; i++) {
        const a = painted[i - 1];
        const b = painted[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = Math.hypot(dx, dy);
        if (!length) continue;
        const fraction = Math.min(
          1,
          Math.max(0, ((target.x - a.x) * dx + (target.y - a.y) * dy) / (length * length)),
        );
        const point: [number, number] = [a.x + dx * fraction, a.y + dy * fraction];
        const distance = Math.hypot(point[0] - target.x, point[1] - target.y);
        if (distance >= bestDistance) continue;
        bestDistance = distance;
        best = map.unproject(point).toArray();
      }
    }
  }
  return best;
}

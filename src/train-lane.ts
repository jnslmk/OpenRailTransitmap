import type { Map as MapLibre } from 'maplibre-gl';
import { BUNDLE_PITCH_PX, LD_COLLAPSE_END, paintedSpreadAt, type Mode } from '../shared/lnvg.ts';

/**
 * Painted pixel offset for a route band at `zoom`, matching MapLibre's
 * composite `line-offset` evaluation at `floor(zoom)` and `floor(zoom) + 1`.
 */
export function trainLaneOffsetPx(compact: number, full: number, zoom: number): number {
  const slots = zoom >= LD_COLLAPSE_END ? full : compact;
  return slots * BUNDLE_PITCH_PX * paintedSpreadAt(zoom);
}

function paintedPath(map: MapLibre, path: GeoJSON.Position[], offset: number) {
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

/** A drawn stretch of a band in screen pixels, and the line it carries. */
interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  line: unknown;
}
type Grid = globalThis.Map<string, Segment[]>;

/** Side of a grid cell, and the largest distance a train may be moved to reach a band. */
const CELL = 24;
const MAX_SNAP_PX = 24;

/**
 * The bands of each mode as they are drawn now, in a grid. One query of the
 * whole view per mode, shared by every train and every repaint: querying around
 * each train cost seconds with a few hundred of them.
 */
const caches = new WeakMap<MapLibre, globalThis.Map<Mode, Grid>>();

/** Sources the queried layers are drawn from. */
const BAND_SOURCES = new Set(['rail', 'smooth-tapers']);

function cacheFor(map: MapLibre): globalThis.Map<Mode, Grid> {
  let grids = caches.get(map);
  if (!grids) {
    const made = (grids = new globalThis.Map<Mode, Grid>());
    caches.set(map, made);
    const drop = () => made.clear();
    // Pan, zoom, rotation and a change of canvas size move every screen position.
    map.on('move', drop);
    map.on('resize', drop);
    // Filters, visibility and paint: mode, operator, line selection, theme.
    map.on('styledata', drop);
    // Tiles arriving or re-parsed, and new junction curves.
    map.on('sourcedata', (event: { sourceId?: string }) => {
      if (BAND_SOURCES.has(event.sourceId ?? '')) drop();
    });
    // `moveend` fires before MapLibre updates its tile managers, and tiles
    // restored from its memory cache fire no `sourcedata` event. Drop once on
    // the first `render` after `moveend`, not on `idle` (train repaints trigger it).
    // Start armed in case the first query runs inside an in-progress `moveend`.
    let dropNextRender = true;
    map.on('moveend', () => {
      dropNextRender = true;
    });
    map.on('render', () => {
      if (!dropNextRender) return;
      dropNextRender = false;
      drop();
    });
  }
  return grids;
}

function addSegment(grid: Grid, segment: Segment) {
  const { ax, ay, bx, by } = segment;
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / CELL));
  let last = '';
  for (let i = 0; i <= steps; i++) {
    const key = `${Math.floor((ax + ((bx - ax) * i) / steps) / CELL)},${Math.floor((ay + ((by - ay) * i) / steps) / CELL)}`;
    if (key === last) continue;
    last = key;
    const cell = grid.get(key);
    if (cell) cell.push(segment);
    else grid.set(key, [segment]);
  }
}

function bandGrid(map: MapLibre, mode: Mode): Grid | undefined {
  const grids = cacheFor(map);
  const known = grids.get(mode);
  if (known) return known;
  const zoom = map.getZoom();
  const expanded = zoom >= LD_COLLAPSE_END;
  const layers = [
    `route-${mode}${expanded ? '-x' : ''}`,
    `taper-${mode}${expanded ? '-x' : ''}`,
  ].filter((id) => map.getLayer(id));
  if (!layers.length) return;
  const { clientWidth, clientHeight } = map.getCanvas();
  const grid: Grid = new globalThis.Map<string, Segment[]>();
  const features = map.queryRenderedFeatures(
    [
      [-MAX_SNAP_PX, -MAX_SNAP_PX],
      [clientWidth + MAX_SNAP_PX, clientHeight + MAX_SNAP_PX],
    ],
    { layers, validate: false },
  );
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
        const { x: ax, y: ay } = painted[i - 1];
        const { x: bx, y: by } = painted[i];
        addSegment(grid, { ax, ay, bx, by, line: properties.line });
      }
    }
  }
  grids.set(mode, grid);
  return grid;
}

export interface LanePoint {
  at: [number, number];
  /** Whether the band belongs to `lineId`, which is the only proof of the service. */
  matched: boolean;
}

/**
 * Anchor to a nearby visible band, preferring one of `lineId`. Only that
 * preferred match can identify the service.
 */
export function trainLanePoint(
  map: MapLibre,
  at: [number, number],
  mode: Mode,
  lineId?: string,
): LanePoint | undefined {
  const grid = bandGrid(map, mode);
  if (!grid) return;
  const target = map.project(at);
  // A fixed screen radius at national zoom could put a train on a track
  // many kilometres from its feed position.
  const longitudeDelta = 1.5 / (111.32 * Math.cos((at[1] * Math.PI) / 180));
  const localLimit = map.project([at[0] + longitudeDelta, at[1]]).dist(target);
  const radius = Math.min(MAX_SNAP_PX, localLimit);
  let best: [number, number] | undefined;
  let matched: [number, number] | undefined;
  let bestDistance = radius;
  let matchedDistance = radius;
  const column = Math.floor(target.x / CELL);
  const row = Math.floor(target.y / CELL);
  // A segment is filed under points at most a cell apart, so any part of it
  // within the radius has one of them within two cells.
  for (let i = column - 2; i <= column + 2; i++) {
    for (let j = row - 2; j <= row + 2; j++) {
      for (const { ax, ay, bx, by, line } of grid.get(`${i},${j}`) ?? []) {
        const dx = bx - ax;
        const dy = by - ay;
        const length = Math.hypot(dx, dy);
        if (!length) continue;
        const fraction = Math.min(
          1,
          Math.max(0, ((target.x - ax) * dx + (target.y - ay) * dy) / (length * length)),
        );
        const point: [number, number] = [ax + dx * fraction, ay + dy * fraction];
        const distance = Math.hypot(point[0] - target.x, point[1] - target.y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = point;
        }
        if (lineId && line === lineId && distance < matchedDistance) {
          matchedDistance = distance;
          matched = point;
        }
      }
    }
  }
  const found = matched ?? best;
  return found && { at: map.unproject(found).toArray(), matched: !!matched };
}

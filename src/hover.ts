import { BUNDLE_PITCH_PX, LD_COLLAPSE_END, paintedSpreadAt } from '../shared/lnvg.ts';

/** The parts of a rendered MapLibre feature that hover hit-testing reads. */
export interface HoverHit {
  layer: { id: string };
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates?: unknown };
}

export interface StationHitOptions {
  stationLayers: readonly string[];
  point: { x: number; y: number };
  zoom: number;
  /** Map rotation in degrees clockwise from north (defaults to 0). */
  bearing?: number;
  hasRoute: boolean;
  project: (coordinates: [number, number]) => { x: number; y: number };
}

/**
 * The name a stop's hover tooltip should show.
 *
 * MapLibre hands feature properties over as untyped records from the tile, so
 * read the one field the tooltip needs without trusting its shape.
 */
export function stopNameOf(properties: Record<string, unknown> | null | undefined): string {
  const name = properties?.name;
  return typeof name === 'string' ? name.trim() : '';
}

/**
 * Whether a rendered feature counts as the station under the pointer. A stop
 * label that floats away from its mark while a route is underneath only counts
 * when the pointer is near the mark, so click and hover agree.
 */
export function isStationHit(feature: HoverHit, options: StationHitOptions): boolean {
  if (!options.stationLayers.includes(feature.layer.id)) return false;
  if (
    !feature.layer.id.startsWith('stop-labels-') ||
    !options.hasRoute ||
    feature.geometry.type !== 'Point'
  )
    return true;
  const anchor = options.project(feature.geometry.coordinates as [number, number]);
  const spread = paintedSpreadAt(options.zoom);
  const compact = options.zoom < LD_COLLAPSE_END;
  const span = compact
    ? Number(feature.properties.spanC ?? feature.properties.span ?? 1)
    : Number(feature.properties.span ?? 1);
  const mid = compact
    ? Number(feature.properties.midC ?? feature.properties.mid ?? 0)
    : Number(feature.properties.mid ?? 0);
  const bearing = Number(feature.properties.bearing ?? 0) - (options.bearing ?? 0);
  const rad = (bearing * Math.PI) / 180;
  const shift = mid * BUNDLE_PITCH_PX * spread;
  const cx = anchor.x + shift * Math.cos(rad);
  const cy = anchor.y + shift * Math.sin(rad);
  const half = (Math.max(0, span - 1) * BUNDLE_PITCH_PX * spread) / 2;
  return Math.hypot(cx - options.point.x, cy - options.point.y) <= Math.max(18, half + 10);
}

export function findStationHit<T extends HoverHit>(
  hits: readonly T[],
  options: StationHitOptions,
): T | undefined {
  return hits.find((hit) => isStationHit(hit, options));
}

export type StationOrClosure = { kind: 'station'; name: string } | { kind: 'closure' };

/**
 * Resolve what a station-or-closure hover has landed on. Stations always win
 * over closures, matching the click handler's order.
 */
export function resolveStationOrClosure<T extends HoverHit>(
  hits: readonly T[],
  options: StationHitOptions & { closureLayers: readonly string[] },
): StationOrClosure | null {
  const station = findStationHit(hits, options);
  if (station) return { kind: 'station', name: stopNameOf(station.properties) };
  if (hits.some((hit) => options.closureLayers.includes(hit.layer.id))) return { kind: 'closure' };
  return null;
}

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { drawTaper, mergeTaperPieces, type LngLat } from '../../src/tapers.ts';

type Junction = { pieces: LngLat[][]; properties: Record<string, unknown> };

export function renderRailTapers(map: MapLibreMap): void {
  const zoom = map.getZoom();
  const junctions = new Map<string, Junction>();

  for (const { geometry, properties } of map.querySourceFeatures('rail', {
    sourceLayer: 'tapers',
  })) {
    const { taperId } = properties;
    if (taperId == null) continue;
    if (geometry.type !== 'LineString' && geometry.type !== 'MultiLineString') continue;
    const id = String(taperId);
    const junction: Junction = junctions.get(id) ?? { pieces: [], properties };
    const pieces =
      geometry.type === 'LineString'
        ? [geometry.coordinates as LngLat[]]
        : (geometry.coordinates as LngLat[][]);
    junction.pieces.push(...pieces);
    junctions.set(id, junction);
  }

  const features = [...junctions].flatMap(([taperId, { pieces, properties }]) => {
    const up = Number(properties.offsetUp);
    const down = Number(properties.offsetDown);
    const compactUp = Number(properties.offsetUpC ?? up);
    const compactDown = Number(properties.offsetDownC ?? down);
    if (![up, down, compactUp, compactDown].every(Number.isFinite)) return [];
    const a: LngLat = [Number(properties.ax), Number(properties.ay)];
    const b: LngLat = [Number(properties.bx), Number(properties.by)];
    const anchorA = a.every(Number.isFinite) ? a : undefined;
    const anchorB = b.every(Number.isFinite) ? b : undefined;
    const coords = mergeTaperPieces(pieces, anchorA, anchorB);
    if (coords.length < 2) return [];
    return drawTaper(
      {
        coords,
        anchorA,
        anchorB,
        offsets: [up, down, compactUp, compactDown],
        properties: { ...properties, taperId },
      },
      zoom,
    );
  });

  map.getSource<GeoJSONSource>('smooth-tapers')?.setData({ type: 'FeatureCollection', features });
}

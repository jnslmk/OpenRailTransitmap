/** The browser only has nearby tiles. Index the same routes for off-screen searches. */
export type RouteFeature = GeoJSON.Feature<
  GeoJSON.LineString | GeoJSON.MultiLineString,
  { line: string; [key: string]: unknown }
> & { tippecanoe?: { minzoom: number } };

export function lineBounds(features: Iterable<RouteFeature>) {
  const bounds = new Map<string, [number, number, number, number]>();
  for (const {
    properties: { line },
    geometry,
  } of features) {
    const box = bounds.get(line) ?? [Infinity, Infinity, -Infinity, -Infinity];
    const parts = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
    for (const part of parts) {
      for (const [x, y] of part) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
    }
    if (Number.isFinite(box[0])) bounds.set(line, box);
  }
  return Object.fromEntries(bounds);
}

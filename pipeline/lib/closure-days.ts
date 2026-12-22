/**
 * The date of the closure overlay for the zooms that draw none of it.
 *
 * The closure layers start at z6, so the closures themselves are left out of
 * the z4 and z5 tiles, where they were a third and a fifth of the bytes. The
 * app still reads the day the plan was taken from whatever tiles it has, so
 * each of those zooms keeps one point per z5 tile that has a closure in it.
 */
export function closureDayMarks(places: Iterable<[number, number]>, day: string): object[] {
  const byTile = new Map<string, [number, number]>();
  for (const at of places) {
    const [lon, lat] = at;
    const x = Math.floor(((lon + 180) / 360) * 32);
    const y = Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 32);
    const tile = `${x}/${y}`;
    if (!byTile.has(tile)) byTile.set(tile, at);
  }
  return [...byTile.values()].map((coordinates) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates },
    properties: { day },
  }));
}

/** City centres used by both the geographic labels and station-name matching. */
export interface CityLabelPlace {
  geometry: { coordinates: [number, number] };
  properties: { name: string; place: 'city' | 'town'; population: number };
}

const normalise = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('de')
    .replace(/\s+/g, ' ')
    .trim();

/** Common geographic qualifiers may be present on either the place or station. */
function nameKeys(name: string): string[] {
  const base = name.replace(/\s+(?:hbf|hauptbahnhof|bahnhof|bf)\b.*$/i, '').trim();
  const main = base.replace(/\s*\(main\)/gi, ' am Main');
  const unqualified = base
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+(?:am|an der|im)\s+.*$/i, '')
    .replace(/\s*\/.*$/, '');
  return [...new Set([base, main, unqualified].map(normalise).filter(Boolean))];
}

/** Index once: checking every station against every place is needlessly quadratic. */
export function cityLabelMatcher(places: readonly CityLabelPlace[]) {
  const byName = new Map<string, CityLabelPlace[]>();
  for (const place of places) {
    for (const key of nameKeys(place.properties.name)) {
      const matches = byName.get(key) ?? [];
      matches.push(place);
      byName.set(key, matches);
    }
  }
  return (name: string, coord: [number, number]): CityLabelPlace | undefined => {
    const keys = nameKeys(name);
    const candidates = keys.flatMap((key) => byName.get(key) ?? []);
    return candidates
      .map((place) => {
        const [lon, lat] = place.geometry.coordinates;
        const rad = Math.PI / 180;
        const dlat = (lat - coord[1]) * rad;
        const dlon = (lon - coord[0]) * rad;
        const a =
          Math.sin(dlat / 2) ** 2 +
          Math.cos(lat * rad) * Math.cos(coord[1] * rad) * Math.sin(dlon / 2) ** 2;
        return { place, distance: 12742 * Math.asin(Math.min(1, Math.sqrt(a))) };
      })
      .filter(({ distance }) => distance <= 8)
      .sort((a, b) => a.distance - b.distance)[0]?.place;
  };
}

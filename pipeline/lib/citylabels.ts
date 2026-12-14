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

/** Index once: checking every station against every place is needlessly quadratic. */
export function cityLabelMatcher(places: readonly CityLabelPlace[]) {
  const byName = new Map<string, CityLabelPlace[]>();
  for (const place of places) {
    const key = normalise(place.properties.name);
    const matches = byName.get(key) ?? [];
    matches.push(place);
    byName.set(key, matches);
  }
  return (name: string, coord: [number, number]): CityLabelPlace | undefined => {
    const withoutSuffix = name.replace(/\s+(?:hbf|hauptbahnhof|bahnhof|bf)\.?$/i, '').trim();
    const keys = [
      withoutSuffix.replace(/\s*\([^)]*\)/g, ''),
      withoutSuffix.replace(/\s*\((main)\)/gi, ' am $1').replace(/\s*\([^)]*\)/g, ''),
    ].map(normalise);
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

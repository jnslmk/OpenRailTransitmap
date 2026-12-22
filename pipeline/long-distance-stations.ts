/**
 * Where each station in the long-distance delay record is, written to
 * data/long-distance-stations.json.
 *
 * The journey planner gets its stop names from Transitous, which merges feeds
 * that spell one station many ways ("Freiburg Hauptbahnhof", "Freiburg (Brsg)
 * Hbf", "Mannheim, Hauptbahnhof"), so it joins a leg to the record by position
 * (src/journey-reliability.ts). The record itself has names only; positions come
 * from the station index of this map (OSM).
 *
 * Run `npm run build:long-distance-stations` after `npm run build:punctuality`
 * and commit the file it writes. It reads public/stations-search.json when
 * `npm run build:data` has made one, and the published copy otherwise.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  compareStations,
  decodeStationSearch,
  STATION_SEARCH_FILE,
  type StationIndexEntry,
  type StationSearchFile,
} from '../shared/station-index.ts';
import { politeFetch, punctualityName } from './punctuality.ts';

const OUT_PATH = 'data/long-distance-stations.json';
const PUBLISHED = `https://jnslmk.github.io/OpenRailTransitmap/${STATION_SEARCH_FILE}`;

/** DB's spelling -> the station index's, where the two differ. */
const INDEX_NAMES: Record<string, string> = {
  'Berlin Ostkreuz': 'Ostkreuz',
  'Bondorf (b Herrenberg)': 'Bondorf',
  'Celle Pbf': 'Celle',
  'Eutingen im Gäu': 'Eutingen',
  Flensburg: 'Flensburg / Flensborg',
  'Flughafen Leipzig/Halle': 'Leipzig/Halle Flughafen',
  'Frankfurt (Main) Flughafen Regionalbahnhof': 'Frankfurt am Main Flughafen Regionalbahnhof',
  'Heide (Holst)': 'Heide (Holstein)',
  Hoyerswerda: 'Hoyerswerda - Wojerecy',
  'Leer (Ostfriesl)': 'Leer (Ostfriesland)',
  'Lübben (Spreewald)': 'Lübben (Spreewald) / Lubin (Błota)',
  'Lübbenau (Spreewald)': 'Lübbenau (Spreewald) / Lubnjow (Błota)',
  'Neustadt (Weinstr) Hbf': 'Neustadt (Weinstraße) Hauptbahnhof',
  Niesky: 'Niesky / Niska',
  'Papenburg (Ems)': 'Papenburg',
  'Weilheim (Oberbay)': 'Weilheim (Oberbayern)',
};

/** Stations the index does not list, `[lon, lat]` from the DELFI timetable. */
const NOT_IN_INDEX: Record<string, [number, number]> = {
  'Oberndorf (Neckar)': [8.57551, 48.2956],
  'Sulz (Neckar)': [8.63674, 48.3664],
};

/** Positions of `names`; a name the index cannot place is left out. */
export function locateStations(
  names: Iterable<string>,
  index: readonly StationIndexEntry[],
): Record<string, [number, number]> {
  const byName = new Map<string, StationIndexEntry[]>();
  for (const station of [...index].sort(compareStations)) {
    const key = punctualityName(station.name);
    const list = byName.get(key);
    if (list) list.push(station);
    else byName.set(key, [station]);
  }
  const out: Record<string, [number, number]> = {};
  for (const name of [...names].sort((a, b) => a.localeCompare(b, 'de'))) {
    if (Object.hasOwn(NOT_IN_INDEX, name)) {
      out[name] = NOT_IN_INDEX[name];
      continue;
    }
    const [best, ...rest] = byName.get(punctualityName(INDEX_NAMES[name] ?? name)) ?? [];
    if (!best) continue;
    // Two equally important stations of one name in different places: which one
    // the record means cannot be told.
    const ambiguous = rest.some(
      (s) =>
        s.rank === best.rank &&
        Math.hypot((s.at[0] - best.at[0]) * 71, (s.at[1] - best.at[1]) * 111) > 1,
    );
    if (!ambiguous) out[name] = best.at;
  }
  return out;
}

async function main(): Promise<void> {
  const local = `public/${STATION_SEARCH_FILE}`;
  const search = (
    existsSync(local)
      ? JSON.parse(readFileSync(local, 'utf8'))
      : await (await politeFetch(PUBLISHED)).json()
  ) as StationSearchFile;
  const punctuality = JSON.parse(readFileSync('data/punctuality.json', 'utf8')) as {
    lines: Record<string, { stations: Record<string, unknown> }>;
  };
  const names = new Set(
    Object.entries(punctuality.lines)
      .filter(([id]) => id.startsWith('longdistance|'))
      .flatMap(([, line]) => Object.keys(line.stations)),
  );
  const found = locateStations(names, decodeStationSearch(search));
  const missing = [...names].filter((name) => !Object.hasOwn(found, name));
  const rows = Object.entries(found).map(
    ([name, at]) => `  ${JSON.stringify(name)}: ${JSON.stringify(at)}`,
  );
  writeFileSync(OUT_PATH, `{\n${rows.join(',\n')}\n}\n`);
  console.log(`${OUT_PATH}: ${rows.length} of ${names.size} stations`);
  if (missing.length) console.warn(`not placed: ${missing.join('; ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

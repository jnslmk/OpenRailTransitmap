/**
 * The nationwide station index, in the two files the app reads it from.
 *
 * Station search has to wait for it, so what a result row shows (names, ranks,
 * places, lines) is one file and what only opening a station or matching a
 * service needs (OSM id, stop id, UIC number) is another. Both are columns over
 * the same rows, in an order that puts neighbouring stations together: their
 * names, places and line sets then repeat from row to row and compress to about
 * half of what one object per station did.
 */

export interface StationIndexEntry {
  id: string;
  name: string;
  at: [number, number];
  lines: string[];
  uicRef: string;
  stopId: string;
  rank: number;
}

export interface StationSearchFile {
  /** Names the rows both files describe, so files of two builds are not joined. */
  key: string;
  names: string;
  ranks: number[];
  /** Longitude and latitude in 1e-5 degrees, each as the step from the row above. */
  x: number[];
  y: number[];
  lines: string[];
  /** Line sets as indices into `lines`; many stations share one. */
  sets: number[][];
  set: number[];
}

export interface StationDetailsFile {
  key: string;
  ids: string;
  stopIds: string;
  uicRefs: string;
}

export const STATION_SEARCH_FILE = 'stations-search.json';
export const STATION_DETAILS_FILE = 'stations-details.json';

const SCALE = 1e5;

/** Position along a space-filling curve, so that rows near in the file are near on the ground. */
function cell([lon, lat]: [number, number]): number {
  const x = Math.floor((lon + 180) * 1000);
  const y = Math.floor((lat + 90) * 1000);
  let key = 0;
  for (let bit = 18; bit >= 0; bit--) key = key * 4 + ((x >> bit) & 1) * 2 + ((y >> bit) & 1);
  return key;
}

function fnv1a(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The order the app reads the whole index in: most important first. */
export function compareStations(a: StationIndexEntry, b: StationIndexEntry): number {
  return a.rank - b.rank || b.lines.length - a.lines.length || a.id.localeCompare(b.id);
}

export function encodeStations(stations: StationIndexEntry[]): {
  search: StationSearchFile;
  details: StationDetailsFile;
} {
  const rows = [...stations].sort((a, b) => cell(a.at) - cell(b.at) || compareStations(a, b));
  const lines = new Map<string, number>();
  const sets = new Map<string, number>();
  const setList: number[][] = [];
  const set = rows.map((station) => {
    const indices = station.lines.map((id) => {
      let index = lines.get(id);
      if (index === undefined) lines.set(id, (index = lines.size));
      return index;
    });
    const key = indices.join();
    let ref = sets.get(key);
    if (ref === undefined) {
      sets.set(key, (ref = setList.length));
      setList.push(indices);
    }
    return ref;
  });
  const steps = (axis: 0 | 1) => {
    let previous = 0;
    return rows.map(({ at }) => {
      const value = Math.round(at[axis] * SCALE);
      const step = value - previous;
      previous = value;
      return step;
    });
  };
  // Newlines separate the rows of a column.
  const column = (read: (station: StationIndexEntry) => string) =>
    rows.map((station) => read(station).replaceAll('\n', ' ')).join('\n');
  const ids = column((station) => station.id);
  const names = column((station) => station.name);
  const key = fnv1a(`${ids}\n${names}`);
  return {
    search: {
      key,
      names,
      ranks: rows.map((station) => station.rank),
      x: steps(0),
      y: steps(1),
      lines: [...lines.keys()],
      sets: setList,
      set,
    },
    details: {
      key,
      ids,
      stopIds: column((station) => station.stopId),
      uicRefs: column((station) => station.uicRef),
    },
  };
}

/** The rows as far as the first file knows them: ids and stop ids are empty. */
export function decodeStationSearch(file: StationSearchFile): StationIndexEntry[] {
  if (!file.ranks.length) return [];
  const names = file.names.split('\n');
  const sets = file.sets.map((indices) => indices.map((i) => file.lines[i]));
  let x = 0;
  let y = 0;
  return file.ranks.map((rank, row) => {
    x += file.x[row];
    y += file.y[row];
    return {
      id: '',
      name: names[row],
      at: [x / SCALE, y / SCALE],
      lines: sets[file.set[row]],
      uicRef: '',
      stopId: '',
      rank,
    };
  });
}

/**
 * Complete `rows`, as `decodeStationSearch` returned them, with their ids.
 * Returns them unchanged in place (`rows[i]` stays row `i`); sort a copy with
 * `compareStations` for the order of the whole index. Undefined when the two
 * files are not of one build.
 */
export function joinStationDetails(
  search: StationSearchFile,
  rows: StationIndexEntry[],
  details: StationDetailsFile,
): StationIndexEntry[] | undefined {
  if (details.key !== search.key) return;
  if (!rows.length) return [];
  const ids = details.ids.split('\n');
  const stopIds = details.stopIds.split('\n');
  const uicRefs = details.uicRefs.split('\n');
  return rows.map((row, i) => ({ ...row, id: ids[i], stopId: stopIds[i], uicRef: uicRefs[i] }));
}

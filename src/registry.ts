import type { Mode } from '../shared/lnvg.ts';
import type { Place } from './routing.ts';

export interface LineRecord {
  id: string;
  ref: string;
  name: string;
  mode: Mode;
  colour: string;
  colourSource: string;
  operator: string;
  network: string;
  stops: number;
  ways: number;
}
export interface Registry {
  region: string;
  regionName: string;
  counts: { lines: number; stations: number; byMode: Record<string, number> };
  colourCoverage: { osmTagged: number; total: number };
  lines: LineRecord[];
}

/**
 * A station as both the map's hit test and the search can describe it: what it
 * is called, how to write a link to it, where it is, and the lines that call.
 * Built in main.ts from the tiles, rendered here, so the inspector never has to
 * look a line up in the registry itself.
 */
export interface StationRecord {
  id: string;
  name: string;
  uicRef: string;
  stopId: string;
  at: [number, number];
  lines: LineRecord[];
  /** A search result made before the station ids arrived; it cannot be opened as it is. */
  partial?: boolean;
}

export function stationToPlace(st: StationRecord): Place {
  return {
    name: st.name,
    lat: st.at[1],
    lon: st.at[0],
    stopId: st.stopId || null,
    area: '',
    kind: st.stopId ? 'STOP' : 'PLACE',
  };
}

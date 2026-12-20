import { MODE_SPECS, STOP_TIER_BY_RANK, normaliseColour, type Mode } from '../shared/lnvg.ts';
import { approxMetres } from './itinerary.ts';
import { refKey } from './search.ts';
import type { TrainMode, TrainPosition } from './train-positions.ts';

interface MapLine {
  id: string;
  ref: string;
  mode: Mode;
  colour: string;
}

interface MapStop {
  stopId: string;
  at: [number, number];
  lines: string[];
  rank?: number;
}

type FeedStop = TrainPosition['fromStop'];
export interface TrainBadge {
  ref: string;
  colour: string;
  lineId?: string;
  minZoom: number;
}

const DEFAULT_STOP_RANK: Record<TrainMode, number> = {
  longdistance: 0,
  regional: 2,
  suburban: 2,
  tram: 3,
};

const STATION_RADIUS_M = 250;
export const NEUTRAL_TRAIN_COLOUR = '#334155';
const stopKey = (id: string | undefined) => id?.replace(/_G$/, '') ?? '';
const shortRef = (label: string) => label.replace(/\s*\([^()]+\)\s*$/, '').trim();

export function trainBadgeLookup(lines: MapLine[], stations: MapStop[]) {
  const linesByStopId = new Map<string, Set<string>>();
  const stopsByLine = new Map<string, MapStop[]>();
  for (const station of stations) {
    const key = stopKey(station.stopId);
    const exact = key ? (linesByStopId.get(key) ?? new Set<string>()) : undefined;
    if (exact) linesByStopId.set(key, exact);
    for (const id of station.lines) {
      exact?.add(id);
      const stops = stopsByLine.get(id);
      if (stops) stops.push(station);
      else stopsByLine.set(id, [station]);
    }
  }
  const linesByRef = new Map<string, MapLine[]>();
  const stopZoomByLine = new Map<string, number>();
  for (const line of lines) {
    const stops = stopsByLine.get(line.id);
    if (!line.ref || !stops) continue;
    // A major interchange alone shouldn't bring in vehicles for a line whose
    // ordinary stops are still hidden. Use the last stop tier for the line.
    const tiers = stops.map(({ rank }) =>
      rank === undefined ? undefined : STOP_TIER_BY_RANK[rank],
    );
    if (tiers.every((tier) => tier !== undefined)) {
      stopZoomByLine.set(
        line.id,
        Math.max(MODE_SPECS[line.mode].minzoom, ...tiers.map((t) => t.mark)),
      );
    }
    const key = `${line.mode}:${refKey(line.ref)}`;
    const group = linesByRef.get(key);
    if (group) group.push(line);
    else linesByRef.set(key, [line]);
  }

  function serves(id: string, { stopId, at }: FeedStop): boolean {
    const exact = linesByStopId.get(stopKey(stopId));
    if (exact) return exact.has(id);
    return (
      !!at && stopsByLine.get(id)!.some((stop) => approxMetres(stop.at, at) <= STATION_RADIUS_M)
    );
  }

  return function badgeFor(train: TrainPosition): TrainBadge {
    const ref = shortRef(train.label);
    // ICE/IC display names are usually train numbers. Even a numeric collision
    // with a published ICE/IC line is insufficient evidence of that line.
    const candidates = /^(?:ICE|IC|EC|RJX?|TGV|NJ|EN)\s*\d/i.test(ref)
      ? []
      : (linesByRef.get(`${train.mode}:${refKey(ref)}`) ?? []);
    const matches = candidates.filter(
      (line) => serves(line.id, train.fromStop) && serves(line.id, train.toStop),
    );
    const line = matches.length === 1 ? matches[0] : undefined;
    return {
      ref: line?.ref ?? ref,
      colour: normaliseColour(line?.colour) ?? NEUTRAL_TRAIN_COLOUR,
      minZoom:
        (line && stopZoomByLine.get(line.id)) ??
        STOP_TIER_BY_RANK[DEFAULT_STOP_RANK[train.mode]].mark,
      ...(line ? { lineId: line.id } : {}),
    };
  };
}

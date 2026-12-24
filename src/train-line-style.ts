import { MODE_SPECS, STOP_TIER_BY_RANK, normaliseColour, type Mode } from '../shared/lnvg.ts';
import { approxMetres } from './itinerary.ts';
import { refKey } from './search.ts';
import type { TrainMode, TrainPosition } from './train-positions.ts';

interface MapLine {
  id: string;
  ref: string;
  mode: Mode;
  colour: string;
  operator?: string;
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
  operator?: string;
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
const intercityProduct = (ref: string) =>
  /^(ICE|ECE|IC|EC|RJX?|TGV|NJ|EN)(?=\s*\d|$)/i.exec(ref)?.[1].toUpperCase();

/** Too few vehicles say nothing about an operator's live data. */
const SILENT_MIN = 3;

/** What to say when some or all of the dots are only the timetable. */
export function estimateNote(shown: { realTime: boolean; operator?: string }[]): string {
  if (shown.every((train) => !train.realTime))
    return 'No live data here. Dots are timetable estimates.';
  const operators = new Map<string, { n: number; live: boolean }>();
  for (const { operator, realTime } of shown) {
    if (!operator) continue;
    const seen = operators.get(operator) ?? { n: 0, live: false };
    operators.set(operator, { n: seen.n + 1, live: seen.live || realTime });
  }
  const silent = [...operators]
    .filter(([, { n, live }]) => n >= SILENT_MIN && !live)
    .map(([name]) => name);
  if (!silent.length) return 'Hollow dots use timetable estimates.';
  // OSM lists several operators of one line with semicolons.
  const names =
    silent
      .slice(0, 2)
      .map((name) => name.split(';').join(' / '))
      .join(', ') + (silent.length > 2 ? ' and others' : '');
  return `No live data for ${names} here. Hollow dots are timetable estimates.`;
}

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
  const intercityByProduct = new Map<string, MapLine[]>();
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
    const product = line.mode === 'longdistance' ? intercityProduct(line.ref) : undefined;
    if (product && refKey(line.ref) !== refKey(product)) {
      const group = intercityByProduct.get(product);
      if (group) group.push(line);
      else intercityByProduct.set(product, [line]);
    }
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
    const matchesStops = (line: MapLine) =>
      serves(line.id, train.fromStop) && serves(line.id, train.toStop);
    const forRef = (candidate: string) => linesByRef.get(`${train.mode}:${refKey(candidate)}`);
    const product = train.mode === 'longdistance' ? intercityProduct(ref) : undefined;
    const route = train.routeShortName?.trim();
    // ICE/IC-style display numbers identify runs. If the feed provides no
    // usable line reference, look for a unique line of the product serving both stops.
    const named =
      route && (!product || refKey(route) !== refKey(product)) ? forRef(route) : undefined;
    const candidates = (
      named ??
      (product
        ? intercityByProduct.get(product)
        : forRef(ref.replace(/^FlixTrain\s+(?=FLX\s*\d)/i, ''))) ??
      []
    ).filter(matchesStops);
    const line = candidates.length === 1 ? candidates[0] : undefined;
    return {
      ref: line?.ref ?? ref,
      colour: normaliseColour(line?.colour) ?? NEUTRAL_TRAIN_COLOUR,
      minZoom:
        (line && stopZoomByLine.get(line.id)) ??
        STOP_TIER_BY_RANK[DEFAULT_STOP_RANK[train.mode]].mark,
      ...(line ? { lineId: line.id } : {}),
      ...(line?.operator ? { operator: line.operator } : {}),
    };
  };
}

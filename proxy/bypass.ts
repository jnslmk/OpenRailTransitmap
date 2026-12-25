/**
 * Rail bypass computation for disrupted sections on the loaded OSM rail graph.
 *
 * Given a disrupted section (from -> to) and its direct track path, routes a
 * shortest alternative path on the same RailGraph with the disrupted ways and
 * parallel-track corridor blocked, then picks up to three well-spaced
 * intermediate stations along the bypass as `via` suggestions.
 */
import {
  metres,
  routeBetween,
  type Coord,
  type RailGraph,
  type RoutedPath,
} from '../pipeline/lib/railpath.ts';
import type { BypassStation, DisruptionBypass } from '../shared/disruptions.ts';

export interface BypassCatalog {
  points: Record<string, Coord>;
  names?: Record<string, string>;
}

const round1 = (km: number) => Math.round(km * 10) / 10;
const roundCoord = ([lon, lat]: Coord): Coord => [Number(lon.toFixed(5)), Number(lat.toFixed(5))];

interface CandidateStation extends BypassStation {
  alongM: number;
  category: number;
}

function cumulativeDistances(coords: readonly Coord[]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    out.push(out[i - 1] + metres(coords[i - 1], coords[i]));
  }
  return out;
}

/**
 * Sample interior points along a disrupted path, staying clear of both ends so
 * a bypass can still leave `from` and enter `to` on a different branch.
 */
function corridorInterior(
  coords: readonly Coord[],
  from: Coord,
  to: Coord,
  totalM: number,
): Coord[] {
  const endBuffer = Math.min(500, totalM * 0.2);
  const interior: Coord[] = [];
  let lastKept: Coord | null = null;
  for (const c of coords) {
    if (metres(c, from) <= endBuffer || metres(c, to) <= endBuffer) continue;
    if (!lastKept || metres(c, lastKept) >= 200) {
      interior.push(c);
      lastKept = c;
    }
  }
  if (!interior.length && coords.length >= 2) {
    interior.push(coords[coords.length >> 1]);
  }
  return interior;
}

function boundingBox(coords: readonly Coord[], padDeg = 0.01) {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return {
    minLon: minLon - padDeg,
    maxLon: maxLon + padDeg,
    minLat: minLat - padDeg,
    maxLat: maxLat + padDeg,
  };
}

/** Find named stations along the bypass polyline, ordered from start to end. */
function findViaStations(
  detour: RoutedPath,
  directInterior: readonly Coord[],
  from: Coord,
  to: Coord,
  directM: number,
  catalog: BypassCatalog,
): BypassStation[] {
  const bbox = boundingBox(detour.coords, 0.01);
  const cumDist = cumulativeDistances(detour.coords);
  const endClearance = Math.min(2000, Math.max(400, directM * 0.25));
  const candidates: CandidateStation[] = [];

  for (const [ril100, at] of Object.entries(catalog.points)) {
    if (at[0] < bbox.minLon || at[0] > bbox.maxLon || at[1] < bbox.minLat || at[1] > bbox.maxLat) {
      continue;
    }
    if (metres(at, from) < endClearance || metres(at, to) < endClearance) continue;

    // Skip stations sitting right on the disrupted corridor itself.
    if (directInterior.some((p) => metres(at, p) < 800)) continue;

    // Nearest vertex on the detour path.
    let bestD = Infinity;
    let bestIdx = -1;
    for (let i = 0; i < detour.coords.length; i++) {
      const d = metres(at, detour.coords[i]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestD > 400) continue;

    const name = catalog.names?.[ril100] || '';
    // Only suggest operating points with a readable station name (or RIL100 if
    // the catalog carries no names at all, e.g. in minimal unit-test networks).
    const hasAnyNames = Boolean(catalog.names && Object.keys(catalog.names).length);
    if (!name && hasAnyNames) continue;

    candidates.push({
      ril100,
      name: name || ril100,
      at: roundCoord(at),
      alongM: cumDist[bestIdx],
      category: 7,
    });
  }

  if (!candidates.length) return [];

  // Deduplicate closely spaced operating points (e.g. station + junction at the
  // same town), keeping the more important station (lower DB category).
  candidates.sort((a, b) => a.alongM - b.alongM);
  const deduped: CandidateStation[] = [];
  for (const c of candidates) {
    const prev = deduped.at(-1);
    if (prev && c.alongM - prev.alongM < 1500) {
      if (c.category < prev.category) deduped[deduped.length - 1] = c;
    } else {
      deduped.push(c);
    }
  }

  const pickBest = (slice: CandidateStation[], targetM: number): CandidateStation | null => {
    if (!slice.length) return null;
    return slice.reduce((best, cur) => {
      if (cur.category !== best.category) return cur.category < best.category ? cur : best;
      return Math.abs(cur.alongM - targetM) < Math.abs(best.alongM - targetM) ? cur : best;
    });
  };

  let chosen: CandidateStation[];
  if (deduped.length <= 3) {
    chosen = deduped;
  } else {
    const total = detour.metres;
    const thirds: CandidateStation[][] = [[], [], []];
    for (const c of deduped) {
      const idx = Math.min(2, Math.floor((c.alongM / total) * 3));
      thirds[idx].push(c);
    }
    const picked = [
      pickBest(thirds[0], total / 6),
      pickBest(thirds[1], total / 2),
      pickBest(thirds[2], (5 * total) / 6),
    ].filter((c): c is CandidateStation => c !== null);
    chosen = picked.length ? picked : [pickBest(deduped, total / 2)!];
  }

  return chosen.map(({ ril100, name, eva, at }) => ({
    ril100,
    name,
    ...(eva ? { eva } : {}),
    at,
  }));
}

/**
 * Compute an alternative rail path avoiding `directPath` and its parallel-track
 * corridor, returning suggested `via` stations along the bypass (or null if no
 * reasonable rail bypass exists).
 */
export function computeBypass(
  graph: RailGraph,
  from: Coord,
  to: Coord,
  directPath: RoutedPath,
  fromName: string,
  toName: string,
  catalog: BypassCatalog,
): DisruptionBypass | null {
  const avoidWays = new Set(directPath.wayIds);
  const interior = corridorInterior(directPath.coords, from, to, directPath.metres);
  const endBuffer = Math.min(400, directPath.metres * 0.2);

  const avoidEdge = (mid: Coord) => {
    if (metres(mid, from) <= endBuffer || metres(mid, to) <= endBuffer) return false;
    return interior.some((p) => metres(mid, p) < 250);
  };

  const detour = routeBetween(graph, from, to, {
    avoidWays,
    avoidEdge,
    detourFactor: 6,
    detourFloorM: 30_000,
  });
  if (!detour) return null;
  if (detour.metres > Math.max(250_000, directPath.metres * 6)) return null;

  const via = findViaStations(detour, interior, from, to, directPath.metres, catalog);
  if (!via.length) return null;

  return {
    from: fromName,
    to: toName,
    directKm: round1(directPath.metres / 1000),
    detourKm: round1(detour.metres / 1000),
    via,
  };
}

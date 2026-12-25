/**
 * Publish the track and operating points the disruption proxy routes on
 * (shared/disruption-network.ts), from the same extract the map is built from.
 */
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  NETWORK_FILE,
  operatingPointKey,
  packWay,
  type PackedNetwork,
} from '../shared/disruption-network.ts';
import { metres, type Coord, type RailWay } from './lib/railpath.ts';

const EXTRACT = `${process.env.WORK_DIR ?? '.work'}/extract`;
/** How far a dropped vertex may sit from the line that replaces it. */
const TOLERANCE_M = 3;

/**
 * Which node stands for a code when several carry it: the station or junction
 * itself before a stop position on one of its tracks.
 */
const POINT_KINDS = [
  'station',
  'halt',
  'junction',
  'service_station',
  'yard',
  'crossover',
  'site',
  'stop',
];

export interface PointFeature {
  geometry: { coordinates: Coord };
  properties: Record<string, string>;
}

/**
 * City operators number their stops too: `HB` is Bremen Hbf to DB and the
 * U-Bahn at Nürnberg Hbf to VAG. S-Bahn stations are often `light_rail`, so
 * that says nothing.
 */
const isCityStop = (tags: Record<string, string>) =>
  (tags.station === 'subway' || tags.subway === 'yes' || tags.tram === 'yes') &&
  tags.train !== 'yes' &&
  tags.light_rail !== 'yes';

export function operatingPoints(features: Iterable<PointFeature>): Record<string, Coord> {
  return operatingPointData(features).points;
}

export function operatingPointData(features: Iterable<PointFeature>): {
  points: Record<string, Coord>;
  names: Record<string, string>;
} {
  const best = new Map<string, { rank: number; at: Coord; name?: string }>();
  for (const { geometry, properties } of features) {
    if (isCityStop(properties)) continue;
    const rank = POINT_KINDS.indexOf(properties.railway);
    const order = rank < 0 ? POINT_KINDS.length : rank;
    const name = properties.name?.trim() || undefined;
    for (const code of (properties['railway:ref'] ?? '').split(';')) {
      const key = operatingPointKey(code);
      if (!key) continue;
      const cur = best.get(key);
      if (order < (cur?.rank ?? Infinity)) {
        best.set(key, { rank: order, at: geometry.coordinates, name: name ?? cur?.name });
      } else if (cur && !cur.name && name) {
        cur.name = name;
      }
    }
  }
  const points: Record<string, Coord> = {};
  const names: Record<string, string> = {};
  for (const [key, entry] of best) {
    points[key] = entry.at;
    if (entry.name) names[key] = entry.name;
  }
  return { points, names };
}

/** Distance from `p` to the segment `a`-`b`, in metres. */
function offLine(p: Coord, a: Coord, b: Coord): number {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const dx = (b[0] - a[0]) * k;
  const dy = b[1] - a[1];
  const along = ((p[0] - a[0]) * k * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.max(0, Math.min(1, along));
  return metres(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

/**
 * Douglas-Peucker over each way, keeping every vertex another way ends on: the
 * router splits ways there, and dropping one would cut a junction.
 */
export function simplify(ways: RailWay[], toleranceM = TOLERANCE_M): RailWay[] {
  const key = (c: Coord) => `${Math.round(c[0] * 1e6)},${Math.round(c[1] * 1e6)}`;
  const ends = new Set<string>();
  for (const { coords } of ways) {
    ends.add(key(coords[0]));
    ends.add(key(coords[coords.length - 1]));
  }

  return ways.map((way) => {
    const { coords } = way;
    const keep = coords.map((c, i) => i === 0 || i === coords.length - 1 || ends.has(key(c)));
    const stack: [number, number][] = [];
    let from = 0;
    for (let i = 1; i < coords.length; i++) {
      if (!keep[i]) continue;
      stack.push([from, i]);
      from = i;
    }
    while (stack.length) {
      const [a, b] = stack.pop()!;
      let worst = 0;
      let at = 0;
      for (let i = a + 1; i < b; i++) {
        const d = offLine(coords[i], coords[a], coords[b]);
        if (d > worst) {
          worst = d;
          at = i;
        }
      }
      if (worst > toleranceM) {
        keep[at] = true;
        stack.push([a, at], [at, b]);
      }
    }
    return { ...way, coords: coords.filter((_, i) => keep[i]) };
  });
}

interface ExtractFeature {
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, string>;
}

async function* features(name: string): AsyncGenerator<ExtractFeature> {
  const lines = createInterface({
    input: createReadStream(`${EXTRACT}/${name}.geojsonseq`),
    crlfDelay: Infinity,
  });
  for await (const raw of lines) {
    // geojsonseq record separator
    const text = (raw.startsWith('\x1e') ? raw.slice(1) : raw).trim();
    if (text) yield JSON.parse(text) as ExtractFeature;
  }
}

async function main(): Promise<void> {
  if (!existsSync(`${EXTRACT}/operating-points.geojsonseq`)) {
    console.log('==> no operating points in the extract - skipping the disruption network');
    return;
  }

  const points: PointFeature[] = [];
  for await (const f of features('operating-points')) points.push(f as PointFeature);

  const ways: RailWay[] = [];
  for await (const f of features('rail-ways')) {
    // DB InfraGO's disruptions are on heavy rail only, as its closures are.
    if (f.geometry?.type !== 'LineString' || f.properties?.railway !== 'rail') continue;
    const coords = f.geometry.coordinates as Coord[];
    const { ref, service } = f.properties;
    ways.push({ id: String(ways.length), coords, ref, service });
  }

  const { points: pointCoords, names } = operatingPointData(points);
  const network: PackedNetwork = {
    version: 1,
    points: pointCoords,
    names,
    ways: simplify(ways).map(packWay),
  };
  const body = gzipSync(JSON.stringify(network));
  mkdirSync('public', { recursive: true });
  writeFileSync(`public/${NETWORK_FILE}`, body);
  console.log(
    `==> disruption network: ${ways.length} ways, ${Object.keys(network.points).length} ` +
      `operating points, ${(body.length / 1e6).toFixed(1)} MB`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

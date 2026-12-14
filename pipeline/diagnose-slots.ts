/**
 * Diagnose emitted high-zoom route geometry: npx tsx pipeline/diagnose-slots.ts routes.geojsonl
 *
 * Endpoint matching is rounded to seven decimals. Degree counts distinct adjacent
 * route vertices, not the original OSM graph. Trimmed tapers hide their original
 * junctions, so flip and degree counts are lower bounds and large-taper degree
 * is often zero. Fragments are components of emitted route and taper endpoints;
 * they are not components of the original untrimmed railway graph.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

type Point = [number, number];
type Feature = {
  geometry: { type: string; coordinates: Point[] | Point[][] };
  properties: {
    line: string;
    offset: number;
    taper?: number;
    taperFallback?: number;
    offsetUp?: number;
    offsetDown?: number;
  };
};
type End = { line: string; offset: number; start: boolean; edge: string };
type Location = { lon: number; lat: number; degree: number; magnitude: number; line: string };
const key = (p: Point) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;

export function diagnose(features: Iterable<Feature>) {
  const nodes = new Map<string, End[]>();
  const edges = new Map<string, Set<string>>();
  const lineEdges = new Map<string, [string, string][]>();
  const large: Location[] = [];
  for (const f of features) {
    const p = f.properties;
    if (p.taperFallback) continue;
    const paths =
      f.geometry.type === 'LineString'
        ? [f.geometry.coordinates as Point[]]
        : (f.geometry.coordinates as Point[][]);
    for (const path of paths) {
      if (path.length < 2) continue;
      const a = key(path[0]),
        b = key(path[path.length - 1]);
      const parts = lineEdges.get(p.line) ?? [];
      parts.push([a, b]);
      lineEdges.set(p.line, parts);
      if (p.taper) {
        const magnitude = Math.abs((p.offsetUp ?? 0) - (p.offsetDown ?? 0));
        if (magnitude >= 4)
          large.push({ lon: path[0][0], lat: path[0][1], degree: 0, magnitude, line: p.line });
        continue;
      }
      for (const [at, next, start] of [
        [path[0], path[1], true],
        [path[path.length - 1], path[path.length - 2], false],
      ] as const) {
        const node = key(at),
          neighbour = key(next);
        const neighbours = edges.get(node) ?? new Set<string>();
        neighbours.add(neighbour);
        edges.set(node, neighbours);
        const ends = nodes.get(node) ?? [];
        ends.push({ line: p.line, offset: p.offset, start, edge: neighbour });
        nodes.set(node, ends);
      }
    }
  }
  const jumps: Location[] = [];
  const flips: Location[] = [];
  for (const [node, ends] of nodes) {
    const [lon, lat] = node.split(',').map(Number);
    const degree = edges.get(node)!.size;
    const byLine = new Map<string, End[]>();
    for (const e of ends) {
      const list = byLine.get(e.line) ?? [];
      list.push(e);
      byLine.set(e.line, list);
    }
    for (const [line, list] of byLine)
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i],
            b = list[j];
          if (a.edge === b.edge) continue;
          const magnitude = Math.abs(a.offset - (a.start === b.start ? -b.offset : b.offset));
          if (magnitude > 1e-6) jumps.push({ lon, lat, degree, magnitude, line });
        }
    // Compare physical ordering on each pair of adjacent edges at this node.
    const byEdge = new Map<string, End[]>();
    for (const e of ends) {
      const list = byEdge.get(e.edge) ?? [];
      list.push(e);
      byEdge.set(e.edge, list);
    }
    const groups = [...byEdge.values()];
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const second = new Map(groups[j].map((e) => [e.line, e]));
        const common = groups[i].filter((e) => second.has(e.line));
        for (let x = 0; x < common.length; x++)
          for (let y = x + 1; y < common.length; y++) {
            const a = common[x],
              b = common[y],
              c = second.get(a.line)!,
              d = second.get(b.line)!;
            const delta1 = (a.start ? a.offset : -a.offset) - (b.start ? b.offset : -b.offset);
            const delta2 = (c.start ? c.offset : -c.offset) - (d.start ? d.offset : -d.offset);
            if (delta1 * delta2 > 0)
              flips.push({
                lon,
                lat,
                degree,
                magnitude: Math.min(Math.abs(delta1), Math.abs(delta2)),
                line: `${a.line} / ${b.line}`,
              });
          }
      }
  }
  const fragmentation: { line: string; components: number; pieces: number }[] = [];
  for (const [line, pairs] of lineEdges) {
    const parent = new Map<string, string>();
    const root = (k: string): string => {
      let p = k;
      while (parent.get(p) !== p) p = parent.get(p)!;
      return p;
    };
    for (const [a, b] of pairs) {
      if (!parent.has(a)) parent.set(a, a);
      if (!parent.has(b)) parent.set(b, b);
      parent.set(root(a), root(b));
    }
    fragmentation.push({
      line,
      components: new Set([...parent.keys()].map(root)).size,
      pieces: pairs.length,
    });
  }
  const top = (items: Location[]) =>
    items
      .sort(
        (a, b) =>
          b.magnitude - a.magnitude ||
          a.lat - b.lat ||
          a.lon - b.lon ||
          a.line.localeCompare(b.line),
      )
      .slice(0, 20);
  for (const item of large) item.degree = edges.get(key([item.lon, item.lat]))?.size ?? 0;
  const places = [
    ['Köln-Kalscheuren', 50.8828, 6.9133],
    ['Frankfurt Hbf S-Bahn', 50.107, 8.663],
    ['München Ostbahnhof', 48.1275, 11.605],
    ['Schwarzenbek/Büchen', 53.505, 10.525],
    ['Hannover Kröpcke', 52.3759, 9.7385],
  ] as const;
  const nearby = (items: Location[], lat: number, lon: number) =>
    items.filter(
      (v) =>
        Math.hypot(
          (v.lat - lat) * 111_000,
          (v.lon - lon) * 111_000 * Math.cos((lat * Math.PI) / 180),
        ) <= 1000,
    ).length;
  return {
    nearby: places.map(([place, lat, lon]) => ({
      place,
      jumps: nearby(jumps, lat, lon),
      flips: nearby(flips, lat, lon),
      largeTapers: nearby(large, lat, lon),
    })),
    jumps: { count: jumps.length, top: top(jumps) },
    flips: { count: flips.length, top: top(flips) },
    largeTapers: { count: large.length, top: top(large) },
    fragmentation: {
      lines: fragmentation.length,
      components: fragmentation.reduce((n, f) => n + f.components, 0),
      top: fragmentation
        .sort((a, b) => b.components - a.components || a.line.localeCompare(b.line))
        .slice(0, 20),
    },
  };
}

async function main(path: string) {
  const input = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  const features: Feature[] = [];
  for await (const line of input) if (line) features.push(JSON.parse(line) as Feature);
  console.log(JSON.stringify(diagnose(features), null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Expected routes.geojsonl path');
  await main(process.argv[2]);
}

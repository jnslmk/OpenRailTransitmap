/**
 * Inspect the opt-in pre-trim snapshot: npx tsx pipeline/diagnose-snapshot.ts snapshot.json
 *
 * Unselected branch pairs are candidates, not proven route continuations or
 * confirmed jumps. Degrees count chain ends, not distinct OSM edges. Near-pair
 * rejections are not recorded. Large tapers count accepted per-line curves,
 * including near bridges; distances use a local planar approximation.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { geometrySnapshot } from './geometry-snapshot.ts';

type Snapshot = ReturnType<typeof geometrySnapshot>;
type Hit = {
  lon: number;
  lat: number;
  magnitude: number;
  line: string;
  degree: number;
  reason: string;
};
const places = [
  ['Köln-Kalscheuren', 50.8828, 6.9133],
  ['Frankfurt Hbf S-Bahn', 50.107, 8.663],
  ['Mannheim Hbf', 49.4795, 8.468],
  ['München Ostbahnhof', 48.1275, 11.605],
  ['Schwarzenbek/Büchen', 53.505, 10.525],
  ['Hannover Kröpcke', 52.3759, 9.7385],
] as const;
const distance = (hit: Hit, lat: number, lon: number) =>
  Math.hypot((hit.lat - lat) * 111320, (hit.lon - lon) * 111320 * Math.cos((lat * Math.PI) / 180));

export function diagnoseSnapshot(snapshot: Snapshot) {
  const jumps: Hit[] = [];
  const large: Hit[] = [];
  const flips: Hit[] = [];
  const pairs = new Map<string, { hit: Hit; up: number; down: number }[]>();
  const counts: Record<string, number> = {};
  for (const d of snapshot.decisions ?? []) {
    counts[d.outcome] = (counts[d.outcome] ?? 0) + 1;
    const a = snapshot.segments[d.a.segIdx];
    const b = snapshot.segments[d.b.segIdx];
    const point = d.a.atStart ? a.chains[d.a.chainIdx][0] : a.chains[d.a.chainIdx].at(-1)!;
    const up = a.slots[d.lineId] * (d.a.atStart ? -1 : 1);
    const down = b.slots[d.lineId] * (d.b.atStart ? 1 : -1);
    const hit = {
      lon: point[0],
      lat: point[1],
      degree: d.degree,
      magnitude: Math.abs(down - up),
      line: d.lineId,
      reason: d.outcome,
    };
    if (d.kind === 'exact') {
      const aKey = `${d.a.segIdx}:${d.a.chainIdx}:${d.a.atStart}`;
      const bKey = `${d.b.segIdx}:${d.b.chainIdx}:${d.b.atStart}`;
      const key = [aKey, bKey].sort().join('|');
      const group = pairs.get(key) ?? [];
      group.push(aKey < bKey ? { hit, up, down } : { hit, up: -down, down: -up });
      pairs.set(key, group);
    }
    if (
      d.kind === 'exact' &&
      !['taper', 'zero-trim', 'same-slot'].includes(d.outcome) &&
      hit.magnitude > 1e-6
    )
      jumps.push(hit);
    if ((d.outcome === 'taper' || d.outcome === 'zero-trim') && hit.magnitude >= 4) large.push(hit);
  }
  for (const group of pairs.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i],
          b = group[j];
        if (a.hit.line === b.hit.line) continue;
        if ((a.up - b.up) * (a.down - b.down) < 0) {
          flips.push({
            ...a.hit,
            line: `${a.hit.line} / ${b.hit.line}`,
            magnitude: Math.min(Math.abs(a.up - b.up), Math.abs(a.down - b.down)),
            reason: `${a.hit.reason} / ${b.hit.reason}`,
          });
        }
      }
    }
  }
  const nearest = (hits: Hit[], lat: number, lon: number) => {
    let best: Hit | undefined;
    let metres = Infinity;
    for (const hit of hits) {
      const d = distance(hit, lat, lon);
      if (d < metres) {
        best = hit;
        metres = d;
      }
    }
    return best ? { ...best, distanceM: Math.round(metres) } : null;
  };
  return {
    counts,
    candidateSlotChanges: jumps.length,
    largeTapers: large.length,
    candidateOrderFlips: flips.length,
    places: places.map(([place, lat, lon]) => ({
      place,
      candidateSlotChange: nearest(jumps, lat, lon),
      largeTaper: nearest(large, lat, lon),
      candidateOrderFlip: nearest(flips, lat, lon),
    })),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Expected geometry snapshot path');
  console.log(
    JSON.stringify(
      diagnoseSnapshot(JSON.parse(readFileSync(process.argv[2], 'utf8')) as Snapshot),
      null,
      2,
    ),
  );
}

/**
 * Deduplicating logical transit lines split by inconsistent OSM `network` tags.
 *
 * Route relations in OSM frequently tag the same logical line under multiple
 * network spellings or tariff associations across a corridor (e.g. `RE 7`
 * carrying four different `network` values along the Rheintalbahn, or `IC 62`
 * split between `DB Intercity` and `DB IntercityExpress`). Keying strictly on
 * `mode|network|ref` turns one physical service into multiple overlapping bands
 * on the same track. `splitDistantRelations` does the opposite for entries that
 * merge separate towns' networks under one association key.
 *
 * After parallel tracks are collapsed onto canonical way ids, overlapping
 * variants of the same `(mode, normalizedRef)` share a substantial fraction of
 * their canonical ways or stops, whereas distinct services that happen to share
 * a line number in different cities (e.g. Berlin `RE 7` vs Rheintalbahn `RE 7`)
 * share none. Merging only overlapping components unifies split variants while
 * keeping unrelated regional networks separate.
 */

import type { Mode } from '../../shared/lnvg.ts';
import { metres, type Coord } from './track.ts';

export interface LineRelation {
  id: string;
  wayIds: string[];
  stopIds: string[];
}

/**
 * Partition relations only when their known geometries are far apart. Relations
 * sharing a way or stop always stay together, so branches and short workings
 * of one network remain one line; `distanceM` is the town-separation threshold.
 */
export function splitDistantRelations<T extends LineRelation>(
  relations: readonly T[],
  geom: ReadonlyMap<string, Coord[]>,
  distanceM = 30_000,
): T[][] {
  const parent = relations.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i];
    return i;
  };
  const points = relations.map((r) => r.wayIds.flatMap((id) => geom.get(id) ?? []));
  const ways = relations.map((r) => new Set(r.wayIds));
  const stops = relations.map((r) => new Set(r.stopIds));
  const bounds = points.map((pts) => {
    if (!pts.length) return null;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { minX, minY, maxX, maxY };
  });
  for (let i = 0; i < relations.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = bounds[i],
        b = bounds[j];
      const shared =
        relations[i].wayIds.some((id) => ways[j].has(id)) ||
        relations[i].stopIds.some((id) => stops[j].has(id));
      // Unknown geometry must not cause a service to be split speculatively.
      const near =
        !a ||
        !b ||
        metres(
          [Math.max(a.minX, Math.min(a.maxX, b.minX)), Math.max(a.minY, Math.min(a.maxY, b.minY))],
          [Math.max(b.minX, Math.min(b.maxX, a.minX)), Math.max(b.minY, Math.min(b.maxY, a.minY))],
        ) <= distanceM;
      if (shared || near) parent[root(i)] = root(j);
    }
  }
  const groups = new Map<number, T[]>();
  relations.forEach((rel, i) => {
    const r = root(i),
      group = groups.get(r) ?? [];
    group.push(rel);
    groups.set(r, group);
  });
  return [...groups.values()].sort((a, b) => a[0].id.localeCompare(b[0].id));
}

export interface MergeableLine {
  id: string;
  ref: string;
  name: string;
  mode: Mode;
  colour: string;
  colourSource: 'osm' | 'override' | 'feed' | 'fallback';
  operator: string;
  network: string;
  wayIds: string[];
  stopIds: Set<string>;
  relations: string[];
}

/** Normalise a line ref for cross-variant matching (`"RE  7"` / `"RE7"` -> `"re7"`). */
export function normalizeRefKey(ref: string): string {
  return ref.trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * Merge lines with the same `(mode, normalizeRefKey(ref))` whose canonical ways
 * or stops substantially overlap. Mutates `lines` in place and returns the
 * number of duplicate lines absorbed. An id in `scored` (one the punctuality
 * data is keyed by) survives over one that is not, so merging loses no score.
 */
export function mergeOverlappingLines<T extends MergeableLine>(
  lines: Map<string, T>,
  scored: ReadonlySet<string> = new Set(),
): number {
  const byGroup = new Map<string, T[]>();
  for (const line of lines.values()) {
    if (line.mode === 'coach') continue;
    const refKey = normalizeRefKey(line.ref);
    if (!refKey) continue;
    const gk = `${line.mode}|${refKey}`;
    const list = byGroup.get(gk);
    if (list) list.push(line);
    else byGroup.set(gk, [line]);
  }

  let merged = 0;

  for (const group of byGroup.values()) {
    if (group.length < 2) continue;

    // Scored, then largest line (most ways, then stops, then deterministic id) first so
    // it becomes the surviving primary id of each connected overlap component.
    group.sort(
      (a, b) =>
        Number(scored.has(b.id)) - Number(scored.has(a.id)) ||
        b.wayIds.length - a.wayIds.length ||
        b.stopIds.size - a.stopIds.size ||
        a.id.localeCompare(b.id),
    );

    const waySets = group.map((l) => new Set(l.wayIds));
    const n = group.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) {
        if (ra < rb) parent[rb] = ra;
        else parent[ra] = rb;
      }
    };

    const overlaps = (i: number, j: number): boolean => {
      const wa = waySets[i];
      const wb = waySets[j];
      const minW = Math.min(wa.size, wb.size);
      if (minW > 0) {
        const [small, big] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
        let sharedW = 0;
        for (const w of small) if (big.has(w)) sharedW++;
        if (sharedW >= 3 || sharedW / minW >= 0.2) return true;
      }
      const sa = group[i].stopIds;
      const sb = group[j].stopIds;
      const minS = Math.min(sa.size, sb.size);
      if (minS > 0) {
        const [small, big] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
        let sharedS = 0;
        for (const s of small) if (big.has(s)) sharedS++;
        if (sharedS >= 2 && sharedS / minS >= 0.25) return true;
      }
      return false;
    };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (find(i) === find(j)) continue;
        if (overlaps(i, j)) union(i, j);
      }
    }

    const colourRank: Record<MergeableLine['colourSource'], number> = {
      override: 3,
      osm: 2,
      feed: 1,
      fallback: 0,
    };
    for (let i = 0; i < n; i++) {
      const root = find(i);
      if (root === i) continue;
      const primary = group[root];
      const dup = group[i];
      primary.wayIds = [...new Set([...primary.wayIds, ...dup.wayIds])];
      for (const s of dup.stopIds) primary.stopIds.add(s);
      primary.relations.push(...dup.relations);
      if (colourRank[dup.colourSource] > colourRank[primary.colourSource]) {
        primary.colour = dup.colour;
        primary.colourSource = dup.colourSource;
      }
      if (!primary.operator && dup.operator) primary.operator = dup.operator;
      if (!primary.network && dup.network) primary.network = dup.network;
      lines.delete(dup.id);
      merged++;
    }
  }

  return merged;
}

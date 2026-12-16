/**
 * Way geometry basics, and stitching a set of ways into the strokes we draw.
 *
 * MapLibre offsets a line perpendicular to its drawing direction, so a corridor
 * drawn as loose fragments would push its lines to inconsistent sides.
 * `chainWays` stitches ways back into as few continuous linestrings as it can.
 * Which tracks make up one corridor is decided before this, in corridor.ts.
 */

export type Coord = [number, number];

/** A way end, rounded to OSM's coordinate precision so shared nodes compare equal. */
export const endpointKey = (c: Coord) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`;

export const M_PER_DEG = 111320;

/** Equirectangular approximation - accurate enough over a single way. */
export function metres(a: Coord, b: Coord): number {
  const dx = (a[0] - b[0]) * M_PER_DEG * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot(dx, (a[1] - b[1]) * M_PER_DEG);
}

/**
 * Chain a set of ways into as few continuous linestrings as possible, flipping
 * ways where needed. Consistent orientation matters: MapLibre's `line-offset`
 * is perpendicular to the drawing direction, so a reversed way in a corridor
 * would push its line to the wrong side of the bundle.
 */
export function chainWays(wayIds: string[], geom: Map<string, Coord[]>): Coord[][] {
  const pending = new Map<string, Coord[]>();
  for (const id of wayIds) {
    const g = geom.get(id);
    if (g && g.length >= 2) pending.set(id, g);
  }
  if (pending.size === 0) return [];

  // Index way ends so we can walk the corridor instead of scanning repeatedly.
  const byEnd = new Map<string, string[]>();
  const index = (k: string, id: string) => {
    const list = byEnd.get(k);
    if (list) list.push(id);
    else byEnd.set(k, [id]);
  };
  for (const [id, g] of pending) {
    index(endpointKey(g[0]), id);
    index(endpointKey(g[g.length - 1]), id);
  }

  const take = (key: string): { id: string; coords: Coord[] } | null => {
    for (const id of byEnd.get(key) ?? []) {
      const g = pending.get(id);
      if (!g) continue;
      pending.delete(id);
      // Orient so the chain continues from `key`.
      return { id, coords: endpointKey(g[0]) === key ? g : [...g].reverse() };
    }
    return null;
  };

  const chains: Coord[][] = [];
  while (pending.size > 0) {
    const [seedId, seedGeom] = pending.entries().next().value as [string, Coord[]];
    pending.delete(seedId);
    let chain = [...seedGeom];

    // Extend forwards, then backwards from the seed.
    for (;;) {
      const next = take(endpointKey(chain[chain.length - 1]));
      if (!next) break;
      chain = chain.concat(next.coords.slice(1));
    }
    for (;;) {
      const prev = take(endpointKey(chain[0]));
      if (!prev) break;
      chain = [...prev.coords].reverse().slice(0, -1).concat(chain);
    }
    chains.push(chain);
  }
  return chains;
}

import type { Map as MapLibreMap, VectorTileSource } from 'maplibre-gl';
import { PMTiles, Protocol } from 'pmtiles';
import { CachedSource } from './tile-source.ts';

function toMercator({ lng, lat }: { lng: number; lat: number }): { x: number; y: number } {
  const sin = Math.sin((lat * Math.PI) / 180);
  const clamped = Math.min(Math.max(sin, -0.999999), 0.999999);
  return {
    x: (lng + 180) / 360,
    y: 0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI),
  };
}

const RAIL_TILE_LIMIT = 24;
const RAIL_CONCURRENCY = 3;
const BASEMAP_TILE_LIMIT = 18;
const BASEMAP_CONCURRENCY = 3;
const BASEMAP_WARMED_LIMIT = 128;
const TILE_BYTE_LIMIT = 2 * 1024 * 1024;
const MOVE_DEBOUNCE_MS = 30;
const REQUEST_TIMEOUT_MS = 5_000;

export interface VisibleTile {
  x: number;
  y: number;
  z: number;
  wrap: number;
}

export interface TileCandidate {
  z: number;
  x: number;
  y: number;
  score: number;
}

export interface RankOptions {
  visible: readonly VisibleTile[];
  center: { x: number; y: number };
  northwest: { x: number; y: number };
  southeast: { x: number; y: number };
  /** Unit pan heading in Mercator space, or (0, 0) when stationary. */
  heading: { x: number; y: number };
  limit: number;
}

/**
 * Rank offscreen tiles adjacent to `visible`, prioritizing tiles ahead of the
 * current pan direction (including 2-tile lookahead along the heading).
 */
export function rankNearbyTiles({
  visible,
  center,
  northwest,
  southeast,
  heading,
  limit,
}: RankOptions): TileCandidate[] {
  if (!visible.length || limit <= 0) return [];
  // On a pitched map coveringTiles() can include lower-zoom horizon tiles;
  // rank around the foreground zoom so tile coordinates stay consistent.
  const zoom = visible.reduce((max, tile) => Math.max(max, tile.z), visible[0].z);
  const foreground = visible.filter((tile) => tile.z === zoom);
  const world = 2 ** zoom;
  const keyOf = (x: number, y: number) => `${((x % world) + world) % world}/${y}`;
  const onScreen = new Set(foreground.map(({ x, y }) => keyOf(x, y)));
  const headingLen = Math.hypot(heading.x, heading.y);
  const hx = headingLen > 1e-6 ? heading.x / headingLen : 0;
  const hy = headingLen > 1e-6 ? heading.y / headingLen : 0;
  const hasHeading = headingLen > 1e-6;
  const range = hasHeading ? 2 : 1;

  const nearby = new Map<string, TileCandidate>();
  for (const { x, y, wrap } of foreground) {
    for (let dy = -range; dy <= range; dy++) {
      for (let dx = -range; dx <= range; dx++) {
        if (dx === 0 && dy === 0) continue;
        // Only extend to 2 tiles out in the direction of motion.
        if (Math.max(Math.abs(dx), Math.abs(dy)) === 2) {
          if (!hasHeading) continue;
          const stepLen = Math.hypot(dx, dy);
          if ((dx * hx + dy * hy) / stepLen < 0.5) continue;
        }
        const row = y + dy;
        if (row < 0 || row >= world) continue;
        const wrappedX = (((x + dx) % world) + world) % world;
        const key = `${wrappedX}/${row}`;
        if (onScreen.has(key)) continue;

        const column = x + dx + wrap * world;
        const edgeDistance = Math.hypot(
          Math.max(0, northwest.x * world - column - 1, column - southeast.x * world),
          Math.max(0, northwest.y * world - row - 1, row - southeast.y * world),
        );
        const relX = column + 0.5 - center.x * world;
        const relY = row + 0.5 - center.y * world;
        const centerDistance = Math.hypot(relX, relY);

        // Directional bias: 1-tile forward (-0.6) sorts first, then immediate
        // 1-tile orthogonal edges (~0.0) so a sudden 90° pan turn still hits warm
        // tiles, then 2-tile forward lookahead (+0.4), and 1-tile behind (+0.6) last.
        let directionBias = 0;
        if (hasHeading && centerDistance > 1e-6) {
          const alignment = (relX * hx + relY * hy) / centerDistance;
          directionBias = -alignment * 0.6;
        }

        const score = edgeDistance + directionBias + centerDistance * 0.01;
        const existing = nearby.get(key);
        if (!existing || score < existing.score) {
          nearby.set(key, { z: zoom, x: wrappedX, y: row, score });
        }
      }
    }
  }

  return [...nearby.values()].sort((a, b) => a.score - b.score).slice(0, limit);
}

function saveDataEnabled(): boolean {
  const nav = globalThis.navigator as { connection?: { saveData?: boolean } } | undefined;
  return Boolean(nav?.connection?.saveData);
}

/**
 * Keep the nearest offscreen rail and basemap tiles ready for a pan, without
 * adding speculative parse work to MapLibre's workers.
 */
export function railTilePrefetch(archiveUrl: string, extraArchiveUrls: readonly string[] = []) {
  const protocol = new Protocol();
  // MapLibre's requests and the prefetch both read the archive through this.
  for (const url of [archiveUrl, ...extraArchiveUrls]) {
    protocol.add(new PMTiles(new CachedSource(url.replace('pmtiles://', ''))));
  }
  type TileResponse = Awaited<ReturnType<Protocol['tilev4']>>;
  const prefetched = new Map<string, Promise<TileResponse | undefined>>();

  const tile: Protocol['tilev4'] = async (request, controller) => {
    const entry = prefetched.get(request.url);
    if (entry) {
      const response = await entry;
      controller.signal.throwIfAborted();
      if (response?.data instanceof Uint8Array) {
        // Let MapLibre own subsequent refreshes. Copy because concurrent readers
        // may share this response and MapLibre transfers the buffer to its worker.
        if (prefetched.get(request.url) === entry) prefetched.delete(request.url);
        return { ...response, data: response.data.slice() };
      }
    }
    return protocol.tilev4(request, controller);
  };

  function attach(map: MapLibreMap) {
    let railTimer: ReturnType<typeof setTimeout> | undefined;
    let baseTimer: ReturnType<typeof setTimeout> | undefined;
    const activeRail = new Set<AbortController>();
    const activeBase = new Set<AbortController>();
    const warmedBase = new Set<string>();
    const failedBase = new Set<string>();
    const inflightBase = new Set<string>();
    let removed = false;

    let lastCenter = toMercator(map.getCenter());
    let heading = { x: 0, y: 0 };
    let headingMovedAt = 0;

    function updateHeading() {
      const next = toMercator(map.getCenter());
      const dx = next.x - lastCenter.x;
      const dy = next.y - lastCenter.y;
      lastCenter = next;
      const len = Math.hypot(dx, dy);
      if (len > 1e-7) {
        const now = performance.now();
        const ux = dx / len;
        const uy = dy / len;
        if (now - headingMovedAt >= 1_500) {
          heading = { x: ux, y: uy };
        } else {
          const prevLen = Math.hypot(heading.x, heading.y);
          const dot = prevLen > 1e-6 ? (heading.x * ux + heading.y * uy) / prevLen : 1;
          // On a sharp turn (~75°+), snap heading immediately instead of dragging diagonally.
          heading =
            dot < 0.25
              ? { x: ux, y: uy }
              : { x: heading.x * 0.5 + ux * 0.5, y: heading.y * 0.5 + uy * 0.5 };
        }
        headingMovedAt = now;
      }
    }

    function currentHeading() {
      // Decay heading once the map has been stationary for a moment.
      return performance.now() - headingMovedAt < 1_500 ? heading : { x: 0, y: 0 };
    }

    function viewportMetrics(source: VectorTileSource) {
      const { tileSize, minzoom, maxzoom } = source;
      const visible = map
        .coveringTiles({ tileSize, minzoom, maxzoom })
        .map(({ canonical, wrap }) => ({
          x: canonical.x,
          y: canonical.y,
          z: canonical.z,
          wrap,
        }));
      if (!visible.length) return null;
      const center = toMercator(map.getCenter());
      const bounds = map.getBounds();
      return {
        visible,
        center,
        northwest: toMercator(bounds.getNorthWest()),
        southeast: toMercator(bounds.getSouthEast()),
        heading: currentHeading(),
      };
    }

    function scheduleRail(delay = MOVE_DEBOUNCE_MS) {
      if (removed || saveDataEnabled()) return;
      if (delay === 0) {
        clearTimeout(railTimer);
        railTimer = undefined;
        fillRail();
        return;
      }
      if (railTimer !== undefined) return;
      railTimer = setTimeout(() => {
        railTimer = undefined;
        fillRail();
      }, delay);
    }

    function fillRail() {
      if (removed || activeRail.size >= RAIL_CONCURRENCY || map.isZooming()) return;
      const rail = map.getSource<VectorTileSource>('rail');
      if (!rail || !map.isSourceLoaded('rail')) return;
      const metrics = viewportMetrics(rail);
      if (!metrics) return;

      const tileUrl = (z: number, x: number, y: number) => `${archiveUrl}/${z}/${x}/${y}`;
      const onScreen = new Set(metrics.visible.map(({ z, x, y }) => tileUrl(z, x, y)));
      const ranked = rankNearbyTiles({ ...metrics, limit: RAIL_TILE_LIMIT });
      const ahead = ranked.map(({ z, x, y }) => tileUrl(z, x, y));
      const aheadSet = new Set(ahead);

      // Keep tiles that have entered the screen for as long as space permits.
      for (const url of prefetched.keys()) {
        if (!aheadSet.has(url) && !onScreen.has(url)) prefetched.delete(url);
      }

      for (const next of ahead) {
        if (activeRail.size >= RAIL_CONCURRENCY) break;
        if (prefetched.has(next)) continue;
        if (prefetched.size >= RAIL_TILE_LIMIT) {
          const obsolete = [...prefetched.keys()].find((url) => !aheadSet.has(url));
          if (obsolete) prefetched.delete(obsolete);
        }

        const controller = new AbortController();
        activeRail.add(controller);
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        const response = protocol.tilev4({ url: next, type: 'arrayBuffer' }, controller).then(
          (result) =>
            result.data instanceof Uint8Array && result.data.byteLength <= TILE_BYTE_LIMIT
              ? result
              : undefined,
          () => undefined,
        );
        prefetched.set(next, response);
        void response.finally(() => {
          clearTimeout(timeout);
          activeRail.delete(controller);
          scheduleRail(0);
        });
      }
    }

    function scheduleBasemap(delay = MOVE_DEBOUNCE_MS) {
      if (removed || saveDataEnabled()) return;
      if (delay === 0) {
        clearTimeout(baseTimer);
        baseTimer = undefined;
        fillBasemap();
        return;
      }
      if (baseTimer !== undefined) return;
      baseTimer = setTimeout(() => {
        baseTimer = undefined;
        fillBasemap();
      }, delay);
    }

    function fillBasemap() {
      if (removed || activeBase.size >= BASEMAP_CONCURRENCY || map.isZooming()) return;
      const basemap = map.getSource<VectorTileSource>('basemap');
      const template = basemap?.tiles?.[0];
      if (!basemap || !template || !map.isSourceLoaded('basemap')) return;
      const metrics = viewportMetrics(basemap);
      if (!metrics) return;

      const ranked = rankNearbyTiles({ ...metrics, limit: BASEMAP_TILE_LIMIT });
      for (const { z, x, y } of ranked) {
        if (activeBase.size >= BASEMAP_CONCURRENCY) break;
        const url = template
          .replace('{z}', String(z))
          .replace('{x}', String(x))
          .replace('{y}', String(y));
        if (warmedBase.has(url) || failedBase.has(url) || inflightBase.has(url)) continue;

        const controller = new AbortController();
        activeBase.add(controller);
        inflightBase.add(url);
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let ok = false;
        // OpenFreeMap PBFs are served with long public max-age; consuming the
        // body populates the browser HTTP cache for MapLibre's next tile fetch.
        void fetch(url, {
          mode: 'cors',
          signal: controller.signal,
          priority: 'low',
        })
          .then(async (res) => {
            if (!res.ok) {
              failedBase.add(url);
              if (failedBase.size > BASEMAP_WARMED_LIMIT) {
                const oldest = failedBase.values().next().value;
                if (oldest) failedBase.delete(oldest);
              }
              return;
            }
            await res.arrayBuffer();
            ok = true;
            warmedBase.add(url);
            if (warmedBase.size > BASEMAP_WARMED_LIMIT) {
              const oldest = warmedBase.values().next().value;
              if (oldest) warmedBase.delete(oldest);
            }
          })
          .catch(() => {
            failedBase.add(url);
            if (failedBase.size > BASEMAP_WARMED_LIMIT) {
              const oldest = failedBase.values().next().value;
              if (oldest) failedBase.delete(oldest);
            }
          })
          .finally(() => {
            clearTimeout(timeout);
            activeBase.delete(controller);
            inflightBase.delete(url);
            if (ok) scheduleBasemap(0);
          });
      }
    }

    const onMove = () => {
      updateHeading();
      scheduleRail();
      scheduleBasemap();
    };
    const onSettle = () => {
      scheduleRail(0);
      scheduleBasemap(0);
    };
    map.on('move', onMove);
    map.on('moveend', onSettle);
    map.on('resize', onSettle);
    map.on('sourcedata', (event) => {
      if (event.sourceId === 'rail' && event.isSourceLoaded) scheduleRail(0);
      if (event.sourceId === 'basemap' && event.isSourceLoaded) scheduleBasemap(0);
    });
    void map.once('remove', () => {
      removed = true;
      clearTimeout(railTimer);
      clearTimeout(baseTimer);
      for (const c of activeRail) c.abort();
      for (const c of activeBase) c.abort();
      activeRail.clear();
      activeBase.clear();
      prefetched.clear();
      warmedBase.clear();
      failedBase.clear();
      inflightBase.clear();
    });
  }

  return { tile, attach };
}

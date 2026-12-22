import { MercatorCoordinate, type Map as MapLibreMap, type VectorTileSource } from 'maplibre-gl';
import { PMTiles, Protocol } from 'pmtiles';
import { CachedSource } from './tile-source.ts';

const TILE_LIMIT = 12;
const TILE_BYTE_LIMIT = 2 * 1024 * 1024;

/** Keep the nearest offscreen rail tiles ready for a pan, without adding work to MapLibre's workers. */
export function railTilePrefetch(archiveUrl: string) {
  const protocol = new Protocol();
  // MapLibre's requests and the prefetch both read the archive through this.
  protocol.add(new PMTiles(new CachedSource(archiveUrl.replace('pmtiles://', ''))));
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeRequest: AbortController | undefined;
    let removed = false;

    function schedule() {
      if (removed || activeRequest || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void preloadNext();
      }, 80);
    }

    async function preloadNext() {
      const rail = map.getSource<VectorTileSource>('rail');
      if (!rail || map.isZooming() || !map.isSourceLoaded('rail')) return;
      const { tileSize, minzoom, maxzoom } = rail;
      const visible = map.coveringTiles({ tileSize, minzoom, maxzoom });
      if (!visible.length) return;

      const center = MercatorCoordinate.fromLngLat(map.getCenter());
      const bounds = map.getBounds();
      const northwest = MercatorCoordinate.fromLngLat(bounds.getNorthWest());
      const southeast = MercatorCoordinate.fromLngLat(bounds.getSouthEast());
      const zoom = visible[0].canonical.z;
      const world = 2 ** zoom;
      const tileUrl = (x: number, y: number) =>
        `${archiveUrl}/${zoom}/${((x % world) + world) % world}/${y}`;
      const onScreen = new Set(visible.map(({ canonical }) => tileUrl(canonical.x, canonical.y)));
      const nearby = new Map<string, number>();
      for (const {
        canonical: { x, y },
        wrap,
      } of visible) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (y + dy < 0 || y + dy >= world) continue;
            const url = tileUrl(x + dx, y + dy);
            if (onScreen.has(url)) continue;
            const column = x + dx + wrap * world;
            const row = y + dy;
            const edgeDistance = Math.hypot(
              Math.max(0, northwest.x * world - column - 1, column - southeast.x * world),
              Math.max(0, northwest.y * world - row - 1, row - southeast.y * world),
            );
            // On the same edge, start with the tile closest to the middle.
            const centerDistance = Math.hypot(
              column + 0.5 - center.x * world,
              row + 0.5 - center.y * world,
            );
            const distance = edgeDistance + centerDistance * 0.01;
            nearby.set(url, Math.min(distance, nearby.get(url) ?? Infinity));
          }
        }
      }

      const ahead = [...nearby]
        .sort((a, b) => a[1] - b[1])
        .slice(0, TILE_LIMIT)
        .map(([url]) => url);
      // Keep tiles that have entered the screen for as long as space permits.
      for (const url of prefetched.keys()) {
        if (!ahead.includes(url) && !onScreen.has(url)) prefetched.delete(url);
      }
      const next = ahead.find((url) => !prefetched.has(url));
      if (!next) return;
      if (prefetched.size >= TILE_LIMIT) {
        const obsolete = [...prefetched.keys()].find((url) => !ahead.includes(url));
        if (obsolete) prefetched.delete(obsolete);
      }

      const controller = (activeRequest = new AbortController());
      const timeout = setTimeout(() => controller.abort(), 5_000);
      const response = protocol.tilev4({ url: next, type: 'arrayBuffer' }, controller).then(
        (result) =>
          result.data instanceof Uint8Array && result.data.byteLength <= TILE_BYTE_LIMIT
            ? result
            : undefined,
        () => undefined,
      );
      prefetched.set(next, response);
      await response;
      clearTimeout(timeout);
      activeRequest = undefined;
      schedule();
    }

    map.on('move', schedule);
    map.on('moveend', schedule);
    map.on('resize', schedule);
    map.on('sourcedata', (event) => {
      if (event.sourceId === 'rail' && event.isSourceLoaded) schedule();
    });
    void map.once('remove', () => {
      removed = true;
      clearTimeout(timer);
      activeRequest?.abort();
      prefetched.clear();
    });
  }

  return { tile, attach };
}

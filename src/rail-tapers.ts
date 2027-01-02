import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { LD_COLLAPSE_END, MODES, MODE_SPECS } from '../shared/lnvg.ts';
import { indexTaperBandEnds, joinTaperToBands } from './taper-joins.ts';
import { drawTaper, mergeTaperPieces, type LngLat, type TaperPath } from './tapers.ts';
import { zoomTapers, zoomGeometry, type ZoomGeometry } from './zoom-tapers.ts';

/** Draw rail junction connectors for both the web map and the offline Android map. */
export function installRailTapers(
  map: MapLibreMap,
  view: Parameters<typeof zoomTapers>[1],
  coarsePointer: boolean,
): void {
  const MAX_LIVE_PATHS = 400;
  // Bound GPU memory on regional views. A full 14-segment curve uses
  // 14 × 2 instances × 13 floats, about 1.5 KB across casing and stroke.
  const MAX_BUFFERED_PATHS = 12000;
  const preview = zoomTapers(map, view);
  type Curve = GeoJSON.Feature<GeoJSON.LineString>;
  const idOf = (f: { properties: Record<string, unknown> | null }) => String(f.properties?.taperId);
  const byId = (a: Parameters<typeof idOf>[0], b: Parameters<typeof idOf>[0]) =>
    idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0;
  let cachedTapers: Curve[] = [];
  let taperDataKey = '';

  /**
   * A fingerprint of the curves, to tell whether they changed: the ids,
   * how many points each has, and the points themselves to a centimetre or so.
   * Cheaper than serialising them to JSON, which this used to do on every
   * rebuild just to compare the result with the last one.
   */
  function taperFingerprint(features: GeoJSON.Feature[]): string {
    let a = 2166136261;
    let b = features.length;
    for (const f of features) {
      const id = String(f.properties?.taperId);
      for (let i = 0; i < id.length; i++) a = Math.imul(a ^ id.charCodeAt(i), 16777619);
      if (f.geometry.type !== 'LineString') continue;
      for (const [x, y] of f.geometry.coordinates) {
        a = Math.imul(a ^ Math.round(x * 1e7), 16777619);
        a = Math.imul(a ^ Math.round(y * 1e7), 16777619);
        b = (b + Math.round(x * 1e7) * 31 + Math.round(y * 1e7)) | 0;
      }
    }
    return `${features.length}:${a >>> 0}:${b}`;
  }

  // Reproject decoded paths while zooming so their ends follow the route
  // offsets. Read newly visible paths when the camera outgrows this coverage.
  let taperPaths: TaperPath[] = [];
  let densePreview: { features: Curve[]; geometry: ZoomGeometry } | undefined;
  let taperWrite: Promise<void> | undefined;
  let lastLiveDraw = -Infinity;
  let lastLiveWork = 0;

  // The buffered projection assumes a flat, north-up view and the same
  // set of mode layers. Use the existing exact path outside those bounds.
  function canBuffer(zoom: number, from = zoom) {
    return (
      zoom >= 8 &&
      zoom < LD_COLLAPSE_END &&
      MODES.every((mode) => {
        const { minzoom } = MODE_SPECS[mode];
        return zoom >= minzoom === from >= minzoom;
      }) &&
      map.getPitch() === 0 &&
      map.getBearing() === 0 &&
      map.getRoll() === 0
    );
  }

  function publishTapers(src: GeoJSONSource, features: Curve[], geometry?: ZoomGeometry) {
    // Keep the crossing order stable across native writes, including the
    // frame suffixes of numeric taper IDs.
    features.sort(byId);
    writtenPan = undefined;
    if (geometry) densePreview = { features, geometry };
    // Show newly decoded connections without waiting for GeoJSON indexing
    // and tile replacement too.
    if (preview.active()) {
      if (geometry && canBuffer(map.getZoom())) preview.show(features, geometry);
      else if (features.length <= MAX_LIVE_PATHS) preview.show(features);
      map.triggerRepaint();
    }
    cachedTapers = features;
    const dataKey = taperFingerprint(features);
    if (dataKey === taperDataKey) return;
    taperDataKey = dataKey;
    const write = src.setData({ type: 'FeatureCollection', features }, true);
    taperWrite = write;
    // The source reports worker failures through MapLibre's error event.
    const clearWrite = () => {
      if (taperWrite === write) {
        taperWrite = undefined;
        flushLiveDraw();
      }
    };
    void write.then(clearWrite, clearWrite);
  }

  // Drop the planar projection immediately if a zoom gesture starts
  // tilting or rotating.
  map.on('move', () => {
    if (densePreview && preview.buffered() && !canBuffer(map.getZoom(), densePreview.geometry.zoom))
      preview.show(null);
  });

  let liveDrawRunning = false;
  let liveDrawPending = false;
  let liveDrawTimer = 0;

  function needsLiveTapers() {
    // The bands can enter the view before their curves during a pan just as
    // they can during a zoom. Keep following arriving tiles after moveend
    // until the settled pass starts.
    return map.isMoving() || (taperDirty && !coldLoad);
  }

  function drawLivePreview() {
    // Limit synchronous work by the visible paths, not the size of the
    // previous viewport. A zoom into a dense region quickly narrows the set.
    const zoom = map.getZoom();
    const buffered = densePreview && canBuffer(zoom, densePreview.geometry.zoom);
    if (densePreview && buffered && zoom < 10) {
      preview.show(densePreview.features, densePreview.geometry);
      return true;
    }
    if (preview.available() && liveCoverage) {
      // A same-zoom pan can reuse its drawn curves until it leaves the
      // decoded coverage. Draw the margin too so it can scroll into view.
      const bounds = map.isZooming() ? taperBounds(0.1) : liveCoverage.bounds;
      const visible: TaperPath[] = [];
      for (const path of taperPaths) {
        if (inBounds(path, bounds)) visible.push(path);
        if (visible.length > MAX_LIVE_PATHS) break;
      }
      if (visible.length > MAX_LIVE_PATHS && densePreview && buffered) {
        preview.show(densePreview.features, densePreview.geometry);
        return true;
      }
      if (visible.length <= MAX_LIVE_PATHS) {
        preview.show(visible.flatMap((path) => drawTaper(path, zoom)).sort(byId));
        return true;
      }
    }
    return false;
  }

  function drawLiveTapers(fromZoom = false) {
    if (drawLivePreview()) {
      // Fill newly visible connections immediately. At a fixed zoom the
      // worker can also prepare the same layers used by the settled view.
      liveDrawPending = !fromZoom && !map.isZooming();
    } else {
      preview.show(null);
      settledTapers = null;
      liveDrawPending = true;
    }
    flushLiveDraw();
  }

  function flushLiveDraw() {
    if (
      !liveDrawPending ||
      !needsLiveTapers() ||
      !liveCoverage ||
      taperWrite ||
      liveDrawRunning ||
      liveDrawTimer
    ) {
      return;
    }
    // Keep the latest request when a dense view needs more time between
    // worker writes. The last request can arrive after the final zoom event.
    const interval = Math.max(map.getZoom() < 11 ? 120 : 40, Math.min(300, lastLiveWork * 3));
    const delay = interval - (performance.now() - lastLiveDraw);
    if (delay > 0) {
      liveDrawTimer = window.setTimeout(() => {
        liveDrawTimer = 0;
        flushLiveDraw();
      }, delay);
      return;
    }
    const src = map.getSource<GeoJSONSource>('smooth-tapers');
    if (!src) return;
    liveDrawPending = false;
    liveDrawRunning = true;
    lastLiveDraw = performance.now();
    void writeLiveTapers(src, liveCoverage).finally(() => {
      lastLiveWork = performance.now() - lastLiveDraw;
      liveDrawRunning = false;
      flushLiveDraw();
    });
  }

  map.on('zoom', () => drawLiveTapers(true));
  map.on('zoomend', () => {
    // Lifting one finger can end a pinch while the other keeps dragging.
    // Reuse the decoded paths if no coverage refresh is needed at this zoom.
    if (map.isMoving() && !map.isZooming() && coversView(liveCoverage, renderableRailTiles())) {
      liveDrawPending = true;
      flushLiveDraw();
    }
  });

  function inBounds(path: TaperPath, [west, south, east, north]: number[]) {
    const first = path.anchorA ?? path.coords[0];
    const last = path.anchorB ?? path.coords[path.coords.length - 1];
    return (
      Math.max(first[0], last[0]) >= west &&
      Math.min(first[0], last[0]) <= east &&
      Math.max(first[1], last[1]) >= south &&
      Math.min(first[1], last[1]) <= north
    );
  }

  async function writeLiveTapers(src: GeoJSONSource, coverage: TaperCoverage) {
    const paths = taperPaths;
    const run = taperRun;
    const zoom = map.getZoom();
    const pan = !map.isZooming();
    const bounds = pan ? coverage.bounds : taperBounds(taperPad(zoom));
    const features: Curve[] = [];
    // Grabbing an inertial pan starts another gesture. Its in-flight batch
    // is still usable if the decoded paths and fixed zoom are the same.
    const wanted = () =>
      paths === taperPaths &&
      needsLiveTapers() &&
      (pan ? !map.isZooming() && zoom === map.getZoom() : run === taperRun && !preview.active());
    let sliceStart = performance.now();
    let seen = 0;
    for (const path of paths) {
      if (++seen % 32 === 0 && performance.now() - sliceStart >= SLICE_MS) {
        await yieldToMain();
        if (!wanted()) return;
        sliceStart = performance.now();
      }
      if (!inBounds(path, bounds)) continue;
      features.push(...drawTaper(path, zoom));
    }
    if (!wanted()) return;
    publishTapers(src, features);
    if (pan) writtenPan = { coverage, zoom };
  }

  let taperTimer = 0;
  // On touch devices, wait past the typical gap between consecutive swipes so
  // smooth-taper rebuilds do not steal MapLibre workers mid-scroll.
  const TAPER_SETTLE_MS = coarsePointer ? 180 : 60;
  /**
   * The curves depend on the view and on which tiles are loaded - not on how
   * the tiles are styled. A filter, a selection or a layout change re-parses
   * the same tiles, announces each one again, and would otherwise cost a full
   * read-back of the network to arrive at the same curves.
   */
  let taperDirty = true;
  const tilesSeen = new Set<string>();
  type TaperCoverage = { tiles: string; bounds: number[] };
  let liveCoverage: TaperCoverage | undefined;
  let writtenPan: { coverage: TaperCoverage; zoom: number } | undefined;
  let liveReadRunning = false;
  let liveReadTimer = 0;
  let nextLiveRead = -Infinity;
  let settledTapers: (TaperCoverage & { zoom: number }) | null = null;

  // Use the same renderable tiles as querySourceFeatures, including parent
  // tiles MapLibre draws while their replacements arrive. Canonical keys ignore
  // overscaling, which does not change the stored taper geometry.
  function renderableRailTiles(): string {
    const rail = map.style?.tileManagers.rail;
    if (!rail) return '';
    const keys = rail.getRenderableIds().flatMap((id) => {
      const tile = rail.getTileByID(id);
      return tile ? [tile.tileID.canonical.key] : [];
    });
    return [...new Set(keys)].sort().join(',');
  }
  /**
   * How far beyond the screen curves are built, as a fraction of its size. A
   * metropolitan view at z9 has tens of thousands of them, so there the margin
   * is thin and a long drag fills the strip it uncovers once it stops.
   */
  const taperPad = (zoom: number) => (zoom < 10.5 ? 0.1 : 0.25);
  function taperBounds(pad: number) {
    const bounds = map.getBounds();
    const lon = (bounds.getEast() - bounds.getWest()) * pad;
    const lat = (bounds.getNorth() - bounds.getSouth()) * pad;
    return [
      bounds.getWest() - lon,
      bounds.getSouth() - lat,
      bounds.getEast() + lon,
      bounds.getNorth() + lat,
    ];
  }

  function coversView(coverage: TaperCoverage | undefined, tiles: string) {
    if (coverage?.tiles !== tiles) return false;
    const [west, south, east, north] = taperBounds(0);
    const [minLon, minLat, maxLon, maxLat] = coverage.bounds;
    return west >= minLon && south >= minLat && east <= maxLon && north <= maxLat;
  }

  // Check after the renderer has updated tile coverage, including tiles
  // restored from cache without a sourcedata event. The preview and throttled
  // GeoJSON fallback both use paths from the available tiles.
  function refreshLiveTaperCoverage() {
    if (liveReadRunning || liveReadTimer || !needsLiveTapers()) return;
    const tiles = renderableRailTiles();
    if (!tiles) return;
    if (coversView(liveCoverage, tiles)) return;
    const now = performance.now();
    if (now < nextLiveRead) {
      liveReadTimer = window.setTimeout(() => {
        liveReadTimer = 0;
        if (needsLiveTapers()) map.triggerRepaint();
      }, nextLiveRead - now);
      return;
    }
    liveReadRunning = true;
    void refreshSmoothTapers('live', tiles).finally(() => {
      liveReadRunning = false;
      // Reading a wide view can be expensive even before geometry decoding
      // yields. Let rendering catch up and coalesce more arrivals if it was.
      const end = performance.now();
      nextLiveRead = end + Math.min(100, Math.max(0, end - now - SLICE_MS));
      // Another rail tile may have rendered while a read was yielding. Check
      // again even when the camera stopped and a different tile is still late.
      if (needsLiveTapers()) map.triggerRepaint();
    });
  }

  function scheduleSmoothTapers() {
    if (taperTimer) window.clearTimeout(taperTimer);
    const delay = preview.active() ? 0 : TAPER_SETTLE_MS;
    taperTimer = window.setTimeout(() => {
      taperTimer = 0;
      if (map.isMoving()) return; // `moveend` schedules the next attempt.
      // Tiles still arriving would each ask for another rebuild, and every
      // rebuild is a tile-sized job for the same workers that are parsing them.
      // The last tile to land announces the source as loaded and schedules this.
      if (!map.isSourceLoaded('rail')) return;
      if (!taperDirty) return;
      // Let a first pass finish: its curves are the sooner ones on screen.
      if (firstPassRunning) return scheduleSmoothTapers();
      taperDirty = false;
      liveDrawPending = false;
      coldLoad = false;
      // Small pans inside the padded area can keep the settled curves. A new
      // tile can supply a missing piece even if the camera stays inside it.
      if (
        settledTapers &&
        liveCoverage === settledTapers &&
        coversView(settledTapers, renderableRailTiles())
      ) {
        const zoom = map.getZoom();
        if (Math.abs(settledTapers.zoom - zoom) < 1e-9) {
          // A pan or a wheel gesture back to its starting zoom already
          // has the right worker tiles. Let the render handler hand off.
          if (preview.active()) map.triggerRepaint();
          settledTapers.zoom = zoom;
          return;
        }
        // Zooming within the same tiles only changes displacement. Reuse
        // their decoded paths, including the margin for zooming back out.
        if (preview.active() && taperPaths.length <= MAX_LIVE_PATHS) {
          settledTapers.zoom = zoom;
          const src = map.getSource<GeoJSONSource>('smooth-tapers')!;
          publishTapers(
            src,
            taperPaths.flatMap((path) => drawTaper(path, zoom)),
          );
          return;
        }
      }
      settledTapers = null;
      void refreshSmoothTapers();
    }, delay);
  }

  /**
   * The exception to waiting: the cold load does not sit out its last tile.
   * One pass runs over whatever has arrived as soon as the first tiles do, so
   * the junctions curve about when their lines appear; the settled pass still
   * follows and completes them. The first settled pass ends it: from then on an
   * extra pass would only be more work for the workers while they parse the
   * tiles a reader who zoomed or panned is waiting for.
   */
  let coldLoad = true;
  let firstPassTimer = 0;
  let firstPassRunning = false;
  function scheduleFirstTapers() {
    if (!coldLoad || firstPassTimer || firstPassRunning || cachedTapers.length) return;
    firstPassTimer = window.setTimeout(() => {
      firstPassTimer = 0;
      // A loaded source is the settled pass's job, and it is already scheduled.
      if (!coldLoad || map.isMoving() || map.isSourceLoaded('rail')) return;
      firstPassRunning = true;
      void refreshSmoothTapers('first').finally(() => {
        firstPassRunning = false;
      });
    }, 0);
  }

  /** Bumped to abandon a rebuild in progress: the view moved, or a newer one began. */
  let taperRun = 0;
  map.on('movestart', () => {
    coldLoad = false;
    taperRun++;
  });
  const SLICE_MS = 8;
  const yieldToMain = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

  /**
   * `first` is the pass that runs while tiles are still landing. It is in a
   * hurry: only what is on screen, one tile's copy of each taper instead of
   * merging them all (the buffer is wide enough that a copy is nearly always
   * whole). The live pass supplies merged paths to the zoom preview or
   * the throttled GeoJSON writer. The settled pass publishes the final curves.
   */
  async function refreshSmoothTapers(
    pass: 'first' | 'settled' | 'live' = 'settled',
    tiles = renderableRailTiles(),
  ) {
    const src = map.getSource<GeoJSONSource>('smooth-tapers');
    if (!src) return;
    const first = pass === 'first';
    const live = pass === 'live';
    const run = live ? taperRun : ++taperRun;
    const wanted = () =>
      run === taperRun && (live ? needsLiveTapers() : !map.isMoving() && (!first || coldLoad));
    /** Give the main thread back when a slice has run long; false if abandoned. */
    let sliceStart = performance.now();
    const stillWanted = async () => {
      if (performance.now() - sliceStart < SLICE_MS) return true;
      await yieldToMain();
      sliceStart = performance.now();
      if (wanted()) return true;
      // Whatever replaced this run, or moved the view, will want curves again.
      if (!live) taperDirty = true;
      return false;
    };
    const zoom = map.getZoom();
    // Tapers have a source layer of their own, which no style layer names, so
    // the workers never parse it for drawing (pipeline/tiles.sh). An archive
    // built without that layer draws no curves: rebuild the tiles.
    const raw = map.querySourceFeatures('rail', { sourceLayer: 'tapers' });
    // Keep an extra zoom step of nearby paths for the reverse gesture when
    // the loaded city tiles are small enough. Never request additional tiles.
    const pad = zoom >= 13 && raw.length <= MAX_LIVE_PATHS ? 0.55 : taperPad(zoom);
    const bounds = taperBounds(first ? 0 : pad);
    const coverage = { bounds, tiles };
    const [minLon, minLat, maxLon, maxLat] = bounds;

    const piecesByTaperId = new Map<
      string,
      { pieces: LngLat[][]; p: Record<string, unknown>; tileGrid: number }
    >();

    let seen = 0;
    for (const f of raw) {
      if (++seen % 256 === 0 && !(await stillWanted())) return;
      // Everything that can discard a feature is read off its properties
      // first: `geometry` is decoded and projected from tile coordinates on
      // first touch, and most features read back are outside the margin.
      const p = f.properties as Record<string, unknown>;
      const ax = Number(p.ax);
      const ay = Number(p.ay);
      const bx = Number(p.bx);
      const by = Number(p.by);
      if (
        Math.max(ax, bx) < minLon ||
        Math.min(ax, bx) > maxLon ||
        Math.max(ay, by) < minLat ||
        Math.min(ay, by) > maxLat
      ) {
        continue;
      }

      const tid =
        typeof p.taperId === 'number' || typeof p.taperId === 'string'
          ? String(p.taperId)
          : `${typeof p.line === 'string' ? p.line : ''}:${ax},${ay}`;
      if (first && piecesByTaperId.has(tid)) continue;

      if (f.geometry.type !== 'LineString' && f.geometry.type !== 'MultiLineString') continue;
      const parts: LngLat[][] =
        f.geometry.type === 'LineString'
          ? [f.geometry.coordinates as LngLat[]]
          : (f.geometry.coordinates as LngLat[][]);

      // The decoded feature carries its canonical zoom, including when
      // MapLibre overzooms it or still draws a parent tile during a gesture.
      const tileGrid = 1 / (f._vectorTileFeature.extent * 2 ** f._z);
      for (const coords of parts) {
        if (coords.length < 2) continue;
        const entry = piecesByTaperId.get(tid) ?? { pieces: [], p, tileGrid };
        entry.pieces.push(coords);
        entry.tileGrid = Math.max(entry.tileGrid, tileGrid);
        piecesByTaperId.set(tid, entry);
      }
    }

    const bandEnds = await indexTaperBandEnds(
      piecesByTaperId.size ? map.querySourceFeatures('rail', { sourceLayer: 'routes' }) : [],
      new Set(Array.from(piecesByTaperId.values(), ({ p }) => p.line)),
      stillWanted,
    );
    if (!bandEnds) return;
    const geometry: ZoomGeometry | undefined =
      preview.available() &&
      canBuffer(zoom) &&
      piecesByTaperId.size > MAX_LIVE_PATHS &&
      piecesByTaperId.size <= MAX_BUFFERED_PATHS
        ? { zoom, points: new Map() }
        : undefined;
    const paths: TaperPath[] = [];
    const features: Curve[] = [];
    let built = 0;
    for (const [taperId, { pieces, p, tileGrid }] of piecesByTaperId) {
      if (++built % 64 === 0 && !(await stillWanted())) return;
      const ax = Number(p.ax),
        ay = Number(p.ay),
        bx = Number(p.bx),
        by = Number(p.by);
      const anchorA: LngLat | undefined =
        Number.isFinite(ax) && Number.isFinite(ay) ? [ax, ay] : undefined;
      const anchorB: LngLat | undefined =
        Number.isFinite(bx) && Number.isFinite(by) ? [bx, by] : undefined;
      const coords = mergeTaperPieces(pieces, anchorA, anchorB, tileGrid);
      const up = Number(p.offsetUp);
      const down = Number(p.offsetDown);
      const offsets: TaperPath['offsets'] = [
        up,
        down,
        Number(p.offsetUpC ?? up),
        Number(p.offsetDownC ?? down),
      ];
      if (!offsets.every(Number.isFinite)) continue;

      const path: TaperPath = {
        coords,
        anchorA,
        anchorB,
        offsets,
        properties: {
          taperId,
          line: p.line,
          ref: p.ref,
          name: p.name,
          mode: p.mode,
          colour: p.colour,
          textColour: p.textColour,
          operator: p.operator,
          network: p.network,
          ...(p.ldCount != null ? { ldCount: p.ldCount } : {}),
        },
      };
      if (coords.length < 2) continue;
      const joined = joinTaperToBands(path, bandEnds, tileGrid);
      paths.push(joined);
      if (live && !geometry) continue;
      for (const curve of drawTaper(joined, zoom)) {
        features.push(curve);
        if (geometry && curve.properties?.frame !== 'expanded') {
          const line = curve.geometry.coordinates as LngLat[];
          geometry.points.set(line, zoomGeometry(joined.coords, line, zoom));
        }
      }
    }
    if (!wanted()) {
      if (!live) taperDirty = true;
      return;
    }

    paths.sort(byId);

    if (live) {
      if (!coversView(coverage, renderableRailTiles())) return;
      liveCoverage = coverage;
      taperPaths = paths;
      features.sort(byId);
      densePreview = geometry ? { features, geometry } : undefined;
      drawLiveTapers();
      return;
    }

    if (!first && map.isSourceLoaded('rail') && tiles === renderableRailTiles()) {
      settledTapers = { zoom, ...coverage };
      liveCoverage = settledTapers;
    } else {
      liveCoverage = coverage;
    }

    // A partial pass may carry over old curves whose tracks are unavailable.
    // These cannot share the new batch's projection.
    const freshCount = features.length;
    if (!map.isSourceLoaded('rail')) {
      const currentIds = new Set(features.map((f) => String(f.properties?.taperId)));
      for (const old of cachedTapers) {
        if (currentIds.has(String(old.properties?.taperId)) || old.geometry.type !== 'LineString')
          continue;
        if (
          old.geometry.coordinates.some(
            ([lon, lat]) => lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat,
          )
        )
          features.push(old);
      }
    }
    taperPaths = paths;
    densePreview = undefined;
    // Nothing found and nothing shown: not worth a job for the workers.
    if (!paths.length && !taperDataKey) {
      if (preview.active()) map.triggerRepaint();
      return;
    }
    publishTapers(src, features, features.length === freshCount ? geometry : undefined);
  }

  // A setData promise covers indexing, not the subsequent tile reloads.
  // Keep the preview until the native layers can draw the current coverage.
  map.on('render', () => {
    refreshLiveTaperCoverage();
    if (
      preview.active() &&
      !taperWrite &&
      map.isSourceLoaded('smooth-tapers') &&
      ((!map.isMoving() && !taperDirty && settledTapers?.zoom === map.getZoom()) ||
        (!map.isZooming() &&
          writtenPan?.zoom === map.getZoom() &&
          coversView(writtenPan.coverage, renderableRailTiles())))
    ) {
      preview.show(null);
    }
  });

  map.on('moveend', () => {
    // Always: a tile restored from MapLibre's cache announces nothing, so the
    // view alone says whether curves may be missing. The fingerprint keeps an
    // unchanged result from being sent to the source again.
    taperDirty = true;
    // At moveend the source can still report the previous frame's tiles as
    // loaded. Let MapLibre update its coverage before the immediate pass.
    if (preview.active()) void map.once('render', scheduleSmoothTapers);
    else scheduleSmoothTapers();
  });
  map.on('load', scheduleSmoothTapers);
  map.on('sourcedata', (e) => {
    if (e.sourceId !== 'rail') return;
    const id = (e as { tile?: { tileID: { key: number | bigint } } }).tile?.tileID.key;
    if (id !== undefined && !tilesSeen.has(String(id))) {
      tilesSeen.add(String(id));
      taperDirty = true;
      scheduleFirstTapers();
    }
    if (e.isSourceLoaded && !map.isMoving()) scheduleSmoothTapers();
  });
  // A failed last tile also settles the rail source, without a sourcedata event.
  map.on('error', (e) => {
    if ('sourceId' in e && e.sourceId === 'rail' && taperDirty && !map.isMoving()) {
      if (map.isSourceLoaded('rail')) scheduleSmoothTapers();
    }
  });
}
